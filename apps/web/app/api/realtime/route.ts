import { ipAddress, upgradeWebSocket } from "@vercel/functions";
import { gardensRedis, gardensRedisKey } from "../../../services/gardensRedis";
import {
  POOL_CONVICTION_INVALIDATED,
  POOL_CONVICTION_UPDATED,
} from "../../../services/poolConvictionSnapshot";
import {
  MAX_EVENT_BYTES,
  parseChangeEvent,
  STREAM_ID,
} from "../../../services/realtimeProtocol";
import {
  appendChangeEvent,
  connectRealtimeSocket,
} from "../../../services/realtimeStream";

export const runtime = "nodejs";

function isSameOrigin(request: Request) {
  return request.headers.get("origin") === new URL(request.url).origin;
}

export async function GET(request: Request) {
  if (!gardensRedis()) return new Response(null, { status: 404 });
  if (!isSameOrigin(request)) return new Response(null, { status: 403 });

  const after = new URL(request.url).searchParams.get("after") ?? undefined;
  if (after && !STREAM_ID.test(after))
    return new Response(null, { status: 400 });
  return upgradeWebSocket(
    (socket) => {
      void connectRealtimeSocket(socket, after);
    },
    { maxPayload: MAX_EVENT_BYTES },
  );
}

export async function POST(request: Request) {
  const redis = gardensRedis();
  if (!redis) return new Response(null, { status: 404 });
  if (!isSameOrigin(request)) return new Response(null, { status: 403 });
  if (Number(request.headers.get("content-length")) > MAX_EVENT_BYTES) {
    return new Response(null, { status: 413 });
  }

  const body = await request.text();
  if (Buffer.byteLength(body) > MAX_EVENT_BYTES)
    return new Response(null, { status: 413 });
  let event;
  try {
    event = parseChangeEvent(JSON.parse(body));
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!event) return new Response(null, { status: 400 });
  if (
    event.function === POOL_CONVICTION_INVALIDATED ||
    event.function === POOL_CONVICTION_UPDATED
  ) {
    return new Response(null, { status: 403 });
  }

  try {
    const minute = Math.floor(Date.now() / 60_000);
    const key = gardensRedisKey(
      `publish:${minute}:${ipAddress(request) ?? "local"}`,
    );
    const result = await redis.multi().incr(key).expire(key, 120).exec();
    const count = result?.[0]?.[1];
    if (typeof count !== "number") return new Response(null, { status: 503 });
    if (count > 120) return new Response(null, { status: 429 });
    await appendChangeEvent(event);
    return new Response(null, { status: 204 });
  } catch {
    return new Response(null, { status: 503 });
  }
}
