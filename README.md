# Kanıtlı Risk (Proven Risk)

**A lending market's "how much may be borrowed" setting only goes live after it passes an
on-chain exam, and anyone can overturn it with a counterexample.**

Built at Monad Blitz (2026-12-19) on Monad Testnet.

> **TR:** Kredi platformlarının "bu oran güvenli" iddiasını, herkesin kontrol edip çürütebileceği
> açık bir sınava çeviriyoruz. Kötü günlerin sınırı baştan ilan edilir; önerilen oran zincirde her
> kötü senaryo ve her borçlu için yeniden hesaplanır; geçemeyen oran uygulanmaz. Sınırlar içinde
> oranı batıran bir senaryo bulan, ödülü alır ve oran geri çekilir.

## Live on Monad Testnet

- **Dashboard: https://jasstt.github.io/kanitli-risk/** (connect MetaMask on Monad Testnet)
- Contract: [`0x28bA2A33747732519c3cA793D2CDB86b526dCDed`](https://testnet.monadexplorer.com/address/0x28bA2A33747732519c3cA793D2CDB86b526dCDed)
- Rehearsal, as run from `web/scripts/onchain.ts`:
  1. [propose 52% / 81%](https://testnet.monadexplorer.com/tx/0x74196a25e911e49de0ad12a65193c676a2aa583c5b0ddb5a4d339d1c5989826f): passed the 16-scenario exam; worst bad debt 44,333 against a 50,000 reserve.
  2. [challenge](https://testnet.monadexplorer.com/tx/0xef8c294e0735fa9fef7ef743d2783a6acccba748f8317a2c5fa0607cd219b8dd) with asset B 0 → −15% → −20%: bad debt 71,130, so the setting fell back to 30% / 30% and 0.05 MON was paid.

## The problem

Lending protocols let users borrow against collateral up to a ratio (LTV). If the ratio is too
high and prices fall fast, liquidations sell collateral into thin liquidity, push prices further
down (a cascade), and the shortfall becomes bad debt paid by depositors. Today these ratios come
from off-chain risk reports that nobody outside can re-check.

## How it works

1. **Declared bad-day bounds** (immutable): per asset at most 20% drop per step and 35% over three
   steps; both assets together at most 50%.
2. **Exam**: `propose(theta)` draws 16 scenarios from the previous block hash (the proposer cannot
   pick them; two of them are fixed worst-case corner shapes) and replays every scenario against
   all 80 borrowers *in one transaction*, including the liquidation cascade through constant-product
   pools. The setting goes live only if bad debt stays within the reserve in every scenario.
3. **Challenge**: `challenge(shocks)` takes any in-bounds scenario. If it pushes bad debt above the
   reserve, the live setting falls back (then to zero) and the challenger is paid a bounty.
4. **Off-chain engine** (`web/src/engine`): a bit-exact TypeScript mirror of the contract plus
   - an **optimizer** that finds the highest-capacity setting surviving every known scenario, and
   - an **adversary** (structured shapes + random restarts + local search) that hunts for an
     in-bounds scenario breaking it. Found scenarios are added and the loop repeats
     (robust optimization by scenario generation).

Why an adversary at all? With a simple box of bounds and no feedback, the worst case is a corner
and a contract could just check it. The cascade makes the loss surface non-monotone in the path:
in the demo, a setting that passes the exam (including the front-loaded corners) is broken by the
same total drop applied in a different order (asset B: 0 → −15% → −20%).

## Why Monad

The exam is roughly 11.9M gas (80 borrowers × 16 scenarios with cascades) and a challenge is about
0.47M (`forge test`, Monad gas rules via `network = "monad"`). Monad's 30M per-transaction gas
limit and cheap gas make a full re-computation per proposal practical. Monad charges the gas
*limit*, so the web app sets the limit from `estimateGas` with a small margin.

## Verification

- `contracts/test/Fixtures.t.sol` is **generated from the TypeScript engine**
  (`web/scripts/gen-fixtures.ts`): 42 random and demo cases, exam scenario draws, borrower
  positions, capacity, exam outcomes and the full demo story. The contract must match the engine
  to the last wei.
- `contracts/test/ProvenRisk.t.sol`: property tests (bounds, fuzzed exam draws stay in bounds,
  failed proposals keep the old setting, fallback → zero, bounty payment, unfunded pool).

```sh
cd contracts && forge test          # 23 tests
cd web && npx tsx scripts/engine-smoke.ts
```

## Layout

- `contracts/src/ProvenRisk.sol` - exam, challenge, simulation
- `contracts/script/DemoConfig.sol` - generated from `web/src/engine/config.ts`
- `contracts/script/DeployProvenRisk.s.sol` - deploy and fund the bounty pool
- `web/src/engine/` - exact model, fast model, optimizer and adversary
- `web/src/app/page.tsx` - dashboard (works offline without a contract address)

## Run

```sh
cd contracts
forge test
forge script script/DeployProvenRisk.s.sol --rpc-url monad_testnet --broadcast --private-key $PRIVATE_KEY
```

```sh
cd web
echo NEXT_PUBLIC_PROVENRISK_ADDRESS=0x... > .env.local
npm run dev
```

After changing `web/src/engine/config.ts`, run `npx tsx scripts/gen-fixtures.ts` in `web/` to
regenerate `DemoConfig.sol` and the fixtures.

## Honest limits

- Borrowers are generated from a seed, not taken from a live market; collateral pools are
  modeled, not real DEX pools. All funds are testnet MON.
- Guarantees hold only inside the declared bounds; choosing the bounds is a separate job.
- The exam's randomness is a block hash: fine for a demo, not for production.
- The adversary is a numeric search agent, not a language model.

## Monad Testnet

| Item | Value |
|---|---|
| RPC | https://testnet-rpc.monad.xyz |
| Chain ID | 10143 (0x279F) |
| Faucet | https://testnet.monad.xyz |
| Explorer | https://testnet.monadexplorer.com |
