import { createConfig, http } from "wagmi";
import { injected } from "wagmi/connectors";
import { monadTestnet } from "viem/chains";

// Monad Testnet: chain id 10143, RPC https://testnet-rpc.monad.xyz (viem/chains).
// NEXT_PUBLIC_MONAD_RPC_URL lets us swap to another RPC if the public one rate-limits.
const rpcUrl = process.env.NEXT_PUBLIC_MONAD_RPC_URL || monadTestnet.rpcUrls.default.http[0];

export const config = createConfig({
  chains: [monadTestnet],
  connectors: [injected()],
  transports: {
    // the public RPC rate-limits bursts (HTTP 429): retry with a pause
    [monadTestnet.id]: http(rpcUrl, { retryCount: 4, retryDelay: 1_500 }),
  },
  // viem polls at half the chain's block time (~150 ms on Monad); every open tab would hit the
  // public RPC several times a second, so poll every 2 s instead
  pollingInterval: 2_000,
  ssr: true,
});

declare module "wagmi" {
  interface Register {
    config: typeof config;
  }
}
