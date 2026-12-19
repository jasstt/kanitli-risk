// Fetches daily BTC and ETH closes from Binance's public API and derives the declared bad-day
// bounds and the worst historical scenarios. One model step = one day; a shock is the day's
// close-to-close drop (rises count as 0).
//   npx tsx scripts/fetch-history.ts
// Writes web/data/history-raw.json (all closes) and web/src/engine/history.json (derived).
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const SYMBOLS = ["BTCUSDT", "ETHUSDT"] as const;
const NAMES = ["BTC", "ETH"];
const API = "https://api.binance.com/api/v3/klines";
const DAY = 86_400_000;

async function closes(symbol: string): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  let start = 0;
  for (;;) {
    const url = `${API}?symbol=${symbol}&interval=1d&limit=1000&startTime=${start}`;
    const rows = (await (await fetch(url)).json()) as [number, string, string, string, string][];
    if (!Array.isArray(rows) || rows.length === 0) break;
    for (const r of rows) out.set(r[0], Number(r[4]));
    start = rows[rows.length - 1][0] + DAY;
    if (rows.length < 1000) break;
  }
  return out;
}

const day = (t: number) => new Date(t).toISOString().slice(0, 10);

async function main() {
  const series = await Promise.all(SYMBOLS.map(closes));
  // keep only fully closed days present for both assets
  const now = Date.now();
  const times = [...series[0].keys()].filter((t) => series[1].has(t) && t + DAY <= now).sort((a, b) => a - b);
  const px = times.map((t) => [series[0].get(t)!, series[1].get(t)!]);

  // daily drop in bps (ceil, so the worst real day is always inside the bounds)
  const drops: number[][] = []; // drops[i][k] for day i (i >= 1)
  for (let i = 1; i < px.length; i++) {
    drops.push([0, 1].map((k) => {
      const r = px[i][k] / px[i - 1][k] - 1;
      return r < 0 ? Math.ceil(-r * 10_000) : 0;
    }));
  }
  const dropDay = (i: number) => day(times[i + 1]);

  let maxStep = { bps: 0, asset: "", date: "" };
  drops.forEach((d, i) => d.forEach((v, k) => {
    if (v > maxStep.bps) maxStep = { bps: v, asset: NAMES[k], date: dropDay(i) };
  }));

  type Win = { start: string; end: string; shocks: number[]; total: [number, number]; joint: number; i: number };
  const wins: Win[] = [];
  for (let i = 0; i + 2 < drops.length; i++) {
    const shocks = [0, 1].flatMap((k) => [drops[i][k], drops[i + 1][k], drops[i + 2][k]]);
    const total: [number, number] = [shocks[0] + shocks[1] + shocks[2], shocks[3] + shocks[4] + shocks[5]];
    wins.push({ start: dropDay(i), end: dropDay(i + 2), shocks, total, joint: total[0] + total[1], i });
  }
  let maxTotal = { bps: 0, asset: "", start: "", end: "" };
  for (const w of wins) w.total.forEach((v, k) => {
    if (v > maxTotal.bps) maxTotal = { bps: v, asset: NAMES[k], start: w.start, end: w.end };
  });
  const byJoint = [...wins].sort((a, b) => b.joint - a.joint);
  const worst: Win[] = [];
  for (const w of byJoint) {
    if (worst.every((x) => Math.abs(x.i - w.i) > 7)) worst.push(w); // distinct episodes
    if (worst.length === 5) break;
  }

  const derived = {
    source: `${API} (interval 1d, close-to-close)`,
    fetchedAt: new Date().toISOString(),
    assets: NAMES,
    symbols: SYMBOLS,
    from: day(times[0]),
    to: day(times[times.length - 1]),
    days: times.length,
    lastClose: px[px.length - 1],
    maxStep,
    maxTotal,
    jointBudget: { bps: byJoint[0].joint, start: byJoint[0].start, end: byJoint[0].end },
    worstWindows: worst.map(({ start, end, shocks, joint }) => ({ start, end, shocks, joint })),
  };
  const root = resolve(__dirname, "..");
  mkdirSync(resolve(root, "data"), { recursive: true });
  writeFileSync(
    resolve(root, "data/history-raw.json"),
    JSON.stringify({ source: derived.source, fetchedAt: derived.fetchedAt, symbols: SYMBOLS, days: times.map(day), close: px }) + "\n",
  );
  writeFileSync(resolve(root, "src/engine/history.json"), JSON.stringify(derived, null, 2) + "\n");
  console.log(JSON.stringify({ ...derived, worstWindows: derived.worstWindows }, null, 1));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
