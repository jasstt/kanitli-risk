// Calibration sweep for the demo market: pool depth and liquidation buffer.
// Usage: npx tsx scripts/calibrate.ts
import { CONFIG } from "../src/engine/config";
import { WAD, examScenario, makeBook, simulate, type Config, type Theta } from "../src/engine/model";
import { robustOptimize } from "../src/engine/optimize";

const fmt = (w: bigint) => Math.round(Number(w) / 1e18).toLocaleString("en-US");

function examWorst(cfg: Config, book: ReturnType<typeof makeBook>, th: Theta, seeds: number) {
  // worst-case over `seeds` independent exams, and how many of those exams the setting passes
  let passes = 0;
  let worstAll = 0n;
  for (let e = 0; e < seeds; e++) {
    const seed = ("0x" + (e + 1).toString(16).padStart(64, "0")) as `0x${string}`;
    let w = 0n;
    for (let j = 0; j < cfg.examSize; j++) {
      const b = simulate(cfg, book, th, examScenario(cfg, seed, j)).bad;
      if (b > w) w = b;
    }
    if (w <= cfg.reserve) passes++;
    if (w > worstAll) worstAll = w;
  }
  return { passes, worstAll };
}

for (const depth of [2n, 3n, 4n]) {
  for (const buffer of [500, 800, 1000]) {
    const cfg: Config = {
      ...CONFIG,
      bufferBps: buffer,
      poolX: [500_000n * depth * WAD, 1_000n * depth * WAD],
      poolY: [1_000_000n * depth * WAD, 3_000_000n * depth * WAD],
      fallbackTheta: [3_000, 3_000],
    };
    const book = makeBook(cfg);
    const fb = examWorst(cfg, book, [3_000, 3_000], 5);
    const out = robustOptimize(cfg, book);
    const r1 = out.rounds[0];
    const r1exam = examWorst(cfg, book, r1.theta, 10);
    const fin = examWorst(cfg, book, out.theta, 10);
    console.log(
      `depth x${depth} buffer ${buffer}: fallback 30/30 worst ${fmt(fb.worstAll)} | round1 ${r1.theta.join("/")} ` +
        `passes ${r1exam.passes}/10 exams, adversary ${Math.round(r1.attackBad)} | final ${out.theta.join("/")} ` +
        `after ${out.rounds.length} rounds, passes ${fin.passes}/10, capacity ${fmt(out.capacity)}`,
    );
  }
}
