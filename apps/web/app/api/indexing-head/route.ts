import { unstable_cache } from "next/cache";
import { getConfigByChain } from "@/configs/chains";
import { getDisplayReadClient } from "@/services/displayReadClient";
import type { ChainId } from "@/types";

const readHead = unstable_cache(
  async (chainId: number) =>
    (await getDisplayReadClient(chainId).getBlockNumber()).toString(),
  ["indexing-head-v1"],
  { revalidate: 20 },
);

export async function GET(request: Request) {
  const chainId = Number(new URL(request.url).searchParams.get("chain"));
  if (!getConfigByChain(chainId as ChainId))
    return new Response(null, { status: 400 });
  try {
    return Response.json(
      { blockNumber: await readHead(chainId) },
      { headers: { "Cache-Control": "public, s-maxage=15" } },
    );
  } catch {
    return new Response(null, { status: 503 });
  }
}
