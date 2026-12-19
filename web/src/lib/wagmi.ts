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
    [monadTestnet.id]: http(rpcUrl),
  },
  ssr: true,
});

declare module "wagmi" {
  interface Register {
    config: typeof config;
  }
}
