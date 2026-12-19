// Quick sanity run of the off-chain engine: fast vs exact agreement, then the robust loop.
// Usage: npx tsx scripts/engine-smoke.ts
import { CONFIG } from "../src/engine/config";
import { capacity, examScenario, fastBook, makeBook, simulate, simulateFast, type Theta } from "../src/engine/model";
import { randomScenario, rng, robustOptimize } from "../src/engine/optimize";

const fmt = (w: bigint) => (Number(w) / 1e18).toLocaleString("en-US", { maximumFractionDigits: 0 });

const book = makeBook(CONFIG);
const fb = fastBook(CONFIG, book);
const counts = [0, 0];
book.asset.forEach((a) => counts[a]++);
console.log(`borrowers: ${book.asset.length} (asset0 ${counts[0]}, asset1 ${counts[1]})`);

// 1. fast vs exact on random cases
const r = rng(42);
let maxRel = 0;
let mismatchLiq = 0;
for (let i = 0; i < 200; i++) {
  const th: Theta = [Math.floor(r() * 9_000), Math.floor(r() * 9_000)];
  const s = randomScenario(CONFIG, r);
  const ex = Number(simulate(CONFIG, book, th, s).bad) / 1e18;
  const fa = simulateFast(fb, th, s);
  const rel = Math.abs(ex - fa) / Math.max(1, ex);
  if (rel > maxRel) maxRel = rel;
  if (rel > 1e-3) mismatchLiq++;
}
console.log(`fast vs exact: max relative gap ${maxRel.toExponential(2)}, cases > 0.1%: ${mismatchLiq}/200`);

// 2. loss curve on the front-loaded shape
const s0 = examScenario(CONFIG, ("0x" + "00".repeat(32)) as `0x${string}`, 0);
console.log("front-loaded scenario j=0:", s0.join(","));
for (const t of [2_000, 3_000, 4_000, 5_000, 6_000, 7_000, 8_000, 9_000]) {
  const th: Theta = [t, t];
  const res = simulate(CONFIG, book, th, s0);
  console.log(`  theta ${t / 100}%: capacity ${fmt(capacity(book, th))}, bad debt ${fmt(res.bad)}, liquidations ${res.liquidations}`);
}

// 3. robust loop
const out = robustOptimize(CONFIG, book);
for (const rd of out.rounds) {
  console.log(
    `round ${rd.round}: theta ${rd.theta.join("/")}, capacity ${rd.capacity.toFixed(0)}, pool ${rd.poolSize}, ` +
      `adversary bad ${rd.attackBad.toFixed(0)} ${rd.broken ? "BROKEN -> added" : "ok"} [${rd.attackShocks.join(",")}]`,
  );
}
console.log(
  `final theta ${out.theta.join("/")}, capacity ${fmt(out.capacity)}, exact worst on pool ${fmt(out.worstExactBad)} ` +
    `(reserve ${fmt(CONFIG.reserve)}), ${out.millis} ms`,
);
