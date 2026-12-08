import { Address, PublicClient } from "viem";
import { cvStrategyAbi } from "../src/generated";

type ReadResult =
  | { status: "success"; result: unknown }
  | { status: "failure"; error: unknown };

type ConvictionResults = {
  conviction: ReadResult;
  proposal: ReadResult;
  totalPoints?: ReadResult;
  stableThreshold?: ReadResult;
};

type ConvictionRead = {
  proposalNumber: bigint;
  requestedAmount: bigint;
  readThreshold: boolean;
};

export async function readPoolConvictions(
  client: PublicClient,
  address: Address,
  batch: readonly ConvictionRead[],
  readCurrentConviction = true,
): Promise<ConvictionResults[]> {
  if (!batch.length) return [];
  const pool = { address, abi: cvStrategyAbi } as const;
  const contracts: {
    address: Address;
    abi: typeof cvStrategyAbi;
    functionName:
      | "totalPointsActivated"
      | "calculateProposalConviction"
      | "getProposal"
      | "calculateThreshold";
    args?: readonly [bigint];
  }[] = [];
  if (readCurrentConviction) {
    contracts.push({ ...pool, functionName: "totalPointsActivated" });
  }
  const proposals = new Map<
    bigint,
    { proposal: number; conviction?: number }
  >();
  const thresholds = new Map<bigint, number>();

  for (const { proposalNumber, requestedAmount, readThreshold } of batch) {
    if (!proposals.has(proposalNumber)) {
      const entry: { proposal: number; conviction?: number } = {
        proposal: contracts.length,
      };
      contracts.push({
        ...pool,
        functionName: "getProposal",
        args: [proposalNumber],
      });
      if (readCurrentConviction) {
        entry.conviction = contracts.length;
        contracts.push({
          ...pool,
          functionName: "calculateProposalConviction",
          args: [proposalNumber],
        });
      }
      proposals.set(proposalNumber, entry);
    }
    if (readThreshold && !thresholds.has(requestedAmount)) {
      thresholds.set(requestedAmount, contracts.length);
      contracts.push({
        ...pool,
        functionName: "calculateThreshold",
        args: [requestedAmount],
      });
    }
  }

  let results: readonly ReadResult[];
  try {
    results =
      client.chain?.contracts?.multicall3 ?
        await client.multicall({ contracts, allowFailure: true })
      : await Promise.all(
          contracts.map(async (contract): Promise<ReadResult> => {
            try {
              return {
                status: "success",
                result: await client.readContract(contract),
              };
            } catch (error) {
              return { status: "failure", error };
            }
          }),
        );
  } catch (error) {
    results = contracts.map(() => ({ status: "failure", error }));
  }

  return batch.map((listener) => {
    const entry = proposals.get(listener.proposalNumber)!;
    const thresholdIndex = thresholds.get(listener.requestedAmount);
    return {
      conviction:
        entry.conviction == null ?
          { status: "success", result: undefined }
        : results[entry.conviction],
      proposal: results[entry.proposal],
      totalPoints: readCurrentConviction ? results[0] : undefined,
      stableThreshold:
        listener.readThreshold && thresholdIndex != null ?
          results[thresholdIndex]
        : undefined,
    };
  });
}
