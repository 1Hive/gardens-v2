"use client";
/* eslint-disable jsx-a11y/click-events-have-key-events */

import React, {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import {
  AdjustmentsHorizontalIcon,
  ArrowDownTrayIcon,
  PlusIcon,
  UsersIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  Battery50Icon,
  CurrencyDollarIcon,
  ChevronDownIcon,
  HandRaisedIcon,
} from "@heroicons/react/24/outline";
import { CheckIcon } from "@heroicons/react/24/solid";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { Id, toast } from "react-toastify";
import { Address } from "viem";
import { parseAbiParameters, encodeAbiParameters, formatUnits } from "viem";
import {
  Allo,
  CVProposal,
  getMemberStrategyDocument,
  getMemberStrategyQuery,
  isMemberDocument,
  isMemberQuery,
  CVStrategy,
  RegistryCommunity,
  getMembersStrategyQuery,
} from "#/subgraph/.graphclient";
import { Divider } from "./Divider";
import { LoadingSpinner } from "./LoadingSpinner";
import { PoolGovernanceProps } from "./PoolGovernance";
import { ProposalCardProps, ProposalHandle } from "./ProposalCard";
import { ProposalsModalSupport } from "./ProposalsModalSupport";
import TooltipIfOverflow from "./TooltipIfOverflow";
import {
  Button,
  CheckSybil,
  InfoWrapper,
  Modal,
  ProposalCard,
} from "@/components";
import { QUERY_PARAMS } from "@/constants/query-params";
import { useCollectQueryParams } from "@/contexts/collectQueryParams.context";
import { usePubSubContext } from "@/contexts/pubsub.context";
import { useChainIdFromPath } from "@/hooks/useChainIdFromPath";
import useCheckAllowList from "@/hooks/useCheckAllowList";
import { useContractWriteWithConfirmations } from "@/hooks/useContractWriteWithConfirmations";
import { ConditionObject, useDisableButtons } from "@/hooks/useDisableButtons";
import { useOnchainProposalStatuses } from "@/hooks/useOnchainProposalStatus";
import { useSubgraphQuery } from "@/hooks/useSubgraphQuery";
import { useVisibleRefetch } from "@/hooks/useVisibleRefetch";
import {
  useAccount,
  useContractRead,
  usePublicClient,
} from "@/hooks/wagmiV2Compatibility";
import { readPoolConvictions } from "@/services/poolConvictionReads";
import { alloAbi, cvStrategyAbi, registryCommunityAbi } from "@/src/generated";
import { PoolTypes, ProposalStatus } from "@/types";
import { useErrorDetails } from "@/utils/getErrorName";
import { getMemberActivationState } from "@/utils/memberActivation";
import {
  bigIntMin,
  calculatePercentageBigInt,
  CV_SCALE_PRECISION,
  toBigInt,
} from "@/utils/numbers";
import {
  getPendingPoolGovernanceActivatedPoints,
  getPendingPoolGovernanceActivation,
} from "@/utils/optimisticMembers";
import { createProposalOptimisticProjector } from "@/utils/optimisticProposals";
import {
  canEditProposalSupport,
  canReleaseProposalSupport,
  planProposalAllocation,
  readProposalAllocation,
  type ProposalAllocation,
} from "@/utils/proposalAllocation";

// Types
export type ProposalInputItem = {
  proposalId: string;
  proposalNumber: number;
  value: bigint;
};

type SubmittedAllocationSnapshot = {
  targets: {
    proposalId: string;
    proposalNumber: string;
    amount: string;
  }[];
  deltas: {
    proposalNumber: string;
    deltaSupport: string;
  }[];
};

export type MemberStrategyData = getMembersStrategyQuery["memberStrategies"][0];

// export type Strategy = getStrategyByPoolQuery["cvstrategies"][number];
// export type Proposal = CVStrategy["proposals"][number];
export type StakesMemberType = NonNullable<isMemberQuery["member"]>["stakes"];

export type ProposalTypeVoter = CVProposal & {
  title: string;
  type: number;
  beneficiary: Address;
};

type Stats = {
  id: number;
  name: string;
  stat: number | undefined;
  className: string;
  info: string;
  symbol: string;
};

const votingPowerRegistryABI = [
  {
    stateMutability: "view",
    type: "function",
    inputs: [
      { name: "_member", internalType: "address", type: "address" },
      { name: "_strategy", internalType: "address", type: "address" },
    ],
    name: "getMemberPowerInStrategy",
    outputs: [{ name: "", internalType: "uint256", type: "uint256" }],
  },
] as const;

interface ProposalsProps {
  strategy: Pick<
    CVStrategy,
    "id" | "poolId" | "totalEffectiveActivePoints" | "sybil" | "isEnabled"
  > & {
    registryCommunity: Pick<RegistryCommunity, "id"> & {
      garden: Pick<RegistryCommunity["garden"], "decimals">;
    };
    proposals: Array<
      Pick<CVProposal, "proposalNumber" | "proposalStatus"> &
        ProposalCardProps["proposalData"]
    >;
    config: ProposalCardProps["strategyConfig"];
    title: string | undefined | null;
  } & PoolGovernanceProps["strategy"];
  alloInfo: Allo;
  poolToken?: {
    address: Address;
    symbol: string;
    decimals: number;
    balance: bigint;
    formatted: string;
  };
  communityAddress: Address;
  createProposalUrl: string;
  proposalType: number;
  minThGtTotalEffPoints: boolean;
}

export function Proposals({
  strategy,
  alloInfo,
  poolToken,
  communityAddress,
  createProposalUrl,
  minThGtTotalEffPoints,
}: ProposalsProps) {
  // State
  const [allocationView, setAllocationView] = useState(false);
  const [inputAllocatedTokens, setInputAllocatedTokens] = useState<bigint>(0n);
  const [inputs, setInputs] = useState<{ [key: string]: ProposalInputItem }>(
    {},
  );
  const inputsRef = useRef<{ [key: string]: ProposalInputItem }>({});
  const dirtyInputIdsRef = useRef<Set<string>>(new Set());
  const [stakedFilters, setStakedFilters] = useState<{
    [key: string]: ProposalInputItem;
  }>({});
  const submittedAllocationRef = useRef<SubmittedAllocationSnapshot | null>(
    null,
  );
  const [showManageSupportTooltip, setShowManageSupportTooltip] =
    useState(false);
  const proposalCardRefs = useRef<Map<string, ProposalHandle>>(new Map());
  const [liveConvictions, setLiveConvictions] = useState<
    Record<string, bigint>
  >({});
  const pendingConvictionsRef = useRef<Record<string, bigint>>({});
  const convictionFlushFrameRef = useRef<number | null>(null);

  // Hooks
  const { address: wallet } = useAccount();
  const { publishAfterIndexed, pendingIndexedPublishes } = usePubSubContext();
  const chainId = useChainIdFromPath();
  const publicClient = usePublicClient({ chainId: Number(chainId) });
  const onchainProposalStatuses = useOnchainProposalStatuses({
    strategyAddress: strategy.id as Address,
    proposals: strategy.proposals,
    chainId,
    enabled: !!strategy.id,
  });
  const allowList = (strategy?.config?.allowlist as Address[]) ?? [];
  const isAllowed = useCheckAllowList(allowList, wallet);

  const tokenDecimals = Number(strategy.registryCommunity.garden.decimals);
  const proposalOptimistic = useMemo(
    () => ({
      scope: { topic: "proposal" as const, containerId: strategy.id },
      apply: createProposalOptimisticProjector({
        strategyId: strategy.id,
        allocator: wallet,
      }),
    }),
    [strategy.id, wallet],
  );
  const queryClient = useQueryClient();
  const allocationQueryKey = [
    "proposalAllocation",
    chainId,
    strategy.id,
    wallet,
  ] as const;
  const {
    data: onchainAllocation,
    isError: allocationReadFailed,
    refetch: refreshAllocation,
  } = useQuery({
    queryKey: allocationQueryKey,
    queryFn: () => {
      if (!publicClient || !wallet) throw new Error("Wallet is unavailable.");
      return readProposalAllocation(
        publicClient,
        strategy.id as Address,
        wallet,
      );
    },
    enabled: allocationView && !!publicClient && !!wallet,
    refetchInterval: 60_000,
  });
  const allocation = allocationView ? onchainAllocation : undefined;
  const [isPreparingVote, setIsPreparingVote] = useState(false);
  const preparingVoteRef = useRef(false);
  const openAllocationScope =
    allocationView ? allocationQueryKey.join(":") : null;
  const allocationSession = useMemo(
    () => ({ scope: openAllocationScope }),
    [openAllocationScope],
  );
  const allocationSessionRef = useRef(allocationSession);
  allocationSessionRef.current = allocationSession;
  const searchParams = useCollectQueryParams();

  const proposalSectionRef = useRef<HTMLDivElement>(null);

  const makeRef = useCallback(
    (id: string) => (inst: ProposalHandle | null) => {
      if (inst) proposalCardRefs.current.set(id, inst);
      else proposalCardRefs.current.delete(id); // cleanup on unmount
    },
    [],
  );

  const flushPendingConvictions = useCallback(() => {
    convictionFlushFrameRef.current = null;
    const pendingUpdates = pendingConvictionsRef.current;
    pendingConvictionsRef.current = {};
    const pendingEntries = Object.entries(pendingUpdates);

    if (pendingEntries.length === 0) return;

    setLiveConvictions((prev) => {
      let changed = false;
      const next = { ...prev };

      for (const [id, conviction] of pendingEntries) {
        if (next[id] === conviction) continue;
        next[id] = conviction;
        changed = true;
      }

      return changed ? next : prev;
    });
  }, []);

  const scheduleConvictionFlush = useCallback(() => {
    if (convictionFlushFrameRef.current != null) return;
    convictionFlushFrameRef.current = requestAnimationFrame(
      flushPendingConvictions,
    );
  }, [flushPendingConvictions]);

  const handleConvictionUpdate = useCallback(
    (id: string, conviction: bigint) => {
      pendingConvictionsRef.current[id] = conviction;
      scheduleConvictionFlush();
    },
    [scheduleConvictionFlush],
  );

  useEffect(() => {
    return () => {
      if (convictionFlushFrameRef.current == null) return;
      cancelAnimationFrame(convictionFlushFrameRef.current);
    };
  }, []);

  // Queries
  const { data: memberData, error } = useSubgraphQuery<isMemberQuery>({
    query: isMemberDocument,
    variables: {
      me: wallet?.toLowerCase(),
      comm: strategy.registryCommunity.id.toLowerCase(),
    },
    changeScope: [
      {
        topic: "member",
        id: wallet,
        containerId: strategy.id,
      },
      {
        topic: "proposal",
        containerId: strategy.id,
        function: "allocate",
      },
    ],
    enabled: !!wallet && !!strategy.registryCommunity.id,
    optimistic: proposalOptimistic,
  });

  const { data: memberStrategyData } = useSubgraphQuery<getMemberStrategyQuery>(
    {
      query: getMemberStrategyDocument,
      variables: {
        member_strategy: `${wallet?.toLowerCase()}-${strategy.id.toLowerCase()}`,
      },
      changeScope: [
        {
          topic: "proposal",
          containerId: strategy.id,
          type: "update",
        },
        { topic: "member", id: wallet, containerId: strategy.id },
      ],
      enabled: !!wallet,
      optimistic: proposalOptimistic,
    },
  );

  const memberActivatedPointsFromSubgraph: bigint = BigInt(
    memberStrategyData?.memberStrategy?.activatedPoints ?? 0,
  );

  // Contract reads
  const { data: communityMemberPower } = useContractRead({
    address: communityAddress,
    abi: registryCommunityAbi,
    functionName: "memberPowerInStrategy",
    args: [strategy.id as Address, wallet as Address],
    chainId: chainId,
    enabled: !!wallet,
  });

  const { data: votingPowerRegistryAddress } = useContractRead({
    address: strategy.id as Address,
    abi: cvStrategyAbi,
    functionName: "votingPowerRegistry",
    chainId,
    enabled: !!strategy.id,
  });

  const {
    data: votingRegistryMemberPower,
    refetch: refetchVotingRegistryMemberPower,
  } = useContractRead({
    address: votingPowerRegistryAddress as Address,
    abi: votingPowerRegistryABI,
    functionName: "getMemberPowerInStrategy",
    args: [wallet as Address, strategy.id as Address],
    chainId,
    enabled: !!wallet && !!strategy.id && !!votingPowerRegistryAddress,
    watch: false,
  });
  const refreshVotingRegistryMemberPower = useVisibleRefetch(
    refetchVotingRegistryMemberPower,
    !!wallet && !!strategy.id && !!votingPowerRegistryAddress,
    `${chainId}:${wallet}:${strategy.id}:${votingPowerRegistryAddress}`,
  );

  // Derived state
  const isMemberCommunity =
    !!memberData?.member?.memberCommunity?.[0]?.isRegistered;
  const memberPower = votingRegistryMemberPower ?? communityMemberPower;
  const { memberActivatedStrategy: indexedMemberActivatedStrategy } =
    getMemberActivationState({
      memberPower,
      subgraphActivatedPoints: memberActivatedPointsFromSubgraph,
    });
  const pendingPoolGovernanceActivation = useMemo(
    () =>
      getPendingPoolGovernanceActivation(pendingIndexedPublishes, {
        chainId,
        strategyId: strategy.id,
        memberAddress: wallet,
      }),
    [chainId, pendingIndexedPublishes, strategy.id, wallet],
  );
  const pendingPoolGovernanceActivatedPoints = useMemo(
    () =>
      getPendingPoolGovernanceActivatedPoints(pendingIndexedPublishes, {
        chainId,
        strategyId: strategy.id,
        memberAddress: wallet,
      }),
    [chainId, pendingIndexedPublishes, strategy.id, wallet],
  );
  const memberVotingPower =
    memberPower != null && memberPower > 0n ? memberPower
    : memberActivatedPointsFromSubgraph > 0n ? memberActivatedPointsFromSubgraph
    : pendingPoolGovernanceActivatedPoints ?? 0n;
  const memberActivatedStrategy =
    pendingPoolGovernanceActivation ?? indexedMemberActivatedStrategy;
  const memberActivatedPoints = memberVotingPower;

  const proposalsWithResolvedStatus = useMemo(
    () =>
      strategy.proposals.map((proposal) => {
        const allocationStatus = allocation?.statuses.get(
          BigInt(proposal.proposalNumber),
        );
        const onchainStatus =
          (
            allocationStatus != null &&
            canReleaseProposalSupport(allocationStatus)
          ) ?
            allocationStatus
          : onchainProposalStatuses[proposal.id] ?? allocationStatus;
        if (
          onchainStatus == null ||
          onchainStatus === Number(proposal.proposalStatus)
        ) {
          return proposal;
        }

        return {
          ...proposal,
          proposalStatus: onchainStatus as typeof proposal.proposalStatus,
        };
      }),
    [allocation, onchainProposalStatuses, strategy.proposals],
  );

  const [sortedProposals, setSortedProposals] = useState(
    proposalsWithResolvedStatus,
  );

  const reservedSupport = useMemo(() => {
    if (allocation == null) return 0n;

    const proposalStatuses = new Map(
      proposalsWithResolvedStatus.map((proposal) => [
        BigInt(proposal.proposalNumber),
        Number(proposal.proposalStatus),
      ]),
    );
    let reserved = 0n;
    for (const [proposalId, stake] of allocation.stakes) {
      const status = proposalStatuses.get(proposalId);
      const onchainStatus = status ?? allocation.statuses.get(proposalId);
      if (onchainStatus != null && canReleaseProposalSupport(onchainStatus))
        continue;
      if (status == null || !canEditProposalSupport(status)) reserved += stake;
    }
    return reserved;
  }, [allocation, proposalsWithResolvedStatus]);

  useEffect(() => {
    const sorted = [...proposalsWithResolvedStatus].sort((a, b) => {
      const aConviction =
        proposalCardRefs.current.get(a.id)?.getProposalConviction()
          ?.conviction ?? BigInt(a.convictionLast);

      const bConviction =
        proposalCardRefs.current.get(b.id)?.getProposalConviction()
          ?.conviction ?? BigInt(b.convictionLast);

      return (
        aConviction < bConviction ? 1
        : aConviction > bConviction ? -1
        : 0
      );
    });

    setSortedProposals(sorted);
  }, [proposalsWithResolvedStatus]);

  // Effects
  useEffect(() => {
    if (error) {
      console.error("Error while fetching member data: ", error);
    }
  }, [error]);

  useEffect(() => {
    const stakesFiltered =
      memberData?.member?.stakes
        ?.filter(
          (stake) =>
            stake.proposal.strategy.id.toLowerCase() ===
            strategy.id.toLowerCase(),
        )
        .map((x) => ({ ...x, amount: BigInt(x.amount) })) ?? [];

    const totalActiveStaked = stakesFiltered.reduce((acc, curr) => {
      const proposalStatus =
        ProposalStatus[
          onchainProposalStatuses[curr.proposal.id] ??
            curr.proposal.proposalStatus
        ];
      const proposalEnded =
        proposalStatus !== "active" && proposalStatus !== "disputed";

      return proposalEnded ? acc : acc + curr.amount;
    }, 0n);

    const memberStakes: { [key: string]: ProposalInputItem } = {};
    stakesFiltered.forEach((item) => {
      memberStakes[item.proposal.id] = {
        proposalId: item.proposal.id,
        value: item.amount,
        proposalNumber: item.proposal.proposalNumber,
      };
    });

    if (process.env.NODE_ENV !== "production") {
      const supportSnapshot = stakesFiltered.map((stake) => ({
        proposalId: stake.proposal.id,
        proposalNumber: stake.proposal.proposalNumber,
        supportRaw: stake.amount.toString(),
        supportFormatted: formatUnits(stake.amount, tokenDecimals),
      }));
      console.info(
        "[Proposals][SupportSnapshot]",
        supportSnapshot.length ? supportSnapshot : (
          "No active support positions"
        ),
      );
    }

    if (!allocationView) {
      setInputAllocatedTokens(totalActiveStaked);
    }
    setStakedFilters(memberStakes);
  }, [
    allocationView,
    memberData?.member?.stakes,
    onchainProposalStatuses,
    strategy.id,
  ]);

  useEffect(() => {
    if (memberActivatedStrategy === false) {
      setAllocationView(false);
    }
  }, [memberActivatedStrategy]);

  useEffect(() => {
    dirtyInputIdsRef.current.clear();
  }, [openAllocationScope]);

  const disableManageSupportBtnCondition: ConditionObject[] = [
    {
      condition: !isMemberCommunity,
      message: "You need to join the community first",
    },
    {
      condition: !isAllowed,
      message: "You are not eligible to vote in this pool",
    },
    {
      condition: !memberActivatedStrategy,
      message: "You need to activate your governance first",
    },
  ];

  const disableManageSupportButton = disableManageSupportBtnCondition.some(
    (cond) => cond.condition,
  );

  const { tooltipMessage, isConnected, missmatchUrl } = useDisableButtons(
    disableManageSupportBtnCondition,
  );

  useEffect(() => {
    if (disableManageSupportButton) {
      // Used to dismiss the Manage support tooltip in case it was shown
      const handleClickOutside = () => {
        setShowManageSupportTooltip(false);
        document.removeEventListener("click", handleClickOutside);
      };
      document.addEventListener("click", handleClickOutside);

      return () => {
        document.removeEventListener("click", handleClickOutside);
      };
    }
  }, [disableManageSupportButton]);

  useEffect(() => {
    if (searchParams[QUERY_PARAMS.poolPage.allocationView] === "true") {
      if (!disableManageSupportButton && isConnected) {
        setAllocationView(true);
      } else {
        setShowManageSupportTooltip(true);
      }
    }
  }, [disableManageSupportButton, isConnected, searchParams]);

  useEffect(() => {
    if (
      searchParams[QUERY_PARAMS.poolPage.allocationView] !== undefined &&
      proposalSectionRef.current
    ) {
      const elementTop =
        proposalSectionRef.current.getBoundingClientRect().top + window.scrollY;
      window.scrollTo({
        top: elementTop - 150,
        behavior: "smooth",
      });
    }
  }, [proposalSectionRef.current, searchParams]);

  useEffect(() => {
    if (sortedProposals == null) return;

    const currentInputs = inputsRef.current;
    const newInputs: { [key: string]: ProposalInputItem } = {};

    sortedProposals.forEach(({ id, proposalNumber, proposalStatus }) => {
      const proposalEnded = !canEditProposalSupport(Number(proposalStatus));
      if (proposalEnded) dirtyInputIdsRef.current.delete(id);
      const currentInput = currentInputs[id];
      const shouldPreserveDraft =
        allocationView &&
        !proposalEnded &&
        currentInput != null &&
        dirtyInputIdsRef.current.has(id);

      newInputs[id] = {
        proposalId: id,
        value:
          shouldPreserveDraft ? currentInput.value
          : proposalEnded ? 0n
          : allocation != null ?
            allocation.stakes.get(BigInt(proposalNumber)) ?? 0n
          : stakedFilters[id]?.value ?? 0n,
        proposalNumber,
      };
    });
    const initialActiveAllocation = Object.values(newInputs).reduce(
      (acc, input) => acc + input.value,
      reservedSupport,
    );

    inputsRef.current = newInputs;
    setInputs(newInputs);
    setInputAllocatedTokens(initialActiveAllocation);
  }, [
    allocation,
    allocationView,
    reservedSupport,
    sortedProposals,
    stakedFilters,
  ]);

  const calculateTotalTokens = (exceptProposalId?: string) => {
    const currentInputs = inputsRef.current;
    if (!Object.keys(currentInputs).length) {
      console.error("Inputs not yet computed");
      return 0n;
    }
    return Object.values(currentInputs).reduce((acc, curr) => {
      if (
        exceptProposalId !== undefined &&
        exceptProposalId === curr.proposalId
      ) {
        return acc;
      } else {
        return acc + curr.value;
      }
    }, reservedSupport);
  };

  const inputHandler = (proposalId: string, value: bigint) => {
    if (preparingVoteRef.current) return;
    const currentPoints = calculateTotalTokens(proposalId);

    const maxAllowableValue =
      memberActivatedPoints > currentPoints ?
        memberActivatedPoints - currentPoints
      : 0n;
    const minValue = bigIntMin(value, maxAllowableValue);

    const input = inputsRef.current[proposalId];
    if (input == null) return;
    if (
      minValue === (allocation?.stakes.get(BigInt(input.proposalNumber)) ?? 0n)
    ) {
      dirtyInputIdsRef.current.delete(proposalId);
    } else {
      dirtyInputIdsRef.current.add(proposalId);
    }

    const nextInputs = {
      ...inputsRef.current,
      [proposalId]: {
        ...input,
        value: minValue,
      },
    };
    inputsRef.current = nextInputs;
    setInputs(nextInputs);
    setInputAllocatedTokens(currentPoints + minValue);
  };

  const toastId = useRef<Id | null>(null);

  // Contract interaction
  const {
    writeAsync: writeAllocate,
    error: errorAllocate,
    isLoading: isAllocateLoading,
  } = useContractWriteWithConfirmations({
    address: alloInfo.id as Address,
    abi: alloAbi,
    functionName: "allocate",
    contractName: "Allo",
    fallbackErrorMessage: "Error allocating points, please report a bug.",
    onSuccess: () => {
      setAllocationView(false);
    },
    onConfirmations: (receipt) => {
      refreshVotingRegistryMemberPower();
      void queryClient.invalidateQueries({
        queryKey: allocationQueryKey,
        exact: true,
      });
      const submittedAllocation = submittedAllocationRef.current;
      publishAfterIndexed(
        receipt,
        {
          topic: "proposal",
          type: "update",
          containerId: strategy.id,
          function: "allocate",
          chainId,
        },
        submittedAllocation && wallet ?
          {
            optimistic: {
              kind: "proposal-allocation",
              strategyId: strategy.id,
              allocator: wallet,
              targets: submittedAllocation.targets,
              deltas: submittedAllocation.deltas,
            },
          }
        : undefined,
      );
      if (toastId.current != null) {
        toast.dismiss(toastId.current);
        toastId.current = null;
      }
    },
  });

  const submit = async () => {
    if (
      !memberActivatedStrategy ||
      !publicClient ||
      !wallet ||
      openAllocationScope == null
    )
      return;
    if (preparingVoteRef.current || isAllocateLoading) return;

    const currentInputs = inputsRef.current;
    const edits = new Map<bigint, bigint>();
    for (const id of dirtyInputIdsRef.current) {
      const input = currentInputs[id];
      if (input != null) edits.set(BigInt(input.proposalNumber), input.value);
    }

    preparingVoteRef.current = true;
    setIsPreparingVote(true);
    try {
      const [latestAllocation, latestPower] = await Promise.all([
        readProposalAllocation(publicClient, strategy.id as Address, wallet, [
          ...edits.keys(),
        ]),
        votingPowerRegistryAddress != null ?
          refetchVotingRegistryMemberPower().then(
            (result: { data?: bigint }) => result.data ?? memberActivatedPoints,
          )
        : memberActivatedPoints,
      ]);
      if (allocationSessionRef.current !== allocationSession) return;

      queryClient.setQueryData<ProposalAllocation>(
        allocationQueryKey,
        (previous) =>
          (
            previous != null &&
            previous.blockNumber > latestAllocation.blockNumber
          ) ?
            previous
          : latestAllocation,
      );

      if (
        [...edits.keys()].some((id) => {
          const status = latestAllocation.statuses.get(id);
          return status == null || !canEditProposalSupport(status);
        })
      ) {
        toast.error(
          "A proposal you edited is no longer open for voting. Review your allocation and submit again.",
        );
        return;
      }

      const { total, targets, deltas } = planProposalAllocation(
        latestAllocation,
        edits,
      );
      if (total > latestPower) {
        toast.error(
          "Your allocation is above your current on-chain voting power. Review your allocation and try again.",
        );
        return;
      }
      if (deltas.length === 0) return;

      const proposalsByNumber = new Map(
        Object.values(currentInputs).map((input) => [
          BigInt(input.proposalNumber),
          input,
        ]),
      );
      submittedAllocationRef.current = {
        targets: Array.from(targets, ([proposalId, amount]) => ({
          proposalId:
            proposalsByNumber.get(proposalId)?.proposalId ??
            `${strategy.id}-${proposalId}`,
          proposalNumber: proposalId.toString(),
          amount: amount.toString(),
        })),
        deltas: deltas.map(({ proposalId, deltaSupport }) => ({
          proposalNumber: proposalId.toString(),
          deltaSupport: deltaSupport.toString(),
        })),
      };
      await writeAllocate({
        account: wallet,
        args: [
          BigInt(strategy.poolId),
          encodeAbiParameters(
            parseAbiParameters("(uint256 proposalId, int256 deltaSupport)[]"),
            [deltas],
          ),
        ],
      }).catch(() => {
        // The write hook handles simulation and wallet errors.
      });
    } catch (readError) {
      console.error("Failed to read current voting support", readError);
      toast.error("Could not refresh your on-chain voting support. Try again.");
    } finally {
      preparingVoteRef.current = false;
      setIsPreparingVote(false);
    }
  };

  const hasAllocationChanges =
    allocation != null &&
    (Object.values(inputs ?? {}).some(
      (input) =>
        dirtyInputIdsRef.current.has(input.proposalId) &&
        input.value !==
          (allocation.stakes.get(BigInt(input.proposalNumber)) ?? 0n),
    ) ||
      [...allocation.statuses].some(
        ([id, status]) =>
          allocation.stakes.has(id) && canReleaseProposalSupport(status),
      ));

  useErrorDetails(errorAllocate, "errorAllocate");

  // Computed values
  const memberSupportedProposalsPct = calculatePercentageBigInt(
    inputAllocatedTokens,
    memberActivatedPoints,
  );

  const totalEffectiveActivePoints = toBigInt(
    strategy.totalEffectiveActivePoints,
  );
  const effectiveTotalActivePoints =
    (
      pendingPoolGovernanceActivation === true &&
      memberActivatedPointsFromSubgraph === 0n &&
      memberVotingPower > 0n
    ) ?
      totalEffectiveActivePoints + memberVotingPower
    : totalEffectiveActivePoints;
  const withEffectiveActivePoints = useCallback(
    <T extends ProposalCardProps["proposalData"]>(proposalData: T): T => {
      const proposalTotalEffectiveActivePoints = toBigInt(
        proposalData.strategy?.totalEffectiveActivePoints,
      );
      if (effectiveTotalActivePoints <= proposalTotalEffectiveActivePoints) {
        return proposalData;
      }

      return {
        ...proposalData,
        strategy: {
          ...proposalData.strategy,
          totalEffectiveActivePoints: effectiveTotalActivePoints.toString(),
        },
      };
    },
    [effectiveTotalActivePoints],
  );
  const memberPoolWeight =
    memberVotingPower > 0n && effectiveTotalActivePoints > 0n ?
      calculatePercentageBigInt(memberVotingPower, effectiveTotalActivePoints)
    : undefined;

  const calcPoolWeightUsed =
    memberPoolWeight != null ?
      (number: number) => {
        if (memberPoolWeight == 0) return 0;
        return ((number / 100) * memberPoolWeight).toFixed(2);
      }
    : undefined;

  const poolWeightClassName = `${
    calcPoolWeightUsed?.(memberSupportedProposalsPct) === memberPoolWeight ?
      "bg-secondary-soft text-secondary-content"
    : "bg-primary-soft text-primary-content"
  }`;

  const stats: Stats[] = [
    {
      id: 1,
      name: "Your Voting Power",
      stat: memberPoolWeight,
      className: poolWeightClassName,
      info: "Your total Voting Power (VP) in this pool, out of 100. Represents how much support you can allocate to proposals.",
      symbol: "VP",
    },
    {
      id: 2,
      name: "Voting Power Used",
      stat: memberSupportedProposalsPct,
      className: `${
        memberSupportedProposalsPct >= 100 ?
          "bg-secondary-content text-secondary-soft border-secondary-content"
        : "bg-primary-content text-primary-soft border-primary-content"
      }`,
      info: "Voting Power Allocated to Proposals",
      symbol: "%",
    },
  ];

  // STATUS MAP — número → string para UI
  const handleDownloadCVResults = async () => {
    if (!publicClient) return;

    const showThreshold =
      PoolTypes[strategy.config.proposalType] !== "signaling";
    const results = await readPoolConvictions(
      publicClient,
      strategy.id as Address,
      activeOrDisputedProposals.map((proposal) => ({
        proposalNumber: BigInt(proposal.proposalNumber),
        requestedAmount: BigInt(proposal.requestedAmount),
        // The CSV uses the proposal-specific threshold returned by getProposal.
        readThreshold: false,
      })),
    );
    let headers = [
      "Proposal ID",
      "Proposal Name",
      "Support",
      "Support VP",
      "Conviction",
      "Conviction VP",
      "Threshold",
      "Recipient Address",
    ];

    const decay = BigInt(strategy.config.decay);
    const precision = BigInt(CV_SCALE_PRECISION);
    const proposalConvictionMap = Object.fromEntries(
      activeOrDisputedProposals.map((proposal, index) => {
        const { conviction, proposal: details, totalPoints } = results[index];
        const values =
          details.status === "success" ?
            (details.result as readonly bigint[])
          : undefined;
        const activePoints =
          totalPoints?.status === "success" ?
            (totalPoints.result as bigint)
          : effectiveTotalActivePoints;
        const maxSupply =
          totalPoints?.status === "success" && decay < precision ?
            (activePoints * precision) / (precision - decay)
          : BigInt(proposal.strategy.maxCVSupply);
        return [
          proposal.id,
          {
            conviction:
              conviction.status === "success" ?
                (conviction.result as bigint)
              : BigInt(proposal.convictionLast),
            support: calculatePercentageBigInt(
              values?.[4] ?? BigInt(proposal.stakedAmount),
              activePoints,
            ),
            threshold:
              showThreshold && values?.[8] != null ?
                calculatePercentageBigInt(values[8], maxSupply)
              : 0,
          },
        ];
      }),
    );

    const totalSupport = Object.values(proposalConvictionMap).reduce(
      (acc, proposal) => acc + proposal.support || 0,
      0,
    );

    const totalConviction = Object.values(proposalConvictionMap).reduce(
      (acc, proposal) => acc + proposal.conviction || 0n,
      0n,
    );

    let rows = activeOrDisputedProposals.map((p) => {
      const proposalNumber = p.proposalNumber;
      const proposalTitle = `"${
        p.metadata?.title?.replace(/"/g, '""') ?? "Untitled"
      }"`; // Escape quotes in title
      const beneficiary = p.beneficiary;
      const support = formatUnits(p.stakedAmount, tokenDecimals);
      const supportPercent =
        totalSupport > 0 ?
          ((proposalConvictionMap[p.id]?.support || 0) / totalSupport) * 100 +
          "VP"
        : "0 VP";
      const conviction = formatUnits(
        proposalConvictionMap[p.id]?.conviction || 0n,
        tokenDecimals,
      );
      const convictionPercent =
        calculatePercentageBigInt(
          proposalConvictionMap[p.id]?.conviction || 0n,
          totalConviction,
        ) + "VP";
      const threshold = proposalConvictionMap[p.id]?.threshold || 0;
      return [
        proposalNumber,
        proposalTitle,
        support,
        supportPercent,
        conviction,
        convictionPercent,
        threshold,
        beneficiary,
      ];
    });

    // Remove last 2 column if pool is signaling
    if (PoolTypes[strategy.config.proposalType] === "signaling") {
      headers = headers.slice(0, -2);
      rows = rows.map((row) => row.slice(0, -2));
    }

    const csvContent = [headers, ...rows].map((e) => e.join(",")).join("\n");

    const blob = new Blob([csvContent], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    const fileName =
      strategy.title ?
        `conviction_results_pool_${strategy.title}.csv`
      : "conviction_results_pool.csv";
    link.setAttribute("download", fileName);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const activeOrDisputedProposals = sortedProposals.filter(
    (x) =>
      ProposalStatus[x.proposalStatus] === "active" ||
      ProposalStatus[x.proposalStatus] === "disputed",
  );

  const allocationProposals =
    allocation != null ? activeOrDisputedProposals : [];

  const STATUS_LABELS: Record<number, string> = {
    0: "inactive",
    1: "active",
    2: "paused",
    3: "cancelled",
    4: "executed",
    5: "disputed",
    6: "rejected",
  };

  const proposalsCountByStatus = {
    all: sortedProposals.length,
    ...Object.values(STATUS_LABELS).reduce(
      (acc, statusName) => {
        acc[statusName] = sortedProposals.filter(
          (p) => STATUS_LABELS[Number(p.proposalStatus)] === statusName,
        ).length;
        return acc;
      },
      {} as Record<string, number>,
    ),
    active: sortedProposals.filter((p) =>
      [1, 5].includes(Number(p.proposalStatus)),
    ).length,
    // "closed" filter groups both cancelled (3) and rejected (6) proposals
    closed: sortedProposals.filter((p) =>
      (CLOSED_STATUSES as readonly number[]).includes(Number(p.proposalStatus)),
    ).length,
  };

  const {
    filter,
    setFilter,
    sortBy: sortBy,
    setSortBy: setSortBy,
    filtered: filteredAndSorted,
  } = useProposalFilter(sortedProposals, liveConvictions);
  const selectedFilterTitle =
    filter == null || filter === "all" ?
      "All Proposals"
    : `${filter.charAt(0).toUpperCase()}${filter.slice(1)} Proposals`;

  const proposalsDebugState = useMemo(() => {
    if (process.env.NODE_ENV === "production") {
      return null;
    }

    return {
      strategyId: strategy.id,
      proposalCount: strategy.proposals.length,
      sortedProposalCount: sortedProposals.length,
      filteredProposalCount: filteredAndSorted.length,
      activeOrDisputedProposalCount: activeOrDisputedProposals.length,
      proposalCardRefCount: proposalCardRefs.current.size,
      inputsIsNull: inputs == null,
      inputCount: inputs != null ? Object.keys(inputs).length : 0,
      allocationView,
      isMemberCommunity,
      memberActivatedStrategy,
      memberActivatedPoints: memberActivatedPoints.toString(),
      memberStakeCount: memberData?.member?.stakes?.length ?? 0,
      pendingOptimisticCount: pendingIndexedPublishes.filter(
        (record) =>
          record.chainId === Number(chainId) &&
          record.optimistic != null &&
          "strategyId" in record.optimistic &&
          record.optimistic.strategyId.toLowerCase() ===
            strategy.id.toLowerCase(),
      ).length,
    };
  }, [
    activeOrDisputedProposals.length,
    allocationView,
    chainId,
    filteredAndSorted.length,
    inputs,
    isMemberCommunity,
    memberActivatedPoints,
    memberActivatedStrategy,
    memberData?.member?.stakes?.length,
    pendingIndexedPublishes,
    sortedProposals.length,
    strategy.id,
    strategy.proposals.length,
  ]);

  useEffect(() => {
    if (proposalsDebugState == null) {
      return;
    }
    (
      window as typeof window & {
        __PROPOSALS_DEBUG?: NonNullable<typeof proposalsDebugState>;
      }
    ).__PROPOSALS_DEBUG = proposalsDebugState;
    console.info("[Proposals] render checkpoint", proposalsDebugState);
  }, [proposalsDebugState]);

  return (
    <>
      {/* Proposals section */}
      <div className="flex flex-col gap-4 sm:gap-8 section-layout">
        <header
          ref={proposalSectionRef}
          className={`flex gap-6 ${
            sortedProposals.length === 0 ?
              "flex-col items-start justify-start"
            : "flex-col sm:flex-row items-center justify-between "
          }`}
        >
          <h3 className="text-left  w-full sm:w-auto">Proposals</h3>

          {strategy.isEnabled &&
            (strategy.proposals.length === 0 ?
              <div className="section-layout text-center py-12  w-full flex flex-col items-center justify-center !shadow-none">
                <div className="w-12 h-12 bg-primary rounded-full flex items-center justify-center mx-auto mb-4">
                  <HandRaisedIcon className="w-6 h-5 sm:w-6 sm:h-6 text-neutral-soft-content" />
                </div>
                <h6 className="mb-4 text-neutral-soft-content">
                  No proposals yet
                </h6>
                <h6 className="text-neutral-soft-content text-center mb-4">
                  Submit the first proposal to kickstart pool governance.
                </h6>
                <Link href={createProposalUrl}>
                  <Button
                    btnStyle="filled"
                    icon={<PlusIcon height={24} width={24} />}
                    disabled={
                      !isConnected || missmatchUrl || !isMemberCommunity
                    }
                    tooltip={tooltipMessage}
                    testId="btn-add-proposal"
                  >
                    Add New Proposal
                  </Button>
                </Link>
              </div>
            : !allocationView && (
                <>
                  <div className="flex w-full sm:w-auto flex-wrap sm:items-center justify-center gap-2 ">
                    {/* Manage Support */}
                    {activeOrDisputedProposals.length > 0 && (
                      <Button
                        btnStyle="ghost"
                        color="primary"
                        tooltip="Download proposals conviction results (CSV)"
                        forceShowTooltip={true}
                        icon={<ArrowDownTrayIcon className="w-6 h-6" />}
                        onClick={handleDownloadCVResults}
                      >
                        Export
                      </Button>
                    )}

                    {strategy.isEnabled && (
                      <Link
                        href={createProposalUrl}
                        className="flex items-center justify-center w-full sm:w-auto"
                      >
                        <Button
                          btnStyle="filled"
                          icon={<PlusIcon height={24} width={24} />}
                          disabled={
                            !isConnected || missmatchUrl || !isMemberCommunity
                          }
                          tooltip={tooltipMessage}
                          className="!w-full sm:!w-auto"
                          testId="btn-add-proposal"
                        >
                          Add New Proposal
                        </Button>
                      </Link>
                    )}

                    <div
                      onMouseLeave={() => setShowManageSupportTooltip(false)}
                      className=" w-full sm:w-auto"
                    >
                      <CheckSybil
                        strategy={strategy}
                        enableCheck={strategy.sybil?.type === "Passport"}
                      >
                        <Button
                          testId="btn-vote-on-proposals"
                          icon={
                            <AdjustmentsHorizontalIcon height={24} width={24} />
                          }
                          className="!w-full sm:!w-auto"
                          onClick={() => {
                            if (!allocationView && votingPowerRegistryAddress)
                              refreshVotingRegistryMemberPower();
                            setAllocationView((prev) => !prev);
                          }}
                          popTooltip={showManageSupportTooltip}
                          disabled={
                            !isConnected ||
                            missmatchUrl ||
                            !memberActivatedStrategy ||
                            !isAllowed
                          }
                          tooltip={tooltipMessage}
                        >
                          Vote on Proposals
                        </Button>
                      </CheckSybil>
                    </div>
                  </div>
                </>
              ))}
        </header>

        {sortedProposals.length > 0 && <Divider className="sm:hidden" />}

        {sortedProposals.length > 0 && (
          <ProposalFiltersUI
            filter={filter}
            setFilter={setFilter}
            sortBy={sortBy}
            setSortBy={setSortBy}
            poolType={strategy?.config?.proposalType}
            counts={proposalsCountByStatus}
            disableSort={filteredAndSorted.length === 0}
          />
        )}

        {sortedProposals.length !== 0 && filteredAndSorted.length === 0 ?
          <div className="flex flex-col items-center justify-center text-center">
            <p className="text-neutral-soft-content text-xs sm:text-sm text-center">
              There are no {filter && filter} proposals at the moment.
            </p>
          </div>
        : <>
            {strategy.proposals.length !== 0 && (
              <h6 className="text-left w-full pl-1 sm:-my-4 text-neutral-soft-content">
                {selectedFilterTitle}
              </h6>
            )}
            {filteredAndSorted.map((proposalData) => {
              const displayProposalData =
                withEffectiveActivePoints(proposalData);
              return (
                <Fragment key={proposalData.proposalNumber}>
                  <ProposalCard
                    ref={makeRef(displayProposalData.id)}
                    proposalData={displayProposalData}
                    poolAddress={strategy.id}
                    strategyConfig={strategy.config}
                    inputData={inputs[displayProposalData.id]}
                    stakedFilter={stakedFilters[displayProposalData.id]}
                    isAllocationView={allocationView}
                    memberActivatedPoints={memberActivatedPoints}
                    memberPoolWeight={memberPoolWeight}
                    executeDisabled={
                      displayProposalData.proposalStatus == 4 ||
                      !isConnected ||
                      missmatchUrl
                    }
                    poolToken={poolToken}
                    tokenDecimals={tokenDecimals}
                    alloInfo={alloInfo}
                    inputHandler={inputHandler}
                    communityToken={strategy.registryCommunity.garden}
                    isPoolEnabled={strategy.isEnabled}
                    minThGtTotalEffPoints={minThGtTotalEffPoints}
                    onConvictionUpdate={handleConvictionUpdate}
                  />
                </Fragment>
              );
            })}
          </>
        }

        {/* Modal Manage Support section */}
        {inputs != null ?
          allocationView && (
            <Modal
              isOpen={allocationView}
              onClose={() => setAllocationView(false)}
              size="extra-large"
              title="Vote on Proposals"
            >
              <div className="flex flex-col gap-4">
                <UserAllocationStats stats={stats} />
                {allocationReadFailed && allocation == null && (
                  <Button onClick={() => void refreshAllocation()}>
                    Retry loading on-chain voting support
                  </Button>
                )}
                {!allocationReadFailed && allocation == null && (
                  <LoadingSpinner />
                )}
                {allocation != null &&
                  activeOrDisputedProposals.length === 0 && (
                    <div className="flex flex-col items-center justify-center text-center my-4">
                      <p className="text-neutral-soft-content text-sm">
                        There are currently no active or disputed proposals to
                        vote on.
                      </p>
                    </div>
                  )}

                {allocationProposals.map((proposalData) => {
                  const displayProposalData =
                    withEffectiveActivePoints(proposalData);
                  return (
                    <Fragment key={displayProposalData.id}>
                      <ProposalsModalSupport
                        proposalData={displayProposalData}
                        strategyConfig={strategy.config}
                        inputData={inputs[displayProposalData.id]}
                        isAllocationView={allocationView}
                        memberActivatedPoints={memberActivatedPoints}
                        memberPoolWeight={memberPoolWeight}
                        executeDisabled={
                          displayProposalData.proposalStatus === 4 ||
                          !isConnected ||
                          missmatchUrl
                        }
                        poolToken={poolToken}
                        tokenDecimals={tokenDecimals}
                        alloInfo={alloInfo}
                        inputHandler={inputHandler}
                        communityToken={strategy.registryCommunity.garden}
                        isPoolEnabled={strategy.isEnabled}
                        minThGtTotalEffPoints={minThGtTotalEffPoints}
                        poolAddress={strategy.id}
                      />
                    </Fragment>
                  );
                })}

                {strategy.isEnabled &&
                  allocationView &&
                  allocation != null &&
                  (activeOrDisputedProposals.length > 0 ||
                    hasAllocationChanges) && (
                    <>
                      <div className="flex justify-end gap-4">
                        <Button
                          onClick={submit}
                          isLoading={isPreparingVote || isAllocateLoading}
                          disabled={
                            isPreparingVote ||
                            isAllocateLoading ||
                            !memberActivatedStrategy ||
                            !hasAllocationChanges
                          }
                          tooltip={
                            !memberActivatedStrategy ?
                              "You need to activate your governance first"
                            : "Make changes in proposals support first"
                          }
                          tooltipDesktopSide="tooltip-left"
                          className="!w-full sm:!w-auto"
                        >
                          Submit your vote
                        </Button>
                      </div>
                      <div />
                    </>
                  )}
              </div>
            </Modal>
          )
        : <LoadingSpinner />}
      </div>
    </>
  );
}

// Statuses that are grouped under the "closed" filter (cancelled=3, rejected=6)
const CLOSED_STATUSES = [3, 6] as const;

export function useProposalFilter<
  T extends {
    proposalStatus: string | number;
    createdAt?: string | number;
    stakedAmount?: string | number;
    requestedAmount?: string | number;
    convictionLast?: string | number;
    id: string;
  },
>(proposals: T[], liveConvictions?: Record<string, bigint>) {
  const toSortableBigInt = (value?: string | number) => {
    if (typeof value === "number") return BigInt(value);
    if (typeof value === "string") {
      try {
        return BigInt(value);
      } catch {
        return 0n;
      }
    }
    return 0n;
  };

  //
  // FILTER
  //
  type FilterType = "all" | "active" | "closed" | "executed" | null;

  const [filter, setFilter] = useState<FilterType>("active");

  const [isPending, startTransition] = useTransition();

  const FILTER_STATUS: Record<Exclude<FilterType, null>, number | number[]> = {
    all: 0,
    active: [1, 5],
    closed: [...CLOSED_STATUSES],
    executed: 4,
  };

  const filteredProposals = useMemo(() => {
    if (!filter || filter == "all") return proposals;

    const status = FILTER_STATUS[filter];
    const allowedStatuses = Array.isArray(status) ? status : [status];
    return proposals.filter((p) =>
      allowedStatuses.includes(Number(p.proposalStatus)),
    );
  }, [filter, proposals]);

  //
  // SORT
  //
  type SortType =
    | "newest"
    | "oldest"
    | "mostSupported"
    | "mostRequested"
    | "mostConviction"
    | null;

  const [sortBy, setSortBy] = useState<SortType>("mostConviction");
  const [hasManualSortSelection, setHasManualSortSelection] = useState(false);

  const filteredAndSorted = useMemo(() => {
    if (!sortBy) return filteredProposals;

    const list = [...filteredProposals];
    switch (sortBy) {
      case "newest":
        return list.sort((a, b) => Number(b.createdAt) - Number(a.createdAt));

      case "oldest":
        return list.sort((a, b) => Number(a.createdAt) - Number(b.createdAt));

      case "mostSupported":
        return list.sort((a, b) => {
          const aStaked = toSortableBigInt(a.stakedAmount);
          const bStaked = toSortableBigInt(b.stakedAmount);
          return (
            aStaked < bStaked ? 1
            : aStaked > bStaked ? -1
            : 0
          );
        });

      case "mostRequested":
        return list.sort((a, b) => {
          const aRequested = toSortableBigInt(a.requestedAmount);
          const bRequested = toSortableBigInt(b.requestedAmount);
          return (
            aRequested < bRequested ? 1
            : aRequested > bRequested ? -1
            : 0
          );
        });

      case "mostConviction":
        return list.sort((a, b) => {
          const aConviction =
            liveConvictions?.[a.id] ?? toSortableBigInt(a.convictionLast);
          const bConviction =
            liveConvictions?.[b.id] ?? toSortableBigInt(b.convictionLast);

          return (
            aConviction < bConviction ? 1
            : aConviction > bConviction ? -1
            : 0
          );
        });

      default:
        return list;
    }
  }, [filteredProposals, sortBy, liveConvictions]);

  // Wrapped setters with loading state
  const setFilterWithLoading = (newFilter: FilterType) => {
    startTransition(() => {
      setFilter(newFilter);
      if (hasManualSortSelection) return;

      if (newFilter === "all") {
        setSortBy("newest");
      } else if (newFilter === "active") {
        setSortBy("mostConviction");
      } else if (newFilter === "closed" || newFilter === "executed") {
        setSortBy("newest");
      }
    });
  };

  const setSortByWithLoading = (newSort: SortType) => {
    startTransition(() => {
      setHasManualSortSelection(true);
      setSortBy(newSort);
    });
  };

  return {
    filter,
    setFilter: setFilterWithLoading,
    sortBy: sortBy,
    setSortBy: setSortByWithLoading,
    filtered: filteredAndSorted,
    loading: isPending,
  };
}

function ProposalFiltersUI({
  filter,
  setFilter,
  sortBy,
  setSortBy,
  poolType,
  counts,
  disableSort,
}: {
  filter: string | null;
  setFilter: (v: any) => void;
  sortBy: string | null;
  setSortBy: (v: any) => void;
  poolType: number;
  counts: Record<string, number>;
  disableSort: boolean;
}) {
  const FILTERS = useMemo(() => {
    const allFilters = ["all", "active", "executed", "closed"];

    // Only funding pools have a separate executed proposal state in filters.
    return PoolTypes[poolType] !== "funding" ?
        allFilters.filter((f) => f !== "executed")
      : allFilters;
  }, [poolType]);

  const SORT_OPTIONS = useMemo(() => {
    const options = [
      { key: "newest", label: "Newest first", icon: ArrowUpIcon },
      { key: "oldest", label: "Oldest first", icon: ArrowDownIcon },
      { key: "mostSupported", label: "Most Supported", icon: UsersIcon },
      { key: "mostConviction", label: "Most Conviction", icon: Battery50Icon },
      {
        key: "mostRequested",
        label: "Highest Requested",
        icon: CurrencyDollarIcon,
      },
    ];

    // Only funding pools support sorting by requested amount.
    return PoolTypes[poolType] !== "funding" ?
        options.filter((opt) => opt.key !== "mostRequested")
      : options;
  }, [poolType]);

  // Rest of your code remains the same...;

  const currentSortOption = SORT_OPTIONS.find((o) => o.key === sortBy);
  const CurrentIcon = currentSortOption?.icon;
  const [isSortDropdownLocked, setIsSortDropdownLocked] = useState(false);
  const FILTER_BADGE_STYLES: Record<string, string> = {
    all: "bg-tertiary-soft text-tertiary-content dark:bg-tertiary-dark",
    active: "bg-primary-soft text-primary-content dark:bg-primary-soft-dark",
    executed: "bg-tertiary-soft dark:bg-tertiary-dark text-tertiary-content",
    closed: "bg-danger-soft text-danger-content dark:bg-danger-soft-dark",
  };

  return (
    <div className="w-full min-w-0 flex flex-col lg:flex-row justify-between bg-neutral rounded-2xl items-stretch lg:items-center gap-2 lg:gap-4">
      {/* FILTERS */}
      <div className="min-w-0 flex gap-2 lg:gap-2 overflow-x-auto sm:overflow-visible pb-1 sm:pb-0 sm:justify-between  sm:flex-wrap items-center">
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            className={`shrink-0 rounded-full px-3 py-1.5 font-semibold border transition-all duration-150 ease-out flex items-center ${
              filter === f ?
                `${FILTER_BADGE_STYLES[f]} border-transparent`
              : "bg-transparent border-neutral-soft-content/30 text-neutral-soft-content hover:border-neutral-soft-content hover:text-primary-content"
            }`}
          >
            <span className="capitalize inline-flex items-center gap-1 text-sm sm:text-md">
              {filter === f && <CheckIcon className="h-3.5 w-3.5" />}
              {f}
            </span>
            <span className="ml-1 opacity-80 text-xs sm:text-sm">
              ({counts[f] ?? 0})
            </span>
          </button>
        ))}
      </div>

      <Divider className="sm:hidden my-2 sm:my-0" />

      {/* SORT DROPDOWN */}
      <div className="w-full min-w-0 lg:w-fit flex justify-between items-center ">
        <div className="w-[70px]  flex items-start justify-center">
          <p className="text-sm text-neutral-soft-content mb-1 sm:mb-0">
            Sort by
          </p>
        </div>
        <div
          className={`dropdown dropdown-start w-full min-w-0 relative group ${disableSort ? "pointer-events-none" : "dropdown-hover"}`}
          onMouseLeave={() => setIsSortDropdownLocked(false)}
        >
          <button
            tabIndex={0}
            type="button"
            disabled={disableSort}
            title={disableSort ? "No proposals to sort" : undefined}
            className={`text-sm flex gap-2 items-center w-full lg:w-[215px] px-3.5 py-2 rounded-lg ${
              disableSort ?
                "bg-neutral text-neutral-soft-content cursor-not-allowed opacity-70"
              : "text-primary-content bg-primary-soft dark:bg-primary"
            }`}
          >
            {CurrentIcon && <CurrentIcon className="w-4 h-4" />}
            {currentSortOption?.label}
          </button>

          <ul
            className={`dropdown-content menu bg-primary rounded-md z-50 shadow w-full lg:w-[215px] ${
              isSortDropdownLocked || disableSort ? "hidden" : (
                "hidden group-hover:flex group-focus-within:flex"
              )
            }`}
          >
            {SORT_OPTIONS.map((option) => {
              const Icon = option.icon;

              return (
                <li
                  tabIndex={0}
                  key={option.key}
                  className="cursor-pointer flex justify-between items-start text-xs dark:hover:bg-hover-content rounded-md"
                >
                  <Button
                    btnStyle="ghost"
                    color="primary"
                    type="button"
                    className="!w-full !justify-start "
                    onClick={() => {
                      setSortBy(option.key);
                      setIsSortDropdownLocked(true);
                      if (document.activeElement instanceof HTMLElement) {
                        document.activeElement.blur();
                      }
                    }}
                  >
                    <span className="flex items-center gap-2 text-sm rounded-md">
                      <Icon className="w-4 h-4" />
                      {option.label}
                    </span>
                  </Button>
                </li>
              );
            })}
          </ul>
          <ChevronDownIcon
            className={`w-4 h-4 absolute top-[11px] right-3 lg:right-5 transition-all duration-150 ease-in-out ${
              disableSort ?
                "text-neutral-soft-content"
              : "group-hover:rotate-180"
            }`}
          />
        </div>
      </div>
    </div>
  );
}

function UserAllocationStats({ stats }: { stats: Stats[] }) {
  return (
    <div className="mt-5 grid grid-cols-1 gap-10 sm:grid-cols-2 lg:grid-cols-2">
      {stats.map((stat) => (
        <div key={`stat_${stat.id}`} className="section-layout flex gap-4">
          <div
            className={`radial-progress rounded-full border-4 border-neutral transition-all duration-300 ease-in-out ${stat.className}`}
            style={{
              // @ts-ignore
              "--value": stat.stat,
              "--size": "4.2rem",
              "--thickness": "0.35rem",
            }}
            role="progressbar"
          >
            <span className="text-xs dark:text-black">
              {stat.stat} {stat.symbol}
            </span>
          </div>
          <div className="flex flex-col items-start justify-center">
            <InfoWrapper tooltip={stat.info}>
              <h4>
                <TooltipIfOverflow>{stat.name}</TooltipIfOverflow>
              </h4>
            </InfoWrapper>
            <p className="text-xl font-semibold text-right">
              {stat.stat} {stat.symbol}
            </p>
          </div>
        </div>
      ))}
    </div>
  );
}
