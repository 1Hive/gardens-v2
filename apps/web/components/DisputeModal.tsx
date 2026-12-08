import { FC, Fragment, useEffect, useMemo, useState } from "react";
// @ts-ignore - no types available
import { ArrowTopRightOnSquareIcon } from "@heroicons/react/24/outline";
import { blo } from "blo";
import { Address } from "viem";
import { formatEther } from "viem";
import { mainnet } from "viem/chains";
import { gnosis } from "viem/chains";
import {
  ArbitrableConfig,
  CVProposal,
  CVStrategy,
  getProposalDisputesDocument,
  getProposalDisputesQuery,
  Maybe,
  ProposalDispute,
  ProposalDisputeMetadata,
} from "#/subgraph/.graphclient";
import { Button } from "./Button";
import { DateComponent } from "./DateComponent";
import { EthAddress } from "./EthAddress";
import { InfoBox } from "./InfoBox";
import { InfoWrapper } from "./InfoWrapper";
import MarkdownWrapper from "./MarkdownWrapper";
import { Modal } from "./Modal";
import { ProposalTimeline } from "./ProposalTimeline";
import { WalletBalance } from "./WalletBalance";
import { usePubSubContext } from "@/contexts/pubsub.context";
import { useChainFromPath } from "@/hooks/useChainFromPath";
import { useContractWriteWithConfirmations } from "@/hooks/useContractWriteWithConfirmations";
import { ConditionObject, useDisableButtons } from "@/hooks/useDisableButtons";
import { MetadataV1, useIpfsFetch } from "@/hooks/useIpfsFetch";
import { usePreferredReadClient } from "@/hooks/usePreferredReadClient";
import { useSubgraphQuery } from "@/hooks/useSubgraphQuery";
import { useAccount, useContractRead, useEnsAvatar, useEnsName } from "@/hooks/wagmiV2Compatibility";
import { safeABI } from "@/src/customAbis";
import {
  cvStrategyAbi,
  iArbitratorAbi,
  safeArbitratorAbi,
} from "@/src/generated";
import { DisputeStatus, PoolTypes, ProposalStatus } from "@/types";
import { delayAsync } from "@/utils/delayAsync";
import { ipfsJsonUpload } from "@/utils/ipfsUtils";
import { convertSecondsToReadableTime } from "@/utils/numbers";

type Props = {
  proposalData: Maybe<
    Pick<
      CVProposal,
      "id" | "proposalNumber" | "blockLast" | "proposalStatus" | "createdAt"
    > & {
      strategy: Pick<CVStrategy, "id" | "poolId"> & {
        config?: {
          proposalType?: string | number | null;
        } | null;
      };
      arbitrableConfig: Pick<
        ArbitrableConfig,
        | "defaultRulingTimeout"
        | "defaultRuling"
        | "arbitrator"
        | "challengerCollateralAmount"
        | "submitterCollateralAmount"
        | "tribunalSafe"
      >;
    }
  > &
    MetadataV1;
  isMemberCommunity: boolean;
};

const ABSTAINED_RULING = 0;
const APPROVED_RULING = 1;
const REJECTED_RULING = 2;

export const DisputeModal: FC<Props> = ({
  proposalData,
  isMemberCommunity,
}) => {
  const [isModalOpened, setIsModalOpened] = useState(false);
  const [reason, setReason] = useState("");
  const [isEnoughBalance, setIsEnoughBalance] = useState(false);
  const { publishAfterIndexed } = usePubSubContext();
  const { address } = useAccount();
  const [isDisputeCreateLoading, setIsDisputeCreateLoading] = useState(false);
  const { id: chainId, safePrefix } = useChainFromPath()!;
  const [rulingLoading, setisRulingLoading] = useState<number | false>(false);
  const [error, setError] = useState("");
  const readClient = usePreferredReadClient(chainId);

  const arbitrationConfig = proposalData.arbitrableConfig;

  const { data: disputesResult } = useSubgraphQuery<getProposalDisputesQuery>({
    query: getProposalDisputesDocument,
    variables: {
      proposalId: proposalData?.id.toLowerCase(),
    },
    changeScope: {
      topic: "proposal",
      id: proposalData?.proposalNumber,
      containerId: proposalData?.strategy.id,
      type: "update",
    },
    enabled: proposalData != null,
  });

  const [arbitrationCost, setArbitrationCost] = useState<bigint>();

  useEffect(() => {
    if (!isModalOpened || !arbitrationConfig?.arbitrator) {
      setArbitrationCost(undefined);
      return;
    }

    let cancelled = false;

    const fetchArbitrationCost = async () => {
      try {
        const nextArbitrationCost = await readClient.readContract({
          abi: iArbitratorAbi,
          functionName: "arbitrationCost",
          address: arbitrationConfig.arbitrator as Address,
          args: ["0x0"],
        });

        if (!cancelled) {
          setArbitrationCost(nextArbitrationCost as bigint);
        }
      } catch (caughtError) {
        if (!cancelled) {
          setArbitrationCost(undefined);
          console.error("Failed to load arbitration cost", {
            arbitrator: arbitrationConfig.arbitrator,
            chainId,
            error: caughtError,
          });
        }
      }
    };

    void fetchArbitrationCost();

    return () => {
      cancelled = true;
    };
  }, [arbitrationConfig?.arbitrator, chainId, isModalOpened, readClient]);

  const { data: disputeCooldown, isLoading: isCooldownLoading } = useContractRead({
    chainId,
    abi: cvStrategyAbi,
    functionName: "DISPUTE_COOLDOWN_SEC",
    enabled: isModalOpened,
    address: proposalData.strategy.id as Address,
  });

  const totalStake =
    arbitrationCost != null ?
      arbitrationCost + BigInt(arbitrationConfig.challengerCollateralAmount)
    : undefined;
  const lastDispute =
    disputesResult?.proposalDisputes[
      disputesResult?.proposalDisputes.length - 1
    ];
  const isCooldown =
    !!lastDispute &&
    disputeCooldown != null &&
    +lastDispute.ruledAt + Number(disputeCooldown) > Date.now() / 1000;
  const proposalStatus = ProposalStatus[proposalData.proposalStatus];
  const isDisputed =
    proposalData != null && lastDispute && proposalStatus === "disputed";
  const isTimeout =
    lastDispute &&
    arbitrationConfig != null &&
    +lastDispute.createdAt + +arbitrationConfig.defaultRulingTimeout <
      Date.now() / 1000;
  const isStreamingType =
    PoolTypes[String(proposalData.strategy?.config?.proposalType)] ===
    "streaming";
  const disputes = disputesResult?.proposalDisputes ?? [];
  const isProposalEnded = proposalStatus !== "active" && !isDisputed;

  // TODO: Remove hardcoded when no more disputes with this query: https://api.studio.thegraph.com/query/102093/gardens-v2---gnosis/0.1.13/graphql?query=query+getActiveProposalDisputes+%7B%0A++proposalDisputes%28where%3A+%7Bstatus%3A0%2C+disputeId_gte%3A+62%7D%29+%7B%0A++++disputeId%0A++++%0A++++proposal+%7B%0A++++++id%0A++++++arbitrableConfig+%7B%0A++++++++tribunalSafe%0A++++++%7D%0A++++++strategy%7B%0A++++++++registryCommunity+%7B%0A++++++++++id%0A++++++++++garden+%7B%0A++++++++++++id%0A++++++++++%7D%0A++++++++%7D%0A++++++%7D%0A++++%7D%0A++%7D%0A%7D
  if (
    chainId === gnosis.id &&
    lastDispute &&
    lastDispute != null &&
    +lastDispute.disputeId >= 62 &&
    +lastDispute.disputeId <= 69
  )
    arbitrationConfig.tribunalSafe =
      "0xD8a63B2F234b487cEAddc422C8246adD2C814203";

  const isTribunalSafe =
    arbitrationConfig.tribunalSafe?.toLowerCase() === address?.toLowerCase();

  const { data: isTribunalMember } = useContractRead({
    address: arbitrationConfig.tribunalSafe as Address,
    abi: safeABI,
    functionName: "isOwner" as any,
    chainId: Number(chainId),
    enabled: isModalOpened && !!address,
    args: [address as Address],
    onError: () => {
      console.error("Error reading isOwner from Tribunal Safe");
    },
  });

  const { writeAsync: writeDisputeProposalAsync } =
    useContractWriteWithConfirmations({
      contractName: "CVStrategy",
      functionName: "disputeProposal",
      value: totalStake,
      abi: cvStrategyAbi,
      address: proposalData?.strategy.id as Address,
      onSuccess: () => {
        setIsModalOpened(false);
      },
      onSettled: () => {
        setIsDisputeCreateLoading(false);
      },
      onConfirmations: (receipt) => {
        publishAfterIndexed(
          receipt,
          {
            topic: "proposal",
            type: "update",
            function: "disputeProposal",
            id: proposalData.proposalNumber,
            containerId: proposalData.strategy.id,
            chainId,
          },
          {
            optimistic: {
              kind: "proposal-status",
              strategyId: proposalData.strategy.id,
              proposalId: proposalData.id,
              proposalNumber: proposalData.proposalNumber.toString(),
              status: "disputed",
            },
          },
        );
        void fetch("/api/dispute-feed", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            chainId,
            transactionHash: receipt.transactionHash,
            strategyAddress: proposalData.strategy.id,
            proposalId: proposalData.id,
            proposalNumber: proposalData.proposalNumber.toString(),
            proposalTitle: proposalData.title ?? null,
            disputeReason: reason,
            proposalPath: window.location.pathname,
          }),
        })
          .then(async (response) => {
            if (!response.ok) {
              console.warn("Dispute feed notification failed", {
                status: response.status,
                body: await response.text(),
              });
            }
          })
          .catch((caughtError) => {
            console.warn("Failed to notify dispute feed", caughtError);
          });
      },
    });

  async function handleSubmit() {
    if (!reason) {
      setError("The dispute reason is required.");
    } else if (totalStake == null) {
      setError("The dispute stake is still loading.");
    } else {
      setIsDisputeCreateLoading(true);
      const reasonHash = await ipfsJsonUpload({ reason }, "disputeReason");
      if (!reasonHash) {
        setIsDisputeCreateLoading(false);
        return;
      }
      await writeDisputeProposalAsync({
        args: [BigInt(proposalData.proposalNumber), reasonHash, "0x0"],
        value: totalStake,
      });
    }
  }

  const { write: writeSubmitRuling } = useContractWriteWithConfirmations({
    contractName: "SafeArbitrator",
    functionName: "executeRuling",
    abi: safeArbitratorAbi,
    address: arbitrationConfig?.arbitrator as Address,
    onSuccess: () => {
      setIsModalOpened(false);
    },
    onSettled: () => setisRulingLoading(false),
    onConfirmations: (receipt) => {
      publishAfterIndexed(receipt, {
        topic: "proposal",
        type: "update",
        function: "executeRuling",
        id: proposalData.proposalNumber,
        containerId: proposalData.strategy.id,
        chainId,
      });
    },
  });

  const { write: writeRuleAbstain } = useContractWriteWithConfirmations({
    contractName: "CVStrategy",
    functionName: "rule",
    abi: cvStrategyAbi,
    address: proposalData.strategy.id as Address,
    args: [BigInt(lastDispute?.disputeId ?? 0), BigInt(ABSTAINED_RULING)],
    onSuccess: () => {
      setIsModalOpened(false);
    },
    onSettled: () => setisRulingLoading(false),
    onConfirmations: (receipt) => {
      publishAfterIndexed(receipt, {
        topic: "proposal",
        type: "update",
        function: "rule",
        id: proposalData.proposalNumber,
        containerId: proposalData.strategy.id,
        chainId,
      });
    },
  });

  const handleSubmitRuling = (ruling: number) => {
    setisRulingLoading(ruling);
    if (isTimeout) {
      writeRuleAbstain();
    } else {
      writeSubmitRuling({
        args: [
          BigInt(lastDispute?.disputeId),
          BigInt(ruling),
          proposalData.strategy.id as Address,
        ],
      });
    }
  };

  const disableDisputeSubmitBtn = useMemo<ConditionObject[]>(
    () => [
      {
        condition: !isMemberCommunity,
        message: "Join community to dispute",
      },
      {
        condition: !isEnoughBalance,
        message: "Insufficient balance",
      },
      {
        condition: isCooldown,
        message: "Please wait 2 hours before submitting another dispute",
      },
      {
        condition: isCooldown,
        message: "Please wait 2 hours before submitting another dispute",
      },
    ],
    [isEnoughBalance, isCooldown],
  );

  const { isConnected, missmatchUrl, tooltipMessage } = useDisableButtons(
    disableDisputeSubmitBtn,
  );

  const rulingTimeout = convertSecondsToReadableTime(
    arbitrationConfig.defaultRulingTimeout,
  );

  const content = (
    <div className="flex md:flex-col gap-10 flex-wrap overflow-x-hidden">
      <ProposalTimeline proposalData={proposalData} disputes={disputes} />
      {proposalStatus !== "active" ?
        <div className="p-8 pt-0 rounded-lg">
          {disputes.map((dispute) => (
            <Fragment key={dispute.id}>
              <DisputeMessage dispute={dispute} />
            </Fragment>
          ))}
        </div>
      : <div>
          <div className="w-full mb-4">
            <textarea
              data-testid="input-dispute-reason"
              id="reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Enter your dispute reason here"
              className="textarea textarea-accent w-full dark:bg-primary-soft-dark"
              rows={5}
              required
            />
            <div className="text-error ml-4 mt-1">{error}</div>
          </div>
          <InfoBox
            title="Information"
            infoBoxType="info"
            content={
              isStreamingType ?
                "While disputed, the stream keeps accumulating. If the dispute succeeds, the proposal is rejected and the accumulated funds are returned to the pool. If the ruling favors the proposal creator, the accumulated funds are sent to the beneficiary and the stream continues."
              : `Disputing this proposal stops it from being executed but not from growing in support. The Tribunal has ${rulingTimeout.value} ${rulingTimeout.unit} to settle any disputes before it can be closed and collateral is returned.`
            }
          />
        </div>
      }
    </div>
  );

  //Disable only tribunal safe  buttons: Reject and Approve
  const disableTribunalSafeBtnCondition: ConditionObject[] = [
    {
      condition: !isTribunalSafe,
      message: "Connect with Tribunal safe",
    },
  ];

  const disableTribunalSafeButtons = disableTribunalSafeBtnCondition.find(
    (cond) => cond.condition,
  );

  const buttons = (
    <div className="w-full">
      {isDisputed ?
        <>
          {DisputeStatus[+lastDispute.status] === "waiting" &&
            (Boolean(isTribunalMember) || isTribunalSafe) && (
              <div className="flex flex-col gap-1 p-1 w-48">
                <a
                  href={`https://app.safe.global/transactions/queue?safe=${safePrefix}:${arbitrationConfig.tribunalSafe}`}
                  className="text-info whitespace-nowrap flex flex-nowrap gap-1 items-center"
                  target="_blank"
                  rel="noreferrer"
                >
                  Tribunal safe
                  <ArrowTopRightOnSquareIcon width={16} height={16} />
                </a>
                <EthAddress
                  address={arbitrationConfig.tribunalSafe as Address}
                  shortenAddress={true}
                  actions="copy"
                  showPopup={false}
                />
              </div>
            )}
          <div className="w-full flex justify-end gap-4 flex-wrap">
            {(
              DisputeStatus[+lastDispute.status] === "waiting" &&
              (Boolean(isTribunalMember) || isTribunalSafe || isTimeout)
            ) ?
              <>
                <Button
                  color="secondary"
                  btnStyle="outline"
                  testId="btn-rule-abstain"
                  onClick={() => handleSubmitRuling(ABSTAINED_RULING)}
                  isLoading={rulingLoading === ABSTAINED_RULING}
                  disabled={
                    (!!disableTribunalSafeButtons && !isTimeout) || !isConnected
                  }
                  tooltip={
                    isTimeout ?
                      isConnected ?
                        ""
                      : "Connect your wallet"
                    : disableTribunalSafeButtons?.message
                  }
                >
                  <InfoWrapper
                    className={`[&>svg]:text-secondary-content ${isTimeout ? "tooltip-left" : ""}`}
                    tooltip={`Abstain to follow the pool's default resolution (${arbitrationConfig.defaultRuling === APPROVED_RULING ? "approved" : "rejected"}) and return collaterals to both parties.`}
                  >
                    Abstain
                  </InfoWrapper>
                </Button>
                {!isTimeout && (
                  <>
                    <Button
                      color="primary"
                      btnStyle="outline"
                      testId="btn-rule-approve"
                      onClick={() => handleSubmitRuling(APPROVED_RULING)}
                      isLoading={rulingLoading === APPROVED_RULING}
                      disabled={!!disableTribunalSafeButtons}
                      tooltip={disableTribunalSafeButtons?.message}
                    >
                      <InfoWrapper
                        className="[&>svg]:text-primary-content"
                        tooltip={
                          "Approve if the dispute is invalid and the proposal should remain active."
                        }
                      >
                        Approve
                      </InfoWrapper>
                    </Button>
                    <Button
                      color="danger"
                      btnStyle="outline"
                      testId="btn-rule-reject"
                      onClick={() => handleSubmitRuling(REJECTED_RULING)}
                      isLoading={rulingLoading === REJECTED_RULING}
                      disabled={!!disableTribunalSafeButtons}
                      tooltip={disableTribunalSafeButtons?.message}
                      tooltipSide="tooltip-left"
                    >
                      <InfoWrapper
                        className="[&>svg]:!text-danger-content tooltip-left"
                        tooltip={
                          "Reject if the proposal violates the rules outlined in the community covenant."
                        }
                      >
                        Reject
                      </InfoWrapper>
                    </Button>
                  </>
                )}
              </>
            : <InfoBox
                infoBoxType="info"
                content="Waiting for dispute resolution"
              />
            }
          </div>
        </>
      : <div className="flex w-full justify-between items-end flex-wrap gap-2">
          <div>
            {totalStake != null && (
              <WalletBalance
                label="Dispute Stake"
                token="native"
                askedAmount={totalStake}
                tooltip={`Collateral: ${formatEther(arbitrationConfig.challengerCollateralAmount)} ETH \n Fee: ${formatEther(arbitrationCost ?? 0n)} ETH`}
                setIsEnoughBalance={setIsEnoughBalance}
              />
            )}
          </div>
          <div className="flex gap-2">
            <Button
              onClick={() => setIsModalOpened(false)}
              color="secondary"
              btnStyle="ghost"
            >
              Cancel
            </Button>
            <Button
              onClick={handleSubmit}
              color="danger"
              testId="btn-submit-dispute-proposal"
              disabled={
                !isConnected ||
                missmatchUrl ||
                !isMemberCommunity ||
                !isEnoughBalance ||
                totalStake == null ||
                isCooldownLoading ||
                isCooldown
              }
              tooltip={tooltipMessage}
              tooltipSide="tooltip-left"
              isLoading={isDisputeCreateLoading}
              className="w-full"
            >
              Dispute
            </Button>
          </div>
        </div>
      }
    </div>
  );

  return (
    <>
      {(proposalStatus === "active" || lastDispute != null) && (
        <>
          <Button
            color="secondary"
            btnStyle="outline"
            testId={
              isDisputed === true || isProposalEnded ? "btn-open-dispute" : (
                "btn-dispute-proposal"
              )
            }
            onClick={() => {
              setIsEnoughBalance(false);
              setIsModalOpened(true);
            }}
            className="w-full"
          >
            {((isDisputed === true) || isProposalEnded) ?
              "Open dispute"
            : "Dispute Proposal"}
          </Button>
          <Modal
            title={`Disputed Proposal: ${proposalData.title} #${proposalData.proposalNumber}`}
            onClose={() => setIsModalOpened(false)}
            isOpen={isModalOpened}
            size="extra-large"
            testId="dispute-proposal"
            footer={isModalOpened && !isProposalEnded ? buttons : undefined}
          >
            <div className="">{content}</div>
          </Modal>
        </>
      )}
    </>
  );
};

type DisputeMetadata = {
  reason: string;
};
const DisputeMessage = ({
  dispute,
  title,
}: {
  dispute: Pick<
    ProposalDispute,
    "id" | "challenger" | "context" | "createdAt"
  > & {
    metadata?: Maybe<Pick<ProposalDisputeMetadata, "reason">>;
  };
  title?: string;
}) => {
  const [copied, setCopied] = useState(false);
  const { data: ensName } = useEnsName({
    address: dispute?.challenger as Address,
    chainId: mainnet.id,
    enabled: !!dispute?.challenger,
  });

  const { data: avatarUrl } = useEnsAvatar({
    name: ensName,
    chainId: mainnet.id,
    enabled: !!ensName,
  });

  const { data: disputeMetadata } = useIpfsFetch<DisputeMetadata>({
    hash: dispute.context,
    enabled: !dispute.metadata,
  });

  async function onCopyChallenger() {
    navigator.clipboard.writeText(dispute.challenger);
    setCopied(true);
    await delayAsync(1000);
    setCopied(false);
  }

  return (
    <div className="chat chat-start my-4" key={dispute.id}>
      <div className="chat-header">
        <time className="text-xs opacity-50">
          <span className="mr-2">{title}</span>
          <DateComponent timestamp={dispute.createdAt} />
        </time>
      </div>
      <div className="chat-image">
        {dispute.challenger && (
          <div
            className={`tooltip ${copied ? "" : "[&:before]:max-w-none [&:before]:ml-36"}`}
            data-tip={copied ? "Copied" : `Copy: ${dispute.challenger}`}
          >
            <button
              onClick={() => onCopyChallenger()}
              className="btn btn-circle"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                alt="Avatar of wallet address"
                className={"!rounded-full"}
                src={avatarUrl ? avatarUrl : blo(dispute.challenger as Address)}
              />
            </button>
          </div>
        )}
      </div>
      <div className="chat-bubble shadow-lg bg-neutral">
        <MarkdownWrapper
          source={
            dispute.metadata?.reason ??
            disputeMetadata?.reason ??
            "No reason provided."
          }
        />
      </div>
    </div>
  );
};
