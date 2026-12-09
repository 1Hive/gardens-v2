import { expect, it, vi } from "vitest";
import { getPoolConvictionSnapshot } from "./poolConvictionSnapshotServer";

const { displayClient, readPoolConvictions } = vi.hoisted(() => ({
  displayClient: {},
  readPoolConvictions: vi.fn(),
}));

vi.mock("./displayReadClient", () => ({
  getDisplayReadClient: () => displayClient,
}));
vi.mock("./poolConvictionReads", () => ({ readPoolConvictions }));
vi.mock("./gardensRedis", () => ({
  gardensRedis: () => undefined,
  gardensRedisKey: (key: string) => key,
}));
vi.mock("./realtimeStream", () => ({ appendChangeEvent: vi.fn() }));
vi.mock("@/configs/chains", () => ({
  getConfigByChain: () => ({ blockTime: 5 }),
}));
vi.mock("@/providers/queryByChain", () => ({
  queryByChain: async () => ({
    data: {
      _meta: { block: { number: 100, timestamp: 500 }, hasIndexingErrors: false },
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
  }),
}));

it("uses the server display client and leaves an unread threshold unavailable", async () => {
  const pool = "0xaa0195986ffe8f3371444fa77ee3ed04ac787eea";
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
