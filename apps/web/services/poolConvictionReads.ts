import { Address, PublicClient } from "viem";
import { cvStrategyAbi } from "@/src/generated";

const REFRESH_INTERVAL_MS = 12_000;

type ReadResult =
  | { status: "success"; result: unknown }
  | { status: "failure"; error: unknown };

type ConvictionResults = {
  conviction: ReadResult;
  proposal: ReadResult;
  totalPoints: ReadResult;
  stableThreshold?: ReadResult;
};

type ConvictionRead = {
  proposalNumber: bigint;
  requestedAmount: bigint;
  readThreshold: boolean;
};

type Listener = ConvictionRead & {
  client: PublicClient;
  onResults: (results: ConvictionResults) => void;
};

export async function readPoolConvictions(
  client: PublicClient,
  address: Address,
  batch: readonly ConvictionRead[],
): Promise<ConvictionResults[]> {
  const pool = { address, abi: cvStrategyAbi } as const;
  const contracts = [{ ...pool, functionName: "totalPointsActivated" }] as {
    address: Address;
    abi: typeof cvStrategyAbi;
    functionName:
      | "totalPointsActivated"
      | "calculateProposalConviction"
      | "getProposal"
      | "calculateThreshold";
    args?: readonly [bigint];
  }[];
  const proposals = new Map<bigint, number>();
  const thresholds = new Map<bigint, number>();

  for (const { proposalNumber, requestedAmount, readThreshold } of batch) {
    if (!proposals.has(proposalNumber)) {
      proposals.set(proposalNumber, contracts.length);
      contracts.push(
        {
          ...pool,
          functionName: "calculateProposalConviction",
          args: [proposalNumber],
        },
        { ...pool, functionName: "getProposal", args: [proposalNumber] },
      );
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
    const proposalIndex = proposals.get(listener.proposalNumber)!;
    const thresholdIndex = thresholds.get(listener.requestedAmount);
    return {
      conviction: results[proposalIndex],
      proposal: results[proposalIndex + 1],
      totalPoints: results[0],
      stableThreshold:
        listener.readThreshold && thresholdIndex != null ?
          results[thresholdIndex]
        : undefined,
    };
  });
}

const pools = new Map<string, ReturnType<typeof createPoolReader>>();

function createPoolReader(address: Address) {
  const listeners = new Set<Listener>();
  let timer: number | undefined;
  let inFlight = false;
  let refreshRequested = false;

  async function refresh() {
    timer = undefined;
    if (document.visibilityState !== "visible" || !listeners.size) return;

    inFlight = true;
    refreshRequested = false;

    const batch = [...listeners];
    const client = batch[0].client;
    try {
      const results = await readPoolConvictions(client, address, batch);
      batch.forEach((listener, index) => {
        if (listeners.has(listener)) listener.onResults(results[index]);
      });
    } finally {
      inFlight = false;
      schedule(refreshRequested ? 0 : REFRESH_INTERVAL_MS);
    }
  }

  function schedule(delay: number) {
    window.clearTimeout(timer);
    timer = undefined;
    if (!inFlight && listeners.size && document.visibilityState === "visible") {
      timer = window.setTimeout(() => void refresh(), delay);
    }
  }

  function requestRefresh() {
    if (document.visibilityState === "visible") refreshRequested = true;
    schedule(0);
  }

  return { listeners, requestRefresh };
}

export function subscribePoolConviction(
  chainId: number,
  address: Address,
  listener: Listener,
) {
  const key = `${chainId}:${address.toLowerCase()}`;
  let reader = pools.get(key);
  if (!reader) {
    reader = createPoolReader(address);
    pools.set(key, reader);
    document.addEventListener("visibilitychange", reader.requestRefresh);
  }

  const pool = reader;
  pool.listeners.add(listener);
  pool.requestRefresh();
  return {
    refresh: pool.requestRefresh,
    unsubscribe() {
      pool.listeners.delete(listener);
      if (pool.listeners.size === 0) {
        document.removeEventListener("visibilitychange", pool.requestRefresh);
        pools.delete(key);
        pool.requestRefresh();
      }
    },
  };
}
