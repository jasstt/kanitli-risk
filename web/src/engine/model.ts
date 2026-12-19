// Exact off-chain mirror of contracts/src/ProvenRisk.sol (integer arithmetic, same order of
// operations, same rounding). A fast floating-point twin is provided for search; every result
// that matters is re-checked with the exact version.
import { encodeAbiParameters, keccak256, type Hex } from "viem";

export const WAD = 10n ** 18n;
export const BPS = 10_000n;
export const K = 2;
export const T = 3;
export const S = K * T; // shock index = k * T + t

export type Theta = [number, number]; // bps per asset
export type Shocks = number[]; // length S, bps

export interface Config {
  seed: bigint;
  nPositions: number;
  bufferBps: number;
  poolX: [bigint, bigint];
  poolY: [bigint, bigint];
  maxStepBps: number;
  maxTotalBps: number;
  jointBudgetBps: number;
  reserve: bigint;
  examSize: number;
  bounty: bigint;
  fallbackTheta: Theta;
}

export interface Book {
  asset: number[];
  value: bigint[];
  coll: bigint[];
  util: bigint[];
}

export interface SimResult {
  bad: bigint;
  liquidations: number;
  finalPrice: [bigint, bigint];
}

const u256 = [{ type: "uint256" }, { type: "uint256" }] as const;
const b32u256 = [{ type: "bytes32" }, { type: "uint256" }] as const;

export function position(cfg: Config, i: number) {
  const h = BigInt(keccak256(encodeAbiParameters(u256, [cfg.seed, BigInt(i)])));
  const asset = Number(h % BigInt(K));
  const value = (1_000n + ((h >> 8n) % 99_000n)) * WAD;
  const p0 = (cfg.poolY[asset] * WAD) / cfg.poolX[asset];
  const coll = (value * WAD) / p0;
  const util = 5_000n + ((h >> 40n) % 5_001n);
  return { asset, value, coll, util };
}

export function makeBook(cfg: Config): Book {
  const b: Book = { asset: [], value: [], coll: [], util: [] };
  for (let i = 0; i < cfg.nPositions; i++) {
    const p = position(cfg, i);
    b.asset.push(p.asset);
    b.value.push(p.value);
    b.coll.push(p.coll);
    b.util.push(p.util);
  }
  return b;
}

export function debtOf(b: Book, theta: Theta, i: number): bigint {
  return (b.value[i] * BigInt(theta[b.asset[i]]) * b.util[i]) / (BPS * BPS);
}

export function capacity(b: Book, theta: Theta): bigint {
  let total = 0n;
  for (let i = 0; i < b.asset.length; i++) total += debtOf(b, theta, i);
  return total;
}

export function thetaOk(cfg: Config, theta: Theta): boolean {
  return theta.every((t) => Number.isInteger(t) && t >= 0 && t + cfg.bufferBps < 10_000);
}

export function inBounds(cfg: Config, s: Shocks): boolean {
  if (s.length !== S) return false;
  let joint = 0;
  for (let k = 0; k < K; k++) {
    let tot = 0;
    for (let t = 0; t < T; t++) {
      const v = s[k * T + t];
      if (!Number.isInteger(v) || v < 0 || v > cfg.maxStepBps) return false;
      tot += v;
    }
    if (tot > cfg.maxTotalBps) return false;
    joint += tot;
  }
  return joint <= cfg.jointBudgetBps;
}

export function sqrtFloor(a: bigint): bigint {
  if (a === 0n) return 0n;
  let z = a;
  let x = a / 2n + 1n;
  while (x < z) {
    z = x;
    x = (a / x + x) / 2n;
  }
  return z;
}

export function examScenario(cfg: Config, examSeed: Hex, j: number): Shocks {
  const v: bigint[] = new Array(S).fill(0n);
  const maxStep = BigInt(cfg.maxStepBps);
  const maxTotal = BigInt(cfg.maxTotalBps);
  const jointB = BigInt(cfg.jointBudgetBps);
  if (j < 2) {
    let jointLeft = jointB;
    for (let n = 0; n < K; n++) {
      const k = j === 0 ? n : K - 1 - n;
      let left = maxTotal < jointLeft ? maxTotal : jointLeft;
      jointLeft -= left;
      for (let t = 0; t < T; t++) {
        const x = left < maxStep ? left : maxStep;
        v[k * T + t] = x;
        left -= x;
      }
    }
  } else {
    const r = BigInt(keccak256(encodeAbiParameters(b32u256, [examSeed, BigInt(j)])));
    for (let i = 0; i < S; i++) v[i] = ((r >> BigInt(16 * i)) & 0xffffn) % (maxStep + 1n);
    let joint = 0n;
    for (let k = 0; k < K; k++) {
      let tot = 0n;
      for (let t = 0; t < T; t++) tot += v[k * T + t];
      if (tot > maxTotal) {
        for (let t = 0; t < T; t++) v[k * T + t] = (v[k * T + t] * maxTotal) / tot;
      }
      for (let t = 0; t < T; t++) joint += v[k * T + t];
    }
    if (joint > jointB) {
      for (let i = 0; i < S; i++) v[i] = (v[i] * jointB) / joint;
    }
  }
  return v.map(Number);
}

/** Per-step record for charts: pool prices after the shock and after the cascade. */
export interface TraceStep {
  afterShock: [bigint, bigint];
  afterCascade: [bigint, bigint];
  liquidations: number;
  bad: bigint; // cumulative
}

/**
 * Exact simulation, identical to ProvenRisk._simulate. `trace`, if given, receives one record
 * per step; it only reads state and does not change the arithmetic.
 */
export function simulate(cfg: Config, b: Book, theta: Theta, shocks: Shocks, trace?: TraceStep[]): SimResult {
  const n = b.asset.length;
  const x: bigint[] = [cfg.poolX[0], cfg.poolX[1]];
  const y: bigint[] = [cfg.poolY[0], cfg.poolY[1]];
  const lt = [BigInt(theta[0] + cfg.bufferBps), BigInt(theta[1] + cfg.bufferBps)];
  const debt = new Array<bigint>(n);
  const gone = new Array<boolean>(n).fill(false);
  for (let i = 0; i < n; i++) debt[i] = debtOf(b, theta, i);
  let bad = 0n;
  let liquidations = 0;
  for (let t = 0; t < T; t++) {
    for (let k = 0; k < K; k++) {
      const s = BigInt(shocks[k * T + t]);
      if (s === 0n) continue;
      const p = (y[k] * WAD) / x[k];
      const pn = (p * (BPS - s)) / BPS;
      const kk = x[k] * y[k];
      const xn = sqrtFloor((kk * WAD) / pn);
      x[k] = xn;
      y[k] = kk / xn;
    }
    const afterShock: [bigint, bigint] = [(y[0] * WAD) / x[0], (y[1] * WAD) / x[1]];
    const liqBefore = liquidations;
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = 0; i < n; i++) {
        if (gone[i]) continue;
        const k = b.asset[i];
        const p = (y[k] * WAD) / x[k];
        if (debt[i] * BPS > ((b.coll[i] * p) / WAD) * lt[k]) {
          const out = (y[k] * b.coll[i]) / (x[k] + b.coll[i]);
          x[k] += b.coll[i];
          y[k] -= out;
          if (out < debt[i]) bad += debt[i] - out;
          gone[i] = true;
          liquidations++;
          changed = true;
        }
      }
    }
    trace?.push({
      afterShock,
      afterCascade: [(y[0] * WAD) / x[0], (y[1] * WAD) / x[1]],
      liquidations: liquidations - liqBefore,
      bad,
    });
  }
  return { bad, liquidations, finalPrice: [(y[0] * WAD) / x[0], (y[1] * WAD) / x[1]] };
}

// ----------------------------------------------------------------- fast float twin

export interface FastBook {
  asset: Uint8Array;
  value: Float64Array; // stable units (not wad)
  coll: Float64Array; // collateral units
  util: Float64Array; // bps
  poolX: [number, number];
  poolY: [number, number];
  bufferBps: number;
}

const toNum = (w: bigint) => Number(w) / 1e18;

export function fastBook(cfg: Config, b: Book): FastBook {
  const n = b.asset.length;
  const fb: FastBook = {
    asset: new Uint8Array(n),
    value: new Float64Array(n),
    coll: new Float64Array(n),
    util: new Float64Array(n),
    poolX: [toNum(cfg.poolX[0]), toNum(cfg.poolX[1])],
    poolY: [toNum(cfg.poolY[0]), toNum(cfg.poolY[1])],
    bufferBps: cfg.bufferBps,
  };
  for (let i = 0; i < n; i++) {
    fb.asset[i] = b.asset[i];
    fb.value[i] = toNum(b.value[i]);
    fb.coll[i] = toNum(b.coll[i]);
    fb.util[i] = Number(b.util[i]);
  }
  return fb;
}

/** Float version of simulate; returns bad debt in stable units. Close to, not equal to, exact. */
export function simulateFast(fb: FastBook, theta: Theta, shocks: Shocks): number {
  const n = fb.asset.length;
  const x = [fb.poolX[0], fb.poolX[1]];
  const y = [fb.poolY[0], fb.poolY[1]];
  const lt = [theta[0] + fb.bufferBps, theta[1] + fb.bufferBps];
  const debt = new Float64Array(n);
  const gone = new Uint8Array(n);
  for (let i = 0; i < n; i++) debt[i] = (fb.value[i] * theta[fb.asset[i]] * fb.util[i]) / 1e8;
  let bad = 0;
  for (let t = 0; t < T; t++) {
    for (let k = 0; k < K; k++) {
      const s = shocks[k * T + t];
      if (s === 0) continue;
      const pn = (y[k] / x[k]) * (1 - s / 1e4);
      const kk = x[k] * y[k];
      const xn = Math.sqrt(kk / pn);
      x[k] = xn;
      y[k] = kk / xn;
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = 0; i < n; i++) {
        if (gone[i]) continue;
        const k = fb.asset[i];
        const p = y[k] / x[k];
        if (debt[i] * 1e4 > fb.coll[i] * p * lt[k]) {
          const out = (y[k] * fb.coll[i]) / (x[k] + fb.coll[i]);
          x[k] += fb.coll[i];
          y[k] -= out;
          if (out < debt[i]) bad += debt[i] - out;
          gone[i] = 1;
          changed = true;
        }
      }
    }
  }
  return bad;
}

export function capacityFast(fb: FastBook, theta: Theta): number {
  let total = 0;
  for (let i = 0; i < fb.asset.length; i++) total += (fb.value[i] * theta[fb.asset[i]] * fb.util[i]) / 1e8;
  return total;
}
