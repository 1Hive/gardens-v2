import { isAddress } from "viem";
import { getConfigByChain } from "@/configs/chains";
import { getPoolConvictionSnapshot } from "@/services/poolConvictionSnapshotServer";
import { ChainId } from "@/types";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const chainId = Number(params.get("chain")) as ChainId;
  const pool = params.get("pool");
  if (!pool || !isAddress(pool) || !getConfigByChain(chainId)) {
    return new Response(null, { status: 400 });
  }
  try {
    const snapshot = await getPoolConvictionSnapshot(chainId, pool);
    if (!snapshot) return new Response(null, { status: 404 });
    return Response.json(snapshot, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return new Response(null, { status: 503, headers: { "Retry-After": "5" } });
  }
}
