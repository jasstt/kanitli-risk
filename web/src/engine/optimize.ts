// Robust setting search by scenario generation:
//   1. find the highest-capacity setting that survives every scenario in the pool,
//   2. let the adversary search the declared bad-day bounds for a scenario that breaks it,
//   3. add that scenario to the pool and repeat until the adversary finds nothing.
// Search runs on the fast float model; the final answer is re-checked with the exact model.
import {
  K,
  S,
  T,
  capacity,
  capacityFast,
  examScenario,
  fastBook,
  inBounds,
  simulate,
  simulateFast,
  type Book,
  type Config,
  type FastBook,
  type Shocks,
  type Theta,
} from "./model";

/** Small deterministic PRNG (mulberry32) so runs are reproducible. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Scale an arbitrary non-negative vector into the bounds (same rule as the on-chain exam). */
export function project(cfg: Config, v: number[]): Shocks {
  const s = v.map((x) => Math.max(0, Math.min(cfg.maxStepBps, Math.floor(x))));
  let joint = 0;
  for (let k = 0; k < K; k++) {
    let tot = 0;
    for (let t = 0; t < T; t++) tot += s[k * T + t];
    if (tot > cfg.maxTotalBps) for (let t = 0; t < T; t++) s[k * T + t] = Math.floor((s[k * T + t] * cfg.maxTotalBps) / tot);
    for (let t = 0; t < T; t++) joint += s[k * T + t];
  }
  if (joint > cfg.jointBudgetBps) for (let i = 0; i < S; i++) s[i] = Math.floor((s[i] * cfg.jointBudgetBps) / joint);
  return s;
}

/** Spread a total drop over the steps of one asset with a given profile. */
function profile(cfg: Config, total: number, shape: "front" | "back" | "even" | "middle"): number[] {
  const order = shape === "front" ? [0, 1, 2] : shape === "back" ? [2, 1, 0] : shape === "middle" ? [1, 0, 2] : null;
  const out = [0, 0, 0];
  if (!order) {
    const each = Math.min(cfg.maxStepBps, Math.floor(total / T));
    return [each, each, each];
  }
  let left = total;
  for (const t of order) {
    const x = Math.min(left, cfg.maxStepBps);
    out[t] = x;
    left -= x;
  }
  return out;
}

/** Structured shapes: split the joint budget between assets and shape each asset's path. */
export function structuredScenarios(cfg: Config): Shocks[] {
  const shapes = ["front", "back", "even", "middle"] as const;
  const out: Shocks[] = [];
  for (let a = 0; a <= 10; a++) {
    const share0 = a / 10;
    const tot0 = Math.min(cfg.maxTotalBps, Math.floor(cfg.jointBudgetBps * share0));
    const tot1 = Math.min(cfg.maxTotalBps, cfg.jointBudgetBps - tot0);
    for (const s0 of shapes)
      for (const s1 of shapes) {
        const s = [...profile(cfg, tot0, s0), ...profile(cfg, tot1, s1)];
        if (inBounds(cfg, s)) out.push(s);
      }
  }
  return out;
}

export function randomScenario(cfg: Config, r: () => number): Shocks {
  return project(
    cfg,
    Array.from({ length: S }, () => r() * (cfg.maxStepBps + 1)),
  );
}

export interface AttackResult {
  shocks: Shocks;
  bad: number; // float estimate, stable units
  evaluations: number;
}

/** Adversary: maximise bad debt for a fixed setting over the declared bounds. */
export function attack(cfg: Config, fb: FastBook, theta: Theta, seed = 1, budget = 400): AttackResult {
  const r = rng(seed);
  let evals = 0;
  const f = (s: Shocks) => {
    evals++;
    return simulateFast(fb, theta, s);
  };
  const starts: { s: Shocks; v: number }[] = [];
  for (const s of structuredScenarios(cfg)) starts.push({ s, v: f(s) });
  for (let i = 0; i < budget; i++) {
    const s = randomScenario(cfg, r);
    starts.push({ s, v: f(s) });
  }
  starts.sort((a, b) => b.v - a.v);

  let best = starts[0];
  for (const start of starts.slice(0, 6)) {
    let cur = { s: [...start.s], v: start.v };
    for (const delta of [800, 400, 200, 100, 50, 20, 10]) {
      let improved = true;
      while (improved) {
        improved = false;
        // move delta into i (from nowhere, or out of j)
        for (let i = 0; i < S; i++) {
          for (let j = -1; j < S; j++) {
            if (j === i) continue;
            const s = [...cur.s];
            s[i] += delta;
            if (j >= 0) s[j] -= delta;
            if (j >= 0 && s[j] < 0) continue;
            if (!inBounds(cfg, s)) continue;
            const v = f(s);
            if (v > cur.v + 1e-9) {
              cur = { s, v };
              improved = true;
            }
          }
        }
      }
    }
    if (cur.v > best.v) best = cur;
  }
  return { shocks: best.s, bad: best.v, evaluations: evals };
}

/** Highest-capacity setting that survives every pool scenario (float model, with margin). */
export function bestTheta(cfg: Config, fb: FastBook, pool: Shocks[], limit: number, step = 100): Theta {
  const maxTheta = 10_000 - cfg.bufferBps - 1;
  const worst = (th: Theta) => {
    let w = 0;
    for (const s of pool) {
      const v = simulateFast(fb, th, s);
      if (v > w) w = v;
      if (w > limit) break;
    }
    return w;
  };
  let best: Theta = [0, 0];
  let bestCap = -1;
  for (let t0 = 0; t0 <= maxTheta; t0 += step) {
    if (worst([t0, 0]) > limit) break; // larger t0 only gets worse
    // binary search the largest feasible t1 on the step grid
    let lo = 0;
    let hi = Math.floor(maxTheta / step);
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (worst([t0, mid * step]) <= limit) lo = mid;
      else hi = mid - 1;
    }
    const th: Theta = [t0, lo * step];
    const cap = capacityFast(fb, th);
    if (cap > bestCap) {
      bestCap = cap;
      best = th;
    }
  }
  return best;
}

export interface Round {
  round: number;
  theta: Theta;
  capacity: number;
  poolSize: number;
  attackBad: number;
  attackShocks: Shocks;
  broken: boolean;
}

export interface OptimizeResult {
  theta: Theta;
  capacity: bigint;
  worstExactBad: bigint; // exact worst bad debt over the final pool
  pool: Shocks[];
  rounds: Round[];
  millis: number;
}

/**
 * Robust optimisation by scenario generation. `margin` keeps the float search below the reserve
 * so the exact on-chain check passes.
 */
export function robustOptimize(
  cfg: Config,
  book: Book,
  opts: { maxRounds?: number; margin?: number; seed?: number; step?: number; known?: Shocks[] } = {},
): OptimizeResult {
  const t0 = Date.now();
  const { maxRounds = 8, margin = 0.95, seed = 7, step = 100, known = [] } = opts;
  const fb = fastBook(cfg, book);
  const reserve = Number(cfg.reserve) / 1e18;
  const limit = reserve * margin;
  const r = rng(seed);
  const exam0 = "0x" + "00".repeat(32);
  const pool: Shocks[] = [
    examScenario(cfg, exam0 as `0x${string}`, 0),
    examScenario(cfg, exam0 as `0x${string}`, 1),
  ];
  for (let i = 0; i < 12; i++) pool.push(randomScenario(cfg, r));
  for (const s of known) if (inBounds(cfg, s)) pool.push(s); // e.g. historical windows

  const rounds: Round[] = [];
  let theta: Theta = [0, 0];
  for (let round = 1; round <= maxRounds; round++) {
    theta = bestTheta(cfg, fb, pool, limit, step);
    const atk = attack(cfg, fb, theta, seed + round);
    const broken = atk.bad > limit;
    rounds.push({
      round,
      theta,
      capacity: capacityFast(fb, theta),
      poolSize: pool.length,
      attackBad: atk.bad,
      attackShocks: atk.shocks,
      broken,
    });
    if (!broken) break;
    pool.push(atk.shocks);
  }
  // exact check over the final pool
  let worstExactBad = 0n;
  for (const s of pool) {
    const { bad } = simulate(cfg, book, theta, s);
    if (bad > worstExactBad) worstExactBad = bad;
  }
  return { theta, capacity: capacity(book, theta), worstExactBad, pool, rounds, millis: Date.now() - t0 };
}
