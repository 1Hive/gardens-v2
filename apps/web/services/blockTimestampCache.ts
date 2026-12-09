import type { Hash } from "viem";
import { gardensRedis, gardensRedisKey } from "./gardensRedis";

const TTL_SECONDS = 7 * 24 * 60 * 60;

export async function readBlockTimestamp(
  chainId: number,
  hash: Hash,
  load: () => Promise<bigint>,
): Promise<bigint> {
  const redis = gardensRedis();
  if (!redis) return load();

  const key = gardensRedisKey(
    `block-timestamp:${chainId}:${hash.toLowerCase()}`,
  );
  const cached = await redis.get(key).catch(() => null);
  if (cached && /^\d+$/.test(cached)) return BigInt(cached);

  const timestamp = await load();
  await redis.set(key, timestamp.toString(), "EX", TTL_SECONDS).catch(() => {});
  return timestamp;
}
