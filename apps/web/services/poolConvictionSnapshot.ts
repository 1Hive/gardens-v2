export const POOL_CONVICTION_UPDATED = "convictionSnapshotUpdated";
export const POOL_CONVICTION_INVALIDATED = "convictionSnapshotInvalidated";

export type IndexedConvictionProposal = {
  proposalNumber: string;
  blockLast: string;
  convictionLast: string;
  stakedAmount: string;
  requestedAmount: string;
  proposalStatus: string;
};
export type PoolConvictionSnapshot = {
  blockNumber: number;
  blockTimestamp: number;
  readAt: number;
  blockTime: number;
  isEnabled: boolean;
  decay: string;
  totalPoints: string;
  proposals: Partial<
    Record<
      string,
      IndexedConvictionProposal & {
        threshold?: string;
        stableThreshold?: string;
      }
    >
  >;
};
