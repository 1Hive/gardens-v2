import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { submitReferral } from "@divvi/referral-sdk";
import { toast } from "react-toastify";
import {
  Abi,
  Address,
  Hex,
  TransactionReceipt,
  isAddress,
  publicActions,
} from "viem";
import {
  useAccount,
  useChainId,
  usePublicClient,
  useWaitForTransactionReceipt,
  useWalletClient,
  useWriteContract,
} from "wagmi";
import { useChainIdFromPath } from "./useChainIdFromPath";
import { useTransactionNotification } from "./useTransactionNotification";
import { useTransactionNotificationManager } from "@/providers/TransactionNotificationProvider";
import { chainConfigMap } from "@/configs/chains";
import { divviDataSuffix, shouldTrackDivvi } from "@/utils/divvi";
import { useCollectQueryParams } from "@/contexts/collectQueryParams.context";
import { useFlag } from "@/hooks/useFlag";
import { abiWithErrors } from "@/utils/abi";
import { reportClientError } from "@/utils/clientErrorReporter";
import {
  getUnknownErrorSelector,
  lookupErrorSignature,
} from "@/utils/errorSignatures";
import { isUserRejectedRequestError } from "@/utils/isUserRejectedRequestError";
import { stringifyJson } from "@/utils/json";
import { shouldRetryWithWalletClient } from "@/utils/shouldRetryWithWalletClient";
import {
  getWalletConnectDeepLinkChoice,
  isMobileBrowser,
  WALLETCONNECT_CONNECTOR_IDS,
  WalletConnectDeepLinkChoice,
} from "@/utils/walletConnectMobile";

export type ComputedStatus =
  | "loading"
  | "success"
  | "error"
  | "waiting"
  | undefined;

type WriteContractResult = { hash: Hex };
type WriteOverrides = {
  address?: Address;
  abi?: Abi | readonly unknown[];
  functionName?: string;
  args?: readonly unknown[];
  account?: Address;
  value?: bigint;
  gas?: bigint;
  dataSuffix?: Hex;
};
type WriteProps = WriteOverrides & {
  chainId?: number;
  contractName: string;
  requireSimulation?: boolean;
  onConfirmations?: (receipt: TransactionReceipt) => void;
  confirmations?: number;
  showNotification?: boolean;
  showSuccessNotification?: boolean;
  fallbackErrorMessage?: string;
  onSuccess?: (
    data: WriteContractResult,
    variables?: WriteOverrides,
    context?: unknown,
  ) => void;
  onError?: (
    error: Error,
    variables?: WriteOverrides,
    context?: unknown,
  ) => void;
  onSettled?: (
    data?: WriteContractResult,
    error?: Error | null,
    variables?: WriteOverrides,
    context?: unknown,
  ) => void;
};

const isRpcTransactionHash = (hash?: string): hash is `0x${string}` =>
  /^0x[a-fA-F0-9]{64}$/.test(hash ?? "");

const DIRECT_WALLET_FALLBACK_GAS_LIMIT = 1_500_000n;

const getWalletConnectApprovalLink = (
  connectorId?: string,
): WalletConnectDeepLinkChoice | undefined => {
  if (
    !connectorId ||
    !WALLETCONNECT_CONNECTOR_IDS.has(connectorId) ||
    !isMobileBrowser()
  ) {
    return undefined;
  }

  return getWalletConnectDeepLinkChoice();
};

/**
 * this hook is used to write to a contract and wait for confirmations.
 * @param props
 * - onConfirmations: callback function to run after waited blocks
 * - confirmations: amount of block confirmations to wait for
 * - contractName: name of the contract to show in notification
 * - showNotification: to show status update with toast
 * @returns
 */
export function useContractWriteWithConfirmations(props: WriteProps) {
  const toastId = props.contractName + "_" + props.functionName;
  const chainIdFromWallet = useChainId();
  const chainIdFromPath = useChainIdFromPath();
  const { connector, address: connectedAddress } = useAccount();
  const reportedTransactionErrorRef = useRef<string | null>(null);
  const reportedResolvedTransactionErrorRef = useRef<string | null>(null);
  const notifiedConfirmedHashRef = useRef<Hex | null>(null);
  const { notify } = useTransactionNotificationManager();
  const queryParams = useCollectQueryParams();
  const resolvedChaindId = +(
    props.chainId ??
    chainIdFromPath ??
    chainIdFromWallet
  );
  const publicClient = usePublicClient({ chainId: resolvedChaindId });
  const { data: walletClient } = useWalletClient({ chainId: resolvedChaindId });
  const forceSimulate = useFlag("showAsCouncilSafe");
  const [directWriteResult, setDirectWriteResult] = useState<{
    data?: WriteContractResult;
    error?: Error | null;
    status: "idle" | "loading" | "success" | "error";
  }>({ status: "idle" });
  const [walletReceiptResult, setWalletReceiptResult] = useState<{
    hash: Hex;
    receipt?: TransactionReceipt;
    error?: Error;
  } | null>(null);

  const councilSafeFromFlag = useMemo(() => {
    const queryVal = queryParams?.flag_showAsCouncilSafe;
    if (queryVal && isAddress(queryVal)) return queryVal as Address;
    const envVal = process.env.NEXT_PUBLIC_FLAG_SHOWASCOUNCILSAFE;
    if (envVal && isAddress(envVal)) return envVal as Address;
    if (typeof window !== "undefined") {
      const stored = window.localStorage?.getItem("flag_showAsCouncilSafe");
      if (stored && isAddress(stored)) return stored as Address;
    }
    return undefined;
  }, [queryParams]);

  const shouldDivviTrack = useMemo(() => {
    return shouldTrackDivvi(resolvedChaindId);
  }, [resolvedChaindId]);

  const abiWithCustomErrors = useMemo(() => {
    if (!props.abi) return undefined;
    return abiWithErrors(props.abi as Abi);
  }, [props.abi]);

  const dataSuffix = useMemo(() => {
    return divviDataSuffix(resolvedChaindId);
  }, [resolvedChaindId]);

  const propsWithChainId = {
    ...props,
    abi: abiWithCustomErrors ?? props.abi,
    chainId: resolvedChaindId,
    dataSuffix,
    confirmations:
      props.confirmations ??
      chainConfigMap[+resolvedChaindId]?.confirmations ??
      1,
    onConfirmations: props.onConfirmations,
  };

  function logError(error: any, variables: any, context: string) {
    console.error(
      `Error with transaction [${props.contractName} -> ${props.functionName}]`,
      {
        error,
        variables,
        context,
        cause: error?.cause?.message || error?.message,
      },
    );
  }

  const txResult = useWriteContract();

  const simulationToastId = `${toastId}_sim`;

  const writeWithWagmiAsync = useCallback(
    async (overrides?: WriteOverrides) => {
      const request = {
        address: overrides?.address ?? props.address,
        abi: overrides?.abi ?? abiWithCustomErrors ?? props.abi,
        functionName: overrides?.functionName ?? props.functionName,
        args: overrides?.args ?? props.args,
        account: overrides?.account ?? props.account,
        value: overrides?.value ?? props.value,
        gas: overrides?.gas ?? props.gas,
        dataSuffix: overrides?.dataSuffix ?? dataSuffix,
        chainId: resolvedChaindId,
      };
      try {
        const hash = await txResult.writeContractAsync(request as any);
        const data = { hash };
        props.onSuccess?.(data, overrides);
        props.onSettled?.(data, null, overrides);
        return data;
      } catch (error) {
        const normalized =
          error instanceof Error ? error : new Error(String(error));
        props.onError?.(normalized, overrides);
        props.onSettled?.(undefined, normalized, overrides);
        throw normalized;
      }
    },
    [
      txResult.writeContractAsync,
      props,
      abiWithCustomErrors,
      dataSuffix,
      resolvedChaindId,
    ],
  );

  const writeWithWalletClientAsync = useCallback(
    async (overrides?: WriteOverrides) => {
      if (!walletClient) {
        throw new Error("Wallet client is not available");
      }

      const overrideConfig = (overrides ?? {}) as Record<string, unknown>;
      const variableConfig = (txResult.variables ?? {}) as Record<
        string,
        unknown
      >;
      const propConfig = propsWithChainId as Record<string, unknown>;
      const getWriteValue = (key: string) =>
        overrideConfig[key] ?? variableConfig[key] ?? propConfig[key];
      const accountForWrite =
        getWriteValue("account") ??
        (walletClient as any).account ??
        connectedAddress;
      const request = {
        abi: getWriteValue("abi"),
        address: getWriteValue("address"),
        functionName: getWriteValue("functionName"),
        args: getWriteValue("args"),
        account: accountForWrite,
        accessList: getWriteValue("accessList"),
        dataSuffix: getWriteValue("dataSuffix"),
        gas: getWriteValue("gas"),
        gasPrice: getWriteValue("gasPrice"),
        maxFeePerGas: getWriteValue("maxFeePerGas"),
        maxPriorityFeePerGas: getWriteValue("maxPriorityFeePerGas"),
        nonce: getWriteValue("nonce"),
        value: getWriteValue("value"),
        chain: resolvedChaindId ? { id: resolvedChaindId } : null,
      };

      setDirectWriteResult({ status: "loading" });

      try {
        if (request.gas == null) {
          try {
            request.gas = await (walletClient as any).estimateContractGas(
              request,
            );
          } catch (error) {
            console.warn(
              `Using fallback gas limit for transaction [${props.contractName} -> ${props.functionName}] after wallet gas estimation failed`,
              error,
            );
            request.gas = DIRECT_WALLET_FALLBACK_GAS_LIMIT;
          }
        }

        const hash = await (walletClient as any).writeContract(request);
        const data = { hash } as WriteContractResult;
        setDirectWriteResult({ data, status: "success" });
        props.onSuccess?.(data, overrides as any, undefined as any);
        props.onSettled?.(data, null, overrides as any, undefined as any);
        return data;
      } catch (error) {
        const normalizedError =
          error instanceof Error ? error : new Error(String(error));
        setDirectWriteResult({
          error: normalizedError,
          status: "error",
        });
        props.onError?.(normalizedError, overrides as any, undefined as any);
        props.onSettled?.(
          undefined,
          normalizedError,
          overrides as any,
          undefined as any,
        );
        throw normalizedError;
      }
    },
    [
      props,
      propsWithChainId,
      resolvedChaindId,
      txResult.variables,
      walletClient,
      connectedAddress,
    ],
  );

  const simulateAndWriteAsync = useCallback(
    async (overrides?: WriteOverrides) => {
      const isMockConnector = connector?.id === "mock";
      if (!props.requireSimulation && !isMockConnector && !forceSimulate) {
        setDirectWriteResult({ status: "idle" });

        try {
          return await writeWithWagmiAsync(overrides);
        } catch (error) {
          if (shouldRetryWithWalletClient(error)) {
            console.warn(
              `Retrying transaction [${props.contractName} -> ${props.functionName}] with wallet client after public RPC preflight failed`,
              error,
            );
            return writeWithWalletClientAsync(overrides);
          }
          throw error;
        }
      }
      // If we can't simulate, fall back to normal write
      if (
        publicClient == null ||
        !props.address ||
        !props.abi ||
        !props.functionName
      ) {
        if (props.requireSimulation) {
          throw new Error("Cannot check whether this transaction would succeed");
        }
        return writeWithWagmiAsync(overrides);
      }

      const accountForSimulation =
        (overrides as any)?.account ??
        (props as any)?.account ??
        (txResult.variables as any)?.account ??
        (forceSimulate ? councilSafeFromFlag : undefined) ??
        connectedAddress;

      try {
        await (publicClient as any).simulateContract({
          address: props.address as Address,
          abi: props.abi as Abi,
          functionName: props.functionName as any,
          args:
            (overrides as any)?.args ??
            (props as any)?.args ??
            (txResult.variables as any)?.args,
          value:
            (overrides as any)?.value ??
            (props as any)?.value ??
            (txResult.variables as any)?.value,
          account: accountForSimulation as Address | undefined,
        });
        if (isMockConnector || forceSimulate) {
          toast.success("Simulation successful", { toastId: simulationToastId });
        }
      } catch (error) {
        console.error("[Simulation failed]", {
          error,
          from: accountForSimulation,
        });
        if (isMockConnector || forceSimulate) {
          toast.error("Simulation failed. See console for details.", {
            toastId: simulationToastId,
          });
        }
        throw error;
      }

      return writeWithWagmiAsync(overrides);
    },
    [
      connectedAddress,
      connector?.id,
      forceSimulate,
      councilSafeFromFlag,
      publicClient,
      props.requireSimulation,
      props.address,
      props.abi,
      props.functionName,
      props.args,
      props.value,
      (props as any)?.account,
      resolvedChaindId,
      writeWithWagmiAsync,
      txResult.variables,
      simulationToastId,
      writeWithWalletClientAsync,
    ],
  );

  const simulateAndWrite = useCallback(
    (overrides?: WriteOverrides) => {
      simulateAndWriteAsync(overrides as any).catch(() => {
        /* error already surfaced via toast/console */
      });
    },
    [simulateAndWriteAsync],
  );

  propsWithChainId.onError = (
    ...params: Parameters<NonNullable<typeof props.onError>>
  ) => {
    props.onError?.(...params);
  };

  const rawTransactionHash = directWriteResult.data?.hash ?? txResult.data;
  const transactionHash =
    isRpcTransactionHash(rawTransactionHash) ? rawTransactionHash : undefined;
  const safeTransactionHash =
    rawTransactionHash != null && transactionHash == null ?
      rawTransactionHash
    : undefined;

  // Hook does not run unless hash is defined.
  const txWaitResult = useWaitForTransactionReceipt({
    hash: transactionHash,
    chainId: +resolvedChaindId,
    confirmations: propsWithChainId.confirmations,
    query: { enabled: transactionHash != null },
  });
  useEffect(() => {
    if (!transactionHash || !walletClient || txWaitResult.isSuccess) return;

    let active = true;
    walletClient
      .extend(publicActions)
      .waitForTransactionReceipt({
        hash: transactionHash,
        confirmations: propsWithChainId.confirmations,
        timeout: 120_000,
      })
      .then((receipt) => {
        if (active) setWalletReceiptResult({ hash: transactionHash, receipt });
      })
      .catch((error: unknown) => {
        if (active) {
          setWalletReceiptResult({
            hash: transactionHash,
            error: error instanceof Error ? error : new Error(String(error)),
          });
        }
      });

    return () => {
      active = false;
    };
  }, [
    transactionHash,
    walletClient,
    txWaitResult.isSuccess,
    propsWithChainId.confirmations,
  ]);
  const confirmedReceipt =
    txWaitResult.data ??
    (walletReceiptResult?.hash === transactionHash ?
      walletReceiptResult?.receipt
    : undefined);
  const walletReceiptFailed =
    walletReceiptResult?.hash === transactionHash &&
    walletReceiptResult?.error != null;
  const transactionError =
    directWriteResult.error ??
    txResult.error ??
    (confirmedReceipt ? null : txWaitResult.error);

  const computedStatus = useMemo(() => {
    if (directWriteResult.status === "loading") {
      return "waiting";
    }

    if (directWriteResult.status === "error") {
      return "error";
    }

    if (txResult.status === "idle" && directWriteResult.status === "idle") {
      return undefined;
    }

    if (txResult.status === "error") {
      if (directWriteResult.data == null && txResult.error) {
        if (!isUserRejectedRequestError(txResult.error)) {
          logError(txResult.error, txResult.variables, "write tx");
        }
        return "error";
      }
    }

    if (transactionHash == null) {
      return "waiting";
    }

    if (confirmedReceipt) {
      return "success";
    }

    if (txWaitResult.status === "pending") {
      return "loading";
    }

    if (txWaitResult.status === "error") {
      return walletClient && !walletReceiptFailed ? "loading" : "error";
    }

    return "waiting";
  }, [
    directWriteResult.data,
    directWriteResult.status,
    transactionHash,
    txResult.error,
    txResult.status,
    txResult.variables,
    txWaitResult.status,
    confirmedReceipt,
    walletClient,
    walletReceiptFailed,
  ]);
  const walletApprovalLink = useMemo(
    () =>
      computedStatus === "waiting" ?
        getWalletConnectApprovalLink(connector?.id)
      : undefined,
    [computedStatus, connector?.id],
  );

  useTransactionNotification({
    toastId,
    transactionData:
      directWriteResult.data ??
      (txResult.data ? { hash: txResult.data } : undefined),
    transactionHash,
    safeTransactionHash,
    safeAddress: connectedAddress,
    targetAddress: props.address,
    transactionStatus: computedStatus,
    transactionError,
    walletApprovalLink,
    enabled:
      (props.showNotification ?? true) ||
      (props.showSuccessNotification === true && computedStatus === "success"),
    fallbackErrorMessage: props.fallbackErrorMessage,
    contractName: props.contractName,
    chainId: resolvedChaindId,
    confirmations: propsWithChainId.confirmations,
    watchTransaction: true,
  });

  useEffect(() => {
    if (computedStatus !== "error" || !transactionError) return;
    if (isUserRejectedRequestError(transactionError)) return;

    const errorKey = stringifyJson({
      chainId: resolvedChaindId,
      contractName: props.contractName,
      functionName: props.functionName,
      address: props.address,
      message: transactionError.message,
      transactionHash,
      safeTransactionHash,
    });

    if (reportedTransactionErrorRef.current === errorKey) return;
    reportedTransactionErrorRef.current = errorKey;

    const errorContext = {
      type: "transaction-error",
      contractName: props.contractName,
      functionName: props.functionName,
      address: props.address,
      args: props.args,
      chainId: resolvedChaindId,
      connectedAddress,
      transactionHash,
      safeTransactionHash,
      fallbackErrorMessage: props.fallbackErrorMessage,
      status: {
        directWrite: directWriteResult.status,
        write: txResult.status,
        confirmations: txWaitResult.status,
      },
      tags: {
        error_type: "transaction-error",
        chain_id: resolvedChaindId,
        contract_name: props.contractName,
        function_name: props.functionName,
      },
    };

    reportClientError(transactionError, errorContext);

    const unknownSelector = getUnknownErrorSelector(transactionError);
    if (!unknownSelector) return;

    const resolvedErrorKey = `${errorKey}:${unknownSelector}`;
    if (reportedResolvedTransactionErrorRef.current === resolvedErrorKey) {
      return;
    }
    reportedResolvedTransactionErrorRef.current = resolvedErrorKey;

    void lookupErrorSignature(unknownSelector)
      .then((signatureLookup) => {
        reportClientError(transactionError, {
          ...errorContext,
          type: "transaction-error-signature-resolved",
          unknownErrorSelector: unknownSelector,
          signatureLookup,
          tags: {
            ...errorContext.tags,
            error_type: "transaction-error-signature-resolved",
            error_signature: unknownSelector,
            resolved_error_signature:
              signatureLookup.candidates[0]?.name ?? "not-found",
          },
        });
      })
      .catch((lookupError) => {
        console.warn(
          `[transaction-error] failed to resolve unknown error signature ${unknownSelector}`,
          lookupError,
        );
      });
  }, [
    computedStatus,
    transactionError,
    resolvedChaindId,
    props.contractName,
    props.functionName,
    props.address,
    props.args,
    props.fallbackErrorMessage,
    connectedAddress,
    transactionHash,
    safeTransactionHash,
    directWriteResult.status,
    txResult.status,
    txWaitResult.status,
  ]);

  useEffect(() => {
    if (confirmedReceipt) {
      const hash = transactionHash;
      if (hash && notifiedConfirmedHashRef.current === hash) return;
      if (hash) notifiedConfirmedHashRef.current = hash;
      if ((props.showNotification ?? true) || props.showSuccessNotification) {
        notify({
          toastId,
          status: "success",
          contractName: props.contractName,
          transactionHash: hash,
          chainId: resolvedChaindId,
          confirmations: propsWithChainId.confirmations,
          watchTransaction: false,
        });
      }
      // Referral tracking only for Celo
      if (hash && shouldDivviTrack) {
        try {
          submitReferral({
            txHash: hash,
            chainId: resolvedChaindId,
          }).then(() => {
            console.info("Successfully tracked referral with Divvi:", hash);
          });
        } catch (error) {
          logError(error, { hash }, "track divvi referral");
        }
      }
      propsWithChainId.onConfirmations?.(confirmedReceipt);
    }
  }, [transactionHash, txResult.isSuccess, confirmedReceipt]);

  return {
    ...txResult,
    ...txWaitResult,
    data:
      directWriteResult.data ??
      (txResult.data ? { hash: txResult.data } : undefined),
    error: directWriteResult.error ?? txResult.error,
    write: simulateAndWrite,
    writeAsync: simulateAndWriteAsync,
    isLoading:
      directWriteResult.status === "loading" ||
      txResult.isPending ||
      (transactionHash != null && txWaitResult.isPending),
    transactionStatus: computedStatus as ComputedStatus | undefined,
    transactionData:
      directWriteResult.data ??
      (txResult.data ? { hash: txResult.data } : undefined),
    confirmationsStatus: confirmedReceipt ? "success" : txWaitResult.status,
    confirmed: !!confirmedReceipt,
  };
}
