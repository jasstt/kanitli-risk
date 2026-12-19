import { isAddress, type Address } from "viem";

export { provenRiskAbi } from "./provenRiskAbi";

// Monad Testnet deployment (tx 0x1093cee58ea10196f728982098704aedde85fcf5c13c7c2b12d79e73069a0cc4).
// NEXT_PUBLIC_PROVENRISK_ADDRESS in web/.env.local overrides it; set it to "offline" to run
// without a contract.
export const DEPLOYED = "0xa7753AECAa280F5db661cf5c4005734272429bE7";
const raw = process.env.NEXT_PUBLIC_PROVENRISK_ADDRESS ?? DEPLOYED;
export const provenRiskAddress: Address | undefined = raw && isAddress(raw) ? (raw as Address) : undefined;

export const explorer = "https://testnet.monadexplorer.com";
