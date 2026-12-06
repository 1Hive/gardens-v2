import { useCallback, useMemo } from "react";
import { Address, isAddress } from "viem";
import { useContractRead } from "@/hooks/wagmiV2Compatibility";
import { useFlag } from "./useFlag";
import { useChainFromPath } from "@/hooks/useChainFromPath";
import { useResolvedChainId } from "@/hooks/useResolvedChainId";
import { safeABI } from "@/src/customAbis";

interface UseSafeValidationProps {
  address?: Address | string;
  enabled?: boolean;
}

interface UseSafeValidationReturn {
  isSafe: boolean;
  isLoading: boolean;
  error: Error | null;
  validate: (address: Address) => Promise<boolean>;
}

/**
 * Hook to validate if an address is a Safe contract
 * @param address - The address to validate
 * @param enabled - Whether to enable the validation
 */
export function useSafeValidation({
  address,
  enabled = true,
}: UseSafeValidationProps): UseSafeValidationReturn {
  const chain = useChainFromPath();
  const resolvedChainId = useResolvedChainId(chain?.id);

  // Prepare the address for validation
  const validAddress = useMemo(() => {
    if (!address || !isAddress(address)) return undefined;
    return address as Address;
  }, [address]);

  const bypassSafeCheck = useFlag("bypassSafeCheck");

  // Contract read hook for Safe validation
  const {
    data: owners,
    isLoading,
    error,
    refetch,
  } = useContractRead({
    address: validAddress,
    abi: safeABI,
    functionName: "getOwners",
    enabled: !bypassSafeCheck && !!validAddress && enabled,
    chainId: resolvedChainId,
  });

  // Validation function that can be called manually
  const validate = useCallback(
    async (addressToValidate: Address): Promise<boolean> => {
      if (bypassSafeCheck) {
        return true;
      }

      try {
        const result = await refetch();
        return !!result.data;
      } catch {
        console.warn(
          `${addressToValidate} is not a valid Safe address in the ${chain?.name} network`,
        );
        return false;
      }
    },
    [refetch, chain?.name],
  );

  return {
    isSafe: bypassSafeCheck || !!owners,
    isLoading,
    error: error as Error | null,
    validate,
  };
}
