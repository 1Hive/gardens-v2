"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "react-toastify";
import { isProd } from "@/configs/isProd";
import { useAccount } from "@/hooks/wagmiV2Compatibility";
import type {
  TribunalReminder,
  TribunalReminderSnapshot,
} from "@/services/tribunalReminders";

const REFRESH_MS = 60_000;
type ActiveDispute = TribunalReminder["dispute"];

const dismissalKey = (
  account: string,
  chainId: number,
  dispute: ActiveDispute,
) =>
  `gardens.tribunal-dispute-dismissed:${account.toLowerCase()}:${chainId}:${dispute.proposal.id.toLowerCase()}:${dispute.id.toLowerCase()}`;

function remainingTime(deadline: number, now: number) {
  const seconds = Math.max(0, deadline - now);
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  if (days > 0) return `${days}d ${hours}h left`;
  if (hours > 0) return `${hours}h ${minutes}m left`;
  return `${Math.max(1, Math.ceil(seconds / 60))}m left`;
}

function TribunalDisputeNotice({
  dispute,
  chainId,
  chainName,
  defaultRuling,
  timeoutSeconds,
  onDismiss,
  onSnooze,
  onExpire,
}: {
  dispute: ActiveDispute;
  chainId: number;
  chainName: string;
  defaultRuling: number;
  timeoutSeconds: number;
  onDismiss: () => void;
  onSnooze: () => void;
  onExpire: () => void;
}) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const interval = window.setInterval(
      () => setNow(Math.floor(Date.now() / 1000)),
      30_000,
    );
    return () => window.clearInterval(interval);
  }, []);

  // rule() accepts a timeout only after this timestamp, not at the exact second.
  const deadline = Number(dispute.createdAt) + timeoutSeconds + 1;
  useEffect(() => {
    let timer: number | undefined;
    const scheduleExpiry = () => {
      const remainingMs = deadline * 1000 - Date.now();
      if (remainingMs <= 0) {
        onExpire();
        return;
      }
      timer = window.setTimeout(
        scheduleExpiry,
        Math.min(remainingMs, 2_147_483_647),
      );
    };
    scheduleExpiry();
    return () => {
      if (timer != null) window.clearTimeout(timer);
    };
  }, [deadline, onExpire]);
  const outcome =
    defaultRuling === 1 ? "Approve"
    : defaultRuling === 2 ? "Reject"
    : "None";
  const outcomeColor =
    defaultRuling === 1 ? "text-green-700 dark:text-emerald-300"
    : defaultRuling === 2 ? "text-red-700 dark:text-red-300"
    : "text-neutral-content";
  const proposal = dispute.proposal;
  const href = `/gardens/${chainId}/${proposal.strategy.registryCommunity.id}/${proposal.strategy.id}/proposal-${proposal.proposalNumber}`;

  if (now >= deadline) return null;

  return (
    <div className="flex min-w-0 flex-col gap-2 text-sm">
      <strong className="text-xs font-semibold text-neutral-soft-content">
        Ruling needed · {chainName}
      </strong>
      <a
        className="line-clamp-2 break-words font-medium leading-snug text-neutral-content underline decoration-neutral-soft-content/50 underline-offset-2 hover:decoration-current focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-content"
        href={href}
        title={
          proposal.metadata?.title ?? `Proposal #${proposal.proposalNumber}`
        }
      >
        {proposal.metadata?.title ?? `Proposal #${proposal.proposalNumber}`}
      </a>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <span className="font-semibold tabular-nums text-neutral-content">
          {remainingTime(deadline, now)}
        </span>
        <span className="text-neutral-soft-content">
          Default: <strong className={outcomeColor}>{outcome}</strong>
        </span>
      </div>
      <div className="flex justify-end gap-2 border-t border-neutral-soft-content/20 pt-2 text-xs">
        <button
          type="button"
          className="rounded px-2 py-1 text-neutral-soft-content hover:text-neutral-content focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-content"
          onClick={onSnooze}
          title="Show again after the next page refresh"
        >
          Snooze
        </button>
        <button
          type="button"
          className="rounded px-2 py-1 font-semibold text-neutral-content hover:bg-neutral-soft-content/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-content"
          onClick={onDismiss}
          title="Do not show this reminder again in this browser"
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}

export function TribunalDisputeToasts() {
  const { address, isConnected } = useAccount();
  const shown = useRef(new Map<string, number>());
  const dismissedThisSession = useRef(new Set<string>());
  const snoozedUntilRefresh = useRef(new Set<string>());

  useEffect(() => {
    const shownToasts = shown.current;
    for (const toastId of shownToasts.keys()) toast.dismiss(toastId);
    shownToasts.clear();
    if (!isConnected || address == null) return;

    let cancelled = false;
    let refreshing = false;
    let lastRefreshAt = 0;
    const abort = new AbortController();
    const account = address;
    const accountKey = address.toLowerCase();

    const refresh = async () => {
      if (
        refreshing ||
        cancelled ||
        document.visibilityState !== "visible" ||
        Date.now() - lastRefreshAt < REFRESH_MS
      )
        return;
      refreshing = true;
      lastRefreshAt = Date.now();
      try {
        const response = await fetch(
          isProd ?
            "/api/tribunal-reminders"
          : "/api/tribunal-reminders?testnet=1",
          { signal: abort.signal },
        );
        if (!response.ok) return;
        const snapshot = (await response.json()) as TribunalReminderSnapshot;
        if (cancelled || document.visibilityState !== "visible") return;

        const activeIds = new Set<string>();
        for (const {
          dispute,
          chainId,
          chainName,
          tribunal,
          owners,
          defaultRuling,
          timeoutSeconds,
        } of snapshot.reminders) {
          if (
            tribunal !== accountKey &&
            !owners.some((owner) => owner.toLowerCase() === accountKey)
          )
            continue;
          const key = dismissalKey(account, chainId, dispute);
          if (
            dismissedThisSession.current.has(key) ||
            snoozedUntilRefresh.current.has(key)
          )
            continue;
          try {
            if (window.localStorage.getItem(key) === "true") continue;
          } catch {
            // The notice still works if browser storage is unavailable.
          }

          const toastId = `tribunal-dispute:${key}`;
          activeIds.add(toastId);
          if (cancelled) continue;
          shownToasts.set(toastId, chainId);
          if (toast.isActive(toastId)) continue;
          toast(
            <TribunalDisputeNotice
              dispute={dispute}
              chainId={chainId}
              chainName={chainName}
              defaultRuling={defaultRuling}
              timeoutSeconds={timeoutSeconds}
              onDismiss={() => {
                dismissedThisSession.current.add(key);
                try {
                  window.localStorage.setItem(key, "true");
                } catch {
                  // Session dismissal still applies when storage is blocked.
                }
                shownToasts.delete(toastId);
                toast.dismiss(toastId);
              }}
              onSnooze={() => {
                snoozedUntilRefresh.current.add(key);
                shownToasts.delete(toastId);
                toast.dismiss(toastId);
              }}
              onExpire={() => {
                shownToasts.delete(toastId);
                toast.dismiss(toastId);
              }}
            />,
            {
              toastId,
              autoClose: false,
              closeButton: false,
              closeOnClick: false,
              draggable: false,
              icon: false,
              className:
                "!rounded-xl !border !border-warning-content !bg-neutral !text-neutral-content",
            },
          );
        }

        for (const [toastId, shownChainId] of shownToasts) {
          if (
            snapshot.availableChains.includes(shownChainId) &&
            !activeIds.has(toastId)
          ) {
            toast.dismiss(toastId);
            shownToasts.delete(toastId);
          }
        }
      } catch (error) {
        if (!cancelled)
          console.warn("Could not refresh tribunal dispute reminders", error);
      } finally {
        refreshing = false;
      }
    };

    void refresh();
    const interval = window.setInterval(() => void refresh(), REFRESH_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key == null || event.newValue !== "true") return;
      const toastId = `tribunal-dispute:${event.key}`;
      if (shownToasts.has(toastId)) {
        dismissedThisSession.current.add(event.key);
        toast.dismiss(toastId);
        shownToasts.delete(toastId);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("storage", onStorage);
    return () => {
      cancelled = true;
      abort.abort();
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("storage", onStorage);
      for (const toastId of shownToasts.keys()) toast.dismiss(toastId);
      shownToasts.clear();
    };
  }, [address, isConnected]);

  return null;
}
