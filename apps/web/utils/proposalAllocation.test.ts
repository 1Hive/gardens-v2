import type { PublicClient } from "viem";
import { describe, expect, it, vi } from "vitest";
import {
  planProposalAllocation,
  readProposalAllocation,
} from "./proposalAllocation";

const strategy = "0x0000000000000000000000000000000000000001";
const wallet = "0x0000000000000000000000000000000000000002";

describe("vote reallocation", () => {
  it("recovers a closed stake from the chain and moves it in the same vote", async () => {
    const multicall = vi
      .fn()
      .mockResolvedValueOnce([
        { status: "success", result: 59n },
        { status: "success", result: 58n },
        { status: "failure" },
      ])
      .mockResolvedValueOnce([0n, 100_000n])
      .mockResolvedValueOnce([
        { status: "success", result: [null, null, null, 0n, 100_000n, 4] },
        { status: "success", result: [null, null, null, 0n, 0n, 1] },
      ]);
    const client = {
      getBlockNumber: vi.fn().mockResolvedValue(84_740_452n),
      readContract: vi.fn().mockResolvedValue(100_000n),
      multicall,
    } as unknown as PublicClient;

    const allocation = await readProposalAllocation(client, strategy, wallet, [
      57n,
    ]);

    expect(multicall.mock.calls[1][0]).toMatchObject({
      blockNumber: 84_740_452n,
      contracts: [
        { functionName: "getProposalVoterStake", args: [59n, wallet] },
        { functionName: "getProposalVoterStake", args: [58n, wallet] },
      ],
    });
    expect(
      planProposalAllocation(allocation, new Map([[57n, 100_000n]])),
    ).toEqual({
      total: 100_000n,
      targets: new Map([
        [57n, 100_000n],
        [58n, 0n],
      ]),
      deltas: [
        { proposalId: 57n, deltaSupport: 100_000n },
        { proposalId: 58n, deltaSupport: -100_000n },
      ],
    });
  });

  it("preserves unedited active and paused support", () => {
    expect(
      planProposalAllocation(
        {
          blockNumber: 100n,
          stakes: new Map([
            [2n, 25n],
            [3n, 20n],
            [4n, 55n],
          ]),
          statuses: new Map([
            [1n, 1],
            [2n, 1],
            [3n, 2],
            [4n, 4],
          ]),
        },
        new Map([[1n, 55n]]),
      ),
    ).toEqual({
      total: 100n,
      targets: new Map([
        [1n, 55n],
        [2n, 25n],
        [3n, 20n],
        [4n, 0n],
      ]),
      deltas: [
        { proposalId: 1n, deltaSupport: 55n },
        { proposalId: 4n, deltaSupport: -55n },
      ],
    });
  });

  it("uses the legacy strategy getter when getProposal is unavailable", async () => {
    const multicall = vi
      .fn()
      .mockResolvedValueOnce([{ status: "failure" }])
      .mockResolvedValueOnce([
        [57n, 0n, 0n, 0n, wallet, wallet, wallet, 0n, 1],
      ]);
    const client = {
      getBlockNumber: vi.fn().mockResolvedValue(100n),
      readContract: vi.fn().mockResolvedValue(0n),
      multicall,
    } as unknown as PublicClient;

    const allocation = await readProposalAllocation(client, strategy, wallet, [
      57n,
    ]);

    expect(allocation.statuses.get(57n)).toBe(1);
    expect(multicall.mock.calls[1][0].contracts[0].functionName).toBe(
      "proposals",
    );
  });

  it("rejects a partial read instead of treating unaccounted stake as zero", async () => {
    const client = {
      getBlockNumber: vi.fn().mockResolvedValue(100n),
      readContract: vi.fn().mockResolvedValue(100n),
      multicall: vi.fn().mockResolvedValue([{ status: "failure" }]),
    } as unknown as PublicClient;

    await expect(
      readProposalAllocation(client, strategy, wallet),
    ).rejects.toThrow("Could not account for all on-chain voting support.");
  });
});
