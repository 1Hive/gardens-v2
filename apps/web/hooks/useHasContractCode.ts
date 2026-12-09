import { useQuery } from "@tanstack/react-query";
import { Address, isAddress } from "viem";
import { usePreferredReadClient } from "./usePreferredReadClient";

type Props = {
  address?: string;
  chainId?: number;
  enabled?: boolean;
};

export function useHasContractCode({
  address,
  chainId,
  enabled = true,
}: Props) {
  const publicClient = usePreferredReadClient(chainId);
  const shouldRead =
    enabled && chainId != null && !!address && isAddress(address);
  const { data } = useQuery({
    queryKey: ["contract-code", chainId, address?.toLowerCase()],
    queryFn: async () => {
      const bytecode = await publicClient.getBytecode({
        address: address as Address,
      });
      return Boolean(bytecode && bytecode !== "0x");
    },
    enabled: shouldRead,
    staleTime: (query) => (query.state.data === true ? 300_000 : 15_000),
    refetchOnWindowFocus: false,
    retry: false,
  });
  return { hasContractCode: shouldRead && data === true };
}
