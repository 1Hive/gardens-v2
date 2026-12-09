import { beforeEach, expect, it, vi } from "vitest";
import { getPoolConvictionSnapshot } from "./poolConvictionSnapshotServer";

const { displayClient, readPoolConvictions, getRedis, queryByChain } =
  vi.hoisted(() => ({
    displayClient: {},
    readPoolConvictions: vi.fn(),
    getRedis: vi.fn(),
    queryByChain: vi.fn(),
  }));

vi.mock("./displayReadClient", () => ({
  getDisplayReadClient: () => displayClient,
}));
vi.mock("./poolConvictionReads", () => ({ readPoolConvictions }));
vi.mock("./gardensRedis", () => ({
  gardensRedis: getRedis,
  gardensRedisKey: (key: string) => key,
}));
vi.mock("./realtimeStream", () => ({ appendChangeEvent: vi.fn() }));
vi.mock("@/configs/chains", () => ({
  getConfigByChain: () => ({
    blockTime: 5,
    publishedSubgraphUrl: "https://published.example",
  }),
}));
vi.mock("@/providers/queryByChain", () => ({ queryByChain }));

const pool = "0xaa0195986ffe8f3371444fa77ee3ed04ac787eea";

beforeEach(() => {
  getRedis.mockReset();
  readPoolConvictions.mockReset();
  queryByChain.mockReset().mockResolvedValue({
    data: {
      _meta: {
        block: { number: 100, timestamp: 500 },
        hasIndexingErrors: false,
      },
      cvstrategy: {
        isEnabled: true,
        totalEffectiveActivePoints: "132",
        config: { decay: "9999939", proposalType: "1" },
        proposals: [
          {
            proposalNumber: "34",
            proposalStatus: "1",
            blockLast: "90",
            convictionLast: "11",
            stakedAmount: "29",
            requestedAmount: "553",
          },
        ],
      },
    },
  });
});

it("uses the server display client and leaves an unread threshold unavailable", async () => {
  readPoolConvictions
    .mockResolvedValueOnce([{ proposal: { status: "failure" } }])
    .mockResolvedValueOnce([
      {
        proposal: { status: "success", result: [...Array(8), 378n] },
        stableThreshold: { status: "success", result: 390n },
      },
    ]);

  const unavailable = await getPoolConvictionSnapshot(100, pool);
  expect(unavailable?.proposals["34"]?.threshold).toBeUndefined();

  const recovered = await getPoolConvictionSnapshot(100, pool);
  expect(recovered?.proposals["34"]).toMatchObject({
    threshold: "378",
    stableThreshold: "390",
  });
  expect(readPoolConvictions).toHaveBeenCalledWith(
    displayClient,
    pool,
    [{ proposalNumber: 34n, requestedAmount: 553n, readThreshold: true }],
    false,
  );
});

it.each(["{", '{"snapshot":{"readAt":0}}'])(
  "rebuilds an invalid Redis snapshot from the index",
  async (raw) => {
    getRedis.mockReturnValue({
      mget: vi.fn().mockResolvedValue([raw, null]),
      set: vi.fn().mockResolvedValue("OK"),
      eval: vi.fn().mockResolvedValue("OK"),
    });
    readPoolConvictions.mockResolvedValue([
      { proposal: { status: "failure" } },
    ]);

    const snapshot = await getPoolConvictionSnapshot(100, pool);
    expect(snapshot?.proposals["34"]?.requestedAmount).toBe("553");
    expect(queryByChain).toHaveBeenCalledTimes(1);
    expect(getRedis.mock.results[0]?.value.eval.mock.calls[0]?.[5]).toContain(
      '"proposalNumber":"34"',
    );
  },
);

it("uses the alternate subgraph when the published index is unavailable", async () => {
  queryByChain.mockRejectedValueOnce(new Error("Index unavailable"));
  readPoolConvictions.mockResolvedValue([{ proposal: { status: "failure" } }]);

  const snapshot = await getPoolConvictionSnapshot(100, pool);
  expect(snapshot?.proposals["34"]).toBeDefined();
  expect(queryByChain.mock.calls.map((call) => call[4])).toEqual([false, true]);
});
