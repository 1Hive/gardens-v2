import { parseChangeEvent, STREAM_ID } from "./realtimeProtocol";
import type { ChangeEventPayload } from "@/contexts/pubsub.context";

const topics = [
  "community",
  "garden",
  "pool",
  "proposal",
  "member",
  "stream",
] as const;

export function openRealtimeWebSocket(
  onEvent: (event: ChangeEventPayload) => void,
  onConnected: (connected: boolean) => void,
) {
  let socket: WebSocket;
  let cursor: string | undefined;
  let reconnect: number | undefined;
  let delay = 500;
  let closed = false;

  function connect() {
    const url = new URL("/api/realtime", window.location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    if (cursor) url.searchParams.set("after", cursor);
    socket = new WebSocket(url);
    socket.onmessage = ({ data }) => {
      try {
        const frame = JSON.parse(data);
        if (typeof frame.id === "string" && STREAM_ID.test(frame.id))
          cursor = frame.id;
        if (frame.ready === true) {
          delay = 500;
          onConnected(true);
        }
        if (frame.reset === true) {
          for (const topic of topics) onEvent({ topic, silent: true });
        }
        const event = parseChangeEvent(frame.payload);
        if (event) onEvent(event);
      } catch {
        console.warn("Invalid Gardens realtime frame");
      }
    };
    socket.onclose = () => {
      if (closed) return;
      onConnected(false);
      reconnect = window.setTimeout(connect, delay + Math.random() * 250);
      delay = Math.min(delay * 2, 15_000);
    };
  }

  connect();
  return () => {
    closed = true;
    window.clearTimeout(reconnect);
    socket.close();
  };
}

export async function sendRealtimeEvent(event: ChangeEventPayload) {
  const response = await fetch("/api/realtime", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(event),
  });
  if (!response.ok)
    throw new Error(`Realtime publish failed (${response.status})`);
}
