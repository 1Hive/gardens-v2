import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyWatchedAllocation,
  refreshWatchedConviction,
  watchPoolConviction,
} from "./watchPoolConviction";

const pool = "0xd20a0c8f6ec1026a1960c6f0f4a6df1a381d9938";
const clock = Date.UTC(2026, 11, 7);
const halt: Array<() => void> = [];
const documentState = Object.assign(new EventTarget(), {
  visibilityState: "visible",
});
const fetchSnapshot = vi.fn(() =>
  Promise.resolve(
    Response.json({
      blockNumber: 100,
      blockTimestamp: clock / 1000,
      readAt: clock,
      blockTime: 1,
      isEnabled: true,
      decay: "9998930",
      totalPoints: "2000",
      proposals: {
        "58": {
          proposalNumber: "58",
          blockLast: "100",
          convictionLast: "100",
          stakedAmount: "500",
        },
      },
    }),
  ),
);

function watch() {
  const update = vi.fn();
  halt.push(watchPoolConviction(42220, pool, { proposalNumber: "58", update }));
  return update;
}

function visible(state: boolean) {
  documentState.visibilityState = state ? "visible" : "hidden";
  documentState.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(clock);
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("document", documentState);
  vi.stubGlobal("fetch", fetchSnapshot);
  documentState.visibilityState = "visible";
  fetchSnapshot.mockClear();
});

afterEach(() => {
  for (const stop of halt.splice(0)) stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("pool RPC regression budget", () => {
  it("leaves a background tab idle and stops requests after the last subscriber closes", async () => {
    visible(false);
    watch();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchSnapshot).not.toHaveBeenCalled();

    visible(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);

    halt.pop()?.();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
  });

  it("projects 20 component subscriptions with one cache request and no recurring RPC reads", async () => {
    const consumers = Array.from({ length: 20 }, watch);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
    expect(fetchSnapshot).toHaveBeenCalledWith(
      expect.stringMatching(/^\/api\/pool-conviction\?chain=42220&pool=/),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    for (const update of consumers) {
      expect(update).toHaveBeenCalled();
      expect(update.mock.lastCall?.[0].conviction).toBeGreaterThan(100n);
    }

    visible(false);
    const priorUpdates = consumers[0].mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
    expect(consumers[0]).toHaveBeenCalledTimes(priorUpdates);

    visible(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchSnapshot).toHaveBeenCalledTimes(2);
  });

  it("applies a Redis allocation once without refetching per subscriber", async () => {
    const consumers = Array.from({ length: 20 }, watch);
    await vi.advanceTimersByTimeAsync(1000);

    const event = {
      topic: "pool",
      proposalNumber: "58",
      blockNumber: 101,
      logIndex: 10,
      convictionLast: "400",
      stakedAmount: "1000",
    } as const;
    for (let i = 0; i < consumers.length; i++) {
      applyWatchedAllocation(42220, pool, event);
      refreshWatchedConviction(42220, pool);
    }
    applyWatchedAllocation(42220, pool, {
      ...event,
      logIndex: 9,
      convictionLast: "1",
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchSnapshot).toHaveBeenCalledTimes(2);
    for (const update of consumers) {
      expect(update.mock.lastCall?.[0]).toMatchObject({
        conviction: 400n,
        stake: 1000n,
      });
    }
  });
});
