import { unstable_cache } from "next/cache";
import { isAddress, type Address } from "viem";
import { getConfigByChain } from "@/configs/chains";
import { queryByChain } from "@/providers/queryByChain";
import { safeABI } from "@/src/customAbis";
import type { ChainId } from "@/types";
import { getEnvPublicClient } from "@/utils/publicClient";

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
    const safe = indexed.data.registryCommunity?.councilSafe;
    if (safe == null || !isAddress(safe)) return null;
    try {
      const owners = await getEnvPublicClient(Number(chainId)).readContract({
        address: safe,
        abi: safeABI,
        functionName: "getOwners",
      });
      return { safe, owners };
    } catch {
      // A community can be governed by a plain account rather than a Safe.
      return { safe, owners: [] };
    }
  },
  ["indexed-council-owners-v1"],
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
