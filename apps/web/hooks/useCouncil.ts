import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { useAccount } from "@/hooks/wagmiV2Compatibility";
import { Maybe, RegistryCommunity } from "#/subgraph/.graphclient";
import { useChainFromPath } from "./useChainFromPath";
import { useFlag } from "./useFlag";
import { useResolvedChainId } from "./useResolvedChainId";

type Community = Pick<RegistryCommunity, "id" | "councilSafe">;
type StrategyOrCommunity =
  | Community
  | { registryCommunity: Maybe<Community> | undefined };

type Props = {
  strategyOrCommunity: StrategyOrCommunity | null | undefined;
  detectCouncilMember?: boolean;
};

export const useCouncil = ({
  strategyOrCommunity,
  detectCouncilMember = true,
}: Props) => {
  const showAsCouncil = useFlag("showAsCouncilSafe");
  const { address } = useAccount();
  const chain = useChainFromPath();
  const chainId = useResolvedChainId(chain?.id);
  const community =
    strategyOrCommunity &&
    ("registryCommunity" in strategyOrCommunity ?
      strategyOrCommunity.registryCommunity
    : strategyOrCommunity);
  const id = community?.id.toLowerCase();
  const safe = community?.councilSafe?.toLowerCase();
  const { data } = useQuery({
    queryKey: ["council-owners", chainId, id, safe],
    enabled:
      !!address && detectCouncilMember && !!id && !!safe && chainId != null,
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const query = new URLSearchParams({
        chain: String(chainId),
        community: id ?? "",
      });
      const response = await fetch(`/api/council-owners?${query}`, { signal });
      if (!response.ok) throw new Error("Could not read council owners");
      return (await response.json()) as { safe: Address; owners: Address[] };
    },
  });
  const councilMembers =
    data?.safe.toLowerCase() === safe ? data?.owners : undefined;
  return {
    isCouncilSafe: showAsCouncil || (!!safe && safe === address?.toLowerCase()),
    isCouncilMember: !!councilMembers?.some(
      (member) => member.toLowerCase() === address?.toLowerCase(),
    ),
    councilMembers,
  };
};
