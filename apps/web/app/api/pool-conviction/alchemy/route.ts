import { createHmac, timingSafeEqual } from "node:crypto";
import { decodeEventLog, isAddress, isHex, parseAbiItem, type Hex } from "viem";
import { getConfigByChain } from "@/configs/chains";
import { gardensRedis } from "@/services/gardensRedis";
import { POOL_CONVICTION_INVALIDATED } from "@/services/poolConvictionSnapshot";
import { invalidatePoolConviction } from "@/services/poolConvictionSnapshotServer";
import { appendChangeEvent } from "@/services/realtimeStream";
import { ChainId } from "@/types";

const supportAdded = parseAbiItem(
  "event SupportAdded(address from, uint256 proposalId, uint256 amount, uint256 totalStakedAmount, uint256 convictionLast)",
);

type Payload = {
  event?: {
    data?: {
      block?: {
        number?: number | string;
        logs?: Array<{
          account?: { address?: string };
          index?: number;
          data?: Hex;
          topics?: [Hex, ...Hex[]];
        }>;
      };
    };
  };
};

export async function POST(request: Request) {
  const chainId = Number(
    new URL(request.url).searchParams.get("chain"),
  ) as ChainId;
  const secret = process.env[`ALCHEMY_CONVICTION_WEBHOOK_SECRET_${chainId}`];
  if (!Number.isSafeInteger(chainId) || !getConfigByChain(chainId) || !secret)
    return new Response(null, { status: 404 });

  const header = request.headers.get("x-alchemy-signature");
  if (!header || !/^[a-f0-9]{64}$/i.test(header))
    return new Response(null, { status: 401 });
  const body = new Uint8Array(await request.arrayBuffer());
  const digest = createHmac("sha256", secret).update(body).digest();
  if (
    !timingSafeEqual(
      Uint8Array.from(digest),
      Uint8Array.from(Buffer.from(header, "hex")),
    )
  )
    return new Response(null, { status: 401 });

  let payload: Payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(body)) as Payload;
  } catch {
    return new Response(null, { status: 400 });
  }
  const block = payload.event?.data?.block;
  const blockNumber = Number(block?.number);
  if (
    !Number.isSafeInteger(blockNumber) ||
    blockNumber <= 0 ||
    !Array.isArray(block?.logs)
  ) {
    return new Response(null, { status: 400 });
  }
  if (!gardensRedis()) return new Response(null, { status: 503 });

  try {
    const dirtyPools = new Set<string>();
    for (const log of block.logs) {
      const pool = log.account?.address;
      if (
        !pool ||
        !isAddress(pool) ||
        !log.data ||
        !isHex(log.data) ||
        !log.topics ||
        log.index == null ||
        !Number.isSafeInteger(log.index)
      )
        continue;
      let decoded;
      try {
        decoded = decodeEventLog({
          abi: [supportAdded],
          topics: log.topics,
          data: log.data,
        });
      } catch {
        continue;
      }
      if (!dirtyPools.has(pool)) {
        await invalidatePoolConviction(Number(chainId), pool, blockNumber);
        dirtyPools.add(pool);
      }
      await appendChangeEvent({
        topic: "pool",
        function: POOL_CONVICTION_INVALIDATED,
        chainId,
        containerId: pool,
        silent: true,
        proposalNumber: decoded.args.proposalId.toString(),
        convictionLast: decoded.args.convictionLast.toString(),
        stakedAmount: decoded.args.totalStakedAmount.toString(),
        blockNumber,
        logIndex: log.index,
      });
    }
    return new Response(null, { status: 200 });
  } catch {
    return new Response(null, { status: 503 });
  }
}
