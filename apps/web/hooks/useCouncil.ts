import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { Maybe, RegistryCommunity } from "#/subgraph/.graphclient";
import { useChainFromPath } from "./useChainFromPath";
import { useFlag } from "./useFlag";
import { useResolvedChainId } from "./useResolvedChainId";
import { useAccount } from "@/hooks/wagmiV2Compatibility";

type Community = Pick<RegistryCommunity, "id" | "councilSafe">;
type StrategyOrCommunity =
  | Community
  | { registryCommunity: Maybe<Community> | undefined };

type Props = {
  strategyOrCommunity: StrategyOrCommunity | null | undefined;
  detectCouncilMember?: boolean;
};

type CouncilSnapshot = {
  safe: Address | null;
  owners: Address[];
  owner?: Address;
  pending: {
    fields: number;
    registerStakeAmount: string;
    isKickEnabled: boolean;
    covenantIpfsHash: string;
  } | null;
};

export function useCouncilSnapshot(
  chainId: number | undefined,
  id: string | undefined,
  enabled: boolean,
) {
  return useQuery({
    queryKey: ["council-owners", chainId, id],
    enabled: enabled && !!id && chainId != null,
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
      return (await response.json()) as CouncilSnapshot;
    },
  });
}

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
  const { data } = useCouncilSnapshot(
    chainId,
    id,
    !!address && detectCouncilMember,
  );
  const councilMembers =
    data?.safe?.toLowerCase() === safe ? data?.owners : undefined;
  return {
    isCouncilSafe: showAsCouncil || (!!safe && safe === address?.toLowerCase()),
    isCouncilMember: !!councilMembers?.some(
      (member) => member.toLowerCase() === address?.toLowerCase(),
    ),
    councilMembers,
  };
};
