// Command-line agent for the deployed contract, signing with PRIVATE_KEY from the repo's .env.
//   npx tsx scripts/onchain.ts status
//   npx tsx scripts/onchain.ts propose 5200 8100
//   npx tsx scripts/onchain.ts attack          # find a breaking scenario; challenge if one exists
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createPublicClient, createWalletClient, decodeEventLog, formatEther, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { monadTestnet } from "viem/chains";
import { CONFIG, HISTORICAL_SCENARIOS } from "../src/engine/config";
import { fastBook, makeBook, simulate, type Theta } from "../src/engine/model";
import { attack } from "../src/engine/optimize";
import { DEPLOYED } from "../src/lib/contract";
import { provenRiskAbi } from "../src/lib/provenRiskAbi";

function envKey(): Hex {
  const line = readFileSync(resolve(__dirname, "../../.env"), "utf8")
    .split(/\r?\n/)
    .find((l) => l.startsWith("PRIVATE_KEY="));
  const key = line?.slice("PRIVATE_KEY=".length).trim();
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("PRIVATE_KEY missing in .env");
  return key as Hex;
}

const address = (process.env.PROVENRISK_ADDRESS ?? DEPLOYED) as Hex;
// the public RPC rate-limits bursts (HTTP 429): retry with a pause and poll every 2 s
const transport = http("https://testnet-rpc.monad.xyz", { retryCount: 6, retryDelay: 2_000 });
const pub = createPublicClient({ chain: monadTestnet, transport, pollingInterval: 2_000 });
const account = privateKeyToAccount(envKey());
const wallet = createWalletClient({ chain: monadTestnet, transport, account });
const fmt = (w: bigint) => Math.round(Number(w) / 1e18).toLocaleString("en-US");

async function activeTheta(): Promise<Theta> {
  const t = await pub.readContract({ address, abi: provenRiskAbi, functionName: "getActiveTheta" });
  return [Number(t[0]), Number(t[1])];
}

async function send(functionName: "propose" | "challenge", args: readonly unknown[], margin: number) {
  const est = await pub.estimateContractGas({
    address,
    abi: provenRiskAbi,
    functionName,
    args: args as never,
    account,
  });
  const gas = BigInt(Math.ceil(Number(est) * margin)); // Monad charges the gas limit
  const hash = await wallet.writeContract({ address, abi: provenRiskAbi, functionName, args: args as never, gas });
  console.log(`${functionName} tx ${hash} (estimate ${est}, limit ${gas})`);
  const rc = await pub.waitForTransactionReceipt({ hash });
  console.log(`status ${rc.status}, gas used ${rc.gasUsed}, block ${rc.blockNumber}`);
  for (const log of rc.logs) {
    try {
      const ev = decodeEventLog({ abi: provenRiskAbi, data: log.data, topics: log.topics });
      console.log(ev.eventName, ev.args);
    } catch {}
  }
}

async function main() {
  const [cmd, a, b] = process.argv.slice(2);
  console.log(`contract ${address}, agent ${account.address}`);
  if (cmd === "status") {
    console.log("active theta", await activeTheta());
    console.log("bounty pool", formatEther(await pub.getBalance({ address })), "MON");
    console.log("agent balance", formatEther(await pub.getBalance({ address: account.address })), "MON");
  } else if (cmd === "propose") {
    // the worst historical windows join the exam as extra questions, as in the dashboard
    const extra = process.argv.includes("--no-history") ? [] : HISTORICAL_SCENARIOS.map((h) => h.shocks);
    await send("propose", [[Number(a), Number(b)], extra], 1.3);
  } else if (cmd === "attack") {
    const book = makeBook(CONFIG);
    const theta = await activeTheta();
    const res = attack(CONFIG, fastBook(CONFIG, book), theta, Date.now() % 100_000);
    const exact = simulate(CONFIG, book, theta, res.shocks).bad;
    console.log(`live theta ${theta.join("/")}: worst found [${res.shocks.join(",")}] bad ${fmt(exact)} (reserve ${fmt(CONFIG.reserve)})`);
    if (exact > CONFIG.reserve) await send("challenge", [res.shocks], 1.15);
    else console.log("no breaking scenario found; not challenging");
  } else {
    console.log("usage: status | propose <thetaA> <thetaB> | attack");
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message.split("\n").slice(0, 3).join("\n") : e);
  process.exit(1);
});
