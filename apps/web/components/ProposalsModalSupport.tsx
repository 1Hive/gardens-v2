"use client";
/* eslint-disable jsx-a11y/click-events-have-key-events */


import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import {
  HandRaisedIcon,
  ExclamationTriangleIcon,
} from "@heroicons/react/24/outline";
import { Address, formatUnits, isAddress } from "viem";
import {
  Allo,
  CVProposal,
  CVStrategyConfig,
  Maybe,
  ProposalMetadata,
} from "#/subgraph/.graphclient";
import { Countdown } from "./Countdown";
import { DisplayNumber } from "./DisplayNumber";
import { ProposalInputItem } from "./Proposals";
import TooltipIfOverflow from "./TooltipIfOverflow";
import { Badge, EthAddress } from "@/components";
import { Skeleton } from "@/components/Skeleton";
import { QUERY_PARAMS } from "@/constants/query-params";
import { useCollectQueryParams } from "@/contexts/collectQueryParams.context";
import { useChainIdFromPath } from "@/hooks/useChainIdFromPath";
import {
  ProposalDataLight,
  useConvictionRead,
} from "@/hooks/useConvictionRead";
import { useMetadataIpfsFetch } from "@/hooks/useIpfsFetch";
import { useSuperfluidStream } from "@/hooks/useSuperfluidStream";
import { PoolTypes, ProposalStatus } from "@/types";
import { calculatePercentageBigInt, toBigInt } from "@/utils/numbers";
import { prettyTimestamp } from "@/utils/text";

const SUPPORT_SLIDER_SCALE = 10_000n;
const SUPPORT_SLIDER_STEP = 100;

export type ProposalCardProps = {
  proposalData: Pick<
    CVProposal,
    | "id"
    | "proposalStatus"
    | "metadataHash"
    | "createdAt"
    | "submitter"
    | "streamingEscrow"
  > &
    ProposalDataLight & {
      metadata?: Maybe<Pick<ProposalMetadata, "title">>;
      proposalStream?: Maybe<{
        currentFlowRate: bigint;
      }>;
      proposalStreams?: Array<{
        currentFlowRate: bigint;
      }>;
    };
  strategyConfig: Pick<
    CVStrategyConfig,
    | "decay"
    | "proposalType"
    | "allowlist"
    | "superfluidToken"
    | "weight"
    | "maxRatio"
    | "minThresholdPoints"
  >;
  inputData?: ProposalInputItem;
  poolToken?: {
    address: Address;
    symbol: string;
    decimals: number;
    balance: bigint;
    formatted: string;
  };
  isAllocationView: boolean;
  poolAddress: string;
  memberActivatedPoints: bigint;
  memberPoolWeight?: number;
  executeDisabled: boolean;
  tokenDecimals: number;
  alloInfo: Allo;
  isPoolEnabled: boolean;
  communityToken: Parameters<typeof useConvictionRead>[0]["tokenData"];
  inputHandler: (proposalId: string, value: bigint) => void;
  minThGtTotalEffPoints: boolean;
};

export type ProposalHandle = {
  getProposalConviction: () => {
    conviction: bigint;
    convictionPct: number;
    threshold: number;
    support: number;
    timeToPass: number;
  };
};

export const ProposalsModalSupport = forwardRef<
  ProposalHandle,
  ProposalCardProps
>(
  (
    {
      proposalData,
      strategyConfig,
      isPoolEnabled,
      inputData,
      poolToken,
      isAllocationView,
      poolAddress,
      memberActivatedPoints,
      memberPoolWeight,
      communityToken: tokenData,
      inputHandler,
      minThGtTotalEffPoints,
    },
    ref,
  ) => {
    const chainId = useChainIdFromPath();
    const { data: metadataResult } = useMetadataIpfsFetch({
      hash: proposalData.metadataHash,
      enabled: !proposalData.metadata,
    });

    const metadata = proposalData.metadata ?? metadataResult;

    const {
      proposalNumber,
      proposalStatus,
      requestedAmount,
      submitter,
      beneficiary,
    } = proposalData;
    const proposalStatusCode = Number(proposalStatus);

    const searchParams = useCollectQueryParams();
    const isNewProposal =
      searchParams[QUERY_PARAMS.poolPage.newProposal] ==
      proposalNumber.toString();
    const isFocusedProposal =
      searchParams[QUERY_PARAMS.poolPage.focusedProposal] ===
      proposalNumber.toString();
    const cardRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
      if (!isAllocationView || !isFocusedProposal) return;

      // Wait until the parent dialog is open and has a scrollable layout.
      const frame = requestAnimationFrame(() => {
        cardRef.current?.scrollIntoView({
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ?
            "instant"
          : "smooth",
          block: "center",
        });
      });
      return () => cancelAnimationFrame(frame);
    }, [isAllocationView, isFocusedProposal]);

    const {
      currentConvictionPct,
      thresholdPct,
      stableThresholdPct,
      hasReachedThreshold,
      willReachThreshold,
      totalSupportPct,
      timeToPass,
      triggerConvictionRefetch,
      updatedConviction,
    } = useConvictionRead({
      proposalData,
      strategyConfig,
      tokenData,
    });

    // useEffect(() => {
    //   if (updatedConviction != null && currentConvictionPct != null) {
    //   }
    // }, [updatedConviction, currentConvictionPct]);

    useImperativeHandle(
      ref,
      () => ({
        getProposalConviction: () => ({
          conviction: updatedConviction ?? BigInt(0),
          convictionPct: currentConvictionPct ?? 0,
          support: totalSupportPct ?? 0,
          threshold: thresholdPct ?? 0,
          timeToPass: timeToPass ?? 0,
        }),
      }),
      [
        updatedConviction,
        currentConvictionPct,
        totalSupportPct,
        thresholdPct,
        timeToPass,
      ],
    );

    const inputValue =
      inputData ?
        calculatePercentageBigInt(inputData.value, memberActivatedPoints)
      : 0;
    const sliderValue =
      inputData && memberActivatedPoints > 0n ?
        Number(
          (inputData.value * SUPPORT_SLIDER_SCALE +
            memberActivatedPoints / 2n) /
            memberActivatedPoints,
        )
      : 0;

    const poolWeightAllocatedInProposal = (
      (inputValue * Number(memberPoolWeight ?? 0)) /
      100
    ).toFixed(2);

    const isSignalingType =
      PoolTypes[strategyConfig.proposalType] === "signaling";
    const isStreamingType =
      PoolTypes[strategyConfig.proposalType] === "streaming";
    const shouldShowOnlyCreator =
      isSignalingType || !beneficiary || submitter === beneficiary;
    const proposalStream =
      proposalData.proposalStream ?? proposalData.proposalStreams?.[0];
    const subgraphCurrentFlowRateBn = toBigInt(proposalStream?.currentFlowRate);

    const resolvedProposalStatus = ProposalStatus[proposalStatusCode];
    const alreadyExecuted = resolvedProposalStatus === "executed";
    const isFrozenStreamingProposal =
      isStreamingType &&
      (resolvedProposalStatus === "disputed" ||
        resolvedProposalStatus === "cancelled");
    const streamingEscrowAddress =
      isAddress(proposalData.streamingEscrow ?? "") ?
        proposalData.streamingEscrow
      : undefined;
    const superfluidTokenAddress =
      isAddress(strategyConfig.superfluidToken ?? "") ?
        strategyConfig.superfluidToken
      : undefined;
    const {
      currentFlowRateBn: liveCurrentFlowRateBn,
      hasFetched: hasFetchedLiveProposalFlow,
    } = useSuperfluidStream({
      receiver: streamingEscrowAddress ?? "",
      superToken: superfluidTokenAddress ?? "",
      chainId,
      containerId: poolAddress,
    });
    const currentFlowRateBn =
      liveCurrentFlowRateBn ?? subgraphCurrentFlowRateBn;

    const supportNeededToPass = (
      (thresholdPct ?? 0) - (totalSupportPct ?? 0)
    ).toFixed(2);

    const readyToBeExecuted = hasReachedThreshold === true;

    const proposalWillPass =
      willReachThreshold === true &&
      hasReachedThreshold !== true &&
      !alreadyExecuted;
    const hasProposalPassCountdown =
      proposalWillPass &&
      !readyToBeExecuted &&
      timeToPass != null &&
      Number.isFinite(Number(timeToPass)) &&
      Number(timeToPass) > 0;

    const impossibleToPass =
      (thresholdPct ?? 0) >= 100 || minThGtTotalEffPoints;
    const thresholdIsFallingIntoReach =
      !minThGtTotalEffPoints &&
      (thresholdPct ?? 0) >= 100 &&
      stableThresholdPct != null &&
      stableThresholdPct < 100 &&
      willReachThreshold === true;
    const hasActiveStream = (currentFlowRateBn ?? 0n) > 0n;
    const showStreamingAboutToStart =
      isStreamingType &&
      !isFrozenStreamingProposal &&
      !alreadyExecuted &&
      hasFetchedLiveProposalFlow &&
      currentFlowRateBn === 0n &&
      subgraphCurrentFlowRateBn > 0n &&
      (poolToken?.balance ?? 0n) > 0n;

    const streamingStatusLabel =
      isStreamingType ?
        resolvedProposalStatus === "cancelled" ? "Cancelled"
        : resolvedProposalStatus === "disputed" ? "Disputed"
        : resolvedProposalStatus === "executed" ? "Closed"
        : hasActiveStream ? "Streaming"
        : showStreamingAboutToStart || readyToBeExecuted ? "About to stream"
        : "Active"
      : undefined;

    const ProposalCountDown = (
      <>
        <div className="text-neutral-soft-content text-xs sm:text-sm">
          {!isSignalingType && impossibleToPass ?
            <div
              className="flex items-center justify-center gap-1 tooltip tooltip-top sm:tooltip-right"
              data-tip={
                minThGtTotalEffPoints ?
                  "Not enough eligible voters in this pool have activated their governance."
                : thresholdIsFallingIntoReach ?
                  `The current threshold is ${thresholdPct} VP and is decreasing toward ${stableThresholdPct} VP. The proposal may pass as conviction grows if support and pool funds stay the same.`
                : "The current threshold is out of reach. More pool funds or a change in governance support may be needed."
              }
            >
              <ExclamationTriangleIcon className="w-5 h-5 text-secondary-content" />
              <span className="text-xs sm:text-sm text-secondary-content">
                {minThGtTotalEffPoints ?
                  "Threshold out of reach"
                : thresholdIsFallingIntoReach ?
                  `Threshold falling toward ${stableThresholdPct} VP`
                : "Threshold currently above 100 VP"}
              </span>
            </div>
          : (
            Number(supportNeededToPass) > 0 &&
            !alreadyExecuted &&
            !readyToBeExecuted
          ) ?
            `At least ${supportNeededToPass}% needed`
          : hasProposalPassCountdown ?
            PoolTypes[strategyConfig.proposalType] === "funding" ?
              "Estimated time to pass:"
            : "Before streaming starts:"
          : (
            !alreadyExecuted &&
            resolvedProposalStatus !== "disputed" &&
            !hasActiveStream &&
            readyToBeExecuted &&
            !isSignalingType
          ) ?
            isStreamingType ?
              "About to stream"
            : "Ready to be executed"
          : ""}
        </div>
        {hasProposalPassCountdown && (
          <Countdown
            endTimestamp={Number(timeToPass)}
            display="inline"
            className="text-neutral-soft-content text-xs sm:text-sm"
            onTimeout={triggerConvictionRefetch}
            showTimeout={false}
          />
        )}
      </>
    );

    const isProposalEnded =
      resolvedProposalStatus === "cancelled" ||
      resolvedProposalStatus === "rejected" ||
      resolvedProposalStatus === "executed";

    return (
      <>
        <div
          ref={cardRef}
          data-testid={`vote-proposal-${proposalNumber}`}
          className={`flex flex-wrap section-layout scroll-my-4 ${isNewProposal ? "shadow-2xl" : ""} ${isFocusedProposal ? "ring-2 ring-primary-content !border-primary-content" : ""}`}
        >
          <div className="flex flex-col sm:flex-row w-full">
            {/* icon title and id */}
            <header className="flex-1 justify-between items-start gap-3">
              <div className="flex items-center justify-between gap-2">
                <Skeleton isLoading={!metadata}>
                  <h3 className="flex items-start max-w-[165px] sm:max-w-md">
                    <TooltipIfOverflow>{metadata?.title}</TooltipIfOverflow>
                  </h3>
                </Skeleton>
                {isPoolEnabled && (
                  <div className="flex items-center gap-4 ">
                    <Badge
                      status={proposalStatusCode}
                      label={streamingStatusLabel}
                      icon={<HandRaisedIcon />}
                    />
                  </div>
                )}
              </div>
              <div className="flex  justify-between items-center">
                <div className="flex sm:items-center flex-col items-start sm:flex-row gap-2">
                  {shouldShowOnlyCreator ?
                    <div
                      className="flex items-center gap-1"
                      onClick={(e) => {
                        e.stopPropagation();
                        e.preventDefault();
                      }}
                    >
                      <EthAddress
                        address={submitter as Address}
                        shortenAddress={true}
                        actions="copy"
                        textColor="var(--color-grey-100)"
                      />
                    </div>
                  : <>
                      <div
                        className="flex items-center gap-1"
                        onClick={(e) => {
                          e.stopPropagation();
                          e.preventDefault();
                        }}
                      >
                        <p>By</p>
                        <EthAddress
                          address={submitter as Address}
                          shortenAddress={true}
                          actions="copy"
                          textColor="var(--color-grey-100)"
                        />
                      </div>
                      <div
                        className="flex items-center gap-1"
                        onClick={(e) => {
                          e.stopPropagation();
                          e.preventDefault();
                        }}
                      >
                        <p>To</p>
                        <EthAddress
                          address={beneficiary as Address}
                          shortenAddress={true}
                          actions="copy"
                          textColor="var(--color-grey-100)"
                        />
                      </div>
                    </>
                  }
                  <div className="flex gap-6 text-neutral-soft-content justify-end">
                    {!isSignalingType && poolToken && !isStreamingType && (
                      <div className="flex items-center gap-1 justify-self-end">
                        <div className="hidden sm:block w-1 h-1 rounded-full bg-neutral-soft-content" />
                        <p className="text-sm ml-1 dark:text-neutral-soft-content">
                          Requesting:{""}
                        </p>
                        <DisplayNumber
                          number={formatUnits(
                            requestedAmount,
                            poolToken.decimals,
                          )}
                          tokenSymbol={poolToken.symbol}
                          compact={true}
                          valueClassName="dark:text-neutral-soft-content"
                          symbolClassName="dark:text-neutral-soft-content"
                        />
                      </div>
                    )}
                  </div>
                  <div className="hidden sm:block w-1 h-1 rounded-full bg-neutral-soft-content" />
                  <div>
                    <p className="text-sm text-neutral-soft-content">
                      {prettyTimestamp(proposalData.createdAt ?? 0)}
                    </p>
                  </div>
                </div>
              </div>
            </header>
          </div>

          {/* support description or slider */}
          {isPoolEnabled && !isProposalEnded && (
            <div className="flex gap-12 flex-wrap w-full ">
              <div className="mt-4 w-full">
                {/* manage support view */}
                {isAllocationView ?
                  <div className="flex w-full flex-wrap items-center justify-between gap-6">
                    <div className="flex items-center gap-8 flex-grow flex-wrap">
                      <div className={"flex-grow sm:max-w-[460px] "}>
                        <input
                          data-testid="input-slider-vote"
                          type="range"
                          min={0}
                          max={Number(SUPPORT_SLIDER_SCALE)}
                          value={sliderValue}
                          className={
                            "range range-md cursor-pointer bg-neutral-soft [--range-bg:var(--color-grey-200)] dark:[--range-bg:#373737] dark:bg-[#373737] [--range-shdw:var(--color-green-500)] dark:[--range-shdw:#4E9F80] "
                          }
                          step={SUPPORT_SLIDER_STEP}
                          onChange={(e) => {
                            const nextSliderValue = BigInt(e.target.value);
                            const nextInputValue =
                              nextSliderValue >= SUPPORT_SLIDER_SCALE ?
                                memberActivatedPoints
                              : (
                                (memberActivatedPoints * nextSliderValue) /
                                SUPPORT_SLIDER_SCALE
                              );
                            inputHandler(
                              proposalData.id,
                              nextInputValue,
                            );
                          }}
                        />

                        <div className="flex w-full justify-between px-2.5">
                          {[...Array(21)].map((_, i) => (
                            // eslint-disable-next-line react/no-array-index-key
                            <span className="text-[8px]" key={`span_${i}`}>
                              |
                            </span>
                          ))}
                        </div>
                      </div>

                      {inputValue > 0 && (
                        <div className="mb-2">
                          <>
                            <div className="flex gap-10">
                              <div className="flex flex-col items-center justify-center">
                                <p className="subtitle2">
                                  <span className="text-xl font-semibold text-primary-content">
                                    {poolWeightAllocatedInProposal} VP
                                  </span>
                                  {/* /{memberPoolWeight} VP */}
                                  <span className="text-neutral-soft-content text-sm ml-1">
                                    ({inputValue}% of your voting power)
                                  </span>
                                </p>
                                {/* <p className="text-primary-content">Support</p> */}
                              </div>
                            </div>
                          </>
                        </div>
                      )}
                    </div>
                  </div>
                : <div className="w-full ">
                    {currentConvictionPct != null &&
                      thresholdPct != null &&
                      totalSupportPct != null && (
                        <div>
                          <div className="flex items-center gap-2 mb-2">
                            <div>
                              <p className="text-xs sm:text-sm">
                                Total Support:{" "}
                                <span className="font-medium">
                                  {totalSupportPct}% of pool weight
                                </span>{" "}
                              </p>
                            </div>

                            {ProposalCountDown}
                          </div>
                        </div>
                      )}
                  </div>
                }
              </div>
            </div>
          )}
        </div>

        {/* TODO: fetch every member stake */}
        {/* {!isAllocationView && <p className="text-sm mt-1">3 Supporters</p>} */}
      </>
    );
  },
);

ProposalsModalSupport.displayName = "ProposalsModalSupport";
