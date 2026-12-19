import history from "./history.json";
import { WAD, type Config } from "./model";

/** Real-data inputs (web/scripts/fetch-history.ts, Binance daily closes). */
export const HISTORY = history;
export const ASSETS = history.assets as [string, string]; // index 0 = BTC, index 1 = ETH

/** Worst historical 3-day windows as model scenarios (all inside the bounds by construction). */
export const HISTORICAL_SCENARIOS = history.worstWindows.map((w) => ({
  label: w.start === w.end ? w.start : `${w.start} → ${w.end}`,
  shocks: w.shocks,
  joint: w.joint,
}));

export interface MarketParams {
  depth: [number, number]; // stable-side depth of each liquidation pool (stable units)
  bufferBps: number; // liquidation threshold = max borrow ratio + buffer
  reserve: number; // tolerated bad debt (stable units)
  fallbackTheta: [number, number];
}

/** Modelling choices (not market data): pool depth, liquidation buffer, reserve, fallback. */
export const MARKET: MarketParams = {
  depth: [4_000_000, 4_000_000],
  bufferBps: 1_000,
  reserve: 50_000,
  fallbackTheta: [2_000, 2_000],
};

export function makeConfig(m: MarketParams): Config {
  // start prices = last daily close, rounded to whole stable units
  const price = history.lastClose.map((p) => BigInt(Math.round(p)));
  return {
    seed: 20261219n,
    nPositions: 80,
    bufferBps: m.bufferBps,
    poolX: [(BigInt(m.depth[0]) * WAD) / price[0], (BigInt(m.depth[1]) * WAD) / price[1]],
    poolY: [BigInt(m.depth[0]) * WAD, BigInt(m.depth[1]) * WAD],
    // declared bad-day bounds = worst observed history (one step = one day)
    maxStepBps: history.maxStep.bps,
    maxTotalBps: history.maxTotal.bps,
    jointBudgetBps: history.jointBudget.bps,
    reserve: BigInt(m.reserve) * WAD,
    examSize: 16,
    bounty: 5n * 10n ** 16n, // 0.05 MON
    fallbackTheta: m.fallbackTheta,
  };
}

/** Deployment config. contracts/script/DemoConfig.sol is generated from it (gen-fixtures.ts). */
export const CONFIG: Config = makeConfig(MARKET);
