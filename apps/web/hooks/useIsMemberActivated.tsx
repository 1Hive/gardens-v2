import { Address } from "viem";
import { useEffect, useState } from "react";
import { useAccount } from "@/hooks/wagmiV2Compatibility";
import { CVStrategy, RegistryCommunity } from "#/subgraph/.graphclient";
import { useViemClient } from "./useViemClient";
import { registryCommunityAbi } from "@/src/generated";

export function useIsMemberActivated(
  strategy: Pick<CVStrategy, "id"> & {
    registryCommunity: Pick<RegistryCommunity, "id">;
  },
) {
  const { address } = useAccount();
  const client = useViemClient();

  const [isMemberActived, setIsMemberActived] = useState(false);
  const [errorMemberActivated, setErrorMemberActivated] =
    useState<Error | null>(null);

  useEffect(() => {
    if (!address || !client) {
      return;
    }

    fetchData();
  }, [address, client]);

  const fetchData = async () => {
    if (!client) {
      return;
    }
    const strategyAddress = strategy.id as Address;

    try {
      const isMemberActivedData = await client.readContract({
        address: strategy.registryCommunity.id as Address,
        abi: registryCommunityAbi,
        functionName: "memberActivatedInStrategies",
        args: [address as Address, strategyAddress],
      });
      if (isMemberActivedData !== undefined) {
        setIsMemberActived(isMemberActivedData);
      }
    } catch (error) {
      setErrorMemberActivated(error as unknown as Error);
    }
  };

  return {
    isMemberActived,
    errorMemberActivated,
  };
}
