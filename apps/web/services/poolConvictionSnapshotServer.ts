import { createHash, randomUUID } from "node:crypto";
import { Address } from "viem";
import { getDisplayReadClient } from "./displayReadClient";
import { gardensRedis, gardensRedisKey } from "./gardensRedis";
import { readPoolConvictions } from "./poolConvictionReads";
import {
  POOL_CONVICTION_UPDATED,
  type IndexedConvictionProposal,
  type PoolConvictionSnapshot,
} from "./poolConvictionSnapshot";
import { appendChangeEvent } from "./realtimeStream";
import { getConfigByChain } from "@/configs/chains";
import { queryByChain } from "@/providers/queryByChain";
import { ChainId } from "@/types";

const FRESH_MS = 30_000;
const THRESHOLDS_MS = 120_000;

const POOL_QUERY = `
  query PoolConvictionSnapshot($pool: ID!) {
    _meta { block { number timestamp } hasIndexingErrors }
    cvstrategy(id: $pool) {
      isEnabled
      totalEffectiveActivePoints
      config { decay proposalType weight maxRatio minThresholdPoints }
      proposals(first: 1000, orderBy: convictionLast, orderDirection: desc) {
        proposalNumber blockLast convictionLast stakedAmount requestedAmount proposalStatus
      }
    }
  }
`;

type GraphData = {
  _meta: {
    block: { number: number; timestamp: number | null };
    hasIndexingErrors: boolean;
  };
  cvstrategy: {
    isEnabled: boolean;
    totalEffectiveActivePoints: string;
    config: { decay: string; proposalType: string };
    proposals: IndexedConvictionProposal[];
  } | null;
};

type Cached = {
  snapshot: PoolConvictionSnapshot;
  thresholdsAt: number;
  indexedState: string;
};

const inFlight = new Map<string, Promise<PoolConvictionSnapshot | null>>();

function cacheKey(chainId: number, pool: Address) {
  return gardensRedisKey(`pool-conviction:${chainId}:${pool.toLowerCase()}`);
}

export async function invalidatePoolConviction(
  chainId: number,
  pool: Address,
  block: number,
) {
  const key = `${cacheKey(chainId, pool)}:dirty`;
  await gardensRedis()?.eval(
    "if tonumber(ARGV[1]) > tonumber(redis.call('GET', KEYS[1]) or '0') then redis.call('SET', KEYS[1], ARGV[1], 'EX', 120) end",
    1,
    key,
    block,
  );
}

export function getPoolConvictionSnapshot(chainId: ChainId, pool: Address) {
  const key = cacheKey(Number(chainId), pool);
  const pending = inFlight.get(key);
  if (pending) return pending;
  const task = readSnapshot(chainId, pool, key).finally(() =>
    inFlight.delete(key),
  );
  inFlight.set(key, task);
  return task;
}

async function readSnapshot(chainId: ChainId, pool: Address, key: string) {
  const config = getConfigByChain(chainId);
  if (!config) return null;
  const redis = gardensRedis();
  const [raw, dirty] =
    (await redis?.mget(key, `${key}:dirty`).catch(() => null)) ?? [];
  const cached = raw ? (JSON.parse(raw) as Cached) : undefined;
  if (
    cached &&
    Date.now() - cached.snapshot.readAt < FRESH_MS &&
    (Date.now() - cached.snapshot.readAt < 5000 ||
      Number(dirty ?? 0) <= cached.snapshot.blockNumber)
  )
    return cached.snapshot;

  if (!redis)
    return refreshSnapshot(chainId, pool, key, undefined, config, cached);
  const lock = `${key}:refresh`;
  const owner = randomUUID();
  const acquired = await redis
    .set(lock, owner, "PX", 15_000, "NX")
    .catch(() => undefined);
  if (acquired === null) {
    if (cached) return cached.snapshot;
    // Another instance is already filling this cache. Allow the client to retry.
    throw new Error("Pool snapshot is being refreshed");
  }
  try {
    return await refreshSnapshot(
      chainId,
      pool,
      key,
      acquired === "OK" ? redis : undefined,
      config,
      cached,
      { lock, owner },
    );
  } finally {
    if (acquired === "OK") {
      await redis
        .eval(
          "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0",
          1,
          lock,
          owner,
        )
        .catch(() => {});
    }
  }
}

async function refreshSnapshot(
  chainId: ChainId,
  pool: Address,
  key: string,
  redis: ReturnType<typeof gardensRedis>,
  config: NonNullable<ReturnType<typeof getConfigByChain>>,
  cached?: Cached,
  lease?: { lock: string; owner: string },
) {
  const indexed = await queryByChain<GraphData>(
    config,
    POOL_QUERY,
    { pool: pool.toLowerCase() },
    { fetchOptions: { signal: AbortSignal.timeout(6_000) } },
  ).catch(() => undefined);
  if (
    indexed?.data == null ||
    indexed.error != null ||
    indexed.data._meta.hasIndexingErrors
  ) {
    if (cached) return cached.snapshot;
    throw new Error("Pool snapshot is unavailable from the subgraph");
  }
  const { cvstrategy, _meta: metadata } = indexed.data;
  if (!cvstrategy) return null;
  if (cached && metadata.block.number < cached.snapshot.blockNumber)
    return cached.snapshot;

  const indexedState = createHash("sha256")
    .update(JSON.stringify(cvstrategy))
    .digest("hex");
  const freshThresholds =
    Date.now() - (cached?.thresholdsAt ?? 0) < THRESHOLDS_MS;
  const shouldReadThresholds =
    cvstrategy.config.proposalType !== "0" &&
    (!freshThresholds || cached?.indexedState !== indexedState);
  const proposals: PoolConvictionSnapshot["proposals"] = Object.fromEntries(
    cvstrategy.proposals.map((proposal) => {
      const previous = cached?.snapshot.proposals[proposal.proposalNumber];
      const sameAmount = previous?.requestedAmount === proposal.requestedAmount;
      return [
        proposal.proposalNumber,
        {
          ...proposal,
          threshold: sameAmount ? previous.threshold : undefined,
          stableThreshold: sameAmount ? previous.stableThreshold : undefined,
        },
      ];
    }),
  );
  let thresholdsAt = cached?.thresholdsAt ?? 0;
  if (shouldReadThresholds) {
    // Only active/disputed proposals need an execution threshold in the display.
    const open = cvstrategy.proposals.filter(
      (p) => p.proposalStatus === "1" || p.proposalStatus === "5",
    );
    const results = await readPoolConvictions(
      getDisplayReadClient(Number(chainId)),
      pool,
      open.map((p) => ({
        proposalNumber: BigInt(p.proposalNumber),
        requestedAmount: BigInt(p.requestedAmount),
        readThreshold: true,
      })),
      false,
    );
    open.forEach((proposal, index) => {
      const result = results[index];
      const row = proposals[proposal.proposalNumber];
      if (!row) return;
      if (result.proposal.status === "success") {
        const fields = result.proposal.result as readonly unknown[];
        if (typeof fields[8] === "bigint") {
          row.threshold = fields[8].toString();
          thresholdsAt = Date.now();
        }
      }
      if (result.stableThreshold?.status === "success") {
        row.stableThreshold = String(result.stableThreshold.result);
      }
    });
  }

  const snapshot: PoolConvictionSnapshot = {
    blockNumber: metadata.block.number,
    blockTimestamp: metadata.block.timestamp ?? 0,
    readAt: Date.now(),
    blockTime: config.blockTime,
    isEnabled: cvstrategy.isEnabled,
    decay: cvstrategy.config.decay,
    totalPoints: cvstrategy.totalEffectiveActivePoints,
    proposals,
  };
  if (redis && lease) {
    const saved = await redis
      .eval(
        "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('SET', KEYS[2], ARGV[2], 'EX', 900) end return nil",
        2,
        lease.lock,
        key,
        lease.owner,
        JSON.stringify({
          snapshot,
          thresholdsAt,
          indexedState,
        } satisfies Cached),
      )
      .catch(() => null);
    if (
      saved === "OK" &&
      cached &&
      (cached.indexedState !== indexedState ||
        cached.thresholdsAt !== thresholdsAt)
    ) {
      await appendChangeEvent({
        topic: "pool",
        function: POOL_CONVICTION_UPDATED,
        chainId,
        containerId: pool,
        snapshotBlock: snapshot.blockNumber,
        silent: true,
      }).catch(() => {});
    }
  }
  return snapshot;
}
