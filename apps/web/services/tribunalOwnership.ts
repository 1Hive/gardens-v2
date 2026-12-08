import type { Address, PublicClient } from "viem";
import { safeABI } from "../src/customAbis";

export async function readTribunalOwnership(
  client: Pick<PublicClient, "chain" | "multicall" | "readContract">,
  account: Address,
  candidates: readonly Address[],
) {
  const safes = [
    ...new Set(candidates.map((safe) => safe.toLowerCase() as Address)),
  ];
  const ownership = new Map<Address, boolean>();
  if (!safes.length) return ownership;
  const contracts = safes.map(
    (address) =>
      ({
        address,
        abi: safeABI,
        functionName: "isOwner",
        args: [account],
      }) as const,
  );

  if (client.chain?.contracts?.multicall3) {
    // An unknown result can still be checked when verifying an individual dispute.
    const results = await client
      .multicall({ contracts, allowFailure: true })
      .catch(() => undefined);
    results?.forEach((result, index) => {
      if (result.status === "success")
        ownership.set(safes[index], result.result);
    });
  } else {
    await Promise.all(
      contracts.map(async (contract) => {
        const result = await client
          .readContract(contract)
          .catch(() => undefined);
        if (result != null) ownership.set(contract.address, result);
      }),
    );
  }
  return ownership;
}
