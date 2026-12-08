import { unstable_cache } from "next/cache";
import { isAddress, type Address } from "viem";
import { getConfigByChain } from "@/configs/chains";
import { queryByChain } from "@/providers/queryByChain";
import { getDisplayReadClient } from "@/services/displayReadClient";
import { safeABI } from "@/src/customAbis";
import { registryCommunityAbi } from "@/src/generated";
import type { ChainId } from "@/types";

const readOwners = unstable_cache(
  async (chainId: ChainId, community: Address) => {
    const config = getConfigByChain(chainId);
    if (!config) return null;
    const query =
      "query CouncilOwners($community: ID!) { registryCommunity(id: $community) { councilSafe } }";
    let indexed = await queryByChain<{
      registryCommunity: { councilSafe: string | null } | null;
    }>(config, query, { community });
    if (indexed.error && config.publishedSubgraphUrl) {
      indexed = await queryByChain(
        config,
        query,
        { community },
        undefined,
        true,
      );
    }
    if (indexed.error != null || indexed.data == null)
      throw new Error("Community index unavailable");
    if (!indexed.data.registryCommunity) return null;
    const indexedSafe = indexed.data.registryCommunity.councilSafe;
    const safe =
      indexedSafe != null && isAddress(indexedSafe) ? indexedSafe : null;
    const client = getDisplayReadClient(Number(chainId));
    const [owner, pending, owners] = await Promise.all([
      client
        .readContract({
          address: community,
          abi: registryCommunityAbi,
          functionName: "owner",
        })
        .catch(() => undefined),
      client
        .readContract({
          address: community,
          abi: registryCommunityAbi,
          functionName: "getPendingCommunityParams",
        })
        .catch(() => undefined),
      safe ?
        client
          .readContract({
            address: safe,
            abi: safeABI,
            functionName: "getOwners",
          })
          .catch(() => [])
      : [],
    ]);
    return {
      safe,
      owners,
      owner,
      pending:
        pending == null ? null : (
          {
            fields: Number(pending[0]),
            registerStakeAmount: pending[1].toString(),
            isKickEnabled: pending[2],
            covenantIpfsHash: pending[3],
          }
        ),
    };
  },
  ["indexed-council-owners-v2"],
  { revalidate: 60 },
);

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const chainId = Number(params.get("chain")) as ChainId;
  const community = params.get("community");
  if (!community || !isAddress(community) || !getConfigByChain(chainId))
    return new Response(null, { status: 400 });
  try {
    const data = await readOwners(chainId, community.toLowerCase() as Address);
    if (!data) return new Response(null, { status: 404 });
    return Response.json(data, {
      headers: { "Cache-Control": "public, s-maxage=60" },
    });
  } catch {
    return new Response(null, { status: 503 });
  }
}
