import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  multicall3Abi,
  type Chain,
  type Hex,
} from "viem";
import { celo } from "viem/chains";
import { expect, it, vi } from "vitest";
import { cvStrategyAbi } from "../src/generated";
import { readPoolConvictions } from "./poolConvictionReads";

const pool = "0xd20a0c8f6ec1026a1960c6f0f4a6df1a381d9938";

it("shares one RPC call across repeated proposals and equal threshold amounts", async () => {
  const proposal = encodeFunctionResult({
    abi: cvStrategyAbi,
    functionName: "getProposal",
    result: [pool, pool, pool, 100n, 200n, 1, 1n, 3n, 4n, 5n, 6n, 7n],
  });
  const threshold = encodeFunctionResult({
    abi: cvStrategyAbi,
    functionName: "calculateThreshold",
    result: 20n,
  });
  const selectors: string[] = [];
  const request = vi.fn(
    async ({ params }: { method: string; params: [{ data: Hex }] }) => {
      const decoded = decodeFunctionData({
        abi: multicall3Abi,
        data: params[0].data,
      });
      if (decoded.functionName !== "aggregate3")
        throw new Error("Expected aggregate3");
      return encodeFunctionResult({
        abi: multicall3Abi,
        functionName: "aggregate3",
        result: decoded.args[0].map(({ callData }) => {
          const { functionName } = decodeFunctionData({
            abi: cvStrategyAbi,
            data: callData,
          });
          selectors.push(functionName);
          return {
            success: true,
            returnData: functionName === "getProposal" ? proposal : threshold,
          };
        }),
      });
    },
  );
  const client = createPublicClient({
    chain: celo as Chain,
    transport: custom({ request }),
  });
  const results = await readPoolConvictions(
    client,
    pool,
    Array.from({ length: 20 }, (_, index) => ({
      proposalNumber: BigInt(index % 2),
      requestedAmount: 100n,
      readThreshold: true,
    })),
    false,
  );

  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0]?.[0].method).toBe("eth_call");
  expect(selectors).toEqual([
    "getProposal",
    "calculateThreshold",
    "getProposal",
  ]);
  expect(results).toHaveLength(20);
  for (const result of results) {
    expect(result.proposal.status).toBe("success");
    expect(result.stableThreshold).toEqual({ status: "success", result: 20n });
  }
});
