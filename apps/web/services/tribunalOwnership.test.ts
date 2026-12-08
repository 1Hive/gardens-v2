import type { Address, PublicClient } from "viem";
import { gnosis } from "viem/chains";
import { expect, it, vi } from "vitest";
import { readTribunalOwnership } from "./tribunalOwnership";

const account = "0x0000000000000000000000000000000000000001";
const firstSafe = "0x000000000000000000000000000000000000dead";
const secondSafe = "0x0000000000000000000000000000000000000002";
const unknownSafe = "0x0000000000000000000000000000000000000003";

it("batches one ownership check per Safe and distinguishes non-owners from failures", async () => {
  const multicall = vi
    .fn()
    .mockResolvedValue([
      { status: "success", result: true },
      { status: "success", result: false },
      { status: "failure" },
    ]);
  const readContract = vi.fn();
  const client = { chain: gnosis, multicall, readContract } as unknown as Pick<
    PublicClient,
    "chain" | "multicall" | "readContract"
  >;

  const owners = await readTribunalOwnership(client, account, [
    firstSafe,
    secondSafe,
    firstSafe.replace("dead", "dEaD") as Address,
    unknownSafe,
    secondSafe,
  ]);

  expect(multicall).toHaveBeenCalledOnce();
  expect(multicall).toHaveBeenCalledWith({
    allowFailure: true,
    contracts: [firstSafe, secondSafe, unknownSafe].map((address) =>
      expect.objectContaining({
        address,
        functionName: "isOwner",
        args: [account],
      }),
    ),
  });
  expect(readContract).not.toHaveBeenCalled();
  expect(owners.get(firstSafe)).toBe(true);
  expect(owners.get(secondSafe)).toBe(false);
  expect(owners.has(unknownSafe)).toBe(false);
});
