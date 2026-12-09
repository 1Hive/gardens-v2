import type { Address } from "viem";
import type { PoolConvictionSnapshot } from "./poolConvictionSnapshot";
import { projectConviction } from "../utils/projectConviction";
import type { ChangeEventPayload } from "@/contexts/pubsub.context";

const RECONCILE_MS = 30_000;
const MAX_PROJECT_SECONDS = 120;

export type ConvictionDisplay = {
  conviction: bigint;
  stake: bigint;
  decay: bigint;
  totalPoints: bigint;
  threshold?: bigint;
  stableThreshold?: bigint;
};
type Listener = {
  proposalNumber: string;
  update: (display?: ConvictionDisplay) => void;
};

const pools = new Map<string, ReturnType<typeof createPoolWatcher>>();

function createPoolWatcher(chainId: number, pool: Address) {
  const listeners = new Set<Listener>();
  let snapshot: PoolConvictionSnapshot | undefined;
  let tick: number | undefined;
  let reconcile: number | undefined;
  let request: AbortController | undefined;
  const allocations = new Map<
    string,
    {
      blockNumber: number;
      logIndex: number;
      stakedAmount: string;
      convictionLast: string;
    }
  >();

  function render() {
    if (!snapshot || document.visibilityState !== "visible") return;
    const current = snapshot;
    const elapsed =
      current.blockTimestamp > 0 ?
        Math.max(
          0,
          Math.min(
            MAX_PROJECT_SECONDS,
            Date.now() / 1000 - current.blockTimestamp,
          ),
        )
      : 0;
    const block = BigInt(
      current.blockNumber + Math.floor(elapsed / current.blockTime),
    );
    for (const listener of listeners) {
      const proposal = current.proposals[listener.proposalNumber];
      if (!proposal) {
        listener.update();
        continue;
      }
      const allocation = allocations.get(listener.proposalNumber);
      const seed =
        allocation && allocation.blockNumber > current.blockNumber ?
          allocation
        : undefined;
      const stake = BigInt(seed?.stakedAmount ?? proposal.stakedAmount);
      const last = BigInt(seed?.convictionLast ?? proposal.convictionLast);
      const decay = BigInt(current.decay);
      const seedBlock = BigInt(seed?.blockNumber ?? proposal.blockLast);
      listener.update({
        conviction:
          current.isEnabled ?
            projectConviction(block - seedBlock, last, stake, decay)
          : last,
        stake,
        decay,
        totalPoints: BigInt(current.totalPoints),
        threshold:
          proposal.threshold == null ? undefined : BigInt(proposal.threshold),
        stableThreshold:
          proposal.stableThreshold == null ?
            undefined
          : BigInt(proposal.stableThreshold),
      });
    }
  }

  async function refresh(isRetry = false) {
    if (
      request != null ||
      document.visibilityState !== "visible" ||
      !listeners.size
    )
      return;
    const controller = new AbortController();
    request = controller;
    window.clearTimeout(reconcile);
    let delay = RECONCILE_MS;
    try {
      const query = new URLSearchParams({ chain: String(chainId), pool });
      const response = await fetch(`/api/pool-conviction?${query}`, {
        signal: controller.signal,
      });
      if (!response.ok) {
        if (response.status === 503 && !isRetry) delay = 5000;
        return;
      }
      const next = (await response.json()) as PoolConvictionSnapshot;
      if (
        !controller.signal.aborted &&
        (snapshot == null || snapshot.blockNumber <= next.blockNumber)
      ) {
        snapshot = next;
        for (const [id, event] of allocations) {
          if (event.blockNumber <= next.blockNumber) allocations.delete(id);
        }
        render();
      }
    } catch {
      if (!controller.signal.aborted && !isRetry) delay = 5000;
    } finally {
      if (request === controller) {
        request = undefined;
        if (document.visibilityState === "visible" && listeners.size) {
          reconcile = window.setTimeout(
            () => void refresh(delay < RECONCILE_MS),
            delay,
          );
        }
      }
    }
  }

  function visibilityChanged() {
    window.clearInterval(tick);
    window.clearTimeout(reconcile);
    if (document.visibilityState === "visible" && listeners.size) {
      render();
      tick = window.setInterval(render, 3_000);
      void refresh();
    } else {
      request?.abort();
      request = undefined;
    }
  }

  function applyAllocation(event: ChangeEventPayload) {
    const {
      proposalNumber,
      blockNumber,
      logIndex,
      stakedAmount,
      convictionLast,
    } = event;
    if (
      typeof proposalNumber !== "string" ||
      typeof blockNumber !== "number" ||
      typeof logIndex !== "number" ||
      typeof stakedAmount !== "string" ||
      typeof convictionLast !== "string" ||
      !/^\d+$/.test(stakedAmount) ||
      !/^\d+$/.test(convictionLast) ||
      blockNumber <= (snapshot?.blockNumber ?? 0)
    )
      return;

    const previous = allocations.get(proposalNumber);
    if (
      previous &&
      (previous.blockNumber > blockNumber ||
        (previous.blockNumber === blockNumber && previous.logIndex >= logIndex))
    )
      return;

    allocations.set(proposalNumber, {
      blockNumber,
      logIndex,
      stakedAmount,
      convictionLast,
    });
    render();
  }

  return { listeners, render, refresh, visibilityChanged, applyAllocation };
}

export function watchPoolConviction(
  chainId: number,
  pool: Address,
  listener: Listener,
) {
  const key = `${chainId}:${pool.toLowerCase()}`;
  let watcher = pools.get(key);
  if (!watcher) {
    watcher = createPoolWatcher(chainId, pool);
    pools.set(key, watcher);
    document.addEventListener("visibilitychange", watcher.visibilityChanged);
  }

  const shared = watcher;
  shared.listeners.add(listener);
  if (shared.listeners.size === 1) shared.visibilityChanged();
  else shared.render();

  return () => {
    shared.listeners.delete(listener);
    if (!shared.listeners.size) {
      document.removeEventListener(
        "visibilitychange",
        shared.visibilityChanged,
      );
      shared.visibilityChanged();
      pools.delete(key);
    }
  };
}

export function refreshWatchedConviction(chainId: number, pool: Address) {
  void pools.get(`${chainId}:${pool.toLowerCase()}`)?.refresh();
}

export function applyWatchedAllocation(
  chainId: number,
  pool: Address,
  event: ChangeEventPayload,
) {
  pools.get(`${chainId}:${pool.toLowerCase()}`)?.applyAllocation(event);
}
