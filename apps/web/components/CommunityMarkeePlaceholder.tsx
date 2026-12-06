"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowTopRightOnSquareIcon,
  ArrowsRightLeftIcon,
  BanknotesIcon,
  CheckCircleIcon,
  CheckIcon,
  ClipboardDocumentIcon,
  EyeIcon,
  ExclamationTriangleIcon,
  PencilSquareIcon,
} from "@heroicons/react/24/outline";
import { getAccount, getWalletClient } from "@wagmi/core";
import { useModal } from "connectkit";
import Image from "next/image";
import { toast } from "react-toastify";
import { Address } from "viem";
import {
  decodeEventLog,
  encodeFunctionData,
  formatEther,
  getAddress,
  isAddress,
  parseEther,
  zeroAddress,
} from "viem";
import markeeLogoBlack from "@/assets/markee-logo-black.png";
import markeeLogoWhite from "@/assets/markee-logo-white.png";
import { Button } from "@/components/Button";
import { CommunityMarkeeClaimCard } from "@/components/CommunityMarkeeClaimCard";
import { CommunityMarkeeDepositManagerModal } from "@/components/CommunityMarkeeDepositManagerModal";
import { CommunityMarkeePaymentReview } from "@/components/CommunityMarkeePaymentReview";
import { CommunityMarkeeStreamStats } from "@/components/CommunityMarkeeStreamStats";
import {
  CommunityStreamingMarkeeModal,
  type StreamingMarkeeLeaderboardEntry,
} from "@/components/CommunityStreamingMarkeeModal";
import { InfoBox } from "@/components/InfoBox";
import { InfoWrapper } from "@/components/InfoWrapper";
import { Modal } from "@/components/Modal";
import {
  TransactionModal,
  TransactionProps,
} from "@/components/TransactionModal";
import { chainConfigMap, getExplorerUrl } from "@/configs/chains";
import { useAppSwitchNetwork } from "@/hooks/useAppSwitchNetwork";
import { useAtomicBatch } from "@/hooks/useAtomicBatch";
import { ComputedStatus } from "@/hooks/useContractWriteWithConfirmations";
import { useEthUsdPrice } from "@/hooks/useEthUsdPrice";
import { useTransactionNotification } from "@/hooks/useTransactionNotification";
import {
  useConfig,
  useAccount,
  useBalance,
  useNetwork,
  usePublicClient,
  useSwitchNetwork,
  useWalletClient,
} from "@/hooks/wagmiV2Compatibility";
import {
  CommunityMarkeeResponse,
  fetchMarkeeJson,
  MarkeeClaimBridgeStatusResponse,
  MarkeeClaimQuoteResponse,
} from "@/services/markee";
import { reportClientError } from "@/utils/clientErrorReporter";
import { formatAddress } from "@/utils/formatAddress";
import { logOnce } from "@/utils/log";
import { recordMarkeeView } from "@/utils/markee";
import {
  ActivationOperation,
  checkActivation,
  clearPendingActivation,
  readPendingActivation,
  submitActivation,
} from "@/utils/markeeActivation";
import { simulateCommunityMarkeeActivation } from "@/utils/markeeActivationSimulation";
import {
  checkClaimOperation,
  ClaimOperation,
  ClaimOperationResult,
  clearPendingClaimOperation,
  PendingClaimOperation,
  readPendingClaimOperation,
  submitClaimOperation,
} from "@/utils/markeeClaimOperation";
import {
  buildMarkeeOpenStreamOperations,
  buildMarkeeStopStreamOperations,
  CFA_AGREEMENT_ID,
  CFA_V1_FORWARDER_ADDRESS,
  cfaV1ForwarderABI,
  ethxApproveABI,
  estimateLeaderboardPurchaseMarkeeTokens,
  formatMarkeeEthxBalance,
  formatMarkeeRunwayShort,
  GDA_AGREEMENT_ID,
  getMarkeeAutoFunding,
  getMarkeeEthxAddress,
  getMarkeeRequiredNativeBalance,
  getMarkeeStreamAmounts,
  getMarkeeStreamFunding,
  MARKEE_SECONDS_IN_MONTH,
  roundUpMarkeeMonthlyMinimum,
  markeeOwnerABI,
  streamingLeaderboardRuntimeABI,
  superfluidHostABI,
  waitForMarkeeRegistration,
} from "@/utils/markeeStreaming";
import {
  clearPendingMarkeeClaim,
  readPendingMarkeeClaim,
  writePendingMarkeeClaim,
} from "@/utils/pendingMarkeeClaim";
import { pollMarkeeClaimQuote } from "@/utils/pollMarkeeClaimQuote";
import {
  Eip712TypedData,
  signTypedDataWithProvider,
} from "@/utils/signTypedDataWithProvider";
import { isUserRejectedTransactionError } from "@/utils/transactionMessages";

type Props = {
  canOptIn: boolean;
  chainId?: number;
  community: Address;
  councilSafe?: Address;
};

type AuthorizationStatus =
  | "idle"
  | "requesting"
  | "signing"
  | "verifying"
  | "authorized";

const CLAIM_QUOTE_CHANGED_MESSAGE =
  "The claim quote changed. Refreshing the latest quote…";
const MARKEE_WIN_INCREMENT = parseEther("0.001");
const INACTIVE_SIGN_MESSAGE = "This sign funds your community";

type ChallengeResponse = {
  authorizationRole?: "councilSafe" | "councilOwner" | "keeper";
  nonce: string;
  typedData: Eip712TypedData;
};

const formatBridgeDuration = (seconds: number) => {
  if (seconds < 60) return `${Math.max(1, Math.ceil(seconds))} sec`;
  if (seconds < 3_600) return `~${Math.ceil(seconds / 60)} min`;
  return `~${Math.ceil(seconds / 3_600)} hr`;
};

type MarkeeTransactionNotification = {
  contractName: string;
  error?: Error;
  status: ComputedStatus;
  targetAddress?: Address;
  toastId: string;
  transactionHash?: `0x${string}`;
};

async function postAuthorization<T>(body: Record<string, unknown>) {
  const response = await fetch("/api/markee/authorize", {
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  const result = (await response.json()) as T & { error?: unknown };

  if (!response.ok) {
    throw new Error(
      typeof result.error === "string" ?
        result.error
      : "Unable to authorize Markee integration.",
    );
  }

  return result;
}

async function postClaimAuthorization<T>(body: Record<string, unknown>) {
  const response = await fetch("/api/markee/claim/authorize", {
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  const result = (await response.json()) as T & { error?: unknown };

  if (!response.ok) {
    throw new Error(
      typeof result.error === "string" ?
        result.error
      : "Unable to authorize the community revenue claim.",
    );
  }

  return result;
}

function PlaceholderSign({
  hint,
  isPlaceholder,
  message,
  totalViews,
  onActivate,
  showAdminLabel = false,
}: {
  hint: string;
  isPlaceholder: boolean;
  message: string;
  totalViews: number | null;
  onActivate?: () => void;
  showAdminLabel?: boolean;
}) {
  const sign = (
    <>
      <div
        className={`relative z-0 rounded-xl px-6 py-8 transition-all duration-200 sm:group-hover:-translate-y-0.5 sm:group-hover:border-primary-content/50 sm:group-hover:shadow-xl sm:group-hover:shadow-primary-content/20 ${isPlaceholder ? "border-2 border-dashed border-primary-content/50 bg-transparent" : "border border-neutral-content/15 bg-neutral/50"}`}
      >
        {showAdminLabel && (
          <span className="pointer-events-none absolute -top-2.5 left-1/2 z-10 max-w-[calc(100%-1rem)] -translate-x-1/2 overflow-hidden text-ellipsis whitespace-nowrap bg-primary px-2 font-mono text-[10px] font-medium uppercase tracking-widest text-neutral-content/80 opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-within:opacity-100">
            Hidden, except for community admins
          </span>
        )}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-2 -z-10 flex items-center justify-center overflow-hidden rounded-xl"
        >
          <Image
            src={markeeLogoBlack}
            alt=""
            className="h-full w-auto max-w-none opacity-0 transition-opacity duration-200 sm:group-hover:opacity-[0.16] dark:hidden"
          />
          <Image
            src={markeeLogoWhite}
            alt=""
            className="hidden h-full w-auto max-w-none opacity-0 transition-opacity duration-200 sm:group-hover:opacity-[0.16] dark:block"
          />
        </span>
        {totalViews !== null && (
          <span className="absolute right-3 top-2 z-10 flex items-center gap-1 font-mono text-xs text-neutral-content/40 transition-colors duration-200 group-hover:text-primary-content/50">
            <EyeIcon className="h-3 w-3" />
            {totalViews.toLocaleString()}
          </span>
        )}
        <p
          className={`relative z-10 w-full text-center font-mono text-lg leading-snug text-neutral-content transition-colors duration-200 group-hover:text-primary-content group-focus-within:text-primary-content ${isPlaceholder ? "opacity-80" : ""}`}
        >
          {message}
        </p>
      </div>
      <span
        className={`pointer-events-none absolute bottom-0 left-1/2 z-20 max-w-[calc(100%-1rem)] -translate-x-1/2 overflow-hidden text-ellipsis whitespace-nowrap rounded-lg border border-primary-content bg-primary-content px-4 py-0.5 text-center font-mono text-xs font-semibold text-neutral-inverted-content shadow-lg shadow-primary-content/30 transition-all duration-200 sm:translate-y-1 sm:group-hover:translate-y-0 sm:group-hover:opacity-100 ${onActivate ? "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100" : "opacity-100 sm:opacity-0"}`}
      >
        {hint}
      </span>
    </>
  );

  return onActivate ?
      <button
        type="button"
        className="group relative w-full cursor-pointer rounded-xl pb-3 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-content"
        aria-label="Activate Markee to start earning for this community"
        onClick={onActivate}
        data-testid="markee-activate-open"
      >
        {sign}
      </button>
    : <div className="group relative w-full pb-3">{sign}</div>;
}

function ActivationExplanation({ monthlyRate }: { monthlyRate?: string }) {
  const hasRate =
    monthlyRate != null &&
    /^\d+$/u.test(monthlyRate) &&
    BigInt(monthlyRate) > 0n;
  return (
    <div className="flex flex-col gap-7">
      <div className="rounded-2xl border border-neutral-content/15 bg-neutral/30 p-4 sm:p-5">
        <p className="mb-4 font-mono text-xs font-semibold uppercase tracking-widest text-neutral-soft-content">
          What everyone will see
        </p>
        <PlaceholderSign
          hint={
            hasRate ?
              `${formatEthAmountRoundedUp(BigInt(monthlyRate ?? "0"), 3)} ETH/mo to add a message`
            : "ETH/mo to add a message"
          }
          isPlaceholder={true}
          message={INACTIVE_SIGN_MESSAGE}
          totalViews={null}
        />
      </div>
      <h2 className="text-2xl font-semibold leading-snug text-neutral-content sm:text-3xl">
        Let supporters fund your community, one message at a time
      </h2>
      <ol className="flex flex-col gap-5">
        {[
          [
            "Anyone can buy a message",
            "Supporters compete for your community’s message spot.",
          ],
          [
            "The top-funded message is shown",
            "The message with the highest ETH/mo stream stays on top.",
          ],
          [
            "Your community gets paid",
            "Community revenue is collected for your council Safe.",
          ],
        ].map(([title, description], index) => (
          <li key={title} className="flex items-start gap-4">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 border-primary-dark-base font-mono text-lg text-primary-content">
              {index + 1}
            </span>
            <div className="min-w-0">
              <p className="text-lg font-semibold leading-snug text-neutral-content">
                {title}
              </p>
              <p className="mt-1 text-base leading-snug text-neutral-soft-content">
                {description}
              </p>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

function sanitizeAmount(value: string) {
  const cleaned = value.replace(/[^0-9.]/gu, "");
  const decimalIndex = cleaned.indexOf(".");
  return decimalIndex === -1 ? cleaned : (
      `${cleaned.slice(0, decimalIndex + 1)}${cleaned.slice(decimalIndex + 1).replaceAll(".", "")}`
    );
}

function getTransactionError(error: unknown, fallback: string) {
  return new Error(getTransactionErrorMessage(error, fallback));
}

function getTransactionErrorMessage(error: unknown, fallback: string) {
  let cause: unknown = error;
  let isContractRevert = false;
  for (let depth = 0; depth < 6 && cause != null; depth += 1) {
    const contractError = cause as {
      cause?: unknown;
      data?: { errorName?: unknown };
      message?: unknown;
      name?: unknown;
      shortMessage?: unknown;
      signature?: unknown;
    };
    if (
      contractError.signature === "0x6663ccf3" ||
      contractError.data?.errorName === "UnknownMarkee"
    ) {
      return "Your Markee is still being confirmed. Please try again in a moment.";
    }
    if (
      contractError.signature === "0x2f4cb941" ||
      contractError.data?.errorName === "SF_TOKEN_MOVE_INSUFFICIENT_BALANCE"
    ) {
      return "Your ETHx balance is too low to start this stream. Reduce the amount or add funds and try again.";
    }
    const contractErrorMessage = [
      contractError.message,
      contractError.shortMessage,
    ]
      .filter((value): value is string => typeof value === "string")
      .join(" ");
    if (
      contractError.name === "ContractFunctionExecutionError" ||
      /(?:contract function|execution) .*revert|reverted with/iu.test(
        contractErrorMessage,
      )
    ) {
      isContractRevert = true;
    }
    cause = contractError.cause;
  }

  if (isContractRevert) return fallback;

  const shortMessage = (error as { shortMessage?: unknown })?.shortMessage;
  return (
    typeof shortMessage === "string" ? shortMessage
    : error instanceof Error ? error.message
    : fallback
  );
}

function formatEthAmount(value: string | bigint) {
  const amount = BigInt(value);
  const formatted = formatEther(BigInt(value));
  const [whole, fraction = ""] = formatted.split(".");
  const visibleFraction = fraction
    .slice(0, 6)
    .replace(/0+$/u, "")
    .padEnd(2, "0");

  if (amount > 0n && whole === "0" && visibleFraction === "00") {
    return "<0.000001";
  }

  return `${whole}.${visibleFraction}`;
}

function formatEthAmountRounded(value: string | bigint, decimals: number) {
  const amount = BigInt(value);
  const divisor = 10n ** BigInt(18 - decimals);
  const roundedAmount = (amount + divisor / 2n) / divisor;
  const decimalScale = 10n ** BigInt(decimals);
  const whole = roundedAmount / decimalScale;
  const fraction = (roundedAmount % decimalScale)
    .toString()
    .padStart(decimals, "0");

  return `${whole}.${fraction}`;
}

function formatEthAmountCompact(value: string | bigint, decimals: number) {
  return formatEthAmountRounded(value, decimals).replace(/\.?0+$/u, "");
}

function formatUsd(value: number) {
  return new Intl.NumberFormat("en-US", {
    currency: "USD",
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
    style: "currency",
  }).format(value);
}

function formatEthInput(value: bigint) {
  const [whole, fraction = ""] = formatEther(value).split(".");
  const visibleFraction = fraction.slice(0, 12).replace(/0+$/u, "");
  return visibleFraction.length > 0 ? `${whole}.${visibleFraction}` : whole;
}

function formatEthAmountRoundedUp(value: bigint, decimals: number) {
  const divisor = 10n ** BigInt(18 - decimals);
  const roundedUpAmount = (value + divisor - 1n) / divisor;
  const decimalScale = 10n ** BigInt(decimals);
  const whole = roundedUpAmount / decimalScale;
  const fraction = (roundedUpAmount % decimalScale)
    .toString()
    .padStart(decimals, "0")
    .replace(/0+$/u, "");

  return fraction.length > 0 ? `${whole}.${fraction}` : whole.toString();
}

function formatEthFundingInput(value: bigint) {
  const twelveDecimalWeiStep = 10n ** 6n;
  const roundedUpValue =
    value > 0n ?
      ((value + twelveDecimalWeiStep - 1n) / twelveDecimalWeiStep) *
      twelveDecimalWeiStep
    : 0n;

  return formatEthInput(roundedUpValue);
}

function CommunityMarkeePreviewModal({
  canIntegrate,
  isOpen,
  message,
  markeeChainId,
  leaderboardAddress,
  maxMessageLength,
  maxNameLength,
  minimumMonthlyRateWei,
  onClose,
  onIntegrate,
  onMessageUpdated,
  onStreamUpdated,
  topMarkeeAddress,
  topMarkeeName,
  topMarkeeOwner,
  topRatePerSecondWei,
}: {
  canIntegrate: boolean;
  isOpen: boolean;
  leaderboardAddress?: Address;
  markeeChainId?: number;
  maxMessageLength?: string;
  maxNameLength?: string;
  message: string;
  minimumMonthlyRateWei?: string;
  onClose: () => void;
  onIntegrate: () => void;
  onMessageUpdated: (message: string) => void;
  onStreamUpdated: () => void;
  topMarkeeAddress?: Address;
  topMarkeeName?: string;
  topMarkeeOwner?: Address;
  topRatePerSecondWei?: string;
}) {
  const minimumMonthlyRateAmount = BigInt(
    minimumMonthlyRateWei ?? "10000000000000000",
  );
  const effectiveMinimumMonthlyRateAmount = roundUpMarkeeMonthlyMinimum(
    minimumMonthlyRateAmount,
  );
  const effectiveMinimumMonthlyRate = formatEthFundingInput(
    effectiveMinimumMonthlyRateAmount,
  );
  const effectiveMinimumMonthlyRateInputAmount = parseEther(
    effectiveMinimumMonthlyRate,
  );
  const topMonthlyRateAmount =
    BigInt(topRatePerSecondWei ?? "0") * MARKEE_SECONDS_IN_MONTH;
  const hasTopStream = topMonthlyRateAmount > 0n;
  const challengeMonthlyRateAmount =
    hasTopStream ?
      [
        topMonthlyRateAmount + MARKEE_WIN_INCREMENT,
        effectiveMinimumMonthlyRateAmount,
      ].reduce((highest, amount) => (amount > highest ? amount : highest))
    : effectiveMinimumMonthlyRateAmount;
  const challengeMonthlyRate = formatEthFundingInput(
    challengeMonthlyRateAmount,
  );
  const [monthlyRate, setMonthlyRate] = useState(challengeMonthlyRate);
  const ethUsdPrice = useEthUsdPrice();
  const [initialMonthlyRate, setInitialMonthlyRate] =
    useState(challengeMonthlyRate);
  const [isMonthlyRateFocused, setIsMonthlyRateFocused] = useState(false);
  const [isDepositManagerOpen, setIsDepositManagerOpen] = useState(false);
  const [isReviewingPayment, setIsReviewingPayment] = useState(false);
  const [streamPositionRefreshKey, setStreamPositionRefreshKey] = useState(0);
  const [streamValidationError, setStreamValidationError] = useState<
    string | null
  >(null);
  const [newMarkeeMessage, setNewMarkeeMessage] = useState("");
  const [newMarkeeName, setNewMarkeeName] = useState("");
  const [connectedMarkeeAddress, setConnectedMarkeeAddress] =
    useState<Address | null>(null);
  const [connectedMarkeeMessage, setConnectedMarkeeMessage] = useState<
    string | null
  >(null);
  const [connectedMarkeeName, setConnectedMarkeeName] = useState<string | null>(
    null,
  );
  const [selectedFundingMarkee, setSelectedFundingMarkee] =
    useState<StreamingMarkeeLeaderboardEntry | null>(null);
  const [isConnectedMarkeeLoading, setIsConnectedMarkeeLoading] =
    useState(false);
  const [isPreviewComplete, setIsPreviewComplete] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [isStoppingStream, setIsStoppingStream] = useState(false);
  const [activeStreamMarkee, setActiveStreamMarkee] = useState<Address | null>(
    null,
  );
  const [activeStreamRate, setActiveStreamRate] = useState(0n);
  const [ethxWalletBalance, setEthxWalletBalance] = useState(0n);
  const [ethxWalletDeficit, setEthxWalletDeficit] = useState(0n);
  const [ethxAddress, setEthxAddress] = useState<Address | null>(null);
  const [existingStreamDeposit, setExistingStreamDeposit] = useState(0n);
  const [isStreamPositionLoading, setIsStreamPositionLoading] = useState(false);
  const [estimatedStreamGasCost, setEstimatedStreamGasCost] = useState<
    bigint | null
  >(null);
  const [isStreamGasEstimateLoading, setIsStreamGasEstimateLoading] =
    useState(false);
  const [transactionNotification, setTransactionNotification] =
    useState<MarkeeTransactionNotification | null>(null);
  const transactionNotificationAttempt = useRef(0);
  const [isTransactionModalOpen, setIsTransactionModalOpen] = useState(false);
  const [showCreateTransaction, setShowCreateTransaction] = useState(false);
  const [showMessageTransaction, setShowMessageTransaction] = useState(false);
  const [showNameTransaction, setShowNameTransaction] = useState(false);
  const [createTransaction, setCreateTransaction] = useState<TransactionProps>({
    contractName: "Create Markee",
    message: "Create your message on this leaderboard.",
    status: "idle",
  });
  const [messageTransaction, setMessageTransaction] =
    useState<TransactionProps>({
      contractName: "Update Markee message",
      message: "Save your message on this leaderboard.",
      status: "idle",
    });
  const [nameTransaction, setNameTransaction] = useState<TransactionProps>({
    contractName: "Update Markee name",
    message: "Save your name on this leaderboard.",
    status: "idle",
  });
  const [streamTransaction, setStreamTransaction] = useState<TransactionProps>({
    contractName: "Start stream",
    message: "Fund and open the stream to this Markee.",
    status: "idle",
  });
  const [isEditingMessage, setIsEditingMessage] = useState(false);
  const [editedMessage, setEditedMessage] = useState(message);
  const [editedName, setEditedName] = useState(topMarkeeName ?? "");
  const { address: connectedAccount } = useAccount();
  const wagmiConfig = useConfig();
  const { chain: connectedChain } = useNetwork();
  const { switchNetworkAsync } = useAppSwitchNetwork();
  const { setOpen: setConnectModalOpen } = useModal();
  const publicClient = usePublicClient({ chainId: markeeChainId });
  const markeeBatch = useAtomicBatch({
    chainId: markeeChainId,
    intent: `markee-stream:${leaderboardAddress?.toLowerCase() ?? "unknown"}`,
    transactionLabel: "Start stream",
    onConfirmed: (_receipt, context) => {
      if (context?.markee && isAddress(context.markee))
        setActiveStreamMarkee(context.markee);
      if (context?.rate) setActiveStreamRate(BigInt(context.rate));
      if (context?.message) {
        setConnectedMarkeeMessage(context.message);
        if (isTopMarkeeOwner) onMessageUpdated(context.message);
        setMessageTransaction({
          contractName: "Update Markee message",
          message: "Message updated.",
          status: "success",
        });
      }
      if (context?.name) {
        setConnectedMarkeeName(context.name);
        setNameTransaction({
          contractName: "Update Markee name",
          message: "Name updated.",
          status: "success",
        });
      }
      setIsEditingMessage(false);
      onStreamUpdated();
    },
  });
  useEffect(() => {
    if (!markeeBatch.isBlocked && markeeBatch.state === "idle") return;
    const status =
      markeeBatch.state === "success" ? "success"
      : markeeBatch.state === "error" ? "error"
      : markeeBatch.state === "unknown" ? "waiting"
      : "loading";
    setStreamTransaction({
      contractName: "Start stream",
      message:
        markeeBatch.state === "unknown" ?
          "Batch outcome is unknown. Check your wallet before retrying."
        : markeeBatch.state === "success" ? "Stream started."
        : markeeBatch.state === "error" ? "The batch failed."
        : "Waiting for the atomic batch…",
      status,
    });
    if (markeeBatch.isBlocked) setIsTransactionModalOpen(true);
  }, [markeeBatch.state, markeeBatch.isBlocked]);
  const { data: walletClient } = useWalletClient({ chainId: markeeChainId });
  useTransactionNotification({
    chainId: markeeChainId,
    contractName: transactionNotification?.contractName,
    enabled: transactionNotification != null && !isTransactionModalOpen,
    fallbackErrorMessage: "The Markee transaction failed.",
    safeAddress: connectedAccount,
    targetAddress: transactionNotification?.targetAddress,
    toastId: transactionNotification?.toastId,
    transactionData:
      transactionNotification?.transactionHash != null ?
        { hash: transactionNotification.transactionHash }
      : undefined,
    transactionError: transactionNotification?.error,
    transactionHash: transactionNotification?.transactionHash,
    transactionStatus: transactionNotification?.status,
    watchTransaction: true,
  });
  const isLive = leaderboardAddress != null && markeeChainId != null;
  const needsMarkeeNetworkSwitch =
    isLive && connectedAccount != null && connectedChain?.id !== markeeChainId;
  const resolvedEthxAddress =
    ethxAddress ?? getMarkeeEthxAddress(markeeChainId) ?? null;
  const isTopMarkeeOwner =
    connectedAccount != null &&
    topMarkeeOwner != null &&
    connectedAccount.toLowerCase() === topMarkeeOwner.toLowerCase();
  const ownedMarkeeAddress =
    isTopMarkeeOwner ? topMarkeeAddress : connectedMarkeeAddress;
  const isFundingAnotherMarkee =
    selectedFundingMarkee != null &&
    (ownedMarkeeAddress == null ||
      selectedFundingMarkee.address.toLowerCase() !==
        ownedMarkeeAddress.toLowerCase());
  const streamTargetMarkeeAddress =
    selectedFundingMarkee?.address ?? ownedMarkeeAddress;
  const isOwnedMarkeeWinning =
    isTopMarkeeOwner ||
    (ownedMarkeeAddress != null &&
      topMarkeeAddress != null &&
      ownedMarkeeAddress.toLowerCase() === topMarkeeAddress.toLowerCase());
  const ownedMarkeeMessage =
    isTopMarkeeOwner ? message : connectedMarkeeMessage;
  const ownedMarkeeName =
    isTopMarkeeOwner ? topMarkeeName ?? "" : connectedMarkeeName ?? "";
  const activeStreamIsWinning =
    activeStreamMarkee != null &&
    topMarkeeAddress != null &&
    activeStreamMarkee.toLowerCase() === topMarkeeAddress.toLowerCase();
  const activeStreamMessage =
    activeStreamMarkee == null ? undefined
    : (
      topMarkeeAddress != null &&
      activeStreamMarkee.toLowerCase() === topMarkeeAddress.toLowerCase()
    ) ?
      message
    : (
      ownedMarkeeAddress != null &&
      activeStreamMarkee.toLowerCase() === ownedMarkeeAddress.toLowerCase()
    ) ?
      ownedMarkeeMessage ?? undefined
    : (
      selectedFundingMarkee != null &&
      activeStreamMarkee.toLowerCase() ===
        selectedFundingMarkee.address.toLowerCase()
    ) ?
      selectedFundingMarkee.message
    : undefined;
  const activeStreamName =
    activeStreamMarkee == null ? undefined
    : (
      topMarkeeAddress != null &&
      activeStreamMarkee.toLowerCase() === topMarkeeAddress.toLowerCase()
    ) ?
      topMarkeeName
    : (
      ownedMarkeeAddress != null &&
      activeStreamMarkee.toLowerCase() === ownedMarkeeAddress.toLowerCase()
    ) ?
      ownedMarkeeName
    : (
      selectedFundingMarkee != null &&
      activeStreamMarkee.toLowerCase() ===
        selectedFundingMarkee.address.toLowerCase()
    ) ?
      selectedFundingMarkee.name
    : undefined;
  const displayedMarkeeMessage =
    selectedFundingMarkee?.message ?? ownedMarkeeMessage ?? message;
  const shouldCreateMarkee =
    selectedFundingMarkee == null &&
    !isTopMarkeeOwner &&
    connectedMarkeeAddress == null;
  const ownedMarkeeHasEmptyMessage =
    ownedMarkeeAddress != null && ownedMarkeeMessage?.trim().length === 0;
  const shouldShowOwnedMarkeeEditor =
    isEditingMessage || ownedMarkeeHasEmptyMessage;
  const hasActiveStream = activeStreamRate > 0n;
  const doubleWinningMonthlyRateAmount =
    (hasActiveStream ?
      activeStreamRate * MARKEE_SECONDS_IN_MONTH
    : topMonthlyRateAmount) * 2n;
  const doubleWinningMonthlyRate = formatEthFundingInput(
    doubleWinningMonthlyRateAmount,
  );
  const messageByteLength = new TextEncoder().encode(editedMessage).length;
  const newMarkeeMessageByteLength = new TextEncoder().encode(
    newMarkeeMessage,
  ).length;
  const nameByteLength = new TextEncoder().encode(editedName).length;
  const newMarkeeNameByteLength = new TextEncoder().encode(
    newMarkeeName,
  ).length;
  const messageByteLimit = Number(maxMessageLength ?? "0") || 280;
  const nameByteLimit = Number(maxNameLength ?? "0") || 22;
  const hasPendingMessageUpdate =
    !isFundingAnotherMarkee &&
    ownedMarkeeAddress != null &&
    ownedMarkeeMessage != null &&
    editedMessage !== ownedMarkeeMessage;
  const hasPendingNameUpdate =
    !isFundingAnotherMarkee &&
    ownedMarkeeAddress != null &&
    editedName !== ownedMarkeeName;
  const { data: walletBalance, isLoading: isWalletBalanceLoading } = useBalance(
    {
      address: connectedAccount,
      chainId: markeeChainId,
      enabled: isLive && isOpen && connectedAccount != null,
      watch: true,
    },
  );
  const derivedMonthlyRateAmount = useMemo(() => {
    try {
      return parseEther(monthlyRate);
    } catch {
      return 0n;
    }
  }, [monthlyRate]);
  const initialMonthlyRateAmount = useMemo(() => {
    try {
      return parseEther(initialMonthlyRate);
    } catch {
      return 0n;
    }
  }, [initialMonthlyRate]);
  const ethxAvailableBalance = ethxWalletBalance - ethxWalletDeficit;
  const estimatedGasReserve = estimatedStreamGasCost ?? parseEther("0.0002");
  const streamAmounts = useMemo(() => {
    const baseAmounts = getMarkeeStreamAmounts(
      derivedMonthlyRateAmount,
      10n ** 18n,
      minimumMonthlyRateAmount,
    );
    const autoFunding = getMarkeeAutoFunding({
      ethxAvailableBalance,
      existingDeposit: existingStreamDeposit,
      nativeBalance: walletBalance?.value ?? 0n,
      ratePerSecond: baseAmounts.ratePerSecond,
    });
    return {
      ...baseAmounts,
      depositTopUp: autoFunding.depositTopUp,
      insufficientEth: autoFunding.insufficientEth,
      prefund: autoFunding.prefund,
      runwaySeconds: autoFunding.runwaySeconds,
      value: autoFunding.wrapValue,
    };
  }, [
    derivedMonthlyRateAmount,
    ethxAvailableBalance,
    existingStreamDeposit,
    walletBalance?.value,
  ]);
  const streamAmount = formatEthFundingInput(streamAmounts.value);
  const isStreamGasEstimatePending =
    connectedAccount != null &&
    streamTargetMarkeeAddress != null &&
    estimatedStreamGasCost == null;
  const previewNativeBalanceRequired =
    streamAmounts.value + estimatedGasReserve;
  const hasInsufficientWalletBalance =
    isLive &&
    connectedAccount != null &&
    !isWalletBalanceLoading &&
    !isStreamPositionLoading &&
    walletBalance != null &&
    walletBalance.value < previewNativeBalanceRequired;
  const insufficientBalanceMessage =
    hasInsufficientWalletBalance ?
      `Your wallet needs ${formatEthAmount(previewNativeBalanceRequired)} native ETH, including an estimated ${formatEthAmount(estimatedGasReserve)} ETH gas buffer. You currently have ${formatEthAmount(walletBalance?.value ?? 0n)} native ETH. ETHx can fund the stream but cannot pay network gas.${ethxWalletDeficit > 0n ? ` Your Superfluid account also has a ${formatEthAmount(ethxWalletDeficit)} ETHx deficit from existing streams.` : ""}`
    : null;
  const isBelowMinimum =
    derivedMonthlyRateAmount > 0n &&
    derivedMonthlyRateAmount < minimumMonthlyRateAmount;
  const displayedMonthlyRate =
    isMonthlyRateFocused ? monthlyRate : (
      formatEthAmountCompact(derivedMonthlyRateAmount, 6)
    );
  const monthlyRateUsd =
    ethUsdPrice != null && derivedMonthlyRateAmount > 0n ?
      Number(formatEther(derivedMonthlyRateAmount)) * ethUsdPrice
    : null;
  const streamFormError = streamValidationError;
  const autoFundingError =
    streamAmounts.insufficientEth ?
      "Your ETH and ETHx balances cannot cover the required streaming buffer. Add funds in Deposit Manager."
    : null;
  const canStartPreview =
    derivedMonthlyRateAmount >= minimumMonthlyRateAmount &&
    streamAmounts.ratePerSecond > 0n &&
    !streamAmounts.insufficientEth &&
    streamAmounts.prefund > streamAmounts.buffer &&
    (!shouldCreateMarkee ||
      (newMarkeeMessage.trim().length > 0 &&
        newMarkeeMessageByteLength <= messageByteLimit &&
        newMarkeeNameByteLength <= nameByteLimit)) &&
    (shouldCreateMarkee ||
      isFundingAnotherMarkee ||
      !shouldShowOwnedMarkeeEditor ||
      (editedMessage.trim().length > 0 &&
        messageByteLength <= messageByteLimit &&
        nameByteLength <= nameByteLimit));
  const isStreamFormDirty =
    !hasActiveStream ||
    derivedMonthlyRateAmount !== initialMonthlyRateAmount ||
    hasPendingMessageUpdate ||
    hasPendingNameUpdate ||
    isFundingAnotherMarkee;
  const isMarkeeMessageMissing =
    (shouldCreateMarkee && newMarkeeMessage.trim().length === 0) ||
    (!shouldCreateMarkee &&
      !isFundingAnotherMarkee &&
      shouldShowOwnedMarkeeEditor &&
      editedMessage.trim().length === 0);
  const paymentReviewMessage =
    selectedFundingMarkee != null ? selectedFundingMarkee.message
    : shouldCreateMarkee ? newMarkeeMessage.trim()
    : shouldShowOwnedMarkeeEditor ? editedMessage.trim()
    : displayedMarkeeMessage;
  const isStreamTargetPromoted =
    streamTargetMarkeeAddress != null &&
    topMarkeeAddress != null &&
    streamTargetMarkeeAddress.toLowerCase() === topMarkeeAddress.toLowerCase();
  const paymentReviewWillWin =
    isStreamTargetPromoted ||
    !hasTopStream ||
    derivedMonthlyRateAmount >= challengeMonthlyRateAmount;
  const additionalMonthlyRateToWin =
    challengeMonthlyRateAmount > derivedMonthlyRateAmount ?
      challengeMonthlyRateAmount - derivedMonthlyRateAmount
    : 0n;
  const newMarkeeMessageInput = (
    <div className="flex flex-col gap-4">
      <label className="flex flex-col gap-2">
        <span className="text-xs font-medium uppercase tracking-wider text-neutral-soft-content">
          Your message
        </span>
        <textarea
          className="textarea textarea-bordered min-h-24 w-full resize-none border-primary-content bg-neutral text-neutral-content dark:bg-primary-soft-dark font-mono shadow-[0_0_24px_rgb(var(--color-primary-content)/0.08)] outline-none focus:border-primary-content"
          value={newMarkeeMessage}
          onChange={(event) => setNewMarkeeMessage(event.target.value)}
          placeholder="Write the message you want to lead with"
          aria-label="New Markee message"
        />
        <span
          className={`text-xs ${newMarkeeMessageByteLength > messageByteLimit ? "text-danger-content" : "text-neutral-soft-content"}`}
        >
          {newMarkeeMessageByteLength}/{messageByteLimit}
        </span>
      </label>
      <label className="flex flex-col gap-2">
        <span className="text-xs font-medium uppercase tracking-wider text-neutral-soft-content">
          Your name{" "}
          <span className="normal-case text-neutral-content/40">
            (optional)
          </span>
        </span>
        <input
          className="input input-bordered w-full border-primary-content bg-neutral text-neutral-content dark:bg-primary-soft-dark outline-none focus:border-primary-content"
          value={newMarkeeName}
          onChange={(event) => setNewMarkeeName(event.target.value)}
          placeholder="Your name"
          aria-label="Your name"
        />
        <span
          className={`text-xs ${newMarkeeNameByteLength > nameByteLimit ? "text-danger-content" : "text-neutral-soft-content"}`}
        >
          {newMarkeeNameByteLength}/{nameByteLimit}
        </span>
      </label>
    </div>
  );

  useEffect(() => {
    if (isOpen) {
      setMonthlyRate(challengeMonthlyRate);
      setInitialMonthlyRate(challengeMonthlyRate);
      setIsReviewingPayment(false);
      setStreamValidationError(null);
      setNewMarkeeMessage("");
      setNewMarkeeName("");
    }
  }, [challengeMonthlyRate, isOpen]);

  useEffect(() => {
    setStreamValidationError(null);
  }, [ethxWalletBalance, ethxWalletDeficit, monthlyRate, walletBalance?.value]);

  useEffect(() => {
    if (isOpen) {
      setEditedMessage(ownedMarkeeMessage ?? message);
      setEditedName(ownedMarkeeName);
    }
  }, [isOpen, message, ownedMarkeeMessage, ownedMarkeeName]);

  useEffect(() => {
    if (
      !isOpen ||
      !isLive ||
      connectedAccount == null ||
      leaderboardAddress == null ||
      publicClient == null
    ) {
      setActiveStreamMarkee(null);
      setActiveStreamRate(0n);
      setEthxWalletBalance(0n);
      setEthxWalletDeficit(0n);
      setEthxAddress(null);
      setExistingStreamDeposit(0n);
      setIsStreamPositionLoading(false);
      return;
    }

    let cancelled = false;
    setIsStreamPositionLoading(true);
    setEthxWalletBalance(0n);
    setEthxWalletDeficit(0n);
    setEthxAddress(null);
    setExistingStreamDeposit(0n);

    void (async () => {
      const ethxResult = await publicClient.readContract({
        abi: streamingLeaderboardRuntimeABI,
        address: leaderboardAddress,
        functionName: "ETHX",
      });
      if (!isAddress(ethxResult)) {
        throw new Error("The Markee stream token is unavailable.");
      }
      const ethx = getAddress(ethxResult);
      if (!cancelled) setEthxAddress(ethx);
      const [activeMarkeeResult, flowRate, realtimeBalance, streamDeposit] =
        await Promise.all([
          publicClient.readContract({
            abi: streamingLeaderboardRuntimeABI,
            address: leaderboardAddress,
            args: [connectedAccount],
            functionName: "backerMarkee",
          }),
          publicClient.readContract({
            abi: cfaV1ForwarderABI,
            address: CFA_V1_FORWARDER_ADDRESS,
            args: [ethx, connectedAccount, leaderboardAddress],
            functionName: "getFlowrate",
          }),
          publicClient.readContract({
            abi: ethxApproveABI,
            address: ethx,
            args: [connectedAccount],
            functionName: "realtimeBalanceOfNow",
          }),
          publicClient.readContract({
            abi: streamingLeaderboardRuntimeABI,
            address: leaderboardAddress,
            args: [connectedAccount],
            functionName: "backerDeposit",
          }),
        ]);
      if (cancelled) return;

      const liveRate = flowRate > 0n ? flowRate : 0n;
      const availableBalance = realtimeBalance[0];
      setEthxAddress(ethx);
      setActiveStreamRate(liveRate);
      setEthxWalletBalance(availableBalance > 0n ? availableBalance : 0n);
      setEthxWalletDeficit(availableBalance < 0n ? -availableBalance : 0n);
      setExistingStreamDeposit(streamDeposit);
      setActiveStreamMarkee(
        (
          liveRate > 0n &&
            isAddress(activeMarkeeResult) &&
            activeMarkeeResult !== zeroAddress
        ) ?
          getAddress(activeMarkeeResult)
        : null,
      );
      if (liveRate > 0n) {
        const liveMonthlyRate = formatEthInput(
          liveRate * MARKEE_SECONDS_IN_MONTH,
        );
        setMonthlyRate(liveMonthlyRate);
        setInitialMonthlyRate(liveMonthlyRate);
      }
    })()
      .catch((error: unknown) => {
        logOnce(
          "warn",
          "[CommunityMarkee] Unable to load the connected wallet's stream",
          error,
        );
      })
      .finally(() => {
        if (!cancelled) setIsStreamPositionLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    connectedAccount,
    isLive,
    isOpen,
    leaderboardAddress,
    publicClient,
    streamPositionRefreshKey,
  ]);

  useEffect(() => {
    if (
      !isOpen ||
      !isLive ||
      connectedAccount == null ||
      leaderboardAddress == null ||
      publicClient == null
    ) {
      setConnectedMarkeeAddress(null);
      setConnectedMarkeeMessage(null);
      setConnectedMarkeeName(null);
      setIsConnectedMarkeeLoading(false);
      return;
    }
    if (isTopMarkeeOwner) {
      setConnectedMarkeeAddress(null);
      setConnectedMarkeeMessage(null);
      setConnectedMarkeeName(null);
      setIsConnectedMarkeeLoading(false);
      return;
    }

    let cancelled = false;
    setConnectedMarkeeAddress(null);
    setConnectedMarkeeMessage(null);
    setConnectedMarkeeName(null);
    setIsConnectedMarkeeLoading(true);

    void (async () => {
      const selectConnectedMarkee = async (markeeAddress: Address) => {
        const [markeeMessage, markeeName] = await Promise.all([
          publicClient.readContract({
            abi: markeeOwnerABI,
            address: markeeAddress,
            functionName: "message",
          }),
          publicClient.readContract({
            abi: markeeOwnerABI,
            address: markeeAddress,
            functionName: "name",
          }),
        ]);
        if (!cancelled) {
          setConnectedMarkeeAddress(markeeAddress);
          setConnectedMarkeeMessage(markeeMessage);
          setConnectedMarkeeName(markeeName);
        }
      };

      const activeMarkee = await publicClient.readContract({
        abi: streamingLeaderboardRuntimeABI,
        address: leaderboardAddress,
        args: [connectedAccount],
        functionName: "backerMarkee",
      });
      if (isAddress(activeMarkee) && activeMarkee !== zeroAddress) {
        const activeMarkeeAddress = getAddress(activeMarkee);
        const activeMarkeeOwner = await publicClient.readContract({
          abi: markeeOwnerABI,
          address: activeMarkeeAddress,
          functionName: "owner",
        });
        if (
          isAddress(activeMarkeeOwner) &&
          activeMarkeeOwner.toLowerCase() === connectedAccount.toLowerCase()
        ) {
          await selectConnectedMarkee(activeMarkeeAddress);
          return;
        }
      }

      const count = await publicClient.readContract({
        abi: streamingLeaderboardRuntimeABI,
        address: leaderboardAddress,
        functionName: "markeeCount",
      });
      let cursor = count;
      const pageSize = 50n;

      while (!cancelled && cursor > 0n) {
        const size = cursor < pageSize ? cursor : pageSize;
        const offset = cursor - size;
        const markees = await publicClient.readContract({
          abi: streamingLeaderboardRuntimeABI,
          address: leaderboardAddress,
          args: [offset, size],
          functionName: "getMarkees",
        });
        const owners = await publicClient.multicall({
          allowFailure: true,
          contracts: markees.map((markeeAddress) => ({
            abi: markeeOwnerABI,
            address: markeeAddress,
            functionName: "owner" as const,
          })),
        });

        for (let index = markees.length - 1; index >= 0; index -= 1) {
          const ownerResult = owners[index];
          if (
            ownerResult?.status === "success" &&
            isAddress(ownerResult.result) &&
            ownerResult.result.toLowerCase() === connectedAccount.toLowerCase()
          ) {
            await selectConnectedMarkee(getAddress(markees[index]));
            return;
          }
        }

        cursor = offset;
      }
    })()
      .catch((error: unknown) => {
        logOnce(
          "warn",
          "[CommunityMarkee] Unable to resolve the connected wallet's Markee",
          error,
        );
      })
      .finally(() => {
        if (!cancelled) setIsConnectedMarkeeLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    connectedAccount,
    isLive,
    isOpen,
    isTopMarkeeOwner,
    leaderboardAddress,
    publicClient,
  ]);

  useEffect(() => {
    if (
      !isOpen ||
      !isLive ||
      connectedAccount == null ||
      leaderboardAddress == null ||
      streamTargetMarkeeAddress == null ||
      publicClient == null ||
      isConnectedMarkeeLoading ||
      isStreamPositionLoading ||
      streamAmounts.ratePerSecond <= 0n ||
      streamAmounts.prefund <= streamAmounts.buffer
    ) {
      setEstimatedStreamGasCost(null);
      setIsStreamGasEstimateLoading(false);
      return;
    }

    let cancelled = false;
    setEstimatedStreamGasCost(null);
    setIsStreamGasEstimateLoading(true);

    const timeout = window.setTimeout(() => {
      void (async () => {
        const [ethxResult, hostResult, poolResult] = await Promise.all([
          publicClient.readContract({
            abi: streamingLeaderboardRuntimeABI,
            address: leaderboardAddress,
            functionName: "ETHX",
          }),
          publicClient.readContract({
            abi: streamingLeaderboardRuntimeABI,
            address: leaderboardAddress,
            functionName: "HOST",
          }),
          publicClient.readContract({
            abi: streamingLeaderboardRuntimeABI,
            address: leaderboardAddress,
            args: [streamTargetMarkeeAddress],
            functionName: "poolOf",
          }),
        ]);
        if (
          !isAddress(ethxResult) ||
          !isAddress(hostResult) ||
          !isAddress(poolResult) ||
          poolResult === zeroAddress
        ) {
          throw new Error("The Markee stream configuration is unavailable.");
        }

        const ethx = getAddress(ethxResult);
        const host = getAddress(hostResult);
        const [
          cfaResult,
          gdaResult,
          realtimeBalance,
          allowance,
          existingMarkeeResult,
          existingDeposit,
          existingFlowRate,
        ] = await Promise.all([
          publicClient.readContract({
            abi: superfluidHostABI,
            address: host,
            args: [CFA_AGREEMENT_ID],
            functionName: "getAgreementClass",
          }),
          publicClient.readContract({
            abi: superfluidHostABI,
            address: host,
            args: [GDA_AGREEMENT_ID],
            functionName: "getAgreementClass",
          }),
          publicClient.readContract({
            abi: ethxApproveABI,
            address: ethx,
            args: [connectedAccount],
            functionName: "realtimeBalanceOfNow",
          }),
          publicClient.readContract({
            abi: ethxApproveABI,
            address: ethx,
            args: [connectedAccount, leaderboardAddress],
            functionName: "allowance",
          }),
          publicClient.readContract({
            abi: streamingLeaderboardRuntimeABI,
            address: leaderboardAddress,
            args: [connectedAccount],
            functionName: "backerMarkee",
          }),
          publicClient.readContract({
            abi: streamingLeaderboardRuntimeABI,
            address: leaderboardAddress,
            args: [connectedAccount],
            functionName: "backerDeposit",
          }),
          publicClient.readContract({
            abi: cfaV1ForwarderABI,
            address: CFA_V1_FORWARDER_ADDRESS,
            args: [ethx, connectedAccount, leaderboardAddress],
            functionName: "getFlowrate",
          }),
        ]);
        if (!isAddress(cfaResult) || !isAddress(gdaResult)) {
          throw new Error("The Superfluid agreements are unavailable.");
        }

        const depositTopUp =
          streamAmounts.buffer > existingDeposit ?
            streamAmounts.buffer - existingDeposit
          : 0n;
        const { requiresApproval, wrapValue } = getMarkeeStreamFunding({
          ethxAllowance: allowance,
          ethxAvailableBalance: realtimeBalance[0],
          requiredBuffer: depositTopUp,
          totalRequired: depositTopUp + streamAmounts.prefund,
        });
        const existingMarkee =
          (
            isAddress(existingMarkeeResult) &&
            existingMarkeeResult !== zeroAddress
          ) ?
            getAddress(existingMarkeeResult)
          : undefined;
        const operations = buildMarkeeOpenStreamOperations({
          approvalAmount: requiresApproval ? depositTopUp : 0n,
          backer: connectedAccount,
          board: leaderboardAddress,
          buffer: depositTopUp,
          cfaAgreement: getAddress(cfaResult),
          ethx,
          existingMarkee,
          existingRatePerSecond:
            existingFlowRate > 0n ? existingFlowRate : undefined,
          gdaAgreement: getAddress(gdaResult),
          markee: streamTargetMarkeeAddress,
          pool: getAddress(poolResult),
          ratePerSecond: streamAmounts.ratePerSecond,
          wrapValue,
        });
        const [gasEstimate, gasPrice] = await Promise.all([
          publicClient.estimateContractGas({
            abi: superfluidHostABI,
            account: connectedAccount,
            address: host,
            args: [operations],
            functionName: "batchCall",
            value: wrapValue,
          }),
          publicClient.getGasPrice(),
        ]);
        const { estimatedGasCost } = getMarkeeRequiredNativeBalance({
          gasEstimate,
          gasPrice,
          wrapValue,
        });
        if (!cancelled) setEstimatedStreamGasCost(estimatedGasCost);
      })()
        .catch((error: unknown) => {
          logOnce(
            "warn",
            "[CommunityMarkee] Unable to estimate the stream transaction fee",
            error,
          );
        })
        .finally(() => {
          if (!cancelled) setIsStreamGasEstimateLoading(false);
        });
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
    };
  }, [
    connectedAccount,
    isConnectedMarkeeLoading,
    isLive,
    isOpen,
    isStreamPositionLoading,
    leaderboardAddress,
    streamTargetMarkeeAddress,
    publicClient,
    streamAmounts,
  ]);

  const handleClose = () => {
    setIsPreviewComplete(false);
    setIsStreaming(false);
    setIsEditingMessage(false);
    setIsReviewingPayment(false);
    setSelectedFundingMarkee(null);
    onClose();
  };

  const handleSelectFundingMarkee = (
    entry: StreamingMarkeeLeaderboardEntry,
  ) => {
    setSelectedFundingMarkee(entry);
    setMonthlyRate(challengeMonthlyRate);
    setIsEditingMessage(false);
    setIsReviewingPayment(false);
    setStreamValidationError(null);
  };

  const beginTransactionNotification = (
    contractName: string,
    targetAddress?: Address,
  ) => {
    transactionNotificationAttempt.current += 1;
    const toastId = `markee-${transactionNotificationAttempt.current}`;
    setTransactionNotification({
      contractName,
      status: "waiting",
      targetAddress,
      toastId,
    });
    return toastId;
  };

  const updateTransactionNotification = (
    toastId: string,
    update: Partial<MarkeeTransactionNotification>,
  ) => {
    setTransactionNotification((current) =>
      current?.toastId === toastId ? { ...current, ...update } : current,
    );
  };

  const showStreamError = (error: unknown, fallback: string) => {
    const toastMessage = getTransactionErrorMessage(error, fallback);

    toast.error(toastMessage, { toastId: "markee-stream-error" });

    return toastMessage;
  };

  const restoreOriginalChain = async (originalChainId: number | undefined) => {
    if (
      originalChainId == null ||
      originalChainId === markeeChainId ||
      switchNetworkAsync == null ||
      getAccount(wagmiConfig).chainId === originalChainId
    ) {
      return;
    }

    try {
      await switchNetworkAsync(originalChainId);
    } catch (error) {
      logOnce(
        "warn",
        "[CommunityMarkee] Unable to restore the original wallet chain",
        error,
      );
      toast.warn(
        "Transaction submitted, but your wallet could not switch back to the original network.",
        { toastId: "markee-network-restore-warning" },
      );
    }
  };

  const handleStartStream = async () => {
    if (markeeBatch.hasPending()) {
      showStreamError(
        null,
        "A previous batch may still be pending. Check your wallet before retrying.",
      );
      return;
    }
    if (!isLive) {
      setIsPreviewComplete(true);
      return;
    }
    if (connectedAccount == null) {
      showStreamError(null, "Connect a wallet to start streaming.");
      return;
    }
    const originalChainId = connectedChain?.id;
    let actionWalletClient = walletClient;
    if (connectedChain?.id !== markeeChainId) {
      if (switchNetworkAsync == null) {
        showStreamError(
          null,
          "Switch your wallet to Ethereum Sepolia to continue.",
        );
        return;
      }
      try {
        await switchNetworkAsync(markeeChainId);
        actionWalletClient = await getWalletClient(wagmiConfig, {
          chainId: markeeChainId,
        });
      } catch (error) {
        showStreamError(error, "Unable to switch to Ethereum Sepolia.");
        return;
      }
    }
    if (publicClient == null || actionWalletClient == null) {
      showStreamError(null, "The Sepolia wallet client is not ready yet.");
      return;
    }
    if (shouldCreateMarkee && newMarkeeMessage.trim().length === 0) {
      showStreamError(null, "Add a message for your Markee.");
      return;
    }
    if (shouldCreateMarkee && newMarkeeMessageByteLength > messageByteLimit) {
      showStreamError(
        null,
        `Keep your Markee message within ${messageByteLimit} bytes.`,
      );
      return;
    }
    if (
      !shouldCreateMarkee &&
      !isFundingAnotherMarkee &&
      shouldShowOwnedMarkeeEditor &&
      editedMessage.trim().length === 0
    ) {
      showStreamError(null, "Add a message for your Markee.");
      return;
    }
    if (
      !shouldCreateMarkee &&
      !isFundingAnotherMarkee &&
      messageByteLength > messageByteLimit
    ) {
      showStreamError(
        null,
        `Keep your Markee message within ${messageByteLimit} bytes.`,
      );
      return;
    }
    if (
      !shouldCreateMarkee &&
      !isFundingAnotherMarkee &&
      nameByteLength > nameByteLimit
    ) {
      showStreamError(null, `Keep your name within ${nameByteLimit} bytes.`);
      return;
    }

    setIsStreaming(true);
    setCreateTransaction({
      contractName: "Create Markee",
      message: "Create your message on this leaderboard.",
      status: "idle",
    });
    setMessageTransaction({
      contractName: "Update Markee message",
      message: "Save your message on this leaderboard.",
      status: "idle",
    });
    setNameTransaction({
      contractName: "Update Markee name",
      message: "Save your name on this leaderboard.",
      status: "idle",
    });
    setStreamTransaction({
      contractName: "Start stream",
      message: "Fund and open the stream to your Markee.",
      status: "idle",
    });
    setShowCreateTransaction(false);
    setShowMessageTransaction(false);
    setShowNameTransaction(false);
    setIsTransactionModalOpen(false);
    toast.dismiss("markee-stream-error");
    let activeStep:
      | "create"
      | "preflight"
      | "stream"
      | "update-message"
      | "update-name" = "preflight";
    let showsTransactionModal = false;
    let targetMarkeeAddress = streamTargetMarkeeAddress;
    let targetPoolAddress: Address | undefined;
    let createTransactionHash: `0x${string}` | undefined;
    let messageTransactionHash: `0x${string}` | undefined;
    let nameTransactionHash: `0x${string}` | undefined;
    let streamTransactionHash: `0x${string}` | undefined;
    let notificationToastId: string | undefined;
    try {
      const amounts = streamAmounts;
      if (amounts.ratePerSecond <= 0n || amounts.prefund <= amounts.buffer) {
        throw new Error("Fund the stream for longer than its required buffer.");
      }

      const [ethxResult, hostResult] = await Promise.all([
        publicClient.readContract({
          abi: streamingLeaderboardRuntimeABI,
          address: leaderboardAddress,
          functionName: "ETHX",
        }),
        publicClient.readContract({
          abi: streamingLeaderboardRuntimeABI,
          address: leaderboardAddress,
          functionName: "HOST",
        }),
      ]);
      if (!isAddress(ethxResult) || !isAddress(hostResult)) {
        throw new Error("The Markee stream configuration is invalid.");
      }
      const ethx = getAddress(ethxResult);
      const host = getAddress(hostResult);
      const [
        cfaResult,
        gdaResult,
        ethxRealtimeBalance,
        ethxAllowance,
        existingMarkeeResult,
        existingDeposit,
        existingFlowRate,
      ] = await Promise.all([
        publicClient.readContract({
          abi: superfluidHostABI,
          address: host,
          args: [CFA_AGREEMENT_ID],
          functionName: "getAgreementClass",
        }),
        publicClient.readContract({
          abi: superfluidHostABI,
          address: host,
          args: [GDA_AGREEMENT_ID],
          functionName: "getAgreementClass",
        }),
        publicClient.readContract({
          abi: ethxApproveABI,
          address: ethx,
          args: [connectedAccount],
          functionName: "realtimeBalanceOfNow",
        }),
        publicClient.readContract({
          abi: ethxApproveABI,
          address: ethx,
          args: [connectedAccount, leaderboardAddress],
          functionName: "allowance",
        }),
        publicClient.readContract({
          abi: streamingLeaderboardRuntimeABI,
          address: leaderboardAddress,
          args: [connectedAccount],
          functionName: "backerMarkee",
        }),
        publicClient.readContract({
          abi: streamingLeaderboardRuntimeABI,
          address: leaderboardAddress,
          args: [connectedAccount],
          functionName: "backerDeposit",
        }),
        publicClient.readContract({
          abi: cfaV1ForwarderABI,
          address: CFA_V1_FORWARDER_ADDRESS,
          args: [ethx, connectedAccount, leaderboardAddress],
          functionName: "getFlowrate",
        }),
      ]);
      if (!isAddress(cfaResult) || !isAddress(gdaResult)) {
        throw new Error("The Superfluid agreements are unavailable.");
      }

      const depositTopUp =
        amounts.buffer > existingDeposit ?
          amounts.buffer - existingDeposit
        : 0n;
      const { requiresApproval, wrapValue } = getMarkeeStreamFunding({
        ethxAllowance,
        ethxAvailableBalance: ethxRealtimeBalance[0],
        requiredBuffer: depositTopUp,
        totalRequired: depositTopUp + amounts.prefund,
      });
      const nativeBalance = await publicClient.getBalance({
        address: connectedAccount,
      });
      if (nativeBalance < wrapValue) {
        setStreamValidationError(
          `Your wallet needs at least ${formatEthAmount(wrapValue)} ETH plus gas to fund this stream.`,
        );
        return;
      }
      const existingMarkeeAddress =
        (
          isAddress(existingMarkeeResult) &&
          existingMarkeeResult !== zeroAddress
        ) ?
          getAddress(existingMarkeeResult)
        : undefined;
      const plannedTransactionCount =
        Number(shouldCreateMarkee) +
        Number(!shouldCreateMarkee && hasPendingMessageUpdate) +
        Number(!shouldCreateMarkee && hasPendingNameUpdate) +
        1;
      showsTransactionModal = plannedTransactionCount > 1;
      setShowCreateTransaction(shouldCreateMarkee);
      setShowMessageTransaction(!shouldCreateMarkee && hasPendingMessageUpdate);
      setShowNameTransaction(!shouldCreateMarkee && hasPendingNameUpdate);
      if (showsTransactionModal) {
        setIsTransactionModalOpen(true);
        onClose();
      } else if (
        shouldCreateMarkee ||
        hasPendingMessageUpdate ||
        hasPendingNameUpdate
      ) {
        onClose();
      }

      if (shouldCreateMarkee) {
        activeStep = "create";
        setCreateTransaction({
          contractName: "Create Markee",
          message: "Confirm Markee creation in your wallet.",
          status: "waiting",
        });
        notificationToastId = beginTransactionNotification(
          "Create Markee",
          leaderboardAddress,
        );
        createTransactionHash = await actionWalletClient.writeContract({
          abi: streamingLeaderboardRuntimeABI,
          address: leaderboardAddress,
          args: [newMarkeeMessage.trim(), newMarkeeName.trim()],
          functionName: "createMarkee",
        });
        updateTransactionNotification(notificationToastId, {
          status: "loading",
          transactionHash: createTransactionHash,
        });
        setCreateTransaction({
          contractName: "Create Markee",
          message: "Waiting for your Markee to be confirmed…",
          status: "loading",
        });
        const createReceipt = await publicClient.waitForTransactionReceipt({
          hash: createTransactionHash,
        });
        if (createReceipt.status !== "success") {
          throw new Error("The Markee creation transaction reverted.");
        }

        let registeredMarkeeAddress: Address | undefined;
        let registeredPoolAddress: Address | undefined;
        for (const log of createReceipt.logs) {
          if (log.address.toLowerCase() !== leaderboardAddress.toLowerCase()) {
            continue;
          }
          try {
            const decoded = decodeEventLog({
              abi: streamingLeaderboardRuntimeABI,
              data: log.data,
              topics: log.topics,
            });
            if (decoded.eventName === "MarkeeCreated") {
              targetMarkeeAddress = getAddress(decoded.args.markeeAddress);
            }
            if (decoded.eventName === "MarkeeRegistered") {
              registeredMarkeeAddress = getAddress(decoded.args.markeeAddress);
              registeredPoolAddress = getAddress(decoded.args.pool);
            }
          } catch {
            // Other leaderboard events in the receipt are unrelated.
          }
        }
        if (
          targetMarkeeAddress == null ||
          targetMarkeeAddress === zeroAddress ||
          targetMarkeeAddress === topMarkeeAddress
        ) {
          throw new Error("Unable to find the newly created Markee.");
        }
        const markeeIsRegistered = await waitForMarkeeRegistration({
          isRegistered: async () =>
            Boolean(
              await publicClient.readContract({
                abi: streamingLeaderboardRuntimeABI,
                address: leaderboardAddress,
                args: [targetMarkeeAddress as Address],
                functionName: "isMarkeeOnLeaderboard",
              }),
            ),
        });
        if (!markeeIsRegistered) {
          throw new Error(
            "Your Markee is still being confirmed. Please try again in a moment.",
          );
        }
        setCreateTransaction({
          contractName: "Create Markee",
          message: "Markee created.",
          status: "success",
        });
        updateTransactionNotification(notificationToastId, {
          status: "success",
        });
        activeStep = "stream";
        if (
          registeredMarkeeAddress?.toLowerCase() ===
          targetMarkeeAddress.toLowerCase()
        ) {
          targetPoolAddress = registeredPoolAddress;
        }
        setConnectedMarkeeAddress(targetMarkeeAddress);
        setConnectedMarkeeMessage(newMarkeeMessage.trim());
        setConnectedMarkeeName(newMarkeeName.trim());
      } else {
        // For an existing Markee, every address and calldata item is known now.
        // Keep creation on the confirmed path because its address comes from the receipt.
        if (
          targetMarkeeAddress != null &&
          (hasPendingMessageUpdate || hasPendingNameUpdate)
        ) {
          if (targetPoolAddress == null) {
            const poolResult = await publicClient.readContract({
              abi: streamingLeaderboardRuntimeABI,
              address: leaderboardAddress,
              args: [targetMarkeeAddress],
              functionName: "poolOf",
            });
            if (isAddress(poolResult) && poolResult !== zeroAddress)
              targetPoolAddress = getAddress(poolResult);
          }
          if (targetPoolAddress != null) {
            const operations = buildMarkeeOpenStreamOperations({
              approvalAmount: requiresApproval ? depositTopUp : 0n,
              backer: connectedAccount,
              board: leaderboardAddress,
              buffer: depositTopUp,
              cfaAgreement: getAddress(cfaResult),
              ethx,
              existingMarkee: existingMarkeeAddress,
              existingRatePerSecond:
                existingFlowRate > 0n ? existingFlowRate : undefined,
              gdaAgreement: getAddress(gdaResult),
              markee: targetMarkeeAddress,
              pool: targetPoolAddress,
              ratePerSecond: amounts.ratePerSecond,
              wrapValue,
            });
            const calls = [
              ...(hasPendingMessageUpdate ?
                [
                  {
                    to: leaderboardAddress,
                    data: encodeFunctionData({
                      abi: streamingLeaderboardRuntimeABI,
                      functionName: "updateMessage",
                      args: [targetMarkeeAddress, editedMessage.trim()],
                    }),
                  },
                ]
              : []),
              ...(hasPendingNameUpdate ?
                [
                  {
                    to: leaderboardAddress,
                    data: encodeFunctionData({
                      abi: streamingLeaderboardRuntimeABI,
                      functionName: "updateName",
                      args: [targetMarkeeAddress, editedName.trim()],
                    }),
                  },
                ]
              : []),
              {
                to: host,
                data: encodeFunctionData({
                  abi: superfluidHostABI,
                  functionName: "batchCall",
                  args: [operations],
                }),
                value: wrapValue,
              },
            ];
            if (
              await markeeBatch.sendIfSupported(calls, {
                markee: targetMarkeeAddress,
                rate: amounts.ratePerSecond.toString(),
                ...(hasPendingMessageUpdate ?
                  { message: editedMessage.trim() }
                : {}),
                ...(hasPendingNameUpdate ? { name: editedName.trim() } : {}),
              })
            ) {
              await restoreOriginalChain(originalChainId);
              setMessageTransaction((previous) => ({
                ...previous,
                status: hasPendingMessageUpdate ? "loading" : "idle",
              }));
              setNameTransaction((previous) => ({
                ...previous,
                status: hasPendingNameUpdate ? "loading" : "idle",
              }));
              setStreamTransaction((previous) => ({
                ...previous,
                status: "loading",
                message: "Waiting for the atomic batch…",
              }));
              return;
            }
          }
        }
        if (hasPendingMessageUpdate && targetMarkeeAddress != null) {
          activeStep = "update-message";
          setMessageTransaction({
            contractName: "Update Markee message",
            message: "Confirm your message in your wallet.",
            status: "waiting",
          });
          notificationToastId = beginTransactionNotification(
            "Update Markee message",
            leaderboardAddress,
          );
          messageTransactionHash = await actionWalletClient.writeContract({
            abi: streamingLeaderboardRuntimeABI,
            address: leaderboardAddress,
            args: [targetMarkeeAddress, editedMessage.trim()],
            functionName: "updateMessage",
          });
          updateTransactionNotification(notificationToastId, {
            status: "loading",
            transactionHash: messageTransactionHash,
          });
          setMessageTransaction({
            contractName: "Update Markee message",
            message: "Waiting for your message to be confirmed…",
            status: "loading",
          });
          const receipt = await publicClient.waitForTransactionReceipt({
            hash: messageTransactionHash,
          });
          if (receipt.status !== "success") {
            throw new Error("The message update transaction reverted.");
          }
          setConnectedMarkeeMessage(editedMessage.trim());
          if (isTopMarkeeOwner) onMessageUpdated(editedMessage.trim());
          setMessageTransaction({
            contractName: "Update Markee message",
            message: "Message updated.",
            status: "success",
          });
          updateTransactionNotification(notificationToastId, {
            status: "success",
          });
        }

        if (hasPendingNameUpdate && targetMarkeeAddress != null) {
          activeStep = "update-name";
          setNameTransaction({
            contractName: "Update Markee name",
            message: "Confirm your name in your wallet.",
            status: "waiting",
          });
          notificationToastId = beginTransactionNotification(
            "Update Markee name",
            leaderboardAddress,
          );
          nameTransactionHash = await actionWalletClient.writeContract({
            abi: streamingLeaderboardRuntimeABI,
            address: leaderboardAddress,
            args: [targetMarkeeAddress, editedName.trim()],
            functionName: "updateName",
          });
          updateTransactionNotification(notificationToastId, {
            status: "loading",
            transactionHash: nameTransactionHash,
          });
          setNameTransaction({
            contractName: "Update Markee name",
            message: "Waiting for your name to be confirmed…",
            status: "loading",
          });
          const receipt = await publicClient.waitForTransactionReceipt({
            hash: nameTransactionHash,
          });
          if (receipt.status !== "success") {
            throw new Error("The name update transaction reverted.");
          }
          setConnectedMarkeeName(editedName.trim());
          setNameTransaction({
            contractName: "Update Markee name",
            message: "Name updated.",
            status: "success",
          });
          updateTransactionNotification(notificationToastId, {
            status: "success",
          });
        }
      }

      if (targetMarkeeAddress == null) {
        throw new Error("The target Markee is unavailable.");
      }
      if (targetPoolAddress == null) {
        const poolResult = await publicClient.readContract({
          abi: streamingLeaderboardRuntimeABI,
          address: leaderboardAddress,
          args: [targetMarkeeAddress],
          functionName: "poolOf",
        });
        if (!isAddress(poolResult) || poolResult === zeroAddress) {
          throw new Error("The Markee refund pool is unavailable.");
        }
        targetPoolAddress = getAddress(poolResult);
      }
      const pool = targetPoolAddress;

      activeStep = "stream";
      setStreamTransaction({
        contractName: existingFlowRate > 0n ? "Replace stream" : "Start stream",
        message:
          existingFlowRate > 0n ?
            "Confirm the stream replacement in your wallet."
          : "Confirm the stream transaction in your wallet.",
        status: "waiting",
      });
      const operations = buildMarkeeOpenStreamOperations({
        approvalAmount: requiresApproval ? depositTopUp : 0n,
        backer: connectedAccount,
        board: leaderboardAddress,
        buffer: depositTopUp,
        cfaAgreement: getAddress(cfaResult),
        ethx,
        existingMarkee: existingMarkeeAddress,
        existingRatePerSecond:
          existingFlowRate > 0n ? existingFlowRate : undefined,
        gdaAgreement: getAddress(gdaResult),
        markee: targetMarkeeAddress,
        pool,
        ratePerSecond: amounts.ratePerSecond,
        wrapValue,
      });
      const [gasEstimate, gasPrice] = await Promise.all([
        publicClient.estimateContractGas({
          abi: superfluidHostABI,
          account: connectedAccount,
          address: host,
          args: [operations],
          functionName: "batchCall",
          value: wrapValue,
        }),
        publicClient.getGasPrice(),
      ]);
      const { bufferedGas, estimatedGasCost, requiredBalance } =
        getMarkeeRequiredNativeBalance({
          gasEstimate,
          gasPrice,
          wrapValue,
        });
      if (nativeBalance < requiredBalance) {
        setStreamValidationError(
          `Your wallet needs ${formatEthAmount(requiredBalance)} ETH, including an estimated ${formatEthAmount(estimatedGasCost)} ETH gas buffer. You currently have ${formatEthAmount(nativeBalance)} ETH.`,
        );
        if (
          createTransactionHash != null ||
          messageTransactionHash != null ||
          nameTransactionHash != null
        ) {
          await restoreOriginalChain(originalChainId);
        }
        return;
      }
      if (!showsTransactionModal) onClose();
      notificationToastId = beginTransactionNotification(
        existingFlowRate > 0n ? "Replace Markee stream" : "Start Markee stream",
        host,
      );
      streamTransactionHash = await actionWalletClient.writeContract({
        abi: superfluidHostABI,
        address: host,
        args: [operations],
        functionName: "batchCall",
        gas: bufferedGas,
        value: wrapValue,
      });
      updateTransactionNotification(notificationToastId, {
        status: "loading",
        transactionHash: streamTransactionHash,
      });
      await restoreOriginalChain(originalChainId);
      setStreamTransaction({
        contractName: existingFlowRate > 0n ? "Replace stream" : "Start stream",
        message:
          existingFlowRate > 0n ?
            "Waiting for the stream replacement to be confirmed…"
          : "Waiting for the stream to be confirmed…",
        status: "loading",
      });
      const streamReceipt = await publicClient.waitForTransactionReceipt({
        hash: streamTransactionHash,
      });
      if (streamReceipt.status !== "success") {
        throw new Error("The stream transaction reverted.");
      }

      setStreamTransaction({
        contractName: existingFlowRate > 0n ? "Replace stream" : "Start stream",
        message: existingFlowRate > 0n ? "Stream replaced." : "Stream started.",
        status: "success",
      });
      updateTransactionNotification(notificationToastId, {
        status: "success",
      });
      setActiveStreamMarkee(targetMarkeeAddress);
      setActiveStreamRate(amounts.ratePerSecond);
      setIsEditingMessage(false);
      onStreamUpdated();
    } catch (error) {
      if (notificationToastId != null) {
        updateTransactionNotification(notificationToastId, {
          error: getTransactionError(error, "The Markee transaction failed."),
          status: "error",
        });
      }
      if (!isUserRejectedTransactionError(error)) {
        const errorContext = {
          type: "markee-transaction-error",
          step: activeStep,
          chainId: markeeChainId,
          connectedAccount,
          leaderboardAddress,
          targetMarkeeAddress,
          createTransactionHash,
          messageTransactionHash,
          nameTransactionHash,
          streamTransactionHash,
          streamAmount,
          monthlyRate,
          autoFundingRunwaySeconds: streamAmounts.runwaySeconds.toString(),
          autoWrapValue: streamAmounts.value.toString(),
          tags: {
            error_type: "markee-transaction-error",
            transaction_step: activeStep,
            chain_id: markeeChainId,
          },
        };
        logOnce(
          "error",
          "[CommunityMarkee] Markee transaction failed",
          error,
          errorContext,
        );
        reportClientError(error, errorContext);
      }

      const errorMessage = getTransactionErrorMessage(
        error,
        "Unable to start the stream.",
      );
      if (notificationToastId == null) {
        showStreamError(error, "Unable to start the stream.");
      }
      if (showsTransactionModal && activeStep === "create") {
        setCreateTransaction({
          contractName: "Create Markee",
          message: errorMessage,
          status: "error",
        });
      }
      if (showsTransactionModal && activeStep === "update-message") {
        setMessageTransaction({
          contractName: "Update Markee message",
          message: errorMessage,
          status: "error",
        });
      }
      if (showsTransactionModal && activeStep === "update-name") {
        setNameTransaction({
          contractName: "Update Markee name",
          message: errorMessage,
          status: "error",
        });
      }
      if (showsTransactionModal && activeStep === "stream") {
        setStreamTransaction({
          contractName: "Start stream",
          message: errorMessage,
          status: "error",
        });
      }
    } finally {
      setIsStreaming(false);
    }
  };

  const handleStopStream = async () => {
    if (
      !isLive ||
      !hasActiveStream ||
      connectedAccount == null ||
      leaderboardAddress == null ||
      markeeChainId == null
    ) {
      return;
    }
    const originalChainId = connectedChain?.id;
    let actionWalletClient = walletClient;
    if (connectedChain?.id !== markeeChainId) {
      if (switchNetworkAsync == null) {
        showStreamError(
          null,
          "Switch your wallet to Ethereum Sepolia to stop streaming.",
        );
        return;
      }
      try {
        await switchNetworkAsync(markeeChainId);
        actionWalletClient = await getWalletClient(wagmiConfig, {
          chainId: markeeChainId,
        });
      } catch (error) {
        showStreamError(error, "Unable to switch to Ethereum Sepolia.");
        return;
      }
    }
    if (publicClient == null || actionWalletClient == null) {
      showStreamError(null, "The Sepolia wallet client is not ready yet.");
      return;
    }

    setIsStoppingStream(true);
    toast.dismiss("markee-stream-error");
    let stopTransactionHash: `0x${string}` | undefined;
    let notificationToastId: string | undefined;
    try {
      const [ethxResult, hostResult] = await Promise.all([
        publicClient.readContract({
          abi: streamingLeaderboardRuntimeABI,
          address: leaderboardAddress,
          functionName: "ETHX",
        }),
        publicClient.readContract({
          abi: streamingLeaderboardRuntimeABI,
          address: leaderboardAddress,
          functionName: "HOST",
        }),
      ]);
      if (!isAddress(ethxResult) || !isAddress(hostResult)) {
        throw new Error("The Markee stream configuration is unavailable.");
      }
      const ethx = getAddress(ethxResult);
      const host = getAddress(hostResult);
      const [cfaResult, currentFlowRate, topMarkeeResult, rankedMarkeesResult] =
        await Promise.all([
          publicClient.readContract({
            abi: superfluidHostABI,
            address: host,
            args: [CFA_AGREEMENT_ID],
            functionName: "getAgreementClass",
          }),
          publicClient.readContract({
            abi: cfaV1ForwarderABI,
            address: CFA_V1_FORWARDER_ADDRESS,
            args: [ethx, connectedAccount, leaderboardAddress],
            functionName: "getFlowrate",
          }),
          publicClient.readContract({
            abi: streamingLeaderboardRuntimeABI,
            address: leaderboardAddress,
            functionName: "topMarkee",
          }),
          publicClient.readContract({
            abi: streamingLeaderboardRuntimeABI,
            address: leaderboardAddress,
            args: [2n],
            functionName: "getTopMarkees",
          }),
        ]);
      if (!isAddress(cfaResult)) {
        throw new Error("The Markee stream agreement is unavailable.");
      }

      let challenger: Address | undefined;
      if (
        activeStreamMarkee != null &&
        isAddress(topMarkeeResult) &&
        activeStreamMarkee.toLowerCase() === topMarkeeResult.toLowerCase()
      ) {
        const [rankedAddresses, rankedRates] = rankedMarkeesResult;
        const challengerIndex = rankedAddresses.findIndex(
          (address) => address.toLowerCase() !== topMarkeeResult.toLowerCase(),
        );
        const challengerAddress = rankedAddresses[challengerIndex];
        const challengerRate = rankedRates[challengerIndex] ?? 0n;

        if (challengerAddress != null && challengerRate > 0n) {
          const [topAggregateRate, currentLegacyFloor] = await Promise.all([
            publicClient.readContract({
              abi: streamingLeaderboardRuntimeABI,
              address: leaderboardAddress,
              args: [getAddress(topMarkeeResult)],
              functionName: "aggregateRate",
            }),
            publicClient
              .readContract({
                abi: streamingLeaderboardRuntimeABI,
                address: leaderboardAddress,
                args: [getAddress(topMarkeeResult)],
                functionName: "currentLegacyFloor",
              })
              .catch(() => 0n),
          ]);
          const stoppedRate = currentFlowRate > 0n ? currentFlowRate : 0n;
          const remainingAggregateRate =
            topAggregateRate > stoppedRate ?
              topAggregateRate - stoppedRate
            : 0n;
          const remainingTopThreshold =
            currentLegacyFloor > remainingAggregateRate ? currentLegacyFloor : (
              remainingAggregateRate
            );
          if (challengerRate > remainingTopThreshold) {
            challenger = getAddress(challengerAddress);
          }
        }
      }

      const operations = buildMarkeeStopStreamOperations({
        backer: connectedAccount,
        board: leaderboardAddress,
        cfaAgreement: getAddress(cfaResult),
        challenger,
        ethx,
      });

      notificationToastId = beginTransactionNotification(
        "Stop Markee stream",
        host,
      );
      stopTransactionHash = await actionWalletClient.writeContract({
        abi: superfluidHostABI,
        address: host,
        args: [operations],
        functionName: "batchCall",
      });
      updateTransactionNotification(notificationToastId, {
        status: "loading",
        transactionHash: stopTransactionHash,
      });
      await restoreOriginalChain(originalChainId);
      const receipt = await publicClient.waitForTransactionReceipt({
        hash: stopTransactionHash,
      });
      if (receipt.status !== "success") {
        throw new Error("The stop-stream transaction reverted.");
      }

      setActiveStreamMarkee(null);
      setActiveStreamRate(0n);
      setExistingStreamDeposit(
        await publicClient.readContract({
          abi: streamingLeaderboardRuntimeABI,
          address: leaderboardAddress,
          args: [connectedAccount],
          functionName: "backerDeposit",
        }),
      );
      setStreamPositionRefreshKey((current) => current + 1);
      onStreamUpdated();
      updateTransactionNotification(notificationToastId, {
        status: "success",
      });
    } catch (error) {
      if (notificationToastId != null) {
        updateTransactionNotification(notificationToastId, {
          error: getTransactionError(
            error,
            "Unable to stop the Markee stream.",
          ),
          status: "error",
        });
      }
      if (!isUserRejectedTransactionError(error)) {
        const errorContext = {
          type: "markee-transaction-error",
          step: "stop-stream",
          chainId: markeeChainId,
          connectedAccount,
          leaderboardAddress,
          targetMarkeeAddress: activeStreamMarkee,
          stopTransactionHash,
          tags: {
            error_type: "markee-transaction-error",
            transaction_step: "stop-stream",
            chain_id: markeeChainId,
          },
        };
        logOnce(
          "error",
          "[CommunityMarkee] Markee stream stop failed",
          error,
          errorContext,
        );
        reportClientError(error, errorContext);
      }
      if (notificationToastId == null) {
        showStreamError(error, "Unable to stop the Markee stream.");
      }
    } finally {
      setIsStoppingStream(false);
    }
  };

  return (
    <>
      <CommunityStreamingMarkeeModal
        chainId={markeeChainId}
        hideLeaderboard={isReviewingPayment}
        leaderboardAddress={leaderboardAddress}
        isOpen={isOpen}
        onFundMarkee={handleSelectFundingMarkee}
        onSelectOwnedMarkee={() => {
          setSelectedFundingMarkee(null);
          setMonthlyRate(challengeMonthlyRate);
          setIsEditingMessage(false);
          setIsReviewingPayment(false);
          setStreamValidationError(null);
        }}
        onClose={handleClose}
        ownedMarkeeAddress={ownedMarkeeAddress}
        selectedMarkeeAddress={
          selectedFundingMarkee?.address ?? ownedMarkeeAddress
        }
        title={
          isReviewingPayment ? "Review payment"
          : isFundingAnotherMarkee ?
            "Fund a Markee"
          : shouldCreateMarkee ?
            "Change the Markee Sign"
          : hasActiveStream ?
            "Manage your Markee stream"
          : "Stream to your Markee"
        }
        topMarkeeAddress={topMarkeeAddress}
        footer={
          isPreviewComplete ?
            <Button
              btnStyle="filled"
              color="primary"
              className="w-full sm:w-auto"
              onClick={handleClose}
            >
              Done
            </Button>
          : isReviewingPayment ?
            <div className="flex w-full gap-3 sm:justify-end">
              <Button
                btnStyle="outline"
                color="secondary"
                className="w-full sm:w-auto"
                disabled={isStreaming}
                onClick={() => setIsReviewingPayment(false)}
              >
                Back
              </Button>
              <Button
                btnStyle="filled"
                color="primary"
                className="w-full sm:w-auto"
                disabled={
                  isStreaming ||
                  markeeBatch.isBlocked ||
                  !canStartPreview ||
                  hasInsufficientWalletBalance ||
                  streamFormError != null ||
                  autoFundingError != null
                }
                isLoading={isStreaming}
                onClick={handleStartStream}
                tooltip={
                  streamFormError ??
                  autoFundingError ??
                  insufficientBalanceMessage ??
                  undefined
                }
                tooltipSide="tooltip-top-left"
              >
                Confirm payment
              </Button>
            </div>
          : <div className="flex w-full flex-col-reverse gap-3 sm:flex-row sm:justify-between">
              <div className="flex w-full flex-col-reverse gap-2 sm:w-auto sm:flex-row">
                {canIntegrate && (
                  <Button
                    btnStyle="ghost"
                    color="secondary"
                    className="w-full sm:w-auto"
                    onClick={onIntegrate}
                  >
                    Integrate Markee
                  </Button>
                )}
                {hasActiveStream && (
                  <Button
                    btnStyle="outline"
                    color="danger"
                    className="w-full sm:w-auto"
                    disabled={isStreaming || isStoppingStream}
                    isLoading={isStoppingStream}
                    onClick={handleStopStream}
                  >
                    Stop streaming
                  </Button>
                )}
              </div>
              <Button
                btnStyle="filled"
                color="primary"
                className="w-full sm:ml-auto sm:w-auto"
                disabled={
                  connectedAccount != null &&
                  !needsMarkeeNetworkSwitch &&
                  (!canStartPreview ||
                    !isStreamFormDirty ||
                    isStreaming ||
                    markeeBatch.isBlocked ||
                    isStoppingStream ||
                    isConnectedMarkeeLoading ||
                    isStreamPositionLoading ||
                    isStreamGasEstimateLoading ||
                    isStreamGasEstimatePending ||
                    hasInsufficientWalletBalance ||
                    streamFormError != null ||
                    autoFundingError != null)
                }
                isLoading={isStreaming}
                onClick={async () => {
                  if (isLive && connectedAccount == null) {
                    setConnectModalOpen(true);
                    return;
                  }
                  if (needsMarkeeNetworkSwitch && markeeChainId != null) {
                    await switchNetworkAsync?.(markeeChainId);
                    return;
                  }
                  setIsReviewingPayment(true);
                }}
                testId="markee-stream-preview-submit"
                tooltip={
                  isMarkeeMessageMissing ? "Add a message for your Markee."
                  : !isStreamFormDirty ?
                    "Change the stream, message, name, or funded Markee to continue."
                  : isStreamGasEstimatePending ?
                    "Estimating the network fee…"
                  : streamFormError ??
                    autoFundingError ??
                    insufficientBalanceMessage ??
                    undefined

                }
                tooltipClassName="flex justify-end text-left"
                tooltipSide="tooltip-top-left"
              >
                {(
                  isConnectedMarkeeLoading ||
                  isStreamPositionLoading ||
                  isStreamGasEstimatePending
                ) ?
                  "Checking your stream…"
                : isLive && connectedAccount == null ?
                  "Connect wallet"
                : needsMarkeeNetworkSwitch ?
                  "Switch network"
                : "Review payment info"}
              </Button>
            </div>

        }
      >
        {isPreviewComplete ?
          <div className="flex flex-col items-center gap-4 py-10 text-center">
            <CheckCircleIcon className="h-16 w-16 text-primary-content" />
            <div>
              <h4 className="text-lg text-neutral-content">
                {shouldCreateMarkee ?
                  "Your Markee is ready"
                : "Your stream is ready"}
              </h4>
              <p className="mt-2 max-w-sm text-sm leading-relaxed text-neutral-soft-content">
                {isLive ?
                  !isTopMarkeeOwner ?
                    "Your Markee and Sepolia stream are active."
                  : "Your Sepolia stream is active."
                : "This is a temporary interaction preview. No transaction was sent."
                }
              </p>
            </div>
          </div>
        : isReviewingPayment ?
          <CommunityMarkeePaymentReview
            additionalToWin={
              additionalMonthlyRateToWin > 0n ?
                formatEthAmountCompact(additionalMonthlyRateToWin, 6)
              : undefined
            }
            depositAmount={
              streamAmounts.value > 0n ?
                formatEthAmountCompact(streamAmounts.value, 6)
              : undefined
            }
            amountUsd={
              monthlyRateUsd == null ? undefined : formatUsd(monthlyRateUsd)
            }
            markeeEarned={estimateLeaderboardPurchaseMarkeeTokens(
              Number(formatEther(derivedMonthlyRateAmount)),
            ).toLocaleString(undefined, {
              maximumFractionDigits: 3,
            })}
            message={paymentReviewMessage}
            monthlyRate={formatEthAmountCompact(derivedMonthlyRateAmount, 6)}
            runway={formatMarkeeRunwayShort(streamAmounts.runwaySeconds)}
            staysPromoted={isStreamTargetPromoted}
            willWin={paymentReviewWillWin}
          />
        : <div className="flex flex-col gap-5">
            {selectedFundingMarkee != null ?
              <div className="relative rounded-xl border border-primary-content/40 bg-primary-content/5 p-4">
                <p className="text-xs font-medium uppercase tracking-wider text-primary-content">
                  Markee you’re funding
                </p>
                <p className="mt-2 break-words font-mono text-lg text-neutral-content">
                  {selectedFundingMarkee.message}
                </p>
                {selectedFundingMarkee.name && (
                  <p className="mt-1 text-sm text-neutral-soft-content">
                    {selectedFundingMarkee.name}
                  </p>
                )}
                <button
                  type="button"
                  className="mt-3 text-xs font-medium text-primary-content underline decoration-dotted underline-offset-4"
                  onClick={() => setSelectedFundingMarkee(null)}
                >
                  {ownedMarkeeAddress != null ?
                    "Back to your Markee"
                  : "Create your own Markee"}
                </button>
              </div>
            : shouldCreateMarkee ?
              newMarkeeMessageInput
            : ownedMarkeeAddress != null && (
                <div className="relative rounded-xl border border-neutral-content/15 bg-neutral/40 p-4 dark:bg-primary-soft-dark">
                  {shouldShowOwnedMarkeeEditor ?
                    <div className="flex flex-col gap-3">
                      <label className="flex flex-col gap-2">
                        <span className="text-xs font-medium uppercase tracking-wider text-neutral-soft-content">
                          Markee message
                        </span>
                        <textarea
                          className="textarea textarea-bordered min-h-24 w-full resize-none border-primary-content bg-neutral text-neutral-content dark:bg-primary-soft-dark font-mono shadow-[0_0_24px_rgb(var(--color-primary-content)/0.08)] outline-none focus:border-primary-content"
                          value={editedMessage}
                          onChange={(event) =>
                            setEditedMessage(event.target.value)
                          }
                          aria-label="Markee message"
                        />
                      </label>
                      <span
                        className={`text-xs ${messageByteLength > messageByteLimit ? "text-danger-content" : "text-neutral-soft-content"}`}
                      >
                        {messageByteLength}/{messageByteLimit}
                      </span>
                      <label className="flex flex-col gap-2">
                        <span className="text-xs font-medium uppercase tracking-wider text-neutral-soft-content">
                          Your name{" "}
                          <span className="normal-case text-neutral-content/40">
                            (optional)
                          </span>
                        </span>
                        <input
                          className="input input-bordered w-full border-primary-content bg-neutral text-neutral-content dark:bg-primary-soft-dark outline-none focus:border-primary-content"
                          value={editedName}
                          onChange={(event) =>
                            setEditedName(event.target.value)
                          }
                          placeholder="Your name"
                          aria-label="Your name"
                        />
                      </label>
                      <div className="flex items-center justify-between gap-3">
                        <span
                          className={`text-xs ${nameByteLength > nameByteLimit ? "text-danger-content" : "text-neutral-soft-content"}`}
                        >
                          {nameByteLength}/{nameByteLimit}
                        </span>
                        {!ownedMarkeeHasEmptyMessage && (
                          <Button
                            btnStyle="ghost"
                            color="secondary"
                            onClick={() => {
                              setEditedMessage(displayedMarkeeMessage);
                              setEditedName(ownedMarkeeName);
                              setIsEditingMessage(false);
                            }}
                          >
                            Cancel
                          </Button>
                        )}
                      </div>
                    </div>
                  : <div>
                      <button
                        type="button"
                        className="absolute right-3 top-3 inline-flex h-8 w-8 items-center justify-center rounded-lg text-primary-content transition-colors hover:bg-primary-content/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-content"
                        aria-label="Edit Markee message"
                        title="Edit message"
                        onClick={() => setIsEditingMessage(true)}
                      >
                        <PencilSquareIcon className="h-4 w-4" />
                      </button>
                      <p className="text-xs uppercase tracking-wider text-neutral-soft-content">
                        Your Markee
                      </p>
                      <p className="mt-2 break-words font-mono text-lg text-neutral-content">
                        {displayedMarkeeMessage}
                      </p>
                      {ownedMarkeeName && (
                        <p className="mt-1 text-sm text-neutral-soft-content">
                          {ownedMarkeeName}
                        </p>
                      )}
                      {isLive &&
                        isOpen &&
                        connectedAccount != null &&
                        leaderboardAddress != null &&
                        markeeChainId != null &&
                        resolvedEthxAddress != null &&
                        ownedMarkeeAddress != null && (
                          <CommunityMarkeeStreamStats
                            activeRatePerSecond={activeStreamRate}
                            chainId={markeeChainId}
                            connectedAccount={connectedAccount}
                            ethxAddress={resolvedEthxAddress}
                            ethxBalance={ethxAvailableBalance}
                            isOpen={isOpen}
                            isWinning={isOwnedMarkeeWinning}
                            leaderboardAddress={leaderboardAddress}
                            markeeAddress={ownedMarkeeAddress}
                          />
                        )}
                    </div>
                  }
                </div>
              )
            }

            <div className="flex flex-col rounded-xl border border-primary-content bg-neutral/60 p-4 shadow-inner dark:bg-primary-soft-dark">
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-baseline gap-2">
                  <div
                    className="tooltip tooltip-top-right min-w-0 text-right"
                    data-tip={`${formatEther(derivedMonthlyRateAmount)} ETH / mo`}
                  >
                    <input
                      inputMode="decimal"
                      className="min-w-0 bg-transparent font-mono text-2xl font-semibold text-neutral-content outline-none"
                      style={{
                        width: `${Math.max(5, displayedMonthlyRate.length + 0.5)}ch`,
                      }}
                      value={displayedMonthlyRate}
                      onFocus={() => setIsMonthlyRateFocused(true)}
                      onBlur={() => setIsMonthlyRateFocused(false)}
                      onChange={(event) =>
                        setMonthlyRate(sanitizeAmount(event.target.value))
                      }
                      aria-label="Monthly streaming rate"
                    />
                  </div>
                  <span className="shrink-0 font-mono text-xs text-neutral-soft-content">
                    ETHx/mo
                  </span>
                </div>

                <div className="flex shrink-0 justify-end gap-2">
                  <button
                    type="button"
                    className={`h-7 rounded-md border px-3 font-mono text-[11px] font-semibold tracking-wide transition-colors ${derivedMonthlyRateAmount === effectiveMinimumMonthlyRateInputAmount ? "border-primary-content text-primary-content" : "border-neutral-content/30 text-neutral-soft-content hover:border-primary-content/60 hover:text-primary-content"}`}
                    onClick={() => setMonthlyRate(effectiveMinimumMonthlyRate)}
                  >
                    MIN
                  </button>
                  {hasTopStream && (
                    <button
                      type="button"
                      className={`h-7 rounded-md border border-primary-content px-3 font-mono text-[11px] font-semibold tracking-wide text-primary-content transition-colors hover:bg-primary-content/10 ${derivedMonthlyRateAmount === (isOwnedMarkeeWinning ? doubleWinningMonthlyRateAmount : challengeMonthlyRateAmount) ? "bg-primary-content/10" : ""}`}
                      onClick={() =>
                        setMonthlyRate(
                          isOwnedMarkeeWinning ?
                            doubleWinningMonthlyRate
                          : challengeMonthlyRate,
                        )
                      }
                    >
                      {isOwnedMarkeeWinning ? "2x" : "WIN"}
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-2 flex items-center justify-between gap-3 font-mono text-xs text-neutral-soft-content">
                <span aria-live="polite">
                  {monthlyRateUsd != null ?
                    `≈ ${formatUsd(monthlyRateUsd)}/mo`
                  : "\u00a0"}
                </span>
                {isLive && (
                  <span
                    className={`font-semibold ${hasInsufficientWalletBalance || streamFormError != null || autoFundingError != null ? "tooltip tooltip-top-left cursor-help text-danger-content" : "text-neutral-content"}`}
                    data-tip={
                      streamFormError ??
                      autoFundingError ??
                      insufficientBalanceMessage ??
                      undefined
                    }
                    tabIndex={
                      (
                        hasInsufficientWalletBalance ||
                        streamFormError != null ||
                        autoFundingError != null
                      ) ?
                        0
                      : undefined
                    }
                    title={
                      walletBalance ?
                        `${formatEthAmount(walletBalance.value)} native ETH + ${formatEther(ethxAvailableBalance)} ETHx available`
                      : undefined
                    }
                  >
                    {connectedAccount == null ?
                      "Connect wallet"
                    : isWalletBalanceLoading || isStreamPositionLoading ?
                      "Loading…"
                    : walletBalance ?
                      ethxAvailableBalance > 0n ?
                        `ETHx Balance ${formatMarkeeEthxBalance(ethxAvailableBalance)}`
                      : `ETH Balance ${formatEthAmount(walletBalance.value)}`
                    : "Unavailable"}
                  </span>
                )}
              </div>

              <div className="mt-3 flex items-center justify-between gap-4 border-t border-neutral-content/15 pt-3 font-mono text-xs text-neutral-soft-content">
                <button
                  type="button"
                  className="text-xs font-semibold text-primary-content transition-colors hover:text-primary-hover-content"
                  disabled={ethxAddress == null || connectedAccount == null}
                  onClick={() => setIsDepositManagerOpen(true)}
                >
                  Deposit Manager →
                </button>
                {streamAmounts.value > 0n ?
                  <span
                    className="tooltip tooltip-top-left cursor-help text-right text-xs font-semibold text-neutral-content"
                    data-tip={`This transaction deposits ${formatEther(streamAmounts.value)} ETH as ETHx, giving the stream approximately ${formatMarkeeRunwayShort(streamAmounts.runwaySeconds)} of runway.`}
                  >
                    {formatEthAmountCompact(streamAmounts.value, 6)} ETH
                  </span>
                : <span
                    className="tooltip tooltip-top-left cursor-help text-right text-xs font-semibold text-neutral-content"
                    data-tip={`This ETHx balance gives the stream approximately ${formatMarkeeRunwayShort(streamAmounts.runwaySeconds)} of runway. Use Deposit Manager to add more.`}
                  >
                    {formatMarkeeRunwayShort(streamAmounts.runwaySeconds)}
                  </span>
                }
              </div>

              {isBelowMinimum && (
                <span className="text-xs text-danger-content">
                  The minimum rate is {effectiveMinimumMonthlyRate} ETH per
                  month.
                </span>
              )}
            </div>
          </div>
        }
      </CommunityStreamingMarkeeModal>
      {markeeChainId != null && ethxAddress != null && (
        <CommunityMarkeeDepositManagerModal
          activeRatePerSecond={activeStreamRate}
          chainId={markeeChainId}
          ethxAddress={ethxAddress}
          ethxBalance={ethxAvailableBalance}
          isOpen={isDepositManagerOpen}
          isStreamWinning={activeStreamIsWinning}
          onBalancesChanged={() =>
            setStreamPositionRefreshKey((current) => current + 1)
          }
          onClose={() => setIsDepositManagerOpen(false)}
          streamMessage={activeStreamMessage}
          streamName={activeStreamName}
        />
      )}
      <TransactionModal
        isOpen={isTransactionModalOpen}
        label={
          showCreateTransaction ? "Create and stream"
          : showMessageTransaction || showNameTransaction ?
            hasActiveStream ?
              "Save and replace stream"
            : "Save and stream"
          : hasActiveStream ?
            "Replace stream"
          : "Start stream"
        }
        onClose={() => {
          setIsTransactionModalOpen(false);
          setTransactionNotification(null);
        }}
        showTransactionCount
        testId="markee-stream-transactions"
        transactions={[
          ...(showCreateTransaction ? [createTransaction] : []),
          ...(showMessageTransaction ? [messageTransaction] : []),
          ...(showNameTransaction ? [nameTransaction] : []),
          streamTransaction,
        ]}
      />
    </>
  );
}

function CommunityRevenueClaimModal({
  availableRevenueWei,
  chainId,
  community,
  councilSafe,
  isOpen,
  markeeChainId,
  onClose,
  onClaimSuccess,
  onPendingClaimChange,
}: {
  availableRevenueWei?: string;
  chainId?: number;
  community: Address;
  councilSafe?: Address;
  isOpen: boolean;
  markeeChainId?: number;
  onClose: () => void;
  onClaimSuccess: () => Promise<unknown>;
  onPendingClaimChange: (isPending: boolean) => void;
}) {
  const [isClaimComplete, setIsClaimComplete] = useState(false);
  const [claimTransactionUrl, setClaimTransactionUrl] = useState<string | null>(
    null,
  );
  const [claimBridgeName, setClaimBridgeName] = useState<string | null>(null);
  const [claimTransactionHash, setClaimTransactionHash] = useState<
    `0x${string}` | null
  >(null);
  const [bridgeStatus, setBridgeStatus] =
    useState<MarkeeClaimBridgeStatusResponse | null>(null);
  const [bridgeStatusError, setBridgeStatusError] = useState(false);
  const [estimatedRouteDurationSeconds, setEstimatedRouteDurationSeconds] =
    useState<number | null>(null);
  const [claimSourceChainId, setClaimSourceChainId] = useState<number | null>(
    null,
  );
  const [claimStatus, setClaimStatus] = useState<AuthorizationStatus>("idle");
  const [pendingClaimOperation, setPendingClaimOperation] =
    useState<PendingClaimOperation | null>(null);
  const [checkingClaimOperation, setCheckingClaimOperation] = useState(false);
  const [quote, setQuote] = useState<MarkeeClaimQuoteResponse | null>(null);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [isQuoteLoading, setIsQuoteLoading] = useState(false);
  const [isQuoteTimedOut, setIsQuoteTimedOut] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [quoteRefreshKey, setQuoteRefreshKey] = useState(0);
  const [isRecipientCopied, setIsRecipientCopied] = useState(false);
  const { address: connectedAccount, connector } = useAccount();
  const { chain: connectedChain } = useNetwork();
  const { switchNetworkAsync } = useSwitchNetwork();
  const claimAmountWei = quote ? BigInt(quote.claimAmount) : 0n;
  const displayedClaimAmountWei =
    quote != null ? claimAmountWei
    : availableRevenueWei != null && /^\d+$/u.test(availableRevenueWei) ?
      BigInt(availableRevenueWei)
    : null;
  const bridgeFeeAmountWei =
    quote ? BigInt(quote.maxFeeAmount ?? quote.estimatedFeeAmount) : 0n;
  const networkFeeAmountWei =
    quote ? BigInt(quote.estimatedNetworkFeeAmount) : 0n;
  const effectiveMarkeeChainId =
    claimSourceChainId ?? quote?.markeeChainId ?? markeeChainId;
  const isBridgedClaim =
    quote?.bridged ??
    (chainId != null &&
      effectiveMarkeeChainId != null &&
      chainId !== effectiveMarkeeChainId);
  const claimRecipient = quote?.recipient ?? councilSafe;
  const communityChainName =
    chainId != null ?
      chainConfigMap[chainId]?.name ?? `chain ${chainId}`
    : "the community chain";
  const estimatedFeeAmountWei = isBridgedClaim ? bridgeFeeAmountWei : 0n;
  const totalFeeAmountWei = estimatedFeeAmountWei + networkFeeAmountWei;
  // LI.FI delivers WETH 1:1 with the source ETH denomination. Other routes may
  // convert currencies (for example ETH to xDAI), so keep their quoted output.
  const hasMinimumOutput =
    quote?.maxFeeAmount != null &&
    (quote.bridgeProtocol === "lifi" || !quote.bridged);
  const amountReceivedWei =
    hasMinimumOutput ?
      claimAmountWei > totalFeeAmountWei ?
        claimAmountWei - totalFeeAmountWei
      : 0n
    : quote != null ? BigInt(quote.expectedAmountOut)
    : 0n;
  const transactionFeePercentage =
    claimAmountWei > 0n ?
      (Number(totalFeeAmountWei) / Number(claimAmountWei)) * 100
    : 0;
  const transactionFeePercentageLabel =
    transactionFeePercentage > 100 ? ">100%"
    : Number.isFinite(transactionFeePercentage) ?
      `${transactionFeePercentage.toFixed(2)}%`
    : ">100%";
  const hasClaimableRevenue = claimAmountWei > 0n;
  const areClaimFeesAboveRevenue =
    quote != null && totalFeeAmountWei >= claimAmountWei;
  const isFeeAboveTenPercent =
    claimAmountWei > 0n ?
      totalFeeAmountWei * 10n > claimAmountWei
    : totalFeeAmountWei > 0n;
  const isFeeAtLeastFivePercent =
    claimAmountWei > 0n && totalFeeAmountWei * 20n >= claimAmountWei;
  const feeTextClass =
    isFeeAboveTenPercent ? "text-danger-content"
    : isFeeAtLeastFivePercent ? "text-warning-content"
    : "text-primary-content";
  const isAuthorizingClaim =
    claimStatus === "requesting" ||
    claimStatus === "signing" ||
    claimStatus === "verifying";
  const isQuotePending =
    quote == null && quoteError == null && !isQuoteTimedOut;

  useEffect(() => {
    if (!isOpen) return;

    const pendingClaim = readPendingMarkeeClaim(chainId, community);
    if (pendingClaim == null) return;

    setClaimBridgeName(pendingClaim.bridgeName);
    setClaimTransactionHash(pendingClaim.transactionHash);
    setClaimTransactionUrl(pendingClaim.transactionUrl);
    setClaimSourceChainId(pendingClaim.fromChainId);
    setEstimatedRouteDurationSeconds(
      pendingClaim.estimatedRouteDurationSeconds,
    );
    setBridgeStatus(null);
    setBridgeStatusError(false);
    setClaimError(null);
    setClaimStatus("authorized");
    setIsClaimComplete(true);
  }, [chainId, community, isOpen]);

  const refreshClaimQuote = useCallback(
    async (signal: AbortSignal, showLoading: boolean) => {
      if (chainId == null) throw new Error("Community chain is unavailable.");

      const params = new URLSearchParams({
        chainId: chainId.toString(),
        community,
      });

      if (showLoading) setIsQuoteLoading(true);
      try {
        const refreshedQuote = await fetchMarkeeJson<MarkeeClaimQuoteResponse>(
          `/api/markee/claim/quote?${params.toString()}`,
          signal,
        );
        if (signal.aborted) throw new DOMException("Aborted", "AbortError");
        setQuote(refreshedQuote);
        setQuoteError(null);
        setIsQuoteTimedOut(false);
        setClaimError((currentError) =>
          currentError === CLAIM_QUOTE_CHANGED_MESSAGE ? null : currentError,
        );
        return refreshedQuote;
      } finally {
        if (showLoading && !signal.aborted) setIsQuoteLoading(false);
      }
    },
    [chainId, community],
  );

  useEffect(() => {
    if (!isOpen || isClaimComplete || quote != null) return;

    setIsQuoteTimedOut(false);
    const quoteTimeout = window.setTimeout(
      () => setIsQuoteTimedOut(true),
      60_000,
    );

    return () => window.clearTimeout(quoteTimeout);
  }, [isClaimComplete, isOpen, quote]);

  useEffect(() => {
    if (!isOpen || chainId == null || isClaimComplete || isAuthorizingClaim) {
      return;
    }

    const controller = new AbortController();
    const stop = pollMarkeeClaimQuote({
      signal: controller.signal,
      load: () => refreshClaimQuote(controller.signal, true),
      onError: (error) => {
        setQuote(null);
        setIsQuoteTimedOut(true);
        setQuoteError(
          error instanceof Error ?
            error.message
          : "Unable to load the claim quote.",
        );
      },
    });

    return () => {
      controller.abort();
      stop();
    };
  }, [
    chainId,
    isAuthorizingClaim,
    isClaimComplete,
    isOpen,
    refreshClaimQuote,
    quoteRefreshKey,
  ]);

  useEffect(() => {
    if (
      !isOpen ||
      !isClaimComplete ||
      (claimBridgeName !== "Squid" && claimBridgeName !== "LI.FI") ||
      claimTransactionHash == null ||
      effectiveMarkeeChainId == null ||
      chainId == null
    ) {
      return;
    }

    const controller = new AbortController();
    let refreshTimeout: ReturnType<typeof setTimeout> | undefined;
    let statusFailures = 0;
    const terminalStatuses = new Set<MarkeeClaimBridgeStatusResponse["status"]>(
      ["success", "needs_gas", "partial_success", "refund", "unknown"],
    );

    const refreshStatus = async () => {
      let shouldRefresh = true;
      try {
        const params = new URLSearchParams({
          fromChainId: effectiveMarkeeChainId.toString(),
          toChainId: chainId.toString(),
          transactionHash: claimTransactionHash,
          bridgeName: claimBridgeName,
          community,
        });
        const nextStatus =
          await fetchMarkeeJson<MarkeeClaimBridgeStatusResponse>(
            `/api/markee/claim/status?${params.toString()}`,
            controller.signal,
          );
        if (controller.signal.aborted) return;
        setBridgeStatus(nextStatus);
        statusFailures = 0;
        setBridgeStatusError(false);
        if (nextStatus.axelarTransactionUrl != null) {
          setClaimTransactionUrl(nextStatus.axelarTransactionUrl);
        }
        if (nextStatus.status === "success") {
          clearPendingMarkeeClaim(chainId, community);
          onPendingClaimChange(false);
        }
        shouldRefresh = !terminalStatuses.has(nextStatus.status);
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        logOnce(
          "warn",
          "[CommunityMarkee] Unable to refresh the bridge status",
          error,
        );
        setBridgeStatusError(true);
        shouldRefresh = ++statusFailures < 3;
      }

      if (!controller.signal.aborted && shouldRefresh) {
        refreshTimeout = setTimeout(
          () => void refreshStatus(),
          15_000 * Math.max(1, statusFailures),
        );
      }
    };

    void refreshStatus();

    return () => {
      controller.abort();
      if (refreshTimeout != null) clearTimeout(refreshTimeout);
    };
  }, [
    chainId,
    claimBridgeName,
    claimTransactionHash,
    community,
    effectiveMarkeeChainId,
    isClaimComplete,
    isOpen,
    onPendingClaimChange,
  ]);

  const handleClose = () => {
    setIsClaimComplete(false);
    setClaimBridgeName(null);
    setClaimTransactionHash(null);
    setClaimTransactionUrl(null);
    setBridgeStatus(null);
    setBridgeStatusError(false);
    setEstimatedRouteDurationSeconds(null);
    setClaimSourceChainId(null);
    setQuote(null);
    setQuoteError(null);
    setClaimError(null);
    setIsQuoteTimedOut(false);
    setIsRecipientCopied(false);
    setClaimStatus("idle");
    onClose();
  };

  const applyClaimOperation = useCallback(
    (operation: ClaimOperation) => {
      if (chainId == null) return;
      if (operation.status === "failed") {
        clearPendingClaimOperation(chainId, community);
        setPendingClaimOperation(null);
        setClaimStatus("idle");
        setClaimError(
          operation.error ?? "Markee could not complete this claim.",
        );
        return;
      }
      if (operation.status !== "complete") {
        setPendingClaimOperation(readPendingClaimOperation(chainId, community));
        setClaimStatus("idle");
        return;
      }
      const result: ClaimOperationResult | undefined = operation.result;
      if (!result?.transactionHash)
        throw new Error("Markee returned an incomplete claim result.");
      const bridgeName =
        result.bridgeName ??
        (result.bridgeProtocol === "lifi" ? "LI.FI"
        : result.bridgeProtocol === "squid" ? "Squid"
        : null);
      clearPendingClaimOperation(chainId, community);
      setPendingClaimOperation(null);
      setClaimTransactionUrl(result.transactionUrl ?? null);
      setClaimTransactionHash(result.transactionHash);
      setClaimBridgeName(bridgeName);
      setClaimSourceChainId(result.markeeChainId ?? markeeChainId ?? null);
      setEstimatedRouteDurationSeconds(
        result.estimatedRouteDurationSeconds ?? null,
      );
      if (
        (bridgeName === "Squid" || bridgeName === "LI.FI") &&
        result.bridged
      ) {
        const saved = writePendingMarkeeClaim(chainId, community, {
          bridgeName,
          createdAt: Date.now(),
          estimatedRouteDurationSeconds:
            result.estimatedRouteDurationSeconds ?? null,
          fromChainId: result.markeeChainId ?? markeeChainId ?? chainId,
          toChainId: chainId,
          transactionHash: result.transactionHash,
          transactionUrl: result.transactionUrl ?? null,
          version: 1,
        });
        onPendingClaimChange(saved);
      }
      setClaimStatus("authorized");
      setIsClaimComplete(true);
      void onClaimSuccess().catch((error: unknown) => {
        logOnce(
          "warn",
          "[CommunityMarkee] Unable to refresh community revenue after claim",
          error,
        );
      });
    },
    [chainId, community, markeeChainId, onClaimSuccess, onPendingClaimChange],
  );

  const handleCheckClaimOperation = useCallback(async () => {
    if (chainId == null) return;
    setCheckingClaimOperation(true);
    try {
      const pending = readPendingClaimOperation(chainId, community);
      if (pending) applyClaimOperation(await checkClaimOperation(pending));
    } catch (error) {
      setClaimError(
        getTransactionErrorMessage(error, "Unable to check the claim status."),
      );
    } finally {
      setCheckingClaimOperation(false);
    }
  }, [applyClaimOperation, chainId, community]);

  const applyClaimOperationRef = useRef(applyClaimOperation);
  applyClaimOperationRef.current = applyClaimOperation;

  useEffect(() => {
    if (!isOpen || chainId == null) return;
    try {
      const pending = readPendingClaimOperation(chainId, community);
      setPendingClaimOperation(pending);
      if (pending) {
        void checkClaimOperation(pending)
          .then((operation) => applyClaimOperationRef.current(operation))
          .catch((error) =>
            setClaimError(
              getTransactionErrorMessage(
                error,
                "Unable to check the claim status.",
              ),
            ),
          );
      }
    } catch (error) {
      setClaimError(
        getTransactionErrorMessage(error, "Unable to read the pending claim."),
      );
    }
  }, [chainId, community, isOpen]);

  const handleClaimAuthorization = async () => {
    if (
      connectedAccount == null ||
      connector == null ||
      chainId == null ||
      councilSafe == null ||
      quote == null ||
      pendingClaimOperation != null ||
      !hasClaimableRevenue ||
      areClaimFeesAboveRevenue
    ) {
      return;
    }

    const originalChainId = connectedChain?.id;
    setClaimStatus("requesting");
    let claimWasSigned = false;
    setClaimBridgeName(null);
    setClaimTransactionHash(null);
    setClaimTransactionUrl(null);
    setBridgeStatus(null);
    setBridgeStatusError(false);
    setEstimatedRouteDurationSeconds(null);
    setClaimSourceChainId(null);
    setClaimError(null);

    try {
      if (connectedChain?.id !== chainId) {
        if (switchNetworkAsync == null) {
          throw new Error(
            `Switch your wallet to ${communityChainName} to continue.`,
          );
        }
        await switchNetworkAsync(chainId);
      }

      const challenge = await postClaimAuthorization<ChallengeResponse>({
        account: connectedAccount,
        action: "challenge",
        chainId,
        community,
      });
      if (challenge.nonce.length === 0) {
        throw new Error(
          "The claim authorization API returned an invalid challenge.",
        );
      }
      const challengeClaimAmountValue = challenge.typedData.message.claimAmount;
      const challengeGasCost = challenge.typedData.message.gasCost;
      const challengeMaxFeeAmount = challenge.typedData.message.maxFeeAmount;
      const challengeRecipient = challenge.typedData.message.recipient;
      if (
        typeof challengeClaimAmountValue !== "string" ||
        typeof challengeGasCost !== "string" ||
        typeof challengeMaxFeeAmount !== "string" ||
        typeof challengeRecipient !== "string"
      ) {
        throw new Error(
          "The claim authorization API returned invalid claim details.",
        );
      }
      const challengeClaimAmount = BigInt(challengeClaimAmountValue);
      const quotedClaimAmount = BigInt(quote.claimAmount);
      const isSameChainClaim = quote.markeeChainId === chainId;
      // Streaming revenue may increase between the reviewed quote and the
      // challenge. Only accept terms that do not worsen the reviewed amount
      // or fee ceiling; Markee binds the signed amount during execution.
      if (
        challengeClaimAmount < quotedClaimAmount ||
        BigInt(challengeGasCost) > BigInt(quote.estimatedNetworkFeeAmount) ||
        BigInt(challengeMaxFeeAmount) >
          BigInt(quote.maxFeeAmount ?? quote.estimatedFeeAmount) ||
        challenge.typedData.message.markeeChainId !==
          quote.markeeChainId.toString() ||
        challengeRecipient.toLowerCase() !== quote.recipient.toLowerCase()
      ) {
        throw new Error(CLAIM_QUOTE_CHANGED_MESSAGE);
      }
      if (
        challengeClaimAmount > quotedClaimAmount ||
        challengeGasCost !== quote.estimatedNetworkFeeAmount ||
        challengeMaxFeeAmount !==
          (quote.maxFeeAmount ?? quote.estimatedFeeAmount)
      ) {
        setQuote((currentQuote) =>
          currentQuote == null ? currentQuote : (
            {
              ...currentQuote,
              claimAmount: challengeClaimAmount.toString(),
              maxFeeAmount: challengeMaxFeeAmount,
              estimatedFeeAmount: challengeMaxFeeAmount,
              estimatedNetworkFeeAmount: challengeGasCost,
              expectedAmountOut:
                isSameChainClaim ?
                  (challengeClaimAmount - BigInt(challengeGasCost)).toString()
                : currentQuote.expectedAmountOut,
            }
          ),
        );
      }

      setClaimStatus("signing");
      const signature = await signTypedDataWithProvider({
        account: connectedAccount,
        connector,
        typedData: challenge.typedData,
      });
      claimWasSigned = true;
      setClaimStatus("verifying");
      const operation = await submitClaimOperation(
        chainId,
        community,
        challenge.nonce,
        signature,
      );
      applyClaimOperation(operation);
    } catch (error) {
      setClaimStatus("idle");
      try {
        setPendingClaimOperation(readPendingClaimOperation(chainId, community));
      } catch {
        // Keep the error from the original claim attempt.
      }
      if (!isUserRejectedTransactionError(error)) {
        logOnce("error", "[CommunityMarkee] Claim authorization failed", error);
        setClaimError(
          getTransactionErrorMessage(
            error,
            "The community revenue claim could not be completed.",
          ),
        );
      }
    } finally {
      // Submit the signed authorization before asking the wallet to switch back.
      // A slow or unanswered network prompt must not delay keeper execution.
      if (
        claimWasSigned &&
        originalChainId != null &&
        originalChainId !== chainId &&
        switchNetworkAsync != null
      ) {
        try {
          await switchNetworkAsync(originalChainId);
        } catch (error) {
          logOnce(
            "warn",
            "[CommunityMarkee] Unable to restore wallet chain after claim",
            error,
          );
        }
      }
    }
  };

  const isTrackedSquidClaim =
    isClaimComplete &&
    (claimBridgeName === "Squid" || claimBridgeName === "LI.FI") &&
    claimTransactionHash != null;
  const squidDeliveryStatus = bridgeStatus?.status ?? "ongoing";
  const squidDeliveryIsComplete = squidDeliveryStatus === "success";
  const squidDeliveryNeedsAttention =
    squidDeliveryStatus === "unknown" ||
    squidDeliveryStatus === "needs_gas" ||
    squidDeliveryStatus === "partial_success" ||
    squidDeliveryStatus === "refund";
  const squidStatusTitle =
    squidDeliveryStatus === "success" ? "Revenue delivered"
    : squidDeliveryStatus === "unknown" ? "Delivery status unavailable"
    : squidDeliveryStatus === "awaiting_delivery" ?
      "Bridge arrived; delivery pending"
    : squidDeliveryStatus === "needs_gas" ? "Bridge needs gas"
    : squidDeliveryStatus === "partial_success" ? "Bridge partially completed"
    : squidDeliveryStatus === "refund" ? "Bridge refunded"
    : "Bridge in progress";
  const squidStatusDescription =
    squidDeliveryStatus === "success" ?
      "The community revenue was delivered to the council Safe."
    : squidDeliveryStatus === "unknown" ?
      "This transfer could not be verified automatically. Contact support with the transaction link before submitting another claim."
    : squidDeliveryStatus === "awaiting_delivery" ?
      "Funds are in the community vault. Delivery resolves the current council Safe and normally runs within five minutes."
    : squidDeliveryStatus === "needs_gas" ?
      "Destination execution needs more gas. Open the Squid transaction for the available recovery action."
    : squidDeliveryStatus === "partial_success" ?
      "The bridge reached the destination chain, but its final action did not complete. Contact support with the transaction link."
    : squidDeliveryStatus === "refund" ?
      "The bridge reports a source-chain refund. Contact support before submitting another claim."
    : squidDeliveryStatus === "not_found" ?
      "The source transaction is confirmed. Waiting for the bridge to index it."
    : "The source transaction is confirmed. Waiting for bridge arrival and community delivery.";

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      size="small"
      title="Claim community revenue"
      icon={<BanknotesIcon className="h-7 w-7 text-primary-content" />}
      testId="markee-community-claim"
      footer={
        isClaimComplete ?
          <Button
            btnStyle="filled"
            color="primary"
            className="w-full sm:w-auto"
            onClick={handleClose}
          >
            Close
          </Button>
        : <div className="flex w-full flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <Button
              btnStyle="ghost"
              color="secondary"
              className="w-full sm:w-auto"
              onClick={handleClose}
            >
              Cancel
            </Button>
            {pendingClaimOperation != null && (
              <Button
                btnStyle="filled"
                color="primary"
                className="w-full sm:w-auto"
                disabled={checkingClaimOperation}
                isLoading={checkingClaimOperation}
                onClick={handleCheckClaimOperation}
              >
                Check claim status
              </Button>
            )}
            <Button
              btnStyle="filled"
              color="primary"
              className="w-full sm:w-auto"
              disabled={
                councilSafe == null ||
                connectedAccount == null ||
                connector == null ||
                chainId == null ||
                quote == null ||
                pendingClaimOperation != null ||
                isQuoteLoading ||
                !hasClaimableRevenue ||
                areClaimFeesAboveRevenue
              }
              isLoading={isAuthorizingClaim}
              onClick={handleClaimAuthorization}
              testId="markee-community-claim-submit"
              tooltip={
                !hasClaimableRevenue && quote != null ?
                  "There is no community revenue available to claim."
                : areClaimFeesAboveRevenue ?
                  "Claim costs exceed the available community revenue."
                : undefined
              }
              tooltipClassName="flex justify-end text-left"
              tooltipSide="tooltip-top-left"
            >
              Claim to council Safe
            </Button>
          </div>
      }
    >
      {isClaimComplete ?
        <div className="flex flex-col items-center gap-4 py-10 text-center">
          {isTrackedSquidClaim && !squidDeliveryIsComplete ?
            squidDeliveryNeedsAttention ?
              <ExclamationTriangleIcon className="h-16 w-16 text-warning-content" />
            : <span className="loading loading-spinner loading-lg text-primary-content" />

          : <CheckCircleIcon className="h-16 w-16 text-primary-content" />}
          <div>
            <h4 className="text-lg text-neutral-content">
              {isTrackedSquidClaim ? squidStatusTitle : "Revenue claimed"}
            </h4>
            <p className="mt-2 max-w-sm text-sm leading-relaxed text-neutral-soft-content">
              {isTrackedSquidClaim ?
                squidStatusDescription
              : quote?.bridged ?
                `The claim transaction was confirmed. ${claimBridgeName ?? "The bridge"} is delivering the revenue to the council Safe.`
              : "The community revenue was sent to the council Safe."}
            </p>
            {isTrackedSquidClaim &&
              estimatedRouteDurationSeconds != null &&
              !squidDeliveryIsComplete && (
                <p className="mt-2 text-xs text-neutral-soft-content">
                  Estimated route time:{" "}
                  {formatBridgeDuration(estimatedRouteDurationSeconds)}
                  {bridgeStatus?.elapsedTimeSeconds != null ?
                    ` · ${formatBridgeDuration(bridgeStatus.elapsedTimeSeconds)} elapsed`
                  : ""}
                </p>
              )}
            {isTrackedSquidClaim && bridgeStatusError && (
              <p className="mt-2 max-w-sm text-xs text-warning-content">
                Live status is unavailable. Retries are limited; close and
                reopen this modal to check again. Do not submit another claim
                for this transfer.
              </p>
            )}
            {claimTransactionUrl && (
              <a
                href={claimTransactionUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-primary-content underline underline-offset-4"
              >
                {claimBridgeName != null ?
                  `View ${claimBridgeName} transaction`
                : "View transaction"}
                <ArrowTopRightOnSquareIcon className="h-4 w-4" />
              </a>
            )}
            {isTrackedSquidClaim &&
              bridgeStatus?.destinationTransactionUrl != null && (
                <a
                  href={bridgeStatus.destinationTransactionUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2 flex items-center justify-center gap-1.5 text-sm font-medium text-primary-content underline underline-offset-4"
                >
                  View destination transaction
                  <ArrowTopRightOnSquareIcon className="h-4 w-4" />
                </a>
              )}
          </div>
        </div>
      : <div className="flex flex-col gap-5">
          <div className="flex items-center justify-between gap-4 rounded-xl border border-neutral-content/15 bg-neutral/30 px-4 py-3 text-sm">
            <span className="text-neutral-soft-content">Recipient</span>
            {claimRecipient != null ?
              <span className="flex items-center gap-2 text-neutral-content">
                <span className="inline-flex items-baseline gap-2">
                  <span>Council Safe</span>
                  <span className="font-mono text-xs">
                    {formatAddress(claimRecipient)}
                  </span>
                </span>
                <button
                  type="button"
                  className="tooltip rounded-md p-1 text-neutral-soft-content transition-colors hover:bg-neutral/20 hover:text-neutral-content"
                  data-tip={isRecipientCopied ? "Copied" : "Copy address"}
                  aria-label={
                    isRecipientCopied ?
                      "Council Safe address copied"
                    : "Copy council Safe address"
                  }
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(claimRecipient);
                      setIsRecipientCopied(true);
                      window.setTimeout(
                        () => setIsRecipientCopied(false),
                        1500,
                      );
                    } catch (error) {
                      logOnce(
                        "warn",
                        "[CommunityMarkee] Unable to copy the council Safe address",
                        error,
                      );
                    }
                  }}
                  data-testid="markee-community-claim-copy-recipient"
                >
                  {isRecipientCopied ?
                    <CheckIcon className="h-4 w-4" />
                  : <ClipboardDocumentIcon className="h-4 w-4" />}
                </button>
              </span>
            : <span className="text-neutral-soft-content">Unavailable</span>}
          </div>

          {claimError && (
            <div role="alert">
              <InfoBox
                infoBoxType="error"
                className="rounded-xl px-4 py-3"
                title="Claim unsuccessful"
                content={claimError}
              />
            </div>
          )}

          {pendingClaimOperation != null && (
            <div
              role="status"
              className="rounded-xl border border-primary-content/30 px-4 py-3 text-sm text-neutral-soft-content"
            >
              A signed claim is pending. Check its status before starting
              another claim.
            </div>
          )}

          {quoteError && (
            <div role="alert" className="flex flex-col gap-2">
              <InfoBox
                infoBoxType="warning"
                title="Claim quote unavailable"
                content={quoteError}
              />
              <button
                type="button"
                disabled={isQuoteLoading}
                className="self-start text-sm text-primary-content underline disabled:opacity-50"
                onClick={() => setQuoteRefreshKey((key) => key + 1)}
              >
                {isQuoteLoading ? "Checking route…" : "Check route again"}
              </button>
            </div>
          )}

          <div
            className="rounded-xl border border-neutral-content/15 bg-neutral/30 p-5 text-center"
            aria-busy={isQuotePending}
          >
            <p className="text-xs uppercase tracking-wider text-neutral-soft-content">
              Available community revenue
            </p>
            <div className="mt-2 flex min-h-9 items-center justify-center font-mono text-3xl font-semibold text-neutral-content">
              {displayedClaimAmountWei != null ?
                `${formatEthAmount(displayedClaimAmountWei)} ${quote?.symbol ?? "ETH"}`
              : isQuotePending ?
                <div
                  aria-hidden="true"
                  className="skeleton h-9 w-36 rounded-md [--fallback-b3:#f0f0f0] dark:[--fallback-b1:#353535]"
                />
              : "Unavailable"}
            </div>
          </div>

          {displayedClaimAmountWei !== 0n && (
            <div
              className="flex flex-col gap-3 rounded-xl border border-neutral-content/15 bg-neutral/30 p-4 font-mono text-xs"
              aria-busy={isQuotePending}
            >
              <div className="flex items-center justify-between gap-4 text-neutral-soft-content">
                <div className="-mx-1">
                  <InfoWrapper
                    tooltip={
                      quote != null && isBridgedClaim ?
                        `Transaction gas: ${formatEthAmount(networkFeeAmountWei)} ${quote.symbol} · Maximum bridge fee: ${formatEthAmount(estimatedFeeAmountWei)} ${quote.symbol}. Includes a 5% buffer on the bridge fee; execution cannot exceed your signed limit.`
                      : quote != null ?
                        `Transaction gas: ${formatEthAmount(networkFeeAmountWei)} ${quote.symbol}`
                      : isBridgedClaim ?
                        "Includes the source-chain transaction gas and the estimated bridge fee."
                      : "Includes the source-chain transaction gas."
                    }
                    size="sm"
                    className="tooltip-top"
                  >
                    <span>
                      {isBridgedClaim ?
                        "Transaction gas + Bridge fee"
                      : "Transaction gas"}
                    </span>
                  </InfoWrapper>
                </div>
                <span className={quote != null ? feeTextClass : undefined}>
                  {quote != null ?
                    `${quote.maxFeeAmount != null ? "Up to " : ""}${formatEthAmount(totalFeeAmountWei)} ${quote.symbol} (${transactionFeePercentageLabel})`
                  : isQuotePending ?
                    <span
                      aria-hidden="true"
                      className="skeleton block h-4 w-28 rounded-md [--fallback-b3:#f0f0f0] dark:[--fallback-b1:#353535]"
                    />
                  : <span className="text-danger-content">No quote found</span>}
                </span>
              </div>
              <div className="border-t border-neutral-content/15" />
              <div className="flex items-center justify-between gap-4 text-neutral-soft-content">
                <span>
                  Council Safe receives
                  {hasMinimumOutput ? " at least" : ""}
                </span>
                <span className="text-sm font-semibold text-primary-content">
                  {quote ?
                    `${formatEthAmount(amountReceivedWei)} ${quote.destinationSymbol}`
                  : isQuotePending ?
                    <span
                      aria-hidden="true"
                      className="skeleton block h-5 w-24 rounded-md [--fallback-b3:#f0f0f0] dark:[--fallback-b1:#353535]"
                    />
                  : "—"}
                </span>
              </div>
            </div>
          )}

          {isQuotePending && (
            <span className="sr-only" role="status">
              Loading claim quote
            </span>
          )}
        </div>
      }
    </Modal>
  );
}

export function CommunityMarkeePlaceholder({
  canOptIn,
  chainId,
  community,
  councilSafe,
}: Props) {
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [isClaimOpen, setIsClaimOpen] = useState(false);
  const [hasPendingClaim, setHasPendingClaim] = useState(false);
  const [hasPendingActivation, setHasPendingActivation] = useState(false);
  const [checkingActivation, setCheckingActivation] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [isOptInTransactionModalOpen, setIsOptInTransactionModalOpen] =
    useState(false);
  const [isCouncilSafeCopied, setIsCouncilSafeCopied] = useState(false);
  const [isConnectedKeeper, setIsConnectedKeeper] = useState(false);
  const [markee, setMarkee] = useState<CommunityMarkeeResponse | null>(null);
  const [totalViews, setTotalViews] = useState<number | null>(null);
  const [authorizationStatus, setAuthorizationStatus] =
    useState<AuthorizationStatus>("idle");
  const [optInTransactionNotification, setOptInTransactionNotification] =
    useState<MarkeeTransactionNotification | null>(null);
  const optInTransactionAttempt = useRef(0);
  const activationInFlight = useRef(false);
  const { address: connectedAccount, connector } = useAccount();
  const { chain: connectedChain } = useNetwork();
  const { switchNetworkAsync } = useSwitchNetwork();
  const isSimulatedWallet = connector?.id === "mock";
  const isConnectedCouncilSafe =
    councilSafe != null &&
    connectedAccount != null &&
    councilSafe.toLowerCase() === connectedAccount.toLowerCase();
  const canAuthorizeMarkee =
    canOptIn || isConnectedCouncilSafe || isConnectedKeeper;
  const isAuthorizing =
    authorizationStatus === "requesting" ||
    authorizationStatus === "signing" ||
    authorizationStatus === "verifying";
  const hasActiveMarkee = markee?.integration.status === "active";
  const hasPublishedMessage =
    hasActiveMarkee && markee.leaderboard.message.trim().length > 0;
  const displayedMessage =
    hasActiveMarkee ?
      markee.leaderboard.message || "No message yet"
    : INACTIVE_SIGN_MESSAGE;
  const signMessage =
    hasPublishedMessage ? displayedMessage : INACTIVE_SIGN_MESSAGE;
  const topMarkeeMonthlyRate =
    markee != null ?
      BigInt(markee.leaderboard.topRate) * MARKEE_SECONDS_IN_MONTH
    : 0n;
  const topMarkeeChallengeRate =
    topMarkeeMonthlyRate > 0n ?
      topMarkeeMonthlyRate + MARKEE_WIN_INCREMENT
    : MARKEE_WIN_INCREMENT;
  const signHint =
    !hasActiveMarkee ?
      "Activate to start earning →"
    : `${formatEthAmountRoundedUp(topMarkeeChallengeRate, 3)} ETH/mo to ${hasPublishedMessage ? "change" : "add a message"}`;

  useEffect(() => {
    setHasPendingClaim(readPendingMarkeeClaim(chainId, community) != null);
  }, [chainId, community]);

  useEffect(() => {
    const controller = new AbortController();
    setIsConnectedKeeper(false);
    if (connectedAccount == null || chainId == null)
      return () => controller.abort();

    const params = new URLSearchParams({
      account: connectedAccount,
      chainId: String(chainId),
      community,
    });
    void fetch(`/api/markee/authorize?${params.toString()}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) return { isKeeper: false };
        return (await response.json()) as { isKeeper?: unknown };
      })
      .then((result) => {
        if (!controller.signal.aborted) {
          setIsConnectedKeeper(result.isKeeper === true);
        }
      })
      .catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          logOnce(
            "warn",
            "[CommunityMarkee] Unable to check keeper eligibility",
            error,
          );
        }
      });

    return () => controller.abort();
  }, [connectedAccount, chainId, community]);

  useTransactionNotification({
    chainId: markee?.markeeChainId ?? chainId,
    contractName: optInTransactionNotification?.contractName,
    enabled: optInTransactionNotification != null,
    fallbackErrorMessage: "Unable to create the community Markee leaderboard.",
    safeAddress: connectedAccount,
    targetAddress: optInTransactionNotification?.targetAddress,
    toastId: optInTransactionNotification?.toastId,
    transactionData:
      optInTransactionNotification?.transactionHash != null ?
        { hash: optInTransactionNotification.transactionHash }
      : undefined,
    transactionError: optInTransactionNotification?.error,
    transactionHash: optInTransactionNotification?.transactionHash,
    transactionStatus: optInTransactionNotification?.status,
    watchTransaction: true,
  });

  const refreshMarkee = useCallback(
    async (signal?: AbortSignal) => {
      if (chainId == null) return;
      const params = new URLSearchParams({
        chainId: chainId.toString(),
        community,
      });
      const result = await fetchMarkeeJson<CommunityMarkeeResponse>(
        `/api/markee/community?${params.toString()}`,
        signal,
      );
      setMarkee(result);
      return result;
    },
    [chainId, community],
  );

  const refreshMarkeeUntilActive = useCallback(async () => {
    // Markee SDK snapshots can remain fresh in its cache for 30 seconds.
    const maxAttempts = 10;
    let lastError: unknown;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        const refreshedMarkee = await refreshMarkee();
        if (refreshedMarkee?.integration.status === "active") return;
      } catch (error) {
        lastError = error;
      }
      if (attempt < maxAttempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, 5_000));
      }
    }

    if (lastError != null) {
      throw getTransactionError(
        lastError,
        "Unable to refresh the new Markee community integration.",
      );
    }
  }, [refreshMarkee]);

  const applyActivation = useCallback(
    (operation: ActivationOperation) => {
      if (chainId == null) return;
      const terminal =
        operation.status === "complete" || operation.status === "failed";
      if (terminal) clearPendingActivation(chainId, community);
      setHasPendingActivation(!terminal);
      setAuthorizationStatus(
        operation.status === "complete" ? "authorized"
        : terminal ? "idle"
        : "verifying",
      );
      setOptInTransactionNotification((current) => ({
        contractName: "Create Markee leaderboard",
        status:
          operation.status === "complete" ? "success"
          : operation.status === "failed" ? "error"
          : "loading",
        toastId: current?.toastId ?? `markee-activation-${operation.id}`,
        transactionHash: operation.result?.transactionHash,
        targetAddress: operation.result?.router,
        error:
          operation.status === "failed" ?
            new Error(operation.error ?? "Markee activation failed.")
          : undefined,
      }));
      if (operation.status === "complete")
        void refreshMarkeeUntilActive().catch(() => {});
    },
    [chainId, community, refreshMarkeeUntilActive],
  );

  const handleCheckActivation = async () => {
    if (chainId == null) return;
    setCheckingActivation(true);
    try {
      const pending = readPendingActivation(chainId, community);
      if (pending) applyActivation(await checkActivation(pending));
    } catch (error) {
      toast.error(
        getTransactionErrorMessage(
          error,
          "Unable to check activation. Try checking again.",
        ),
      );
    } finally {
      setCheckingActivation(false);
    }
  };

  useEffect(() => {
    if (chainId == null) return;
    let cancelled = false;
    try {
      const pending = readPendingActivation(chainId, community);
      setHasPendingActivation(pending != null);
      if (!pending) setAuthorizationStatus("idle");
      if (pending) {
        setAuthorizationStatus("verifying");
        // Recovery only reads operation status. Never repeat the signed POST.
        void checkActivation(pending)
          .then((operation) => {
            if (!cancelled) applyActivation(operation);
          })
          .catch(() => {});
      }
    } catch (error) {
      setHasPendingActivation(true);
      toast.error(
        getTransactionErrorMessage(error, "Unable to read pending activation."),
      );
    }
    return () => {
      cancelled = true;
    };
  }, [chainId, community, applyActivation]);

  useEffect(() => {
    if (chainId == null) return;

    const controller = new AbortController();
    let refreshTimeout: ReturnType<typeof setTimeout> | undefined;
    let consecutiveFailures = 0;
    let nextRefreshAt = 0;
    let inFlight = false;

    const refresh = async () => {
      if (document.visibilityState === "hidden") {
        refreshTimeout = setTimeout(refresh, 60_000);
        return;
      }

      inFlight = true;
      try {
        await refreshMarkee(controller.signal);
        consecutiveFailures = 0;
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          consecutiveFailures += 1;
          logOnce("warn", "Unable to load Markee community status", error);
        }
      } finally {
        inFlight = false;
        if (!controller.signal.aborted) {
          const delay =
            consecutiveFailures === 0 ? 60_000 : (
              Math.min(60_000 * 2 ** (consecutiveFailures - 1), 900_000)
            );
          nextRefreshAt = Date.now() + delay;
          refreshTimeout = setTimeout(refresh, delay);
        }
      }
    };

    const refreshWhenVisible = () => {
      if (
        document.visibilityState !== "visible" ||
        inFlight ||
        Date.now() < nextRefreshAt
      ) {
        return;
      }
      if (refreshTimeout != null) clearTimeout(refreshTimeout);
      void refresh();
    };

    document.addEventListener("visibilitychange", refreshWhenVisible);
    void refresh();

    return () => {
      controller.abort();
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      if (refreshTimeout != null) clearTimeout(refreshTimeout);
    };
  }, [chainId, refreshMarkee]);

  useEffect(() => {
    const topMarkeeAddress = markee?.leaderboard.topMarkeeAddress;
    const message = markee?.leaderboard.message.trim();

    if (!hasActiveMarkee || topMarkeeAddress == null || !message) {
      setTotalViews(null);
      return;
    }

    let cancelled = false;
    void recordMarkeeView(topMarkeeAddress, message)
      .then(({ totalViews: nextTotalViews }) => {
        if (!cancelled) setTotalViews(nextTotalViews);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [
    hasActiveMarkee,
    markee?.leaderboard.message,
    markee?.leaderboard.topMarkeeAddress,
  ]);

  if (
    markee == null ||
    (!hasActiveMarkee && !canAuthorizeMarkee && !hasPendingActivation)
  )
    return null;

  const handleAuthorize = async () => {
    if (
      activationInFlight.current ||
      hasPendingActivation ||
      !canAuthorizeMarkee ||
      connectedAccount == null ||
      connector == null ||
      chainId == null
    ) {
      return;
    }

    activationInFlight.current = true;
    const originalChainId = connectedChain?.id;
    setAuthorizationStatus("requesting");
    optInTransactionAttempt.current += 1;
    const toastId = `markee-opt-in-${optInTransactionAttempt.current}`;
    let activeStep: "challenge" | "execute" | "sign" = "challenge";
    let transactionHash: `0x${string}` | undefined;
    let router: Address | undefined;
    if (!isSimulatedWallet) {
      setOptInTransactionNotification({
        contractName: "Create Markee leaderboard",
        status: "waiting",
        toastId,
      });
    }

    try {
      if (!isSimulatedWallet && connectedChain?.id !== chainId) {
        if (switchNetworkAsync == null) {
          throw new Error(
            `Switch your wallet to ${chainConfigMap[chainId]?.name ?? `chain ${chainId}`} to continue.`,
          );
        }
        await switchNetworkAsync(chainId);
      }

      const challenge = await postAuthorization<ChallengeResponse>({
        account: connectedAccount,
        action: "challenge",
        chainId,
        community,
      });
      if (challenge.nonce.length === 0) {
        throw new Error("The authorization API returned an invalid challenge.");
      }

      if (isSimulatedWallet) {
        activeStep = "execute";
        setAuthorizationStatus("verifying");
        const result = await simulateCommunityMarkeeActivation({
          chainId,
          community,
          markeeChainId: markee.markeeChainId,
        });
        console.info("[CommunityMarkee] Activation simulation", {
          account: connectedAccount,
          authorizationRole: challenge.authorizationRole,
          community,
          communityChainId: chainId,
          status: "success",
          ...result,
        });
        setAuthorizationStatus("idle");
        toast.success(
          "Activation simulation passed. See the console for the result.",
        );
        return;
      }

      setAuthorizationStatus("signing");
      activeStep = "sign";
      const signature = await signTypedDataWithProvider({
        account: connectedAccount,
        connector,
        typedData: challenge.typedData,
      });
      if (
        originalChainId != null &&
        originalChainId !== chainId &&
        switchNetworkAsync != null
      ) {
        try {
          await switchNetworkAsync(originalChainId);
        } catch (error) {
          logOnce(
            "warn",
            "[CommunityMarkee] Unable to restore the original wallet chain after Markee authorization",
            error,
          );
          toast.warn(
            "Authorization signed, but your wallet could not switch back to the original network.",
            { toastId: "markee-network-restore-warning" },
          );
        }
      }

      setAuthorizationStatus("verifying");
      activeStep = "execute";
      setIsOpen(false);
      setIsOptInTransactionModalOpen(true);
      setOptInTransactionNotification((current) =>
        current?.toastId === toastId ?
          { ...current, status: "loading" }
        : current,
      );
      setHasPendingActivation(true);
      const operation = await submitActivation(
        chainId,
        community,
        challenge.nonce,
        signature,
      );
      transactionHash = operation.result?.transactionHash;
      router = operation.result?.router;
      applyActivation(operation);
    } catch (error) {
      if (isSimulatedWallet) {
        console.error("[CommunityMarkee] Activation simulation failed", error);
        toast.error(
          getTransactionErrorMessage(error, "Activation simulation failed."),
        );
        setAuthorizationStatus("idle");
        return;
      }
      let pending = true;
      try {
        pending =
          chainId != null && readPendingActivation(chainId, community) != null;
      } catch {
        /* Keep submission blocked if recovery storage is unavailable. */
      }
      setHasPendingActivation(pending);
      setAuthorizationStatus(pending ? "verifying" : "idle");
      setOptInTransactionNotification((current) =>
        current?.toastId === toastId ?
          {
            ...current,
            error: getTransactionError(
              error,
              "Unable to create the community Markee leaderboard.",
            ),
            status: "error",
            targetAddress: router,
            transactionHash,
          }
        : current,
      );
      if (!isUserRejectedTransactionError(error)) {
        const errorContext = {
          type: "markee-opt-in-transaction-error",
          step: activeStep,
          chainId: markee.markeeChainId,
          community,
          connectedAccount,
          councilSafe,
          router,
          transactionHash,
          tags: {
            error_type: "markee-opt-in-transaction-error",
            transaction_step: activeStep,
            chain_id: markee.markeeChainId,
          },
        };
        logOnce(
          "error",
          "[CommunityMarkee] Markee opt-in transaction failed",
          error,
          errorContext,
        );
        reportClientError(error, errorContext);
      }
    } finally {
      activationInFlight.current = false;
    }
  };

  const optInTransactionStatus = optInTransactionNotification?.status ?? "idle";
  const optInTransactionHash = optInTransactionNotification?.transactionHash;
  const optInTransactionExplorerUrl =
    optInTransactionHash != null && (markee?.markeeChainId ?? chainId) != null ?
      `${getExplorerUrl(markee?.markeeChainId ?? chainId).replace(/\/$/u, "")}/tx/${optInTransactionHash}`
    : null;
  const optInTransaction: TransactionProps = {
    auxiliaryLink:
      optInTransactionExplorerUrl != null ?
        {
          href: optInTransactionExplorerUrl,
          label: "View on block explorer",
        }
      : undefined,
    contractName: "Create community vault and leaderboard",
    message:
      optInTransactionStatus === "success" ?
        "The community vault and Markee leaderboard were created."
      : optInTransactionStatus === "error" ?
        optInTransactionNotification?.error?.message ??
        "Unable to create the community Markee leaderboard."
      : "Creating the community vault and Markee leaderboard.",
    status: optInTransactionStatus,
  };
  const hasCommunityRevenue =
    hasPendingClaim || BigInt(markee.revenue.claimableAmount) > 0n;
  const communityRevenueRow =
    canOptIn && hasActiveMarkee && hasCommunityRevenue ?
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1 basis-40">
          <p className="text-sm font-medium text-neutral-content">
            Community revenue
          </p>
          {hasPendingClaim ?
            <div
              className="mt-2 flex items-center gap-2 text-sm text-primary-content"
              role="status"
            >
              <span className="loading loading-spinner loading-sm" />
              <span>Bridge in progress</span>
            </div>
          : <p
              className="tooltip tooltip-top mt-1 cursor-help font-mono text-lg font-semibold text-neutral-content"
              data-tip={`${formatEther(BigInt(markee.revenue.claimableAmount))} ${markee.revenue.symbol}`}
              tabIndex={0}
            >
              {formatEthAmountRounded(markee.revenue.claimableAmount, 3)}{" "}
              {markee.revenue.symbol}
            </p>
          }
        </div>
        <Button
          btnStyle="outline"
          color="primary"
          className="ml-auto !w-auto shrink-0 whitespace-nowrap"
          onClick={() => setIsClaimOpen(true)}
          testId="markee-community-claim-open"
        >
          {hasPendingClaim ? "Open" : "Claim"}
        </Button>
      </div>
    : null;

  return (
    <>
      <section aria-label="Markee leaderboard">
        {hasPendingActivation && (
          <div
            className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary-content/30 p-4"
            role="status"
          >
            <p className="text-sm text-neutral-content">
              A Markee activation is pending. Check its status before
              authorizing another.
            </p>
            <Button
              onClick={handleCheckActivation}
              isLoading={checkingActivation}
              testId="markee-activation-check"
            >
              Check activation
            </Button>
          </div>
        )}
        {hasActiveMarkee ?
          <button
            type="button"
            className="w-full cursor-pointer rounded-xl text-left focus:outline-none"
            aria-label={
              hasActiveMarkee ? "Open this Markee" : (
                "Activate Markee to start earning for this community"
              )
            }
            onClick={() => {
              if (hasActiveMarkee) setIsPreviewOpen(true);
              else setIsOpen(true);
            }}
          >
            <PlaceholderSign
              hint={signHint}
              isPlaceholder={!hasPublishedMessage}
              message={signMessage}
              totalViews={totalViews}
            />
          </button>
        : <PlaceholderSign
            hint={signHint}
            isPlaceholder={true}
            message={signMessage}
            totalViews={totalViews}
            onActivate={() => setIsOpen(true)}
            showAdminLabel
          />
        }

        {hasActiveMarkee &&
          connectedAccount != null &&
          markee.integration.leaderboardAddress != null && (
            <CommunityMarkeeClaimCard
              chainId={markee.markeeChainId}
              communityRevenue={communityRevenueRow}
              leaderboardAddress={getAddress(
                markee.integration.leaderboardAddress,
              )}
            />
          )}
      </section>

      <CommunityMarkeePreviewModal
        canIntegrate={(canOptIn || isConnectedKeeper) && !hasActiveMarkee}
        isOpen={isPreviewOpen}
        leaderboardAddress={markee?.integration.leaderboardAddress ?? undefined}
        markeeChainId={markee?.markeeChainId}
        maxMessageLength={markee?.leaderboard.maxMessageLength}
        maxNameLength={markee?.leaderboard.maxNameLength}
        message={displayedMessage}
        minimumMonthlyRateWei={
          hasActiveMarkee ? markee.leaderboard.minimumMonthlyRate : undefined
        }
        onClose={() => setIsPreviewOpen(false)}
        onIntegrate={() => {
          setIsPreviewOpen(false);
          setIsOpen(true);
        }}
        onMessageUpdated={(message) =>
          setMarkee((current) =>
            current == null ? current : (
              {
                ...current,
                leaderboard: { ...current.leaderboard, message },
              }
            ),
          )
        }
        onStreamUpdated={() => void refreshMarkee()}
        topMarkeeAddress={markee?.leaderboard.topMarkeeAddress ?? undefined}
        topMarkeeName={markee?.leaderboard.name}
        topMarkeeOwner={markee?.leaderboard.topMarkeeOwner ?? undefined}
        topRatePerSecondWei={markee?.leaderboard.topRate}
      />

      <CommunityRevenueClaimModal
        availableRevenueWei={markee?.revenue.claimableAmount}
        chainId={chainId}
        community={community}
        councilSafe={councilSafe}
        isOpen={isClaimOpen}
        markeeChainId={markee?.markeeChainId}
        onClose={() => setIsClaimOpen(false)}
        onClaimSuccess={refreshMarkee}
        onPendingClaimChange={setHasPendingClaim}
      />

      <Modal
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        size="large"
        title="Activate your Markee sign"
        className="[&_.modal-box]:border [&_.modal-box]:border-neutral-content/15 [&_.modal-action]:p-6 [&_h3]:text-xl [&_h3]:font-semibold [&_h3]:text-neutral-content sm:[&_h3]:text-2xl [&_.modal-box>div:first-child]:text-neutral-content [&_.modal-box>div:first-child>div:last-child]:shrink-0 [&_.modal-box>div:first-child>div:last-child]:pl-2 [&_.modal-box>div:first-child>div:first-child]:min-w-0"
        icon={
          <div className="flex h-11 w-11 items-center justify-center">
            <span className="text-2xl" aria-hidden="true">
              🪧
            </span>
          </div>
        }
        testId="markee-opt-in"
        footer={
          <div className="flex w-full flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm leading-relaxed text-neutral-soft-content">
              {isSimulatedWallet ?
                "Read-only simulation. Results appear in the console."
              : <>
                  No fee to activate.
                  <br />
                  Opens a signature in your wallet.
                </>
              }
            </p>
            <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center">
              <Button
                btnStyle="ghost"
                color="secondary"
                className="w-full sm:w-auto"
                onClick={() => setIsOpen(false)}
              >
                Cancel
              </Button>
              <Button
                btnStyle="filled"
                color="primary"
                className="w-full sm:w-auto"
                disabled={
                  hasPendingActivation ||
                  !canAuthorizeMarkee ||
                  chainId == null ||
                  authorizationStatus === "authorized"
                }
                isLoading={isAuthorizing}
                onClick={handleAuthorize}
                testId="markee-opt-in-create"
                tooltip={
                  !canAuthorizeMarkee ?
                    "Connect with the council Safe or one of its owners to continue."
                  : undefined
                }
                tooltipClassName="flex justify-end"
                tooltipSide="tooltip-top-left"
              >
                {authorizationStatus === "authorized" ?
                  "Activated"
                : isSimulatedWallet ?
                  "Simulate activation"
                : "Activate sign"}
              </Button>
            </div>
          </div>
        }
      >
        <div className="flex flex-col gap-6">
          {!canAuthorizeMarkee && councilSafe && (
            <div className="flex items-start gap-3 rounded-xl border border-warning-content/30 bg-warning-soft/50 p-4">
              <ArrowsRightLeftIcon className="mt-0.5 h-5 w-5 shrink-0 text-warning-content" />
              <div>
                <p className="font-medium text-neutral-content">
                  Connect with the council Safe or an owner
                </p>
                <p className="mt-1 text-sm leading-relaxed text-neutral-soft-content">
                  Connect with{" "}
                  <span className="inline-flex items-center gap-1 whitespace-nowrap font-mono">
                    {formatAddress(councilSafe)}
                    <button
                      type="button"
                      className="tooltip rounded-md p-1 text-inherit transition-colors hover:bg-neutral/20"
                      data-tip={isCouncilSafeCopied ? "Copied" : "Copy address"}
                      aria-label={
                        isCouncilSafeCopied ?
                          "Council Safe address copied"
                        : "Copy council Safe address"
                      }
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(councilSafe);
                          setIsCouncilSafeCopied(true);
                          window.setTimeout(
                            () => setIsCouncilSafeCopied(false),
                            1500,
                          );
                        } catch (error) {
                          logOnce(
                            "warn",
                            "[CommunityMarkee] Unable to copy the council Safe address",
                            error,
                          );
                        }
                      }}
                      data-testid="markee-opt-in-copy-council-safe"
                    >
                      {isCouncilSafeCopied ?
                        <CheckIcon className="h-4 w-4" />
                      : <ClipboardDocumentIcon className="h-4 w-4" />}
                    </button>
                  </span>{" "}
                  or one of its current owners to sign the authorization and
                  create this leaderboard.
                </p>
              </div>
            </div>
          )}

          <ActivationExplanation
            monthlyRate={markee.leaderboard.minimumMonthlyRate}
          />
        </div>
      </Modal>

      <TransactionModal
        isOpen={isOptInTransactionModalOpen}
        label="Integrate Markee"
        onClose={() => {
          setIsOptInTransactionModalOpen(false);
          void refreshMarkee();
        }}
        testId="markee-opt-in-transaction"
        transactions={[optInTransaction]}
      />
    </>
  );
}
