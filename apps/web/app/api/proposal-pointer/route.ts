import { unstable_cache } from "next/cache";
import { isAddress, type Address } from "viem";
import { getConfigByChain } from "@/configs/chains";
import { queryByChain } from "@/providers/queryByChain";
import { getDisplayReadClient } from "@/services/displayReadClient";
import { cvStrategyAbi } from "@/src/generated";
import type { ChainId } from "@/types";

const readPointer = unstable_cache(
  async (chainId: ChainId, pool: Address, number: string) => {
    const config = getConfigByChain(chainId);
    if (!config) return null;
    const query =
      "query ProposalPointer($id: ID!) { cvproposal(id: $id) { metadataHash } }";
    const variables = { id: `${pool}-${number}` };
    let indexed = await queryByChain<{
      cvproposal: { metadataHash: string | null } | null;
    }>(config, query, variables);
    if (indexed.error && config.publishedSubgraphUrl)
      indexed = await queryByChain(config, query, variables, undefined, true);
    if (!indexed.data || indexed.error)
      throw new Error("Proposal index unavailable");
    if (!indexed.data.cvproposal) return null;
    if (indexed.data.cvproposal.metadataHash)
      return indexed.data.cvproposal.metadataHash;
    return getDisplayReadClient(Number(chainId)).readContract({
      address: pool,
      abi: cvStrategyAbi,
      functionName: "getProposalMetadataPointer",
      args: [BigInt(number)],
    });
  },
  ["indexed-proposal-pointer-v1"],
  { revalidate: 60 },
);

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const chainId = Number(params.get("chain")) as ChainId;
  const pool = params.get("pool");
  const number = params.get("proposal");
  if (
    !pool ||
    !isAddress(pool) ||
    number == null ||
    !/^\d{1,20}$/.test(number) ||
    !getConfigByChain(chainId)
  ) {
    return new Response(null, { status: 400 });
  }
  try {
    const pointer = await readPointer(
      chainId,
      pool.toLowerCase() as Address,
      BigInt(number).toString(),
    );
    return Response.json(
      { pointer },
      { headers: { "Cache-Control": "public, s-maxage=60" } },
    );
  } catch {
    return new Response(null, { status: 503 });
  }
}
