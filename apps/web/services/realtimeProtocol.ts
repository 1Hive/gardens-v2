import type {
  ChangeEventPayload,
  ChangeEventTopic,
} from "@/contexts/pubsub.context";

export const STREAM_ID = /^\d{1,20}-\d{1,20}$/;
export const MAX_EVENT_BYTES = 4096;

export const REALTIME_TOPICS = [
  "community",
  "garden",
  "pool",
  "proposal",
  "member",
  "stream",
] as const satisfies readonly ChangeEventTopic[];

const topics = new Set<string>(REALTIME_TOPICS);

export function parseChangeEvent(
  value: unknown,
): ChangeEventPayload | undefined {
  if (
    value == null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !("topic" in value) ||
    typeof value.topic !== "string" ||
    !topics.has(value.topic) ||
    Object.values(value).some(
      (field) =>
        field != null &&
        !["boolean", "number", "string"].includes(typeof field),
    )
  )
    return undefined;

  return value as ChangeEventPayload;
}

export function isLaterStreamId(next: string, previous: string) {
  const [nextTime, nextSequence] = next.split("-").map(BigInt);
  const [prevTime, prevSequence] = previous.split("-").map(BigInt);
  return (
    nextTime > prevTime ||
    (nextTime === prevTime && nextSequence > prevSequence)
  );
}
