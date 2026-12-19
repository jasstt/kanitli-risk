import { WAD, type Config } from "./model";

/** Deployment config. Must match contracts/script/DeployProvenRisk.s.sol and the tests. */
export const CONFIG: Config = {
  seed: 20261219n,
  nPositions: 80,
  bufferBps: 1_000,
  poolX: [1_500_000n * WAD, 3_000n * WAD], // asset 0 at 2 stable, asset 1 at 3000 stable
  poolY: [3_000_000n * WAD, 9_000_000n * WAD],
  maxStepBps: 2_000,
  maxTotalBps: 3_500,
  jointBudgetBps: 5_000,
  reserve: 50_000n * WAD,
  examSize: 16,
  bounty: 5n * 10n ** 16n, // 0.05 MON
  fallbackTheta: [3_000, 3_000],
};
