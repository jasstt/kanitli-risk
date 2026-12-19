import { isAddress, type Address } from "viem";

export { provenRiskAbi } from "./provenRiskAbi";

// Monad Testnet deployment (tx 0xbf82b2dce5c3e8ffa18c4ca41ddd9d8e9609584fac1a3b394b32f959005021d0).
// NEXT_PUBLIC_PROVENRISK_ADDRESS in web/.env.local overrides it; set it to "offline" to run
// without a contract.
export const DEPLOYED = "0x28bA2A33747732519c3cA793D2CDB86b526dCDed";
const raw = process.env.NEXT_PUBLIC_PROVENRISK_ADDRESS ?? DEPLOYED;
export const provenRiskAddress: Address | undefined = raw && isAddress(raw) ? (raw as Address) : undefined;

export const explorer = "https://testnet.monadexplorer.com";
