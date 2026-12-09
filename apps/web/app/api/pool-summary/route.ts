import { unstable_cache } from "next/cache";
import { erc20Abi, isAddress, zeroAddress, type Address } from "viem";
import { getConfigByChain } from "@/configs/chains";
import { queryByChain } from "@/providers/queryByChain";
import { getDisplayReadClient } from "@/services/displayReadClient";
import { cvStrategyAbi } from "@/src/generated";
import type { ChainId } from "@/types";

const getPoolSummary = unstable_cache(
  async (chainId: ChainId, pool: Address) => {
    const config = getConfigByChain(chainId);
    if (!config) return null;
    const query =
      "query PoolSummary($pool: ID!) { cvstrategy(id: $pool) { token } }";
    let indexed = await queryByChain<{ cvstrategy: { token: string } | null }>(
      config,
      query,
      { pool },
    );
    if (indexed.error && config.publishedSubgraphUrl) {
      indexed = await queryByChain(config, query, { pool }, undefined, true);
    }
    if (indexed.error != null || indexed.data == null)
      throw new Error("Pool index unavailable");
    const token = indexed.data.cvstrategy?.token;
    if (token == null || !isAddress(token) || token === zeroAddress)
      return null;

    const client = getDisplayReadClient(Number(chainId));
    const contracts = [
      { address: pool, abi: cvStrategyAbi, functionName: "getPoolAmount" },
      { address: token, abi: erc20Abi, functionName: "name" },
      { address: token, abi: erc20Abi, functionName: "symbol" },
      { address: token, abi: erc20Abi, functionName: "decimals" },
    ] as const;
    const [balance, name, symbol, decimals] =
      client.chain?.contracts?.multicall3 ?
        await client.multicall({ contracts, allowFailure: false })
      : await Promise.all([
          client.readContract(contracts[0]),
          client.readContract(contracts[1]),
          client.readContract(contracts[2]),
          client.readContract(contracts[3]),
        ]);
    return {
      address: token,
      balance: balance.toString(),
      name,
      symbol,
      decimals,
    };
  },
  ["indexed-pool-summary-v1"],
  { revalidate: 60 },
);

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const chainId = Number(params.get("chain")) as ChainId;
  const pool = params.get("pool");
  if (!pool || !isAddress(pool) || !getConfigByChain(chainId))
    return new Response(null, { status: 400 });
  try {
    const data = await getPoolSummary(chainId, pool.toLowerCase() as Address);
    if (!data) return new Response(null, { status: 404 });
    return Response.json(data, {
      headers: { "Cache-Control": "public, s-maxage=30" },
    });
  } catch {
    return new Response(null, { status: 503 });
  }
}
