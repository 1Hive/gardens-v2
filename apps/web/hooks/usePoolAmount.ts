import { Address } from "viem";
import { useEffect, useState } from "react";

import { usePreferredReadClient } from "./usePreferredReadClient";
import { useResolvedChainId } from "./useResolvedChainId";
import { cvStrategyAbi } from "@/src/generated";

export const usePoolAmount = ({
  poolAddress,
  chainId,
  watch,
  enabled = true,
  throughBalanceOf = false,
}: {
  poolAddress: string | undefined;
  chainId?: number;
  watch?: boolean;
  enabled?: boolean;
  throughBalanceOf?: boolean;
}) => {
  const resolvedChainId = useResolvedChainId(chainId);
  const readClient = usePreferredReadClient(resolvedChainId);
  const [poolAmount, setPoolAmount] = useState<bigint | undefined>(undefined);

  useEffect(() => {
    if (
      throughBalanceOf ||
      !enabled ||
      !poolAddress ||
      resolvedChainId == null ||
      !readClient
    ) {
      setPoolAmount(undefined);
      return;
    }

    let cancelled = false;

    const fetchPoolAmount = async () => {
      try {
        const amount = await readClient.readContract({
          abi: cvStrategyAbi,
          address: poolAddress as Address,
          functionName: "getPoolAmount",
        });

        if (!cancelled) {
          setPoolAmount(amount);
        }
      } catch (error) {
        if (!cancelled) {
          setPoolAmount(undefined);
          console.error("Failed to load pool amount", {
            poolAddress,
            resolvedChainId,
            error,
          });
        }
      }
    };

    void fetchPoolAmount();

    if (!watch) {
      return () => {
        cancelled = true;
      };
    }

    const intervalId = window.setInterval(() => {
      void fetchPoolAmount();
    }, 60_000);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [
    enabled,
    poolAddress,
    readClient,
    resolvedChainId,
    throughBalanceOf,
    watch,
  ]);

  return poolAmount;
};
