import { useQuery } from "@tanstack/react-query";
import { isAddress, zeroAddress, type Address } from "viem";
import { useResolvedChainId } from "./useResolvedChainId";
import { useVisibleRefetch } from "./useVisibleRefetch";

type PoolSummary = {
  address: Address;
  name: string;
  symbol: string;
  decimals: number;
  balance: string;
};

export const usePoolToken = ({
  poolAddress,
  poolTokenAddr,
  chainId,
  enabled = true,
  watch = false,
}: {
  poolAddress: string | undefined;
  poolTokenAddr: string | undefined;
  chainId?: number;
  enabled?: boolean;
  watch?: boolean;
}) => {
  const resolvedChainId = useResolvedChainId(chainId);
  const pool = poolAddress?.toLowerCase() ?? "";
  const token = poolTokenAddr?.toLowerCase() ?? "";
  const canRead =
    enabled &&
    resolvedChainId != null &&
    isAddress(pool) &&
    isAddress(token) &&
    token !== zeroAddress;
  const { data, isLoading, refetch } = useQuery({
    queryKey: ["pool-summary", resolvedChainId, pool],
    enabled: canRead,
    staleTime: 30_000,
    retry: 1,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({
        chain: String(resolvedChainId),
        pool,
      });
      const response = await fetch(`/api/pool-summary?${params}`, { signal });
      if (!response.ok) throw new Error("Could not load pool summary");
      return (await response.json()) as PoolSummary;
    },
  });
  useVisibleRefetch(refetch, canRead && watch, `${resolvedChainId}:${pool}`);

  if (!canRead || data?.address.toLowerCase() !== token)
    return { poolToken: undefined, isLoading };
  const balance = BigInt(data.balance);
  return {
    poolToken: {
      ...data,
      balance,
      formatted: (balance / 10n ** BigInt(data.decimals)).toString(),
    },
    isLoading: false,
  };
};
