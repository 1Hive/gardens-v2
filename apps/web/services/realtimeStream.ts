import { gardensRedis, gardensRedisKey } from "./gardensRedis";
import { isLaterStreamId, parseChangeEvent } from "./realtimeProtocol";
import type { ChangeEventPayload } from "@/contexts/pubsub.context";

const HISTORY_SIZE = 512;
const BLOCK_MS = 15_000;
const BACKPRESSURE_BYTES = 256_000;

type Socket = {
  readyState: number;
  bufferedAmount: number;
  send: (data: string) => void;
  close: (code?: number) => void;
  once: (event: "close", listener: () => void) => void;
};

type Entry = [id: string, fields: string[]];
type Client = {
  socket: Socket;
  cursor?: string;
  pending?: Entry[];
};

const clients = new Set<Client>();
let reader: ReturnType<typeof gardensRedis>;

export async function appendChangeEvent(payload: ChangeEventPayload) {
  const redis = gardensRedis();
  if (!redis) throw new Error("REDIS_URL is required");
  return redis.xadd(
    gardensRedisKey("change-events"),
    "MAXLEN",
    "~",
    HISTORY_SIZE,
    "*",
    "payload",
    JSON.stringify(payload),
  );
}

function sendEntry(client: Client, [id, fields]: Entry) {
  if (client.cursor && !isLaterStreamId(id, client.cursor)) return;
  if (client.socket.readyState !== 1) return;
  if (client.socket.bufferedAmount > BACKPRESSURE_BYTES) {
    client.socket.close(1013);
    return;
  }
  // Advance past invalid entries during live delivery and history replay.
  client.cursor = id;
  const payloadIndex = fields.findIndex(
    (field, index) => index % 2 === 0 && field === "payload",
  );
  const raw = payloadIndex < 0 ? undefined : fields[payloadIndex + 1];
  if (raw == null) return;
  let payload: ChangeEventPayload | undefined;
  try {
    payload = parseChangeEvent(JSON.parse(raw));
  } catch {
    return;
  }
  if (payload) client.socket.send(JSON.stringify({ id, payload }));
}

async function readLiveEvents(
  redis: NonNullable<typeof reader>,
  start: Promise<Entry[]>,
) {
  const key = gardensRedisKey("change-events");
  try {
    const [latest] = await start;
    let cursor = latest?.[0] ?? "0-0";
    while (reader === redis) {
      const streams = await redis.xread(
        "COUNT",
        64,
        "BLOCK",
        BLOCK_MS,
        "STREAMS",
        key,
        cursor,
      );
      if (reader !== redis) break;

      for (const entry of streams?.[0]?.[1] ?? []) {
        cursor = entry[0];
        for (const client of clients) {
          if (client.pending) {
            client.pending.push(entry);
            if (client.pending.length > HISTORY_SIZE) client.socket.close(1013);
          } else {
            sendEntry(client, entry);
          }
        }
      }
    }
  } catch {
    if (reader === redis) {
      for (const client of clients) client.socket.close(1013);
    }
  } finally {
    redis.disconnect();
    if (reader === redis) reader = undefined;
  }
}

export async function connectRealtimeSocket(socket: Socket, after?: string) {
  const redis = gardensRedis();
  if (!redis) {
    socket.close(1013);
    return;
  }

  const client: Client = { socket, cursor: after, pending: [] };
  clients.add(client);
  socket.once("close", () => {
    clients.delete(client);
    if (!clients.size) {
      reader?.disconnect();
      reader = undefined;
    }
  });

  const key = gardensRedisKey("change-events");
  const latest = redis.xrevrange(key, "+", "-", "COUNT", 1);
  if (!reader) {
    reader = redis.duplicate({ commandTimeout: BLOCK_MS + 5_000 });
    reader.on("error", (error: Error) =>
      console.warn("[Gardens Redis] Stream reader connection error", error.name),
    );
    void readLiveEvents(reader, latest);
  }

  try {
    const [tail] = await latest;
    const tailId = tail?.[0] ?? "0-0";
    if (after && after !== tailId) {
      const [earliest] = await redis.xrange(key, "-", "+", "COUNT", 1);
      const historyWasLost =
        isLaterStreamId(after, tailId) ||
        (earliest != null &&
          after !== "0-0" &&
          isLaterStreamId(earliest[0], after));

      if (historyWasLost) {
        if (socket.readyState === 1)
          socket.send(JSON.stringify({ reset: true }));
        client.cursor = tailId;
      } else {
        const history = await redis.xrange(key, after, tailId);
        for (const entry of history) sendEntry(client, entry);
      }
    } else {
      client.cursor = tailId;
    }
    for (const entry of client.pending ?? []) sendEntry(client, entry);
    client.pending = undefined;
    if (socket.readyState === 1)
      socket.send(JSON.stringify({ ready: true, id: client.cursor }));
  } catch {
    socket.close(1013);
  }
}
