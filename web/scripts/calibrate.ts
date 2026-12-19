// Calibration sweep for the demo market (modelling choices only; bounds come from history.json).
// Usage: npx tsx scripts/calibrate.ts
import { HISTORICAL_SCENARIOS, makeConfig, type MarketParams } from "../src/engine/config";
import { capacity, examScenario, fastBook, makeBook, simulate, type Config, type Theta } from "../src/engine/model";
import { attack, bestTheta, robustOptimize } from "../src/engine/optimize";

const fmt = (w: bigint) => Math.round(Number(w) / 1e18).toLocaleString("en-US");
const hist = HISTORICAL_SCENARIOS.map((h) => h.shocks);

function exams(cfg: Config, book: ReturnType<typeof makeBook>, th: Theta, n: number, extra: number[][] = []) {
  let passes = 0;
  let worstAll = 0n;
  for (let e = 0; e < n; e++) {
    const seed = ("0x" + (e + 1).toString(16).padStart(64, "0")) as `0x${string}`;
    let w = 0n;
    const qs = [...Array.from({ length: cfg.examSize }, (_, j) => examScenario(cfg, seed, j)), ...extra];
    for (const s of qs) {
      const b = simulate(cfg, book, th, s).bad;
      if (b > w) w = b;
    }
    if (w <= cfg.reserve) passes++;
    if (w > worstAll) worstAll = w;
  }
  return { passes, worstAll };
}

for (const d of [2_000_000, 4_000_000, 8_000_000]) {
  for (const buffer of [500, 1_000, 1_500]) {
    const m: MarketParams = { depth: [d, d], bufferBps: buffer, reserve: 50_000, fallbackTheta: [2_000, 2_000] };
    const cfg = makeConfig(m);
    const book = makeBook(cfg);
    const fb = fastBook(cfg, book);
    const fbk = exams(cfg, book, m.fallbackTheta, 3);
    // a "history-only" risk team: highest setting that survives the 5 worst historical windows
    const th = bestTheta(cfg, fb, hist, 50_000 * 0.95);
    const thAtk = attack(cfg, fb, th, 3);
    const thExam = exams(cfg, book, th, 5, hist);
    const out = robustOptimize(cfg, book, { known: hist });
    const fin = exams(cfg, book, out.theta, 5, hist);
    console.log(
      `depth ${d / 1e6}M buffer ${buffer}: fallback 20/20 worst ${fmt(fbk.worstAll)} | history-only ${th.join("/")} ` +
        `exam ${thExam.passes}/5, adversary ${Math.round(thAtk.bad)} | robust ${out.theta.join("/")} ` +
        `(${out.rounds.length} rounds) exam ${fin.passes}/5 cap ${fmt(capacity(book, out.theta))} vs history-only ${fmt(capacity(book, th))}`,
    );
  }
}
