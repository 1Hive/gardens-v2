import type { Address } from "viem";

export type TribunalReminder = {
  chainId: number;
  chainName: string;
  dispute: {
    id: string;
    createdAt: string;
    proposal: {
      id: string;
      proposalNumber: string;
      metadata: { title: string | null } | null;
      strategy: { id: string; registryCommunity: { id: string } };
    };
  };
  defaultRuling: number;
  timeoutSeconds: number;
  tribunal: Address;
  owners: readonly Address[];
};

export type TribunalReminderSnapshot = {
  reminders: TribunalReminder[];
  availableChains: number[];
};
