"use client";

import { submitReferral } from "@divvi/referral-sdk";
import { getCallsStatus, getCapabilities } from "@wagmi/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { Address, Hex, TransactionReceipt } from "viem";
import { useAccount, useConfig, usePublicClient, useSendCalls } from "wagmi";
import { chainConfigMap } from "@/configs/chains";
import { useTransactionNotificationManager } from "@/providers/TransactionNotificationProvider";
import { divviDataSuffix, shouldTrackDivvi } from "@/utils/divvi";
import {
  AtomicCall,
  PendingAtomicBatch,
  atomicBatchKey,
  classifyCallsStatus,
  isExplicitUserRejection,
  readPendingBatch,
  supportsAtomicCalls,
} from "@/utils/atomicBatch";

type BatchState =
  | "idle"
  | "waiting"
  | "loading"
  | "success"
  | "error"
  | "unknown";

function readPending(key: string | undefined): PendingAtomicBatch | undefined {
  if (!key || typeof window === "undefined") return undefined;
  return readPendingBatch(window.localStorage, key);
}

function writePending(key: string, value: PendingAtomicBatch | undefined) {
  if (value) window.localStorage.setItem(key, JSON.stringify(value));
  else window.localStorage.removeItem(key);
}

/** Returns false only when the wallet has no atomic capability, so callers can use the confirmed sequence. */
export function useAtomicBatch({
  chainId,
  intent,
  transactionLabel,
  onConfirmed,
}: {
  chainId: number | undefined;
  intent: string;
  transactionLabel?: string;
  onConfirmed: (
    receipt: TransactionReceipt,
    context?: Record<string, string>,
  ) => void;
}) {
  const { address } = useAccount();
  const config = useConfig();
  const publicClient = usePublicClient({ chainId });
  const { sendCallsAsync } = useSendCalls();
  const { notify } = useTransactionNotificationManager();
  const key =
    address && chainId ? atomicBatchKey(chainId, address, intent) : undefined;
  const [pending, setPending] = useState<PendingAtomicBatch | undefined>();
  const [state, setState] = useState<BatchState>("idle");
  const [txHash, setTxHash] = useState<Hex | undefined>();
  const [error, setError] = useState<Error | undefined>();
  const onConfirmedRef = useRef(onConfirmed);
  onConfirmedRef.current = onConfirmed;
  const completing = useRef(false);

  useEffect(() => {
    const saved = readPending(key);
    setPending(saved);
    setState(
      saved ?
        saved.id ?
          "loading"
        : "unknown"
      : "idle",
    );
  }, [key]);

  const save = useCallback(
    (value: PendingAtomicBatch | undefined) => {
      if (!key) return;
      writePending(key, value);
      setPending(value);
    },
    [key],
  );

  useEffect(() => {
    if (!pending?.id || !key || !publicClient) return;
    let cancelled = false;
    const check = async () => {
      if (completing.current) return;
      completing.current = true;
      try {
        const result = await getCallsStatus(config, { id: pending.id! });
        const status = classifyCallsStatus(result);
        if (cancelled || status === "pending") return;
        if (status === "failure") {
          save(undefined);
          setState("error");
          setError(new Error("The atomic batch failed."));
          return;
        }
        const receipts = result.receipts!;
        const lastHash = receipts[receipts.length - 1].transactionHash;
        if (!lastHash)
          throw new Error("The batch receipt has no transaction hash.");
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: lastHash,
          confirmations: chainConfigMap[chainId!]?.confirmations ?? 1,
        });
        if (cancelled) return;
        if (receipt.status !== "success")
          throw new Error("The final batch call reverted.");
        setTxHash(lastHash);
        notify({
          toastId: `atomic-batch:${pending.id}`,
          status: "success",
          contractName: transactionLabel ?? "Atomic batch",
          transactionHash: lastHash,
          chainId: chainId!,
          watchTransaction: false,
        });
        try {
          onConfirmedRef.current(receipt, pending.context);
        } catch (callbackError) {
          console.error("The confirmed batch callback failed", callbackError);
        }
        save(undefined);
        setState("success");
        if (shouldTrackDivvi(chainId)) {
          void submitReferral({ txHash: lastHash, chainId: chainId! }).catch(
            console.error,
          );
        }
      } catch (caught) {
        if (!cancelled) {
          setError(
            caught instanceof Error ? caught : new Error(String(caught)),
          );
          // RPC and callback failures are uncertain; retain the ID for recovery.
          setState("unknown");
        }
      } finally {
        completing.current = false;
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), 4_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    pending?.id,
    key,
    publicClient,
    config,
    chainId,
    notify,
    save,
    transactionLabel,
  ]);

  const sendIfSupported = useCallback(
    async (
      calls: AtomicCall[],
      context?: Record<string, string>,
    ): Promise<boolean> => {
      if (!key || !address || !chainId || calls.length < 2) return false;
      if (readPending(key))
        throw new Error(
          "This batch may still be pending. Check your wallet before submitting again.",
        );
      let capabilities;
      try {
        capabilities = await getCapabilities(config, {
          account: address,
          chainId,
        });
      } catch {
        return false;
      }
      if (!supportsAtomicCalls(capabilities)) return false;
      if (readPending(key))
        throw new Error(
          "This batch may still be pending. Check your wallet before submitting again.",
        );
      const suffix = divviDataSuffix(chainId);
      const batchedCalls =
        suffix ?
          calls.map((call, index) =>
            index === calls.length - 1 ?
              { ...call, data: `${call.data}${suffix.slice(2)}` as Hex }
            : call,
          )
        : calls;
      const intentRecord: PendingAtomicBatch = {
        account: address,
        chainId,
        context,
        phase: "submitting",
        submittedAt: Date.now(),
      };
      save(intentRecord);
      setError(undefined);
      setState("waiting");
      try {
        const { id } = await sendCallsAsync({
          account: address,
          chainId,
          calls: batchedCalls,
          forceAtomic: true,
        });
        save({ ...intentRecord, id, phase: "pending" });
        setState("loading");
      } catch (caught) {
        // A rejected request is known not to have been sent. Other errors can occur after submission.
        const rejection = isExplicitUserRejection(caught);
        if (rejection) save(undefined);
        else save({ ...intentRecord, phase: "unknown" });
        setState(rejection ? "error" : "unknown");
        setError(caught instanceof Error ? caught : new Error(String(caught)));
        throw caught;
      }
      return true;
    },
    [address, chainId, config, key, save, sendCallsAsync],
  );

  const resetUi = useCallback(() => {
    if (!readPending(key)) {
      setState("idle");
      setError(undefined);
      setTxHash(undefined);
    }
  }, [key]);
  const hasPending = useCallback(() => !!readPending(key), [key]);

  return {
    sendIfSupported,
    state,
    txHash,
    error,
    isBlocked: !!pending,
    hasPending,
    resetUi,
  };
}
