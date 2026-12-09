import { useEffect, useMemo, useState } from "react";
import { Address } from "viem";

import {
  CVProposal,
  CVStrategy,
  CVStrategyConfig,
  Maybe,
  TokenGarden,
} from "#/subgraph/.graphclient";
import { useChainFromPath } from "./useChainFromPath";
import { useResolvedChainId } from "./useResolvedChainId";
import { usePubSubContext } from "@/contexts/pubsub.context";
import {
  POOL_CONVICTION_INVALIDATED,
  POOL_CONVICTION_UPDATED,
} from "@/services/poolConvictionSnapshot";
import {
  applyWatchedAllocation,
  refreshWatchedConviction,
  watchPoolConviction,
  type ConvictionDisplay,
} from "@/services/watchPoolConviction";
import { PoolTypes } from "@/types";
import { getRemainingBlocksToPassWithThresholdAdjustment } from "@/utils/convictionFormulas";
import { logOnce } from "@/utils/log";
import { calculatePercentageBigInt, CV_SCALE_PRECISION } from "@/utils/numbers";

export type ProposalDataLight = Maybe<
  Pick<
    CVProposal,
    | "proposalNumber"
    | "stakedAmount"
    | "requestedAmount"
    | "beneficiary"
    | "convictionLast"
  > & {
    strategy: Pick<
      CVStrategy,
      "id" | "maxCVSupply" | "totalEffectiveActivePoints"
    >;
  }
>;

export const useConvictionRead = ({
  proposalData,
  strategyConfig,
  tokenData: token,
  chainId,
  enabled = true,
}: {
  proposalData: ProposalDataLight | undefined;
  strategyConfig: Pick<CVStrategyConfig, "decay" | "proposalType"> | undefined;
  tokenData: Maybe<Pick<TokenGarden, "decimals">> | undefined;
  chainId?: number;
  enabled?: boolean;
}) => {
  const chain = useChainFromPath();
  const resolvedChainId = useResolvedChainId(chainId);
  const { subscribe, unsubscribe } = usePubSubContext();
  const [display, setDisplay] = useState<ConvictionDisplay>();
  const strategyAddress = proposalData?.strategy.id as Address | undefined;
  const proposalNumber = String(proposalData?.proposalNumber ?? 0);
  const poolType = PoolTypes[strategyConfig?.proposalType];
  const shouldReadThreshold = enabled && poolType !== "signaling";

  useEffect(() => {
    setDisplay(undefined);
    if (!enabled || !strategyAddress || resolvedChainId == null) return;

    const stop = watchPoolConviction(resolvedChainId, strategyAddress, {
      proposalNumber,
      update: setDisplay,
    });
    const listen = subscribe(
      [
        {
          topic: "pool",
          chainId: resolvedChainId,
          containerId: strategyAddress,
        },
        {
          topic: "proposal",
          chainId: resolvedChainId,
          containerId: strategyAddress,
        },
      ],
      (event) => {
        if (event.function === POOL_CONVICTION_INVALIDATED) {
          applyWatchedAllocation(resolvedChainId, strategyAddress, event);
        }
        if (
          !event.function ||
          [
            POOL_CONVICTION_UPDATED,
            POOL_CONVICTION_INVALIDATED,
            "allocate",
          ].includes(event.function)
        ) {
          refreshWatchedConviction(resolvedChainId, strategyAddress);
        }
      },
    );

    return () => {
      stop();
      unsubscribe(listen);
    };
  }, [
    enabled,
    proposalNumber,
    resolvedChainId,
    strategyAddress,
    subscribe,
    unsubscribe,
  ]);

  const updatedStakedAmount = display?.stake;
  const updatedConviction = display?.conviction;
  const updatedTotalPointsActivated = display?.totalPoints;
  const proposalThreshold = display?.threshold;
  const stableThreshold = display?.stableThreshold;
  const decay = display?.decay ?? BigInt(strategyConfig?.decay ?? 0);

  const resolvedStakedAmount =
    updatedStakedAmount ?? BigInt(proposalData?.stakedAmount ?? 0);
  const resolvedConviction =
    updatedConviction ?? BigInt(proposalData?.convictionLast ?? 0);
  const resolvedTotalEffectiveActivePoints =
    updatedTotalPointsActivated ??
    BigInt(proposalData?.strategy.totalEffectiveActivePoints ?? 0);
  const resolvedMaxCVSupply = useMemo(() => {
    if (updatedTotalPointsActivated == null) {
      return BigInt(proposalData?.strategy.maxCVSupply ?? 0);
    }
    const precision = BigInt(CV_SCALE_PRECISION);
    if (decay >= precision) {
      return BigInt(proposalData?.strategy.maxCVSupply ?? 0);
    }
    return (updatedTotalPointsActivated * precision) / (precision - decay);
  }, [proposalData?.strategy.maxCVSupply, decay, updatedTotalPointsActivated]);

  const resolvedThreshold = useMemo(() => {
    if (!shouldReadThreshold) {
      return undefined;
    }

    return proposalThreshold;
  }, [proposalThreshold, shouldReadThreshold]);
  const resolvedStableThreshold = useMemo(
    () => stableThreshold ?? resolvedThreshold,
    [resolvedThreshold, stableThreshold],
  );

  // calculate time to pass for proposal te be executed
  const alphaDecay = Number(decay) / CV_SCALE_PRECISION;

  const remainingBlocksToPass = useMemo(
    () =>
      getRemainingBlocksToPassWithThresholdAdjustment(
        Number(resolvedThreshold ?? 0n),
        Number(resolvedStableThreshold ?? resolvedThreshold ?? 0n),
        Number(resolvedConviction),
        Number(resolvedStakedAmount),
        alphaDecay,
      ),
    [
      alphaDecay,
      resolvedConviction,
      resolvedStableThreshold,
      resolvedStakedAmount,
      resolvedThreshold,
    ],
  );
  const blockTime = chain?.blockTime;

  const initialized =
    proposalData && chain != null && strategyConfig && enabled;

  const timeToPass =
    initialized && resolvedThreshold != null ?
      Date.now() / 1000 + remainingBlocksToPass * (blockTime ?? 0)
    : undefined;

  let thresholdPct = useMemo(
    () =>
      initialized && resolvedThreshold != null ?
        calculatePercentageBigInt(resolvedThreshold, resolvedMaxCVSupply)
      : undefined,
    [resolvedThreshold, resolvedMaxCVSupply, token?.decimals, initialized],
  );
  const stableThresholdPct = useMemo(
    () =>
      initialized && resolvedStableThreshold != null ?
        calculatePercentageBigInt(resolvedStableThreshold, resolvedMaxCVSupply)
      : undefined,
    [initialized, resolvedMaxCVSupply, resolvedStableThreshold],
  );

  const isThresholdBelowDisplayPrecision = useMemo(() => {
    if (!initialized || resolvedThreshold == null || resolvedThreshold <= 0n) {
      return false;
    }

    const maxCvSupply = resolvedMaxCVSupply;
    return maxCvSupply > 0n && resolvedThreshold * 10000n < maxCvSupply;
  }, [initialized, resolvedMaxCVSupply, resolvedThreshold]);

  const hasReachedThreshold = useMemo(
    () =>
      initialized && resolvedThreshold != null ?
        resolvedConviction > resolvedThreshold
      : undefined,
    [initialized, resolvedThreshold, resolvedConviction],
  );
  const willReachThreshold = useMemo(() => {
    if (
      !initialized ||
      resolvedStableThreshold == null ||
      resolvedStakedAmount == null
    ) {
      return undefined;
    }

    const precision = BigInt(CV_SCALE_PRECISION);
    if (decay >= precision) return false;

    const maxProposalConviction =
      (resolvedStakedAmount * precision) / (precision - decay);
    return maxProposalConviction > resolvedStableThreshold;
  }, [initialized, resolvedStableThreshold, resolvedStakedAmount, decay]);

  let totalSupportPct = useMemo(
    () =>
      initialized ?
        calculatePercentageBigInt(
          resolvedStakedAmount,
          resolvedTotalEffectiveActivePoints,
        )
      : undefined,
    [
      resolvedStakedAmount,
      resolvedTotalEffectiveActivePoints,
      token?.decimals,
      initialized,
    ],
  );

  let currentConvictionPct = useMemo(
    () =>
      initialized ?
        calculatePercentageBigInt(resolvedConviction, resolvedMaxCVSupply)
      : undefined,
    [resolvedConviction, resolvedMaxCVSupply, token?.decimals, initialized],
  );

  logOnce("debug", "Conviction computed numbers", {
    thresholdPct,
    proposalThreshold: resolvedThreshold,
    stableThreshold: resolvedStableThreshold,
    stableThresholdPct,
    totalSupportPct,
    currentConvictionPct,
  });

  return initialized ?
      {
        thresholdPct,
        stableThresholdPct,
        isThresholdBelowDisplayPrecision,
        hasReachedThreshold,
        willReachThreshold,
        totalSupportPct,
        currentConvictionPct,
        updatedConviction: resolvedConviction,
        timeToPass,
        triggerConvictionRefetch: () => {
          if (strategyAddress && resolvedChainId != null) {
            refreshWatchedConviction(resolvedChainId, strategyAddress);
          }
        },
      }
    : {
        hasReachedThreshold: undefined,
        willReachThreshold: undefined,
        thresholdPct: undefined,
        stableThresholdPct: undefined,
        isThresholdBelowDisplayPrecision: undefined,
        totalSupportPct: undefined,
        currentConvictionPct: undefined,
        updatedConviction: undefined,
        timeToPass: undefined,
      };
};
