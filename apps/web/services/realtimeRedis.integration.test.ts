import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { expect, test, vi } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { readBlockTimestamp } from "./blockTimestampCache";
import { gardensRedis, gardensRedisKey } from "./gardensRedis";
import { connectRealtimeSocket } from "./realtimeStream";
import { POST } from "../app/api/realtime/route";

const redisUrl = process.env.GARDENS_TEST_REDIS_URL;

test.skipIf(!redisUrl)(
  "fans out and replays valid updates past malformed stream entries, and caches immutable block timestamps",
  async () => {
    vi.stubEnv("REDIS_URL", redisUrl);
    vi.stubEnv("GARDENS_REDIS_NAMESPACE", `test-${randomUUID()}`);
    const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    const connections: WebSocket[] = [];
    try {
      await once(server, "listening");
      server.on("connection", (socket, request) => {
        const after = request.url?.slice(1);
        void connectRealtimeSocket(socket, after === "" ? undefined : after);
      });
      const address = server.address();
      if (address == null || typeof address === "string")
        throw new Error("Missing address");
      const { port } = address;
      async function connect(after = "") {
        const socket = new WebSocket(`ws://127.0.0.1:${port}/${after}`);
        connections.push(socket);
        const frames: Array<{
          id: string;
          ready?: boolean;
          payload?: unknown;
        }> = [];
        socket.on("message", (message) =>
          frames.push(JSON.parse(String(message))),
        );
        await vi.waitFor(() => expect(frames.at(-1)?.ready).toBe(true));
        return { socket, frames };
      }
      const first = await connect();
      const second = await connect();
      const event = { topic: "proposal", chainId: 42220, function: "allocate" };
      const url = "http://localhost:3000/api/realtime";
      expect(
        (await POST(new Request(url, { method: "POST", body: "{}" }))).status,
      ).toBe(403);
      expect(
        (
          await POST(
            new Request(url, {
              method: "POST",
              headers: { origin: "http://localhost:3000" },
              body: JSON.stringify(event),
            }),
          )
        ).status,
      ).toBe(204);
      for (const client of [first, second])
        await vi.waitFor(() =>
          expect(client.frames.at(-1)?.payload).toEqual(event),
        );

      const cursor = first.frames.at(-1)?.id;
      const keeper = {
        topic: "stream",
        chainId: 42220,
        function: "rebalance",
      } as const;
      const redis = gardensRedis();
      if (!redis) throw new Error("Missing Redis client");
      const key = gardensRedisKey("change-events");
      await redis.xadd(key, "*", "payload", "{");
      await redis.xadd(key, "*", "other", JSON.stringify(event));
      await redis.xadd(key, "*", "payload", "null");
      await redis.xadd(
        key,
        "*",
        "version",
        "1",
        "payload",
        JSON.stringify(keeper),
      );
      for (const client of [first, second]) {
        await vi.waitFor(() =>
          expect(client.frames.at(-1)?.payload).toEqual(keeper),
        );
        expect(client.socket.readyState).toBe(WebSocket.OPEN);
        expect(
          client.frames
            .filter((frame) => !frame.ready)
            .map((frame) => frame.payload),
        ).toEqual([event, keeper]);
      }
      first.socket.close();
      await once(first.socket, "close");
      const replay = await connect(cursor);
      expect(
        replay.frames
          .filter((frame) => !frame.ready)
          .map((frame) => frame.payload),
      ).toEqual([keeper]);

      const read = vi.fn(async () => 123n);
      const hash = ("0x" + "42".repeat(32)) as `0x${string}`;
      expect(await readBlockTimestamp(42220, hash, read)).toBe(123n);
      expect(await readBlockTimestamp(42220, hash, read)).toBe(123n);
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      for (const connection of connections) connection.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      gardensRedis()?.disconnect();
      vi.unstubAllEnvs();
    }
  },
);
