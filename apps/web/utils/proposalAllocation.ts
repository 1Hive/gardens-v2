import { Address, parseAbi, PublicClient } from "viem";
import { cvStrategyAbi } from "../src/generated";

const voterStakeAbi = parseAbi([
  "function totalVoterStakePct(address voter) view returns (uint256)",
  "function voterStakedProposals(address voter, uint256 index) view returns (uint256)",
]);

// The legacy public getter has the same static prefix across older strategies.
const legacyProposalAbi = parseAbi([
  "function proposals(uint256 id) view returns (uint256, uint256, uint256, uint256, address, address, address, uint256, uint8)",
]);

const stakePageSize = 16;
type AllocationReadClient = Pick<
  PublicClient,
  "getBlockNumber" | "readContract" | "multicall"
>;

export const canEditProposalSupport = (status: number) =>
  status === 1 || status === 5; // Active or disputed

export const canReleaseProposalSupport = (status: number) =>
  status === 0 || status === 3 || status === 4 || status === 6;

export async function readProposalAllocation(
  client: AllocationReadClient,
  address: Address,
  voter: Address,
  editedProposals: bigint[] = [],
) {
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const total = await client.readContract({
    address,
    abi: voterStakeAbi,
    functionName: "totalVoterStakePct",
    args: [voter],
    blockNumber,
  });
  const stakes = new Map<bigint, bigint>();
  let counted = 0n;

  // The contract exposes the voter array by index. The aggregate lets us stop
  // once all live stake is accounted for and detect an incomplete RPC read.
  for (let offset = 0; counted < total; offset += stakePageSize) {
    const entries = await client.multicall({
      blockNumber,
      contracts: Array.from({ length: stakePageSize }, (_, index) => ({
        address,
        abi: voterStakeAbi,
        functionName: "voterStakedProposals" as const,
        args: [voter, BigInt(offset + index)] as const,
      })),
    });
    const proposalIds: bigint[] = [];
    for (const entry of entries) {
      if (entry.status === "failure") break;
      proposalIds.push(entry.result);
    }
    if (proposalIds.length === 0) break;
    const amounts = await client.multicall({
      blockNumber,
      allowFailure: false,
      contracts: proposalIds.map((proposalId) => ({
        address,
        abi: cvStrategyAbi,
        functionName: "getProposalVoterStake" as const,
        args: [proposalId, voter] as const,
      })),
    });

    for (const [index, proposalId] of proposalIds.entries()) {
      const amount = amounts[index];
      if (amount > 0n && !stakes.has(proposalId)) {
        stakes.set(proposalId, amount);
        counted += amount;
      }
    }
    if (proposalIds.length < stakePageSize) break;
  }
  if (counted !== total) {
    throw new Error("Could not account for all on-chain voting support.");
  }

  const proposalIds = [...new Set([...stakes.keys(), ...editedProposals])];
  const statuses = new Map<bigint, number>();
  if (proposalIds.length === 0) return { blockNumber, stakes, statuses };

  const proposals = await client.multicall({
    blockNumber,
    contracts: proposalIds.map((proposalId) => ({
      address,
      abi: cvStrategyAbi,
      functionName: "getProposal" as const,
      args: [proposalId] as const,
    })),
  });
  const legacyIds = proposalIds.filter((id, index) => {
    const proposal = proposals[index];
    if (proposal.status === "failure") return true;
    statuses.set(id, proposal.result[5]);
    return false;
  });
  if (legacyIds.length > 0) {
    const legacyProposals = await client.multicall({
      blockNumber,
      allowFailure: false,
      contracts: legacyIds.map((proposalId) => ({
        address,
        abi: legacyProposalAbi,
        functionName: "proposals" as const,
        args: [proposalId] as const,
      })),
    });
    legacyIds.forEach((id, index) =>
      statuses.set(id, legacyProposals[index][8]),
    );
  }

  return { blockNumber, stakes, statuses };
}

export type ProposalAllocation = Awaited<
  ReturnType<typeof readProposalAllocation>
>;

export function planProposalAllocation(
  { stakes, statuses }: ProposalAllocation,
  edits: Map<bigint, bigint>,
) {
  const targets = new Map(edits);
  for (const [proposalId, stake] of stakes) {
    const status = statuses.get(proposalId);
    if (status != null && canReleaseProposalSupport(status)) {
      targets.set(proposalId, 0n);
    } else if (!targets.has(proposalId)) {
      targets.set(proposalId, stake);
    }
  }

  let total = 0n;
  const deltas = [];
  for (const [proposalId, amount] of targets) {
    total += amount;
    const deltaSupport = amount - (stakes.get(proposalId) ?? 0n);
    if (deltaSupport !== 0n) deltas.push({ proposalId, deltaSupport });
  }
  return { total, targets, deltas };
}
