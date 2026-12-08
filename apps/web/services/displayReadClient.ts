import { createPublicClient, fallback, http, type PublicClient } from "viem";
import { getRpcUrlForChain, resolveClientChain } from "@/utils/publicClient";

// Used only by cached, server-side public display endpoints.
export function getDisplayReadClient(chainId: number) {
  const chain = resolveClientChain(chainId);
  const primary = getRpcUrlForChain(chainId);
  const defaultRpc = chain.rpcUrls.default.http[0];
  const transport =
    primary === defaultRpc ?
      http(primary, { timeout: 4000, retryCount: 0 })
    : fallback(
        [
          http(primary, { timeout: 4000, retryCount: 0 }),
          http(defaultRpc, { timeout: 4000, retryCount: 0 }),
        ],
        { retryCount: 0 },
      );
  return createPublicClient({ chain, transport }) as PublicClient;
}
