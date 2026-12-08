import { unstable_cache } from "next/cache";
import { isAddress, type Address } from "viem";
import { gnosis } from "viem/chains";
import { chainConfigMap, type ChainData } from "@/configs/chains";
import { queryByChain } from "@/providers/queryByChain";
import { getDisplayReadClient } from "@/services/displayReadClient";
import type {
  TribunalReminder,
  TribunalReminderSnapshot,
} from "@/services/tribunalReminders";
import { safeABI } from "@/src/customAbis";

const QUERY = `
  query TribunalReminders {
    proposalDisputes(first: 1000, where: { status: 0, proposal_: { proposalStatus: 5 } }) {
      id disputeId createdAt
      proposal {
        id proposalNumber metadata { title }
        strategy { id registryCommunity { id } }
        arbitrableConfig { tribunalSafe defaultRuling defaultRulingTimeout }
      }
    }
  }
`;

type IndexedDispute = TribunalReminder["dispute"] & {
  disputeId: string;
  proposal: {
    arbitrableConfig: {
      tribunalSafe: string;
      defaultRuling: string;
      defaultRulingTimeout: string;
    } | null;
  } & TribunalReminder["dispute"]["proposal"];
};

async function readChainReminders(chain: ChainData) {
  const options = { fetchOptions: { signal: AbortSignal.timeout(5000) } };
  let result = await queryByChain<{ proposalDisputes: IndexedDispute[] }>(
    chain,
    QUERY,
    {},
    options,
  ).catch(() => undefined);
  if ((!result?.data || result.error) && chain.publishedSubgraphUrl) {
    result = await queryByChain<{ proposalDisputes: IndexedDispute[] }>(
      chain,
      QUERY,
      {},
      { fetchOptions: { signal: AbortSignal.timeout(5000) } },
      true,
    ).catch(() => undefined);
  }
  if (!result?.data || result.error)
    throw new Error("Tribunal index unavailable");

  const now = Date.now() / 1000;
  const pending = result.data.proposalDisputes.flatMap((dispute) => {
    const { arbitrableConfig: config, ...proposal } = dispute.proposal;
    if (!config) return [];
    const timeoutSeconds = Number(config.defaultRulingTimeout);
    const deadline = Number(dispute.createdAt) + timeoutSeconds + 1;
    const disputeId = Number(dispute.disputeId);
    const tribunal =
      chain.id === gnosis.id && disputeId >= 62 && disputeId <= 69 ?
        "0xD8a63B2F234b487cEAddc422C8246adD2C814203"
      : config.tribunalSafe;
    if (!isAddress(tribunal) || !Number.isFinite(deadline) || deadline <= now)
      return [];
    return [
      {
        chainId: chain.id,
        chainName: chain.name,
        dispute: { id: dispute.id, createdAt: dispute.createdAt, proposal },
        defaultRuling: Number(config.defaultRuling),
        timeoutSeconds,
        tribunal: tribunal.toLowerCase() as Address,
      },
    ];
  });
  if (!pending.length) return [];
  const client = getDisplayReadClient(chain.id);
  const safes = [...new Set(pending.map(({ tribunal }) => tribunal))];
  const contracts = safes.map(
    (address) =>
      ({
        address,
        abi: safeABI,
        functionName: "getOwners",
        args: [],
      }) as const,
  );
  const owners =
    client.chain?.contracts?.multicall3 ?
      (await client.multicall({ contracts, allowFailure: true })).map(
        (response) => (response.status === "success" ? response.result : []),
      )
    : await Promise.all(
        contracts.map((contract) =>
          client.readContract(contract).catch(() => []),
        ),
      );
  return pending.map((record) => ({
    ...record,
    owners: owners[safes.indexOf(record.tribunal)],
  }));
}

const readSnapshot = unstable_cache(
  async (testnet: boolean): Promise<TribunalReminderSnapshot> => {
    const chains = Object.values(chainConfigMap).filter(
      (chain) => Boolean(chain.isTestnet) === testnet,
    );
    const result = await Promise.allSettled(chains.map(readChainReminders));
    const availableChains = chains
      .filter((_, index) => result[index].status === "fulfilled")
      .map(({ id }) => id);
    if (!availableChains.length)
      throw new Error("Tribunal snapshots unavailable");
    return {
      availableChains,
      reminders: result.flatMap((row) =>
        row.status === "fulfilled" ? row.value : [],
      ),
    };
  },
  ["tribunal-reminder-snapshot-v1"],
  { revalidate: 60 },
);

export async function GET(request: Request) {
  try {
    const snapshot = await readSnapshot(
      new URL(request.url).searchParams.get("testnet") === "1",
    );
    return Response.json(snapshot, {
      headers: { "Cache-Control": "public, s-maxage=60" },
    });
  } catch {
    return new Response(null, { status: 503 });
  }
}
