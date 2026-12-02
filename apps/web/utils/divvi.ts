import { getDataSuffix } from "@divvi/referral-sdk";
import { Address, Hex } from "viem";
import { celo } from "viem/chains";

const DIVVI_CONSUMER =
  process.env.NEXT_PUBLIC_DIVVI_CONSUMER ??
  "0x3c4d7f1a2b5e8c6f9e4b5a2c3d4e5f6a7b8c9d0e";
const DIVVI_PROVIDERS = process.env.NEXT_PUBLIC_DIVVI_PROVIDERS?.split(",") ?? [
  "0x0423189886d7966f0dd7e7d256898daeee625dca",
  "0x5f0a55fad9424ac99429f635dfb9bf20c3360ab8",
];

export const shouldTrackDivvi = (chainId: number | undefined) =>
  chainId === celo.id &&
  process.env.NEXT_PUBLIC_E2E !== "true" &&
  process.env.E2E !== "true";

export function divviDataSuffix(chainId: number | undefined): Hex | undefined {
  if (!shouldTrackDivvi(chainId)) return undefined;
  const suffix = getDataSuffix({
    consumer: DIVVI_CONSUMER as Address,
    providers: DIVVI_PROVIDERS as Address[],
  });
  return (suffix.startsWith("0x") ? suffix : `0x${suffix}`) as Hex;
}
