"use client";

import { FC, useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowPathRoundedSquareIcon,
  ArrowTopRightOnSquareIcon,
  BanknotesIcon,
  ExclamationTriangleIcon,
  PlusIcon,
  TrashIcon,
} from "@heroicons/react/24/outline";
// eslint-disable-next-line import/no-extraneous-dependencies
import sfMeta from "@superfluid-finance/metadata";
import { trimEnd } from "lodash-es";
import Image from "next/image";
import { erc20Abi } from "viem";
import { Address, TransactionReceipt, encodeFunctionData } from "viem";
import { formatUnits } from "viem";
import { CVStrategy } from "#/subgraph/.graphclient";
import { Button } from "./Button";
import { DisplayNumber } from "./DisplayNumber";
import { Divider } from "./Divider";
import { FormCheckBox } from "./Forms/FormCheckBox";
import { Modal } from "./Modal";
import { Skeleton } from "./Skeleton";
import { TransactionModal, TransactionProps } from "./TransactionModal";
import { SuperfluidStream } from "@/assets";
import { useContractWriteWithConfirmations } from "@/hooks/useContractWriteWithConfirmations";
import { useDisableButtons } from "@/hooks/useDisableButtons";
import { useFlag } from "@/hooks/useFlag";
import { useHandleAllowance } from "@/hooks/useHandleAllowance";
import { useSuperfluidStream } from "@/hooks/useSuperfluidStream";
import { useVisibleRefetch } from "@/hooks/useVisibleRefetch";
import { useAccount, useBalance } from "@/hooks/wagmiV2Compatibility";
import { superfluidCFAv1ForwarderAbi } from "@/src/customAbis";
import { abiWithErrors } from "@/utils/abi";
import {
  SEC_TO_MONTH,
  TEN,
  bigNumberMin,
  parsePositiveUnitsFloor,
  roundToSignificant,
  scaleTo,
} from "@/utils/numbers";
import {
  buildUpgradeAndStreamBatch,
  getBufferedMaxStreamAmount,
  getStreamFundingAmounts,
  MAX_STREAM_SIGNING_BUFFER_SECONDS,
  shouldBatchUpgradeAndStream,
  superfluidHostBatchAbi,
} from "@/utils/superfluidBatch";
import { getDisplayedIncomingFlowRate } from "@/utils/superfluidStreams";
import { getTxMessage } from "@/utils/transactionMessages";

interface PoolMetricsProps {
  strategy: Pick<CVStrategy, "id" | "poolId" | "token"> & {
    config: Pick<CVStrategy["config"], "superfluidToken">;
  };
  poolType?: string;
  poolToken: {
    address: Address;
    symbol: string;
    decimals: number;
    balance: bigint;
  };
  communityAddress: Address;
  poolId: number;
  chainId: number;
  onRefreshSuperTokenBalance: () => void;
  superToken:
    | {
        value: bigint;
        symbol: string;
        decimals: number;
        address: Address;
        formatted?: string;
        sameAsUnderlying?: boolean;
      }
    | undefined;
  streamReceiver?: Address;
  streamSender?: Address;
}

const trimTrailingFractionZeros = (value: string) =>
  value.includes(".") ? trimEnd(trimEnd(value, "0"), ".") : value;

export const PoolMetrics: FC<PoolMetricsProps> = ({
  strategy,
  poolToken,
  chainId,
  superToken,
  onRefreshSuperTokenBalance,
  streamReceiver,
  streamSender,
}) => {
  const { id: poolAddress, poolId } = strategy;
  const [amountInput, setAmount] = useState<string>("");
  const [streamDuration, setStreamDuration] = useState("1"); // in months
  const [isStreamTxModalOpen, setIsStreamTxModalOpen] = useState(false);
  const { address: accountAddress } = useAccount();
  const [isStreamModalOpened, setIsStreamModalOpened] = useState(false);
  const [isTransferModalOpened, setIsTransferModalOpened] = useState(false);
  const [isAddFundsMenuOpen, setIsAddFundsMenuOpen] = useState(false);
  const [forceAllBalanceUsage, setForceAllBalanceUsage] = useState(false);
  const [useMaxStreamAmount, setUseMaxStreamAmount] = useState(false);
  const addFundsDropdownRef = useRef<HTMLDivElement>(null);

  const shouldReadFundingBalance = !!accountAddress && !!poolToken.address &&
    (isAddFundsMenuOpen || isTransferModalOpened || isStreamModalOpened || isStreamTxModalOpen);
  const { data: walletBalance, refetch: refetchWalletBalance } = useBalance({
    address: accountAddress,
    formatUnits: poolToken.decimals,
    token: poolToken.address as Address,
    watch: false,
    chainId,
    enabled: shouldReadFundingBalance,
  });
  const refreshWalletBalance = useVisibleRefetch(
    refetchWalletBalance,
    shouldReadFundingBalance,
    `${chainId}:${accountAddress}:${poolToken.address}`,
  );
  const refreshFundingBalances = useCallback(() => {
    refreshWalletBalance();
    onRefreshSuperTokenBalance();
  }, [onRefreshSuperTokenBalance, refreshWalletBalance]);

  const showUseSuperTokenBalance = useFlag("showUseSuperTokenBalance");
  const {
    currentUserOtherFlowRateBn,
    currentFlowRateBn,
    currentUserFlowRateBn,
    setCurrentUserFlowRateBn,
    setCurrentFlowRateBn,
  } = useSuperfluidStream({
    receiver: poolAddress,
    superToken: superToken?.address as Address,
    chainId,
    containerId: poolAddress,
  });
  const { currentFlowRateBn: directPoolFlowRateBn } = useSuperfluidStream({
    receiver: (streamReceiver ?? "") as Address,
    superToken: superToken?.address as Address,
    chainId,
    containerId: poolAddress,
    sender: streamSender,
    includePoolMembers: false,
  });

  const amount = +(amountInput || 0);

  const requestedAmountBn = parsePositiveUnitsFloor(
    amountInput,
    poolToken.decimals,
  );

  const { writeAsync: writeFundPoolAsync, isLoading: isSendFundsLoading } =
    useContractWriteWithConfirmations({
      address: poolToken.address,
      abi: abiWithErrors(erc20Abi),
      functionName: "transfer",
      contractName: "ERC20",
      args: [poolAddress as Address, requestedAmountBn],
      onConfirmations: refreshFundingBalances,
    });

  const displayedIncomingFlowRateBn = getDisplayedIncomingFlowRate(
    directPoolFlowRateBn,
    currentFlowRateBn,
  );

  const currentFlowPerMonth =
    superToken && displayedIncomingFlowRateBn != null ?
      +formatUnits(displayedIncomingFlowRateBn, superToken.decimals) *
      SEC_TO_MONTH
    : null;

  const currentUserFlowPerMonth =
    superToken && currentUserFlowRateBn != null ?
      +formatUnits(currentUserFlowRateBn, superToken.decimals) * SEC_TO_MONTH
    : null;

  const requestedStreamPerMonth =
    streamDuration != null ? amount / +streamDuration : 0;

  const requestedAmountBnScaledUpBn =
    superToken &&
    scaleTo(requestedAmountBn, poolToken.decimals, superToken.decimals);
  const streamDurationScaledBn = parsePositiveUnitsFloor(streamDuration, 18);
  const streamDurationSecondsScaledBn =
    streamDurationScaledBn * BigInt(SEC_TO_MONTH);
  const streamSigningBufferScaledBn =
    MAX_STREAM_SIGNING_BUFFER_SECONDS * TEN(18);
  const streamExecutionAmountBnScaledUpBn =
    requestedAmountBnScaledUpBn != null && useMaxStreamAmount ?
      getBufferedMaxStreamAmount({
        availableBalance: requestedAmountBnScaledUpBn,
        duration: streamDurationSecondsScaledBn,
        bufferDuration: streamSigningBufferScaledBn,
      })
    : requestedAmountBnScaledUpBn;
  const streamRequestedAmountPerSecScaledUpBn =
    streamExecutionAmountBnScaledUpBn != null && streamDurationScaledBn > 0n ?
      (streamExecutionAmountBnScaledUpBn * TEN(18)) /
      (streamDurationScaledBn * BigInt(SEC_TO_MONTH))
    : undefined;

  // If user is streaming super same token to other recipient, we can deduct from balance a 3 month budget for each stream
  const secsTo3MonthsBn = 3n * BigInt(SEC_TO_MONTH);
  const reservedSuperTokenBn =
    currentUserOtherFlowRateBn != null ?
      bigNumberMin(
        currentUserOtherFlowRateBn * secsTo3MonthsBn,
        superToken?.value ?? 0n,
      )
    : 0n;
  const reservedSuperToken =
    superToken && +formatUnits(reservedSuperTokenBn, superToken.decimals);

  const userSuperTokenAvailableBudgetBn =
    currentUserOtherFlowRateBn != null && !!superToken ?
      superToken.value - reservedSuperTokenBn
    : 0n;

  const streamFundingAmounts =
    streamExecutionAmountBnScaledUpBn != null ?
      getStreamFundingAmounts({
        requestedAmount: streamExecutionAmountBnScaledUpBn,
        availableSuperTokenBalance:
          forceAllBalanceUsage ?
            superToken?.value ?? 0n
          : userSuperTokenAvailableBudgetBn ?? 0n,
        superTokenDecimals: superToken?.decimals ?? 0,
        underlyingTokenDecimals: poolToken.decimals,
      })
    : undefined;
  const effectiveRequestedAmountScaledUpBn =
    streamFundingAmounts?.upgradeAmount;
  const effectiveRequestedAmountScaledDownBn =
    streamFundingAmounts?.allowanceAmount;

  const isSuperTokenEnoughBalance =
    effectiveRequestedAmountScaledUpBn != null &&
    effectiveRequestedAmountScaledUpBn <= 0n;
  const shouldBatchStreamFunding = shouldBatchUpgradeAndStream({
    sameAsUnderlying: superToken?.sameAsUnderlying,
    upgradeAmount: effectiveRequestedAmountScaledUpBn,
  });
  const superfluidContracts = sfMeta.getNetworkByChainId(+chainId)?.contractsV1;

  const { writeAsync: writeStreamFundsAsync, isLoading: isStreamFundsLoading } =
    useContractWriteWithConfirmations({
      address: superfluidContracts?.cfaV1Forwarder as Address,
      abi: abiWithErrors(superfluidCFAv1ForwarderAbi),
      functionName: "createFlow",
      contractName: "SuperFluid Constant Flow Agreement",
      showNotification: !shouldBatchStreamFunding,
      onConfirmations: () => {
        refreshFundingBalances();
        setCurrentFlowRateBn(
          (old) =>
            (old ?? 0n) + (streamRequestedAmountPerSecScaledUpBn as bigint),
        );
        setCurrentUserFlowRateBn(
          streamRequestedAmountPerSecScaledUpBn as bigint,
        );
      },
      args: [
        superToken?.address as Address,
        accountAddress as Address,
        poolAddress as Address,
        streamRequestedAmountPerSecScaledUpBn as bigint,
        "0x",
      ],
    });

  const { writeAsync: writeEditStreamAsync, isLoading: isEditStreamLoading } =
    useContractWriteWithConfirmations({
      address: superfluidContracts?.cfaV1Forwarder as Address,
      abi: abiWithErrors(superfluidCFAv1ForwarderAbi),
      functionName: "updateFlow",
      contractName: "SuperFluid Constant Flow Agreement",
      onConfirmations: () => {
        refreshFundingBalances();
        setCurrentFlowRateBn(
          (old) =>
            (old ?? 0n) +
            (streamRequestedAmountPerSecScaledUpBn as bigint) -
            (currentUserFlowRateBn ?? 0n),
        );
        setCurrentUserFlowRateBn(
          streamRequestedAmountPerSecScaledUpBn as bigint,
        );
      },
      args: [
        superToken?.address as Address,
        accountAddress as Address,
        poolAddress as Address,
        streamRequestedAmountPerSecScaledUpBn as bigint,
        "0x",
      ],
    });

  const { writeAsync: writeStopStreamAsync, isLoading: isStopStreamLoading } =
    useContractWriteWithConfirmations({
      address: superfluidContracts?.cfaV1Forwarder as Address,
      abi: abiWithErrors(superfluidCFAv1ForwarderAbi),
      functionName: "deleteFlow",
      contractName: "SuperFluid Constant Flow Agreement",
      args: [
        superToken?.address as Address,
        accountAddress as Address,
        poolAddress as Address,
        "0x",
      ],
      onConfirmations: () => {
        refreshFundingBalances();
        setCurrentFlowRateBn(
          (old) => (old ?? 0n) - (currentUserFlowRateBn ?? 0n),
        );
        setCurrentUserFlowRateBn(null);
      },
    });

  const isUpdatingStream = currentUserFlowRateBn != null;
  const upgradeAndStreamOperations =
    shouldBatchStreamFunding ?
      buildUpgradeAndStreamBatch({
        superToken: superToken?.address as Address,
        cfaV1: superfluidContracts?.cfaV1 as Address,
        receiver: poolAddress as Address,
        upgradeAmount: effectiveRequestedAmountScaledUpBn as bigint,
        flowRate: streamRequestedAmountPerSecScaledUpBn as bigint,
        isUpdate: isUpdatingStream,
      })
    : [];
  const onUpgradeAndStreamConfirmed = (
    _receipt: TransactionReceipt,
    context?: Record<string, string>,
  ) => {
    refreshFundingBalances();
    const nextRate =
      context?.nextRate ?
        BigInt(context.nextRate)
      : (streamRequestedAmountPerSecScaledUpBn as bigint);
    const previousRate =
      context?.previousRate ?
        BigInt(context.previousRate)
      : currentUserFlowRateBn ?? 0n;
    setCurrentFlowRateBn((old) => (old ?? 0n) + nextRate - previousRate);
    setCurrentUserFlowRateBn(nextRate);
  };
  const {
    write: writeUpgradeAndStream,
    transactionStatus: upgradeAndStreamStatus,
    error: upgradeAndStreamError,
  } = useContractWriteWithConfirmations({
    address: superfluidContracts?.host as Address,
    abi: superfluidHostBatchAbi,
    functionName: "batchCall",
    contractName: "Superfluid Host",
    showNotification: false,
    showSuccessNotification: true,
    onConfirmations: onUpgradeAndStreamConfirmed,
    args: [upgradeAndStreamOperations],
  });

  const {
    allowanceTxProps: wrapAllowanceTx,
    allowanceRequired: wrapAllowanceRequired,
    handleAllowance: handleWrapAllowance,
    resetState: resetWrapAllowanceState,
    batchTxProps,
    batchBlocked,
  } = useHandleAllowance(
    accountAddress,
    poolToken,
    superToken?.address as Address,
    effectiveRequestedAmountScaledDownBn as bigint,
    () => writeUpgradeAndStream(),
    {
      resetAllowanceIfNeeded: false,
      batch: {
        intent: `stream-funding:${poolAddress.toLowerCase()}`,
        transactionLabel: isUpdatingStream ? "Update stream" : "Start stream",
        action: () =>
          shouldBatchStreamFunding ?
            {
              to: superfluidContracts?.host as Address,
              data: encodeFunctionData({
                abi: superfluidHostBatchAbi,
                functionName: "batchCall",
                args: [upgradeAndStreamOperations],
              }),
            }
          : undefined,
        context: () => ({
          nextRate: (
            streamRequestedAmountPerSecScaledUpBn as bigint
          ).toString(),
          previousRate: (currentUserFlowRateBn ?? 0n).toString(),
        }),
        onConfirmed: onUpgradeAndStreamConfirmed,
      },
    },
  );

  const walletBalanceScaledUpBn =
    walletBalance && superToken ?
      scaleTo(walletBalance.value, poolToken.decimals, superToken.decimals)
    : walletBalance?.value;
  const isPureSuperfluidToken = superToken?.sameAsUnderlying === true;
  const transferWalletBalanceBn =
    isPureSuperfluidToken ?
      scaleTo(superToken.value, superToken.decimals, poolToken.decimals)
    : walletBalance?.value;
  const transferWalletBalanceExact =
    transferWalletBalanceBn != null ?
      formatUnits(transferWalletBalanceBn, poolToken.decimals)
    : "0";
  const pureSuperTokenAvailableBalanceBn =
    superToken?.value ?? walletBalanceScaledUpBn;

  const hasInsufficientBalance =
    transferWalletBalanceBn != null &&
    transferWalletBalanceBn < requestedAmountBn;

  const effectiveAvailableBalanceScaledBn =
    isPureSuperfluidToken ? pureSuperTokenAvailableBalanceBn
    : (
      userSuperTokenAvailableBudgetBn != null &&
      walletBalanceScaledUpBn != null &&
      superToken
    ) ?
      (forceAllBalanceUsage ?
        superToken.value
      : userSuperTokenAvailableBudgetBn) + walletBalanceScaledUpBn
    : walletBalanceScaledUpBn;

  const effectiveAvailableBalanceInputBn =
    effectiveAvailableBalanceScaledBn != null && superToken ?
      scaleTo(
        effectiveAvailableBalanceScaledBn,
        superToken.decimals,
        poolToken.decimals,
      )
    : null;
  const effectiveAvailableBalance =
    effectiveAvailableBalanceInputBn != null ?
      formatUnits(effectiveAvailableBalanceInputBn, poolToken.decimals)
    : null;

  useEffect(() => {
    if (!useMaxStreamAmount || effectiveAvailableBalance == null) {
      return;
    }

    setAmount(trimTrailingFractionZeros(effectiveAvailableBalance));
  }, [effectiveAvailableBalance, useMaxStreamAmount]);

  const hasInsufficientStreamBalance =
    effectiveAvailableBalanceScaledBn != null &&
    requestedAmountBnScaledUpBn != null &&
    effectiveAvailableBalanceScaledBn < requestedAmountBnScaledUpBn;

  const { tooltipMessage, isButtonDisabled, isConnected, missmatchUrl } =
    useDisableButtons([
      {
        message: `Insufficient ${poolToken.symbol} balance`,
        condition: hasInsufficientBalance,
      },
      {
        message: "Amount must be greater than 0",
        condition: amount <= 0,
      },
    ]);
  const canOpenAddFundsMenu = !missmatchUrl && isConnected;

  useEffect(() => {
    if (!isAddFundsMenuOpen) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      if (
        addFundsDropdownRef.current &&
        !addFundsDropdownRef.current.contains(event.target as Node)
      ) {
        setIsAddFundsMenuOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsAddFundsMenuOpen(false);
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isAddFundsMenuOpen]);

  useEffect(() => {
    if (!canOpenAddFundsMenu) {
      setIsAddFundsMenuOpen(false);
    }
  }, [canOpenAddFundsMenu]);

  const {
    tooltipMessage: streamTooltipMessage,
    isButtonDisabled: isStreamButtonDisabled,
  } = useDisableButtons([
    {
      message: `Insufficient ${poolToken.symbol} balance`,
      condition: !useMaxStreamAmount && hasInsufficientStreamBalance,
    },
    {
      message: "Amount must be greater than 0",
      condition: amount <= 0,
    },
    {
      message: "Duration must be greater than 0",
      condition: +streamDuration <= 0,
    },
  ]);

  const [upgradeAndStreamTx, setUpgradeAndStreamTx] =
    useState<TransactionProps>({
      contractName: "Upgrade and stream funds",
      message: getTxMessage("idle"),
      status: "idle",
    });

  useEffect(() => {
    setUpgradeAndStreamTx((prev) => ({
      ...prev,
      message: getTxMessage(upgradeAndStreamStatus, upgradeAndStreamError),
      status: upgradeAndStreamStatus ?? "idle",
    }));
  }, [upgradeAndStreamStatus, upgradeAndStreamError]);

  const resetTxsStatus = () => {
    setUpgradeAndStreamTx((prev) => ({
      ...prev,
      message: getTxMessage("idle"),
      status: "idle",
    }));
    resetWrapAllowanceState();
  };

  const streamFundingTransactions =
    batchTxProps ? [batchTxProps]
    : wrapAllowanceRequired === false ? [upgradeAndStreamTx]
    : [wrapAllowanceTx, upgradeAndStreamTx];

  const handleStreamFunds = async () => {
    if (batchBlocked) return;
    resetTxsStatus();
    if (superToken?.sameAsUnderlying) {
      // If super token is the same as underlying token, we can directly stream funds
      await writeStreamFundsAsync();
      setIsStreamModalOpened(false);
      return;
    }
    // Check if super token balance is already sufficient
    if (isSuperTokenEnoughBalance) {
      await writeStreamFundsAsync();
      setIsStreamModalOpened(false);
      return;
    }
    setUpgradeAndStreamTx((prev) => ({
      ...prev,
      message: getTxMessage("idle"),
      status: "idle",
    }));
    setIsStreamTxModalOpen(true);
    await handleWrapAllowance();
    setIsStreamModalOpened(false);
  };

  const handleStreamEdit = async () => {
    if (batchBlocked) return;
    resetTxsStatus();
    if (superToken?.sameAsUnderlying) {
      // If super token is the same as underlying token, we can directly stream funds
      await writeEditStreamAsync();
      setIsStreamModalOpened(false);
      return;
    }
    if (isSuperTokenEnoughBalance) {
      await writeEditStreamAsync();
      setIsStreamModalOpened(false);
      return;
    }
    setUpgradeAndStreamTx((prev) => ({
      ...prev,
      message: getTxMessage("idle"),
      status: "idle",
    }));
    setIsStreamTxModalOpen(true);
    await handleWrapAllowance();
    setIsStreamModalOpened(false);
  };

  const fundAmountInput = (
    <label className="input input-bordered input-info flex items-center gap-2 dark:bg-primary-soft-dark">
      <input
        max={walletBalance?.formatted}
        min={0}
        value={amountInput}
        onChange={(e) => {
          const value = e.target.value;
          if (/^\d*(?:\.\d*)?$/.test(value)) {
            setUseMaxStreamAmount(false);
            setAmount(value);
          }
        }}
        required
        type="number"
        placeholder="0"
        className="grow dark:bg-primary-soft-dark"
      />
      {poolToken.symbol}
    </label>
  );

  const fillTransferAmountWithWalletBalance = () => {
    setUseMaxStreamAmount(false);
    setAmount(trimTrailingFractionZeros(transferWalletBalanceExact));
  };

  const availableBalanceTooltipMessage = [
    effectiveAvailableBalance != null && isPureSuperfluidToken ?
      `${roundToSignificant(effectiveAvailableBalance, 4, { truncate: true })} ${poolToken?.symbol}`
    : walletBalance && +walletBalance.formatted > 0 ?
      `${roundToSignificant(walletBalance.formatted, 4, { truncate: true })} ${poolToken?.symbol}`
    : null,
    (
      !isPureSuperfluidToken &&
      superToken &&
      superToken.formatted != null &&
      +superToken.formatted > 0
    ) ?
      `${roundToSignificant(superToken.formatted, 4, { truncate: true })} ${superToken.symbol}`
    : null,
    (
      !isPureSuperfluidToken &&
      reservedSuperToken != null &&
      reservedSuperToken > 0
    ) ?
      `- ${roundToSignificant(reservedSuperToken, 4, { truncate: true })} ${superToken?.symbol} reserved for other streams`
    : null,
  ]
    .filter(Boolean)
    .join(" + ")
    .replace(" + -", " - ");
  const formattedAvailableBalance = roundToSignificant(
    effectiveAvailableBalance ?? 0,
    4,
    { truncate: true },
  );
  const availableBalanceControls = (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="whitespace-nowrap">Balance:</span>
        <div className="flex items-center gap-3">
          <div
            className="tooltip tooltip-top-left"
            data-tip={
              availableBalanceTooltipMessage.length ?
                availableBalanceTooltipMessage
              : "No available balance"
            }
          >
            <span className="text-sm text-primary-content">
              {formattedAvailableBalance} {poolToken.symbol}
            </span>
          </div>
          <label
            className="tooltip tooltip-top-left flex cursor-pointer items-center gap-2"
            data-tip="Keep the amount synced with your live available balance. The transaction reserves one minute of streaming for signing time."
          >
            <span className="whitespace-nowrap">Use max</span>
            <input
              type="checkbox"
              className="toggle toggle-sm !border-neutral-button !text-neutral-button opacity-30 [--tglbg:theme(colors.neutral)] checked:!border-neutral-button checked:!text-neutral-button checked:opacity-100 checked:[--tglbg:theme(colors.neutral)] disabled:!opacity-30 dark:[--tglbg:theme(colors.primary)] dark:checked:[--tglbg:theme(colors.primary)]"
              checked={useMaxStreamAmount}
              disabled={effectiveAvailableBalanceScaledBn == null}
              onChange={(e) => setUseMaxStreamAmount(e.target.checked)}
            />
          </label>
        </div>
      </div>
      {showUseSuperTokenBalance && !isPureSuperfluidToken && (
        <FormCheckBox
          registerKey="useExistingBalance"
          label="Include existing balance"
          tooltip="Please make sure this balance isn't used for another stream."
          value={forceAllBalanceUsage}
          onChange={(e) => setForceAllBalanceUsage(e.target.checked)}
          customTooltipIcon={
            <ExclamationTriangleIcon
              width={20}
              height={20}
              className="!text-warning-content"
            />
          }
        />
      )}
    </div>
  );

  const superfluidAppLink = (
    <div className="text-sm text-neutral-content flex items-center gap-1">
      Check it on{" "}
      <a
        className="text-primary-content hover:text-primary-hover-content flex items-center gap-1"
        target="_blank"
        rel="noopener noreferrer"
        href="https://app.superfluid.org/"
      >
        Superfluid app
        <ArrowTopRightOnSquareIcon className="w-4 h-4 inline-block" />
      </a>
    </div>
  );

  return (
    <>
      <TransactionModal
        label={`Stream funds in pool #${poolId}`}
        transactions={streamFundingTransactions}
        showTransactionCount={true}
        isOpen={isStreamTxModalOpen}
        onClose={() => setIsStreamTxModalOpen(false)}
      >
        <div className="flex items-center gap-2 mb-4">
          <p>Streaming:</p>
          <Skeleton isLoading={requestedStreamPerMonth == undefined}>
            <DisplayNumber
              number={roundToSignificant(requestedStreamPerMonth, 2)}
              tokenSymbol={poolToken.symbol}
            />
          </Skeleton>
          <p>
            for {streamDuration} month{+streamDuration > 1 ? "s" : ""}
          </p>
        </div>
      </TransactionModal>
      <Modal
        title="Stream Funds"
        isOpen={isStreamModalOpened}
        size="extra-small"
        onClose={() => setIsStreamModalOpened(false)}
      >
        <div className="flex flex-col gap-6">
          {currentUserFlowPerMonth != null && currentUserFlowPerMonth > 0 && (
            <>
              <div className="border border-l-primary-button border-l-4 rounded-md p-2 flex items-center gap-2 justify-between">
                <div className="flex flex-col gap-1">
                  You are currently streaming:
                  <div>
                    <div
                      data-tip={`${currentUserFlowPerMonth} ${poolToken.symbol}/mo`}
                      className="tooltip tooltip-top-right text-left"
                    >
                      {roundToSignificant(currentUserFlowPerMonth, 4)}
                    </div>{" "}
                    {poolToken.symbol}
                    /m
                  </div>
                </div>
                <button className="btn btn-ghost">
                  {isStopStreamLoading ?
                    <div className="loading loading-spinner text-error-content" />
                  : <div
                      className="tooltip tooltip-top-left"
                      data-tip="Stop streaming to this pool"
                    >
                      <TrashIcon
                        className="w-5 h-5 text-error"
                        onClick={async () => {
                          await writeStopStreamAsync();
                          setIsStreamModalOpened(false);
                        }}
                      />
                    </div>
                  }
                </button>
              </div>
              <hr className="w-full" />
            </>
          )}

          <div className="flex flex-col gap-2">
            <label className="flex flex-col gap-2">
              {Boolean(currentFlowRateBn) ? "Change" : ""} Stream amount:
              {fundAmountInput}
            </label>
            {availableBalanceControls}
          </div>
          <div className="border rounded-md flex flex-col p-4 gap-4 bg-base-200">
            <div className="flex items-center gap-2 w-full justify-between">
              <label htmlFor="duration">Duration</label>
              <div className="flex items-center gap-2">
                <button
                  onClick={() =>
                    setStreamDuration((prev) =>
                      Math.max(+(prev || 0) - 1, 1).toString(),
                    )
                  }
                >
                  -
                </button>
                <input
                  className="input input-bordered dark:bg-primary-soft-dark input-info w-24"
                  id="duration"
                  placeholder="1"
                  min={1}
                  type="number"
                  value={streamDuration}
                  onChange={(e) => setStreamDuration(e.target.value)}
                />
                <span className="text-sm">
                  month{+streamDuration > 1 ? "s" : ""}
                </span>
                <button
                  onClick={() =>
                    setStreamDuration((prev) => (+(prev || 0) + 1).toString())
                  }
                >
                  +
                </button>
              </div>
            </div>
            <div className="w-full flex justify-between">
              <div>Monthly funding</div>
              <div>
                <div
                  className="tooltip tooltip-top-left"
                  data-tip={`${requestedStreamPerMonth} ${poolToken.symbol}/mo`}
                >
                  {roundToSignificant(requestedStreamPerMonth, 4)}
                </div>{" "}
                {poolToken.symbol}
              </div>
            </div>
          </div>
          <div className="w-full flex justify-end mt-4">
            {currentUserFlowRateBn == null ?
              <Button
                onClick={() => {
                  handleStreamFunds();
                }}
                color="primary"
                isLoading={isStreamFundsLoading}
                disabled={isStreamButtonDisabled}
                tooltip={streamTooltipMessage}
                tooltipClassName="flex justify-end"
                className="w-full"
              >
                Stream {roundToSignificant(amount, 4)} {poolToken.symbol}
              </Button>
            : <Button
                onClick={() => {
                  handleStreamEdit();
                }}
                color="primary"
                isLoading={isEditStreamLoading}
                disabled={isStreamButtonDisabled}
                tooltip={streamTooltipMessage ?? "Replace current stream"}
                forceShowTooltip={true}
                tooltipClassName="flex justify-end"
                className="w-full"
              >
                Replace stream with {roundToSignificant(amount, 4)}{" "}
                {poolToken.symbol}
              </Button>
            }
          </div>
          <Divider className="mt-0 mb-1" />
          {superfluidAppLink}
        </div>
      </Modal>
      <Modal
        title="1-time Transfer"
        isOpen={isTransferModalOpened}
        size="extra-small"
        onClose={() => setIsTransferModalOpened(false)}
      >
        <div className="flex flex-col gap-6">
          <div className="flex items-center justify-between gap-3 text-sm">
            <span>Wallet balance:</span>
            <button
              type="button"
              onClick={fillTransferAmountWithWalletBalance}
              className="text-primary-content hover:underline disabled:opacity-50"
              disabled={
                transferWalletBalanceBn == null || transferWalletBalanceBn <= 0n
              }
            >
              {roundToSignificant(transferWalletBalanceExact, 4, {
                truncate: true,
              })}{" "}
              {poolToken.symbol}
            </button>
          </div>
          <label className="flex flex-col gap-2">
            Amount to transfer:
            {fundAmountInput}
          </label>
          <div className="w-full flex justify-end mt-4">
            <Button
              onClick={async () => {
                await writeFundPoolAsync();
                setIsTransferModalOpened(false);
              }}
              color="primary"
              isLoading={isSendFundsLoading}
              disabled={isButtonDisabled}
              tooltip={tooltipMessage}
              forceShowTooltip={Boolean(tooltipMessage)}
              className="w-full"
            >
              Transfer {amount} {poolToken.symbol}
            </Button>
          </div>
        </div>
      </Modal>

      <div className="backdrop-blur-sm rounded-lg">
        <section className="section-layout gap-4 flex flex-col">
          <h4>Pool Funds</h4>
          <div className="flex flex-col gap-2">
            <div className="flex justify-between items-center gap-3">
              <p className="text-sm">Funds in pool:</p>
              <div className="flex items-center gap-1">
                <DisplayNumber
                  copiable={true}
                  number={[poolToken.balance, poolToken.decimals]}
                  tokenSymbol={poolToken.symbol}
                  compact={true}
                  valueClassName="text-2xl mr-1 font-bold"
                />
              </div>
            </div>
            {displayedIncomingFlowRateBn != null &&
              currentFlowPerMonth != null &&
              displayedIncomingFlowRateBn > 0n && (
                <div className="flex justify-between gap-3 items-center">
                  <p className="subtitle2">Incoming Stream:</p>
                  <div className="flex items-center gap-1">
                    <div className="flex items-center whitespace-nowrap tooltip">
                      <div
                        data-tip={`${currentFlowPerMonth} ${poolToken.symbol}/mo`}
                        className="tooltip"
                      >
                        {roundToSignificant(currentFlowPerMonth, 3)}
                      </div>{" "}
                      {poolToken.symbol}
                      /mo
                    </div>
                    <div
                      className="tooltip tooltip-top-left cursor-pointer w-8"
                      data-tip={`This pool is receiving ${roundToSignificant(currentFlowPerMonth, 4)} ${poolToken.symbol}/month through Superfluid streaming`}
                    >
                      <Image
                        src={SuperfluidStream}
                        alt="Incoming Stream"
                        width={32}
                        height={32}
                        className="mb-[1.6px]"
                      />
                    </div>
                  </div>
                </div>
              )}
            {accountAddress && (
              <div className="flex justify-between items-center">
                <p className="text-sm">Wallet:</p>
                <DisplayNumber
                  number={[
                    walletBalance?.value ?? BigInt(0),
                    poolToken.decimals,
                  ]}
                  tokenSymbol={poolToken.symbol}
                  compact={true}
                  valueClassName="text-lg"
                  symbolClassName="text-sm"
                />
              </div>
            )}
          </div>
          <div className="relative z-[9999] w-full" ref={addFundsDropdownRef}>
            <Button
              type="button"
              btnStyle="outline"
              color="primary"
              disabled={!canOpenAddFundsMenu}
              tooltip={
                missmatchUrl || !isConnected ? tooltipMessage : undefined
              }
              icon={<PlusIcon className="w-5 h-5" />}
              className="!w-full mt-1"
              onClick={() => {
                if (!isAddFundsMenuOpen) refreshFundingBalances();
                setIsAddFundsMenuOpen((isOpen) => !isOpen);
              }}
            >
              Add Funds
            </Button>
            {canOpenAddFundsMenu && isAddFundsMenuOpen && (
              <ul className="menu bg-primary rounded-box w-full p-2 shadow absolute z-[9999] left-0 bottom-full mb-2">
                <li>
                  <Button
                    type="button"
                    btnStyle="ghost"
                    color="primary"
                    icon={<BanknotesIcon className="w-5 h-5" />}
                    className="w-full mt-1 xl:!justify-start"
                    onClick={() => {
                      setIsAddFundsMenuOpen(false);
                      setIsTransferModalOpened(true);
                    }}
                  >
                    1-time Transfer
                  </Button>
                </li>
                <li>
                  <Button
                    type="button"
                    btnStyle="ghost"
                    color="secondary"
                    disabled={!superToken}
                    tooltip={
                      "Not enabled yet, the community's Council Safe can connect to enable streaming for this Pool"
                    }
                    icon={<ArrowPathRoundedSquareIcon className="w-5 h-5" />}
                    className="w-full mt-1 xl:!justify-start z-50"
                    onClick={() => {
                      setIsAddFundsMenuOpen(false);
                      setIsStreamModalOpened(true);
                    }}
                  >
                    Stream Funds
                  </Button>
                </li>
              </ul>
            )}
          </div>
        </section>
      </div>
    </>
  );
};
