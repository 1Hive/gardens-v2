import { useQuery } from "@tanstack/react-query";

export function useProposalPointer(
  chain: number | undefined,
  pool: string | undefined,
  proposal: bigint | undefined,
  enabled: boolean,
) {
  return useQuery({
    queryKey: [
      "proposal-pointer",
      chain,
      pool?.toLowerCase(),
      proposal?.toString(),
    ],
    enabled: enabled && chain != null && !!pool && proposal != null,
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({
        chain: String(chain),
        pool: pool ?? "",
        proposal: String(proposal),
      });
      const response = await fetch(`/api/proposal-pointer?${params}`, {
        signal,
      });
      if (!response.ok)
        throw new Error("Could not load proposal metadata pointer");
      const { pointer } = (await response.json()) as { pointer: string | null };
      return pointer;
    },
  });
}
