import { Address, Hex, TransactionReceipt } from "viem";
import { useEffect, useRef, useState } from "react";
import { noop } from "lodash-es";
import { formatUnits } from "viem";
import { useContractRead, usePublicClient } from "@/hooks/wagmiV2Compatibility";
import { useContractWriteWithConfirmations } from "./useContractWriteWithConfirmations";
import { useResolvedChainId } from "./useResolvedChainId";
import { TransactionProps } from "@/components/TransactionModal";
import { erc20Abi } from "@/src/generated";
import {
  getAllowanceAction,
  getAllowanceShortfall,
  increaseAllowanceAbi,
  preflightIncreaseAllowance,
} from "@/utils/allowance";
import { CovenantSignature } from "@/utils/covenantSignatureStorage";
import { delayAsync } from "@/utils/delayAsync";
import { roundToSignificant } from "@/utils/numbers";
import { getTxMessage } from "@/utils/transactionMessages";
import { buildAllowanceBatchCalls } from "@/utils/atomicBatch";
import { useAtomicBatch } from "./useAtomicBatch";

export function useHandleAllowance(
  accountAddr: Address | undefined,
  token: { address: string; decimals: number; symbol: string } | undefined,
  spenderAddr: Address,
  amount: bigint,
  triggerNextTx: (covenantSignature: CovenantSignature | undefined) => void,
  options: {
    transactionLabel?: string;
    resetAllowanceIfNeeded?: boolean;
    batch?: {
      intent: string;
      transactionLabel?: string;
      action: (
        signature?: CovenantSignature,
      ) => { to: Address; data: Hex } | undefined;
      context?: () => Record<string, string>;
      onConfirmed: (
        receipt: TransactionReceipt,
        context?: Record<string, string>,
      ) => void;
    };
  } = {},
): {
  allowanceTxProps: TransactionProps;
  allowanceRequired: boolean | undefined;
  handleAllowance: (args?: {
    formAmount?: bigint;
    covenantSignature?: CovenantSignature;
  }) => Promise<void>;
  resetState: () => void;
  batchTxProps: TransactionProps | undefined;
  batchBlocked: boolean;
} {
  const chainId = useResolvedChainId();
  const publicClient = usePublicClient({ chainId });
  const activeAllowanceMethod = useRef<"approve" | "increaseAllowance">(
    "approve",
  );
  const [allowanceTxProps, setAllowanceTxProps] = useState<TransactionProps>({
    contractName:
      options.transactionLabel ?? `${token?.symbol} expenditure approval`,
    message: "",
    status: "idle",
  });
  const [onSuccess, setOnSuccess] = useState<() => void>(noop);
  const [allowanceRequired, setAllowanceRequired] = useState<
    boolean | undefined
  >(undefined);
  const batch = useAtomicBatch({
    chainId,
    intent: options.batch?.intent ?? "unused-allowance",
    transactionLabel: options.batch?.transactionLabel,
    onConfirmed: options.batch?.onConfirmed ?? noop,
  });

  const { refetch: refetchAllowance } = useContractRead({
    chainId,
    address: token?.address as Address,
    abi: erc20Abi,
    args: [accountAddr as Address, spenderAddr],
    functionName: "allowance",
    enabled: !!token?.address && !!accountAddr && !!spenderAddr,
  });

  const {
    writeAsync: writeAllowTokenAsync,
    transactionStatus: approveTransactionStatus,
    error: approveAllowanceError,
  } = useContractWriteWithConfirmations({
    address: token?.address as Address,
    abi: erc20Abi,
    // args: [spenderAddr, amount],
    functionName: "approve",
    contractName: "ERC20",
    showNotification: false,
  });

  const {
    writeAsync: writeIncreaseAllowanceAsync,
    transactionStatus: increaseTransactionStatus,
    error: increaseAllowanceError,
  } = useContractWriteWithConfirmations({
    address: token?.address as Address,
    abi: increaseAllowanceAbi,
    functionName: "increaseAllowance",
    contractName: "ERC20",
    showNotification: false,
  });

  const handleAllowance = async (args?: {
    formAmount?: bigint;
    covenantSignature?: CovenantSignature;
  }) => {
    if (batch.hasPending())
      throw new Error("A previous batch may still be pending.");
    const currentAllowance = await refetchAllowance();

    if (args?.formAmount != null) {
      amount = args.formAmount;
    }
    const currentAllowanceValue = currentAllowance?.data ?? 0n;
    const allowanceShortfall = getAllowanceShortfall(
      currentAllowanceValue,
      amount,
    );
    const increaseAllowanceSupported =
      (
        allowanceShortfall > 0n &&
        currentAllowanceValue > 0n &&
        accountAddr != null &&
        token?.address != null &&
        publicClient != null
      ) ?
        await preflightIncreaseAllowance(() =>
          (publicClient as any).simulateContract({
            account: accountAddr,
            address: token?.address as Address,
            abi: increaseAllowanceAbi,
            functionName: "increaseAllowance",
            args: [spenderAddr, allowanceShortfall],
          }),
        )
      : false;
    const allowanceAction = getAllowanceAction({
      currentAllowance: currentAllowanceValue,
      requiredAllowance: amount,
      increaseAllowanceSupported,
      resetAllowanceIfNeeded: options.resetAllowanceIfNeeded,
    });
    if (allowanceAction === "none") {
      setAllowanceRequired(false);
      await delayAsync(1000);
      setAllowanceTxProps((x) => ({
        ...x,
        message: getTxMessage("success"),
        status: "success",
      }));
      triggerNextTx(args?.covenantSignature);
    } else {
      setAllowanceRequired(true);
      const action = options.batch?.action(args?.covenantSignature);
      if (action && token?.address && chainId) {
        const calls = buildAllowanceBatchCalls(
          {
            token: token.address as Address,
            spender: spenderAddr,
            amount,
            shortfall: allowanceShortfall,
            action: allowanceAction,
          },
          action,
        );
        if (await batch.sendIfSupported(calls, options.batch?.context?.()))
          return;
      }
      if (allowanceAction === "increase") {
        activeAllowanceMethod.current = "increaseAllowance";
        setOnSuccess(() => () => triggerNextTx(args?.covenantSignature));
        setAllowanceTxProps({
          contractName: `${token?.symbol} allowance increase`,
          message: `Increasing allowance for ${token?.symbol} by ${token ? roundToSignificant(formatUnits(allowanceShortfall, token.decimals), 4) : ""}`,
          status: "waiting",
        });
        await writeIncreaseAllowanceAsync({
          args: [spenderAddr, allowanceShortfall],
        });
        return;
      }
      activeAllowanceMethod.current = "approve";
      if (allowanceAction === "reset-and-approve") {
        // Already found allowance but not enough, need to reset allowance
        setAllowanceTxProps({
          contractName: `${token?.symbol} allowance reset`,
          message: `Resetting allowance for ${token?.symbol} to 0`,
          status: "loading",
        });
        const reset = await writeAllowTokenAsync({ args: [spenderAddr, 0n] });
        if (!reset?.hash || !publicClient)
          throw new Error("Allowance reset was not submitted.");
        const resetReceipt = await publicClient.waitForTransactionReceipt({
          hash: reset.hash,
        });
        if (resetReceipt.status !== "success")
          throw new Error("Allowance reset failed.");
        setAllowanceTxProps({
          contractName:
            options.transactionLabel ?? `${token?.symbol} expenditure approval`,
          message: `Setting allowance for ${token?.symbol} of ${token ? roundToSignificant(formatUnits(amount, token.decimals), 4) : ""}`,
          status: "waiting",
        });
      }
      setOnSuccess(() => () => triggerNextTx(args?.covenantSignature));
      await writeAllowTokenAsync({ args: [spenderAddr, amount] });
    }
  };

  useEffect(() => {
    if (activeAllowanceMethod.current !== "approve") return;
    setAllowanceTxProps((x) => ({
      ...x,
      message: getTxMessage(approveTransactionStatus, approveAllowanceError),
      status: approveTransactionStatus ?? "idle",
    }));
    if (approveTransactionStatus === "success") {
      delayAsync(2000).then(() => onSuccess());
    }
  }, [approveTransactionStatus]);

  useEffect(() => {
    if (activeAllowanceMethod.current !== "increaseAllowance") return;
    setAllowanceTxProps((x) => ({
      ...x,
      message: getTxMessage(increaseTransactionStatus, increaseAllowanceError),
      status: increaseTransactionStatus ?? "idle",
    }));
    if (increaseTransactionStatus === "success") {
      delayAsync(2000).then(() => onSuccess());
    }
  }, [increaseTransactionStatus]);

  const resetState = () => {
    batch.resetUi();
    activeAllowanceMethod.current = "approve";
    setAllowanceRequired(undefined);
    setAllowanceTxProps((x) => ({
      ...x,
      message: getTxMessage("idle"),
      status: "idle",
    }));
  };

  return {
    allowanceTxProps,
    allowanceRequired,
    handleAllowance,
    resetState,
    batchTxProps:
      batch.state === "idle" ?
        undefined
      : {
          contractName: options.transactionLabel ?? "Atomic batch",
          message:
            batch.state === "unknown" ?
              "Batch outcome is unknown. Check your wallet before retrying."
            : getTxMessage(
                batch.state === "loading" ? "loading"
                : batch.state === "waiting" ? "waiting"
                : batch.state,
                batch.error,
              ),
          status: batch.state === "unknown" ? "waiting" : batch.state,
        },
    batchBlocked: batch.isBlocked,
  };
}
