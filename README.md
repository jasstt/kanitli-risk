# Kanıtlı Risk (Proven Risk)

**A lending market's "how much may be borrowed" setting only goes live after it passes an
on-chain exam built from real market crashes, and anyone can overturn it with a counterexample.**

Built at Monad Blitz Kayseri v2 (2026-12-19) on Monad Testnet.

> **TR:** Kredi platformlarının "bu oran güvenli" iddiasını, herkesin kontrol edip çürütebileceği
> açık bir sınava çeviriyoruz. Kötü günlerin sınırı gerçek BTC/ETH geçmişinden gelir (en kötü gün:
> ETH −%44,6, 12 Mart 2020). Önerilen oran zincirde her senaryo ve her borçlu için yeniden
> hesaplanır; tarihteki en kötü 5 kriz de sınav sorusudur. Sınırlar içinde oranı batıran bir
> senaryo bulan ödülü alır ve oran geri çekilir.

## Live on Monad Testnet

- **Dashboard: https://jasstt.github.io/kanitli-risk/** (connect MetaMask on Monad Testnet)
- Contract: [`0xa7753AECAa280F5db661cf5c4005734272429bE7`](https://testnet.monadexplorer.com/address/0xa7753AECAa280F5db661cf5c4005734272429bE7)
- Rehearsal, as run from `web/scripts/onchain.ts`:
  1. [propose BTC 42% / ETH 46%](https://testnet.monadexplorer.com/tx/0xfd52fcaf86531011caa38d8434590d0101f289fda4f5dab090228018d996d1a9):
     passed 21 questions (16 drawn from the block hash + 5 historical crashes); worst bad debt
     46,850 against a 50,000 reserve.
  2. [challenge](https://testnet.monadexplorer.com/tx/0x4e1b79de87a6fc890800ee2de82fccf364c3169d456827ea1cafab8a274f81b3)
     with a staggered crash (BTC −3.1% → −44.6% → 0, ETH 0 → −7.7% → −44.6%): bad debt 65,864,
     so the setting fell back to 20% / 20% and 0.05 MON was paid.
- An earlier deployment with hand-picked bounds is at `0x28bA2A33747732519c3cA793D2CDB86b526dCDed`.

## The problem

Lending protocols let users borrow against collateral up to a ratio (LTV). If the ratio is too
high and prices fall fast, liquidations sell collateral into limited liquidity, push prices
further down (a cascade), and the shortfall becomes bad debt paid by depositors. Today these
ratios come from off-chain risk reports that nobody outside can re-check.

## Real data

`web/scripts/fetch-history.ts` pulls Binance daily closes for BTC and ETH (2017-08-17 to
2026-12-18, 3,411 days; raw data in `web/data/history-raw.json`). One model step is one day and a
shock is that day's close-to-close drop. The declared bounds are the worst observed history:

| Bound | Value | Observed |
|---|---|---|
| One day, one asset | 44.60% | ETH, 2020-03-12 |
| Sum of one asset's drops over 3 days | 53.20% | ETH, 2020-03-12 to 03-14 |
| Both assets together over 3 days | 100.00% | BTC + ETH, 2020-03-12 to 03-14 |

The five worst distinct 3-day windows (March 2020, May 2021, November 2022 (FTX), February 2018,
September 2017) are inside the bounds by construction and are added to every exam as extra
questions. Start prices are the last daily close.

**The finding:** the highest setting that survives all five historical crashes (BTC 50% /
ETH 44%) fails the on-chain exam: the adversary finds a 104,237 loss inside the same bounds.
Back-testing on history alone is not enough.

## How it works

1. **Exam**: `propose(theta, extra)` draws 16 scenarios from the previous block hash (the proposer
   cannot pick them; two are fixed worst-case corner shapes), adds the extra in-bounds scenarios
   (the historical crashes) and replays all of them against all 80 borrowers *in one
   transaction*, including the liquidation cascade through constant-product pools. The setting
   goes live only if bad debt stays within the reserve in every scenario.
2. **Challenge**: `challenge(shocks)` takes any in-bounds scenario. If it pushes bad debt above the
   reserve, the live setting falls back (then to zero) and the challenger is paid a bounty.
3. **Off-chain engine** (`web/src/engine`): a bit-exact TypeScript mirror of the contract plus
   - an **optimizer** that finds the highest-capacity setting surviving every known scenario
     (starting from the historical crashes), and
   - an **adversary** (structured shapes + random restarts + local search) that hunts for an
     in-bounds scenario breaking it. Found scenarios are added and the loop repeats
     (robust optimization by scenario generation).

Why an adversary? The cascade makes losses depend on the *order* of the drops, not only their
size. The demo's breaking scenario is a crash that history never produced in that order (BTC
first, ETH a day later) but that lies inside the bounds history defines.

## Why Monad

An exam with 21 questions (16 drawn + 5 historical) is about 11M gas; a challenge is about 0.66M
(estimates on testnet). Monad's 30M per-transaction gas limit and cheap gas make a full
re-computation per proposal practical. Monad charges the gas *limit* (on testnet the receipt's
gas used equals the limit), so the app sets the limit from `estimateGas` with a small margin.

## Verification

- `contracts/test/Fixtures.t.sol` is **generated from the TypeScript engine**
  (`web/scripts/gen-fixtures.ts`): 52 simulation cases (random, demo path and every historical
  crash), exam draws, borrower positions, capacity, exam outcomes with and without the historical
  questions, and the full demo story. The contract must match the engine to the last wei.
- `contracts/test/ProvenRisk.t.sol`: property tests (bounds, fuzzed exam draws stay in bounds,
  failed proposals keep the old setting, fallback → zero, bounty payment, unfunded pool).
- The two testnet transactions above were reproduced off-chain with the same block-hash seed.

```sh
cd contracts && forge test          # 24 tests
cd web && npx tsx scripts/engine-smoke.ts
```

## Layout

- `contracts/src/ProvenRisk.sol` - exam, challenge, simulation
- `contracts/script/DemoConfig.sol` - generated from `web/src/engine/config.ts`
- `contracts/script/DeployProvenRisk.s.sol` - deploy and fund the bounty pool
- `web/scripts/fetch-history.ts` - real price data and derived bounds (`web/src/engine/history.json`)
- `web/src/engine/` - exact model, fast model, optimizer and adversary
- `web/src/app/page.tsx` - dashboard (set the address to `offline` to run without a contract)

## Run

```sh
cd contracts
forge test
forge script script/DeployProvenRisk.s.sol --rpc-url monad_testnet --broadcast --private-key $PRIVATE_KEY
```

```sh
cd web
npm run dev
```

After changing `web/src/engine/config.ts` or refreshing the data, run
`npx tsx scripts/gen-fixtures.ts` in `web/` to regenerate `DemoConfig.sol` and the fixtures.

## Honest limits

- Real: bounds, historical questions and start prices. Modelled: the 80 borrowers (generated from
  a seed), pool depth, liquidation buffer and reserve. All funds are testnet MON.
- Liquidations happen at the end of each day; real protocols liquidate continuously during the
  day, so real-world safe ratios can be higher than this model's.
- Guarantees hold only inside the declared bounds; a future crash worse than 2020 is outside them.
- The exam's randomness is a block hash: fine for a demo, not for production.
- The adversary is a numeric search agent, not a language model.

## Monad Testnet

| Item | Value |
|---|---|
| RPC | https://testnet-rpc.monad.xyz |
| Chain ID | 10143 (0x279F) |
| Faucet | https://testnet.monad.xyz |
| Explorer | https://testnet.monadexplorer.com |
