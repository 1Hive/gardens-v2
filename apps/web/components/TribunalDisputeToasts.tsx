"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "react-toastify";
import { Address, isAddress } from "viem";
import { gnosis } from "viem/chains";
import { chainConfigMap } from "@/configs/chains";
import { isProd } from "@/configs/isProd";
import { useAccount } from "@/hooks/wagmiV2Compatibility";
import { readTribunalOwnership } from "@/services/tribunalOwnership";
import { safeABI } from "@/src/customAbis";
import { cvStrategyAbi } from "@/src/generated";
import { getEnvPublicClient } from "@/utils/publicClient";

const REFRESH_MS = 60_000;
const NON_OWNER_CACHE_MS = 5 * REFRESH_MS;
const LEGACY_GNOSIS_TRIBUNAL = "0xD8a63B2F234b487cEAddc422C8246adD2C814203";

const activeDisputesQuery = (indexedConfig: boolean) => `
  query TribunalActiveDisputes {
    proposalDisputes(first: 1000, where: { status: 0 }) {
      id
      disputeId
      createdAt
      proposal {
        id
        proposalNumber
        metadata {
          title
        }
        ${indexedConfig ? "arbitrableConfig { tribunalSafe }" : ""}
        strategy {
          id
          registryCommunity {
            id
          }
        }
      }
    }
  }
`;

type ActiveDispute = {
  id: string;
  disputeId: string;
  createdAt: string;
  proposal: {
    id: string;
    proposalNumber: string;
    metadata: { title: string | null } | null;
    arbitrableConfig?: { tribunalSafe: string } | null;
    strategy: {
      id: string;
      registryCommunity: { id: string };
    };
  };
};

const dismissalKey = (
  account: string,
  chainId: number,
  dispute: ActiveDispute,
) =>
  `gardens.tribunal-dispute-dismissed:${account.toLowerCase()}:${chainId}:${dispute.proposal.id.toLowerCase()}:${dispute.id.toLowerCase()}`;

function getTribunalSafe(
  chainId: number,
  dispute: ActiveDispute,
  configuredSafe?: string,
) {
  const disputeId = Number(dispute.disputeId);
  const safe =
    chainId === gnosis.id && disputeId >= 62 && disputeId <= 69 ?
      LEGACY_GNOSIS_TRIBUNAL
    : configuredSafe;
  return safe && isAddress(safe) ? (safe.toLowerCase() as Address) : undefined;
}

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
    const nonOwnerUntil = new Map<string, number>();
    const abort = new AbortController();
    const account = address;
    const accountKey = address.toLowerCase();
    const chains = Object.values(chainConfigMap).filter((chain) =>
      isProd ? !chain.isTestnet : chain.isTestnet,
    );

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
        await Promise.all(
          chains.map(async (chain) => {
            try {
              const fetchDisputes = async (
                endpoint: string,
                indexedConfig = true,
              ): Promise<ActiveDispute[]> => {
                const response = await fetch(endpoint, {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({
                    query: activeDisputesQuery(indexedConfig),
                  }),
                  signal: abort.signal,
                });
                if (!response.ok)
                  throw new Error(`Subgraph HTTP ${response.status}`);
                const result = (await response.json()) as {
                  data?: { proposalDisputes: ActiveDispute[] };
                  errors?: { message?: string; path?: (string | number)[] }[];
                };
                if ((result.errors?.length ?? 0) > 0 || result.data == null) {
                  // Older index deployments can have unresolved arbitration configs.
                  if (
                    indexedConfig &&
                    result.errors?.some(
                      (error) =>
                        error.path?.includes("arbitrableConfig") === true ||
                        error.message?.includes("arbitrableConfig") === true,
                    )
                  )
                    return fetchDisputes(endpoint, false);
                  throw new Error("Subgraph query failed");
                }
                return result.data.proposalDisputes;
              };
              let disputes: ActiveDispute[];
              try {
                disputes = await fetchDisputes(
                  chain.publishedSubgraphUrl ?? chain.subgraphUrl,
                );
              } catch (error) {
                if (!chain.publishedSubgraphUrl) throw error;
                disputes = await fetchDisputes(chain.subgraphUrl);
              }

              if (cancelled || document.visibilityState !== "visible") return;
              const candidates = disputes.flatMap((dispute) => {
                if (!isAddress(dispute.proposal.strategy.id)) return [];
                const key = dismissalKey(account, chain.id, dispute);
                let dismissed =
                  dismissedThisSession.current.has(key) ||
                  snoozedUntilRefresh.current.has(key);
                try {
                  dismissed ||= window.localStorage.getItem(key) === "true";
                } catch {
                  // The notice still works if browser storage is unavailable.
                }
                if (dismissed) return [];
                const safe = getTribunalSafe(
                  chain.id,
                  dispute,
                  dispute.proposal.arbitrableConfig?.tribunalSafe,
                );
                return [{ dispute, key, safe }];
              });
              const client = getEnvPublicClient(chain.id);
              const cachedNonOwner = (safe: Address) =>
                (nonOwnerUntil.get(`${chain.id}:${safe}`) ?? 0) > Date.now();
              const ownership = await readTribunalOwnership(
                client,
                account,
                candidates.flatMap(({ safe }) =>
                  safe && safe !== accountKey && !cachedNonOwner(safe) ?
                    [safe]
                  : [],
                ),
              );
              const rememberNonOwner = (safe: Address) => {
                nonOwnerUntil.set(
                  `${chain.id}:${safe}`,
                  Date.now() + NON_OWNER_CACHE_MS,
                );
              };
              for (const [safe, isOwner] of ownership) {
                if (!isOwner) rememberNonOwner(safe);
              }

              const activeIds = new Set<string>();
              for (const { dispute, key, safe } of candidates) {
                if (cancelled || document.visibilityState !== "visible") return;
                if (safe && cachedNonOwner(safe)) continue;
                const proposal = dispute.proposal;
                const strategy = proposal.strategy.id as Address;

                let onchainStatus: number;
                let defaultRuling: number;
                let timeoutSeconds: number;
                let isOwner: boolean;
                try {
                  const [onchainProposal, mappedProposalNumber] =
                    await Promise.all([
                      client.readContract({
                        address: strategy as Address,
                        abi: cvStrategyAbi,
                        functionName: "getProposal",
                        args: [BigInt(proposal.proposalNumber)],
                      }),
                      client.readContract({
                        address: strategy as Address,
                        abi: cvStrategyAbi,
                        functionName: "disputeIdToProposalId",
                        args: [BigInt(dispute.disputeId)],
                      }),
                    ]);
                  onchainStatus = Number(onchainProposal[5]);
                  if (
                    onchainStatus !== 5 ||
                    mappedProposalNumber !== BigInt(proposal.proposalNumber)
                  ) {
                    continue;
                  }
                  const config = await client.readContract({
                    address: strategy as Address,
                    abi: cvStrategyAbi,
                    functionName: "arbitrableConfigs",
                    args: [onchainProposal[10]],
                  });
                  const tribunalSafe = getTribunalSafe(
                    chain.id,
                    dispute,
                    config[1],
                  );
                  if (!tribunalSafe) continue;
                  defaultRuling = Number(config[4]);
                  timeoutSeconds = Number(config[5]);
                  const knownOwner = ownership.get(tribunalSafe);
                  if (tribunalSafe === accountKey) {
                    isOwner = true;
                  } else if (
                    knownOwner != null ||
                    cachedNonOwner(tribunalSafe)
                  ) {
                    isOwner = knownOwner ?? false;
                  } else {
                    isOwner = await client.readContract({
                      address: tribunalSafe as Address,
                      abi: safeABI,
                      functionName: "isOwner",
                      args: [account],
                    });
                    ownership.set(tribunalSafe, isOwner);
                    if (!isOwner) rememberNonOwner(tribunalSafe);
                  }
                } catch (error) {
                  console.warn("Could not verify tribunal dispute", {
                    chainId: chain.id,
                    proposalId: proposal.id,
                    error,
                  });
                  continue;
                }
                if (onchainStatus !== 5 || !isOwner) continue;

                if (
                  dismissedThisSession.current.has(key) ||
                  snoozedUntilRefresh.current.has(key)
                ) {
                  continue;
                }

                const deadline = Number(dispute.createdAt) + timeoutSeconds + 1;
                if (
                  !Number.isFinite(deadline) ||
                  deadline <= Date.now() / 1000
                ) {
                  continue;
                }

                const toastId = `tribunal-dispute:${key}`;
                activeIds.add(toastId);
                if (cancelled) continue;
                shownToasts.set(toastId, chain.id);
                if (toast.isActive(toastId)) continue;
                toast(
                  <TribunalDisputeNotice
                    dispute={dispute}
                    chainId={chain.id}
                    chainName={chain.name}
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

              if (cancelled) return;
              for (const [toastId, shownChainId] of shownToasts) {
                if (shownChainId === chain.id && !activeIds.has(toastId)) {
                  toast.dismiss(toastId);
                  shownToasts.delete(toastId);
                }
              }
            } catch (error) {
              if (cancelled) return;
              console.warn("Could not refresh tribunal dispute reminders", {
                chainId: chain.id,
                error,
              });
            }
          }),
        );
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
