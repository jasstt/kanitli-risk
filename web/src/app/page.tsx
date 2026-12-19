"use client";

import { useMemo, useState } from "react";
import {
  useBalance,
  useBlockNumber,
  useConnect,
  useConnection,
  useConnectors,
  useDisconnect,
  usePublicClient,
  useReadContract,
  useSwitchChain,
  useWriteContract,
} from "wagmi";
import { decodeEventLog, formatEther, type Hex } from "viem";
import { monadTestnet } from "viem/chains";
import { explorer, provenRiskAbi, provenRiskAddress } from "@/lib/contract";
import { ASSETS, CONFIG, HISTORICAL_SCENARIOS, HISTORY } from "@/engine/config";
import { capacity, fastBook, makeBook, simulate, type Shocks, type Theta, type TraceStep } from "@/engine/model";
import { attack, bestTheta, robustOptimize, type OptimizeResult } from "@/engine/optimize";
import { PricePath, tracePoints } from "@/components/PricePath";

const money = (w: bigint) => Math.round(Number(w) / 1e18).toLocaleString("tr-TR");
const pct = (bps: number) => `%${(bps / 100).toLocaleString("tr-TR")}`;
const startPrice: [bigint, bigint] = [
  (CONFIG.poolY[0] * 10n ** 18n) / CONFIG.poolX[0],
  (CONFIG.poolY[1] * 10n ** 18n) / CONFIG.poolX[1],
];
// Monad charges the gas limit, not gas used (docs.monad.xyz): keep the limit close to the estimate.
// The exam draws its scenarios at execution time, so leave room for a different draw.
const GAS_MARGIN = { propose: 1.3, challenge: 1.15 };

type TxState =
  | { kind: "idle" }
  | { kind: "busy"; text: string }
  | { kind: "error"; text: string }
  | { kind: "done"; hash: Hex; lines: string[]; ok: boolean };

function shockText(s: Shocks) {
  const part = (k: number) =>
    [0, 1, 2].map((t) => (s[k * 3 + t] ? `-${pct(s[k * 3 + t])}` : "0")).join(" → ");
  return `${ASSETS[0]}: ${part(0)} · ${ASSETS[1]}: ${part(1)}`;
}

const HIST_SHOCKS = HISTORICAL_SCENARIOS.map((h) => h.shocks);
// Well-documented episodes only; other windows are shown by date.
const EPISODE: Record<string, string> = { "2020-03-12": "COVID çöküşü", "2022-11-07": "FTX iflası" };
const trDate = (iso: string) =>
  new Date(iso + "T00:00:00Z").toLocaleDateString("tr-TR", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

function Card({ title, step, children }: { title: string; step?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-surface p-5">
      <h2 className="mb-3 flex items-baseline gap-2 text-base font-semibold">
        {step && <span className="font-mono text-sm text-accent">{step}</span>}
        {title}
      </h2>
      {children}
    </section>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div>
      <div className="text-xs text-muted">{label}</div>
      <div className="text-lg font-semibold tabular-nums">{value}</div>
      {sub && <div className="text-xs text-muted">{sub}</div>}
    </div>
  );
}

function Verdict({ ok, text }: { ok: boolean; text: string }) {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium text-white"
      style={{ background: ok ? "var(--good)" : "var(--critical)" }}
    >
      {ok ? "✓" : "✕"} {text}
    </span>
  );
}

function LossMeter({ bad, reserve }: { bad: bigint; reserve: bigint }) {
  const ratio = Number(bad) / Number(reserve);
  const width = Math.min(100, (ratio / 2) * 100); // scale: 0 .. 2x reserve
  const over = bad > reserve;
  return (
    <div className="mt-2">
      <div className="relative h-3 rounded-full" style={{ background: "var(--grid)" }}>
        <div
          className="h-3 rounded-full"
          style={{ width: `${width}%`, background: over ? "var(--critical)" : "var(--good)" }}
        />
        <div className="absolute top-[-4px] h-5 w-0.5" style={{ left: "50%", background: "var(--text-primary)" }} />
      </div>
      <div className="mt-1 flex justify-between text-xs text-muted">
        <span>
          Zarar: <b className="text-foreground">{money(bad)}</b>
        </span>
        <span>Rezerv çizgisi: {money(reserve)}</span>
      </div>
    </div>
  );
}

export default function Home() {
  const { address, chainId, isConnected } = useConnection();
  const connectors = useConnectors();
  const connect = useConnect();
  const disconnect = useDisconnect();
  const switchChain = useSwitchChain();
  const publicClient = usePublicClient({ chainId: monadTestnet.id });
  const { data: blockNumber } = useBlockNumber({ watch: true });
  const { data: balance } = useBalance({ address, query: { enabled: !!address } });
  const write = useWriteContract();

  const book = useMemo(() => makeBook(CONFIG), []);
  const fb = useMemo(() => fastBook(CONFIG, book), [book]);

  const onChain = !!provenRiskAddress;
  const active = useReadContract({
    address: provenRiskAddress,
    abi: provenRiskAbi,
    functionName: "getActiveTheta",
    query: { enabled: onChain, refetchInterval: 4_000 },
  });
  const pool = useBalance({ address: provenRiskAddress, query: { enabled: onChain, refetchInterval: 8_000 } });
  const counts = useReadContract({
    address: provenRiskAddress,
    abi: provenRiskAbi,
    functionName: "proposalCount",
    query: { enabled: onChain, refetchInterval: 8_000 },
  });

  // Without a deployed contract the page runs the same engine locally ("offline").
  const [localTheta, setLocalTheta] = useState<Theta>(CONFIG.fallbackTheta);
  const activeTheta: Theta = active.data ? [Number(active.data[0]), Number(active.data[1])] : localTheta;

  const [opt, setOpt] = useState<OptimizeResult | null>(null);
  const [histOnly, setHistOnly] = useState<{ theta: Theta; capacity: bigint; attackBad: bigint } | null>(null);
  const [withHistory, setWithHistory] = useState(true);
  const [proposeTx, setProposeTx] = useState<TxState>({ kind: "idle" });
  const [atk, setAtk] = useState<{ theta: Theta; shocks: Shocks; bad: bigint; trace: TraceStep[]; ms: number } | null>(
    null,
  );
  const [challengeTx, setChallengeTx] = useState<TxState>({ kind: "idle" });

  const wrongChain = isConnected && chainId !== monadTestnet.id;
  const canSend = onChain && isConnected && !wrongChain && !!publicClient && !!address;

  function runOptimize() {
    // a risk team that only back-tests: highest setting surviving the worst historical windows
    const th = bestTheta(CONFIG, fb, HIST_SHOCKS, (Number(CONFIG.reserve) / 1e18) * 0.95);
    const a = attack(CONFIG, fb, th, 3);
    setHistOnly({ theta: th, capacity: capacity(book, th), attackBad: simulate(CONFIG, book, th, a.shocks).bad });
    setOpt(robustOptimize(CONFIG, book, { known: HIST_SHOCKS }));
  }

  function runAttack() {
    const t0 = performance.now();
    const res = attack(CONFIG, fb, activeTheta, Date.now() % 100_000);
    const trace: TraceStep[] = [];
    const exact = simulate(CONFIG, book, activeTheta, res.shocks, trace);
    setAtk({ theta: activeTheta, shocks: res.shocks, bad: exact.bad, trace, ms: performance.now() - t0 });
    setChallengeTx({ kind: "idle" });
  }

  async function propose(theta: Theta) {
    if (!onChain) {
      // offline: run the exam locally on scenarios drawn from a random seed
      const seed = ("0x" + crypto.getRandomValues(new Uint8Array(32)).reduce((s, b) => s + b.toString(16).padStart(2, "0"), "")) as Hex;
      const { examScenario } = await import("@/engine/model");
      const qs = [
        ...Array.from({ length: CONFIG.examSize }, (_, j) => examScenario(CONFIG, seed, j)),
        ...(withHistory ? HIST_SHOCKS : []),
      ];
      let worst = 0n;
      for (const s of qs) {
        const b = simulate(CONFIG, book, theta, s).bad;
        if (b > worst) worst = b;
      }
      const ok = worst <= CONFIG.reserve;
      if (ok) setLocalTheta(theta);
      setProposeTx({
        kind: "done",
        hash: "0x",
        ok,
        lines: [`Çevrimdışı sınav: ${qs.length} senaryo`, `En kötü zarar ${money(worst)} / rezerv ${money(CONFIG.reserve)}`],
      });
      return;
    }
    if (!canSend || !provenRiskAddress || !publicClient || !address) return;
    try {
      setProposeTx({ kind: "busy", text: "Gas tahmin ediliyor…" });
      const extra = (withHistory ? HIST_SHOCKS : []) as unknown as readonly (readonly [
        number,
        number,
        number,
        number,
        number,
        number,
      ])[];
      const args = [theta, extra] as const;
      const est = await publicClient.estimateContractGas({
        address: provenRiskAddress,
        abi: provenRiskAbi,
        functionName: "propose",
        args,
        account: address,
      });
      setProposeTx({ kind: "busy", text: "Cüzdanda onay bekleniyor…" });
      const hash = await write.mutateAsync({
        address: provenRiskAddress,
        abi: provenRiskAbi,
        functionName: "propose",
        args,
        gas: BigInt(Math.ceil(Number(est) * GAS_MARGIN.propose)),
      });
      setProposeTx({ kind: "busy", text: "Zincir sınavı çalıştırıyor…" });
      const rc = await publicClient.waitForTransactionReceipt({ hash });
      for (const log of rc.logs) {
        try {
          const ev = decodeEventLog({ abi: provenRiskAbi, data: log.data, topics: log.topics });
          if (ev.eventName === "Proposed") {
            const a = ev.args;
            setProposeTx({
              kind: "done",
              hash,
              ok: a.passed,
              lines: [
                `${a.scenariosChecked} senaryo × ${CONFIG.nPositions} borçlu zincirde yeniden hesaplandı`,
                `En kötü zarar ${money(a.worstBadDebt)} / rezerv ${money(CONFIG.reserve)} (${
                  Number(a.worstIndex) < CONFIG.examSize
                    ? `rastgele soru #${a.worstIndex}`
                    : `tarihten: ${HISTORICAL_SCENARIOS[Number(a.worstIndex) - CONFIG.examSize].label}`
                })`,
                `Gas: ${rc.gasUsed.toLocaleString("tr-TR")}`,
              ],
            });
            void active.refetch();
            void counts.refetch();
            return;
          }
        } catch {}
      }
      setProposeTx({ kind: "error", text: `İşlem ${rc.status}, olay bulunamadı` });
    } catch (e) {
      setProposeTx({ kind: "error", text: (e as Error).message.split("\n")[0] });
    }
  }

  async function challenge(shocks: Shocks) {
    if (!onChain) {
      const bad = simulate(CONFIG, book, activeTheta, shocks).bad;
      const ok = bad > CONFIG.reserve;
      if (ok) setLocalTheta(CONFIG.fallbackTheta);
      setChallengeTx({ kind: "done", hash: "0x", ok, lines: [`Çevrimdışı itiraz: zarar ${money(bad)}`] });
      return;
    }
    if (!canSend || !provenRiskAddress || !publicClient || !address) return;
    try {
      setChallengeTx({ kind: "busy", text: "Gas tahmin ediliyor…" });
      const args = [shocks.map(Number) as unknown as readonly [number, number, number, number, number, number]] as const;
      const est = await publicClient.estimateContractGas({
        address: provenRiskAddress,
        abi: provenRiskAbi,
        functionName: "challenge",
        args,
        account: address,
      });
      setChallengeTx({ kind: "busy", text: "Cüzdanda onay bekleniyor…" });
      const hash = await write.mutateAsync({
        address: provenRiskAddress,
        abi: provenRiskAbi,
        functionName: "challenge",
        args,
        gas: BigInt(Math.ceil(Number(est) * GAS_MARGIN.challenge)),
      });
      setChallengeTx({ kind: "busy", text: "Zincir senaryoyu yeniden hesaplıyor…" });
      const rc = await publicClient.waitForTransactionReceipt({ hash });
      for (const log of rc.logs) {
        try {
          const ev = decodeEventLog({ abi: provenRiskAbi, data: log.data, topics: log.topics });
          if (ev.eventName === "Challenged") {
            const a = ev.args;
            setChallengeTx({
              kind: "done",
              hash,
              ok: a.success,
              lines: a.success
                ? [
                    `Zarar ${money(a.badDebt)} > rezerv: oran geri çekildi`,
                    `${pct(a.thetaBefore[0])}/${pct(a.thetaBefore[1])} → ${pct(a.thetaAfter[0])}/${pct(a.thetaAfter[1])}`,
                    `Ödül: ${formatEther(a.paid)} MON`,
                  ]
                : [`Zarar ${money(a.badDebt)} ≤ rezerv: oran dayandı`],
            });
            void active.refetch();
            void pool.refetch();
            return;
          }
        } catch {}
      }
      setChallengeTx({ kind: "error", text: `İşlem ${rc.status}, olay bulunamadı` });
    } catch (e) {
      setChallengeTx({ kind: "error", text: (e as Error).message.split("\n")[0] });
    }
  }

  const busy = proposeTx.kind === "busy" || challengeTx.kind === "busy";

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-5 p-6 font-sans">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Kanıtlı Risk</h1>
          <p className="max-w-xl text-sm text-muted">
            Bir kredi piyasasının &quot;en fazla ne kadar borç verilir&quot; ayarı, zincirdeki bir sınavdan geçmeden
            yürürlüğe girmez. Herkes ilan edilmiş sınırlar içinde onu çürütmeye çalışabilir; çürüten ödülü alır.
          </p>
        </div>
        <div className="flex flex-col items-end gap-1 text-xs">
          {isConnected ? (
            <>
              <span className="font-mono">
                {address?.slice(0, 6)}…{address?.slice(-4)} · {balance ? `${Number(formatEther(balance.value)).toFixed(2)} MON` : "…"}
              </span>
              {wrongChain ? (
                <button
                  className="rounded-md bg-accent px-3 py-1.5 text-white"
                  onClick={() => switchChain.mutate({ chainId: monadTestnet.id })}
                >
                  Monad Testnet&apos;e geç
                </button>
              ) : (
                <button className="text-muted underline" onClick={() => disconnect.mutate()}>
                  Bağlantıyı kes
                </button>
              )}
            </>
          ) : (
            connectors.slice(0, 1).map((c) => (
              <button
                key={c.uid}
                className="rounded-md bg-accent px-3 py-1.5 text-white"
                onClick={() => connect.mutate({ connector: c, chainId: monadTestnet.id })}
              >
                Cüzdan bağla
              </button>
            ))
          )}
          <span className="text-muted">
            {onChain ? (
              <a className="underline" href={`${explorer}/address/${provenRiskAddress}`} target="_blank" rel="noreferrer">
                Kontrat
              </a>
            ) : (
              "Çevrimdışı mod (kontrat adresi yok)"
            )}{" "}
            · blok {blockNumber?.toString() ?? "…"}
          </span>
        </div>
      </header>

      <Card title="Piyasa">
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Stat
            label={`Yürürlükteki oran (${ASSETS[0]} / ${ASSETS[1]})`}
            value={`${pct(activeTheta[0])} / ${pct(activeTheta[1])}`}
            sub={onChain ? "zincirden" : "yerel"}
          />
          <Stat label="Verilebilen toplam borç" value={money(capacity(book, activeTheta))} sub={`${CONFIG.nPositions} borçlu`} />
          <Stat label="Zarar rezervi" value={money(CONFIG.reserve)} sub="bunu aşan ayar geçemez" />
          <Stat
            label="Ödül havuzu"
            value={onChain && pool.data ? `${Number(formatEther(pool.data.value)).toFixed(2)} MON` : "—"}
            sub={`itiraz başı ${formatEther(CONFIG.bounty)} MON${counts.data !== undefined ? ` · ${counts.data} öneri` : ""}`}
          />
        </div>
        <div className="mt-4 rounded-lg border border-line p-3 text-xs">
          <div className="mb-2 font-semibold text-foreground">
            Kötü gün sınırları tarihten geliyor (kontratta sabit, 1 adım = 1 gün)
          </div>
          <table className="w-full tabular-nums">
            <tbody className="text-muted">
              <tr>
                <td className="py-0.5">Tek günde en büyük düşüş</td>
                <td className="text-foreground">{pct(CONFIG.maxStepBps)}</td>
                <td>
                  {HISTORY.maxStep.asset}, {trDate(HISTORY.maxStep.date)}
                </td>
              </tr>
              <tr>
                <td className="py-0.5">Bir varlığın 3 gündeki düşüşleri toplamı</td>
                <td className="text-foreground">{pct(CONFIG.maxTotalBps)}</td>
                <td>
                  {HISTORY.maxTotal.asset}, {trDate(HISTORY.maxTotal.start)} – {trDate(HISTORY.maxTotal.end)}
                </td>
              </tr>
              <tr>
                <td className="py-0.5">İki varlık birlikte, 3 gün</td>
                <td className="text-foreground">{pct(CONFIG.jointBudgetBps)}</td>
                <td>
                  {ASSETS.join(" + ")}, {trDate(HISTORY.jointBudget.start)} – {trDate(HISTORY.jointBudget.end)}
                </td>
              </tr>
            </tbody>
          </table>
          <p className="mt-2 text-muted">
            Kaynak: Binance günlük kapanışları, {ASSETS.join(" ve ")}, {trDate(HISTORY.from)} – {trDate(HISTORY.to)} (
            {HISTORY.days.toLocaleString("tr-TR")} gün). Başlangıç fiyatları son kapanış. Tasfiye edilen rehin bir havuza
            satılır ve fiyatı daha da düşürür: domino etkisi.
          </p>
        </div>
      </Card>

      <Card step="1" title="Optimizasyon ve saldırgan ajan">
        <p className="mb-3 text-sm text-muted">
          Optimizasyon, bildiği kötü senaryoların hepsinde rezervi aşmayan en yüksek oranı bulur. Saldırgan ajan bu oranı
          kıracak yeni bir senaryo arar; bulursa senaryo listeye eklenir ve tur tekrarlanır.
        </p>
        <button className="rounded-md bg-accent px-4 py-2 text-sm text-white" onClick={runOptimize}>
          Hesapla
        </button>
        {histOnly && (
          <div className="mt-4 rounded-lg border border-line p-3 text-sm">
            <div className="font-medium">Sadece geçmişe bakan risk ekibi</div>
            <p className="mt-1 text-muted">
              Tarihin en kötü {HISTORICAL_SCENARIOS.length} krizinin hepsine dayanan en yüksek oran:{" "}
              <b className="text-foreground">
                {ASSETS[0]} {pct(histOnly.theta[0])} / {ASSETS[1]} {pct(histOnly.theta[1])}
              </b>{" "}
              (toplam borç {money(histOnly.capacity)}). Saldırgan ajan aynı sınırlar içinde{" "}
              <b className="text-foreground">{money(histOnly.attackBad)}</b> zarar bulur (rezerv {money(CONFIG.reserve)}).
            </p>
            <button
              className="mt-2 rounded-md border border-line px-2 py-1 text-xs disabled:opacity-40"
              disabled={busy || (onChain && !canSend)}
              onClick={() => propose(histOnly.theta)}
            >
              Bunu sınava gönder
            </button>
          </div>
        )}
        {opt && (
          <div className="mt-4 overflow-x-auto">
            <div className="mb-1 text-sm font-medium">Optimizasyon + saldırgan ajan</div>
            <table className="w-full text-sm tabular-nums">
              <thead className="text-left text-xs text-muted">
                <tr>
                  <th className="py-1">Tur</th>
                  <th>
                    Oran {ASSETS[0]} / {ASSETS[1]}
                  </th>
                  <th>Toplam borç</th>
                  <th>Ajanın bulduğu en kötü zarar</th>
                  <th>Sonuç</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {opt.rounds.map((r) => (
                  <tr key={r.round} className="border-t border-line">
                    <td className="py-2">{r.round}</td>
                    <td>
                      {pct(r.theta[0])} / {pct(r.theta[1])}
                    </td>
                    <td>{Math.round(r.capacity).toLocaleString("tr-TR")}</td>
                    <td>{Math.round(r.attackBad).toLocaleString("tr-TR")}</td>
                    <td>
                      <Verdict ok={!r.broken} text={r.broken ? "kırıldı" : "dayandı"} />
                    </td>
                    <td className="text-right">
                      <button
                        className="rounded-md border border-line px-2 py-1 text-xs disabled:opacity-40"
                        disabled={busy || (onChain && !canSend)}
                        onClick={() => propose(r.theta)}
                      >
                        Sınava gönder
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-xs text-muted">
              {opt.rounds.length} tur, {opt.pool.length} senaryo, {opt.millis} ms. Son oranın bu senaryolardaki kesin en
              kötü zararı: {money(opt.worstExactBad)}.
            </p>
          </div>
        )}
      </Card>

      <Card step="2" title="Zincirde sınav">
        <p className="text-sm text-muted">
          Kontrat, bir önceki bloğun özetinden {CONFIG.examSize} kötü senaryo çeker (öneren seçemez) ve her birini{" "}
          {CONFIG.nPositions} borçlunun hepsi için tek işlemde yeniden hesaplar. Bir senaryoda bile zarar rezervi aşarsa
          ayar reddedilir.
        </p>
        <label className="mt-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={withHistory} onChange={(e) => setWithHistory(e.target.checked)} />
          Tarihten {HISTORICAL_SCENARIOS.length} soru ekle (gerçek 3 günlük krizler)
        </label>
        {withHistory && (
          <ul className="mt-2 space-y-0.5 text-xs text-muted">
            {HISTORICAL_SCENARIOS.map((h) => (
              <li key={h.label} className="font-mono">
                {trDate(h.label.slice(0, 10))}
                {EPISODE[h.label.slice(0, 10)] ? ` (${EPISODE[h.label.slice(0, 10)]})` : ""}: {shockText(h.shocks)}
              </li>
            ))}
          </ul>
        )}
        <TxView tx={proposeTx} okText="geçti, yürürlükte" failText="kaldı, eski ayar sürüyor" />
      </Card>

      <Card step="3" title="İtiraz">
        <p className="mb-3 text-sm text-muted">
          Ajan, yürürlükteki oranı ({pct(activeTheta[0])} / {pct(activeTheta[1])}) ilan edilmiş sınırlar içinde batırmaya
          çalışır. Bulduğu senaryo rezervi aşıyorsa herkes onunla itiraz edebilir.
        </p>
        <button className="rounded-md bg-accent px-4 py-2 text-sm text-white" onClick={runAttack}>
          Ajanı saldırt
        </button>
        {atk && (
          <div className="mt-4 flex flex-col gap-3">
            <div className="text-sm">
              <span className="text-muted">
                Hedef {pct(atk.theta[0])} / {pct(atk.theta[1])} · bulunan senaryo ({atk.ms.toFixed(0)} ms):{" "}
              </span>
              <span className="font-mono">{shockText(atk.shocks)}</span>
            </div>
            <PricePath points={tracePoints(atk.trace, startPrice)} />
            <LossMeter bad={atk.bad} reserve={CONFIG.reserve} />
            <div className="flex items-center gap-3">
              <button
                className="rounded-md px-4 py-2 text-sm text-white disabled:opacity-40"
                style={{ background: "var(--critical)" }}
                disabled={
                  busy ||
                  (onChain && !canSend) ||
                  atk.bad <= CONFIG.reserve ||
                  atk.theta[0] !== activeTheta[0] ||
                  atk.theta[1] !== activeTheta[1]
                }
                onClick={() => challenge(atk.shocks)}
              >
                Bu senaryoyla itiraz et
              </button>
              {atk.bad <= CONFIG.reserve && <span className="text-xs text-muted">Ajan rezervi aşan senaryo bulamadı.</span>}
              {(atk.theta[0] !== activeTheta[0] || atk.theta[1] !== activeTheta[1]) && (
                <span className="text-xs text-muted">Yürürlükteki oran değişti; ajanı yeniden saldırt.</span>
              )}
            </div>
            <TxView tx={challengeTx} okText="itiraz haklı" failText="itiraz reddedildi" />
          </div>
        )}
      </Card>

      <footer className="pb-6 text-xs text-muted">
        Test ağı: Monad Testnet ({monadTestnet.id}). Gerçek veri: kötü gün sınırları, tarihten sorular ve başlangıç
        fiyatları (Binance günlük kapanışları). Model: borçlular kontratın tohumundan üretilir; havuz derinliği, tampon ve
        rezerv bizim seçimimiz; tasfiyeler gün sonunda yapılır (gerçek protokoller gün içinde sürekli tasfiye eder).
      </footer>
    </main>
  );
}

function TxView({ tx, okText, failText }: { tx: TxState; okText: string; failText: string }) {
  if (tx.kind === "idle") return null;
  if (tx.kind === "busy") return <p className="mt-3 text-sm text-muted">{tx.text}</p>;
  if (tx.kind === "error")
    return (
      <p className="mt-3 text-sm" style={{ color: "var(--critical)" }}>
        Hata: {tx.text}
      </p>
    );
  return (
    <div className="mt-3 rounded-lg border border-line p-3 text-sm">
      <Verdict ok={tx.ok} text={tx.ok ? okText : failText} />
      <ul className="mt-2 list-disc pl-5 text-muted">
        {tx.lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      {tx.hash !== "0x" && (
        <a className="mt-1 inline-block text-xs underline" href={`${explorer}/tx/${tx.hash}`} target="_blank" rel="noreferrer">
          İşlemi explorer&apos;da gör
        </a>
      )}
    </div>
  );
}
