import { Address, Hex, encodeFunctionData, erc20Abi } from "viem";
import { increaseAllowanceAbi } from "./allowance";

export type AtomicCall = { to: Address; data: Hex; value?: bigint };
export type AtomicCapability = { atomic?: { status?: string } } | undefined;
export type PendingAtomicBatch = {
  account: Address;
  chainId: number;
  id?: string;
  phase: "submitting" | "pending" | "unknown";
  submittedAt: number;
  context?: Record<string, string>;
};

export const atomicBatchKey = (
  chainId: number,
  account: Address,
  intent: string,
) => `gardens:eip5792:${chainId}:${account.toLowerCase()}:${intent}`;

export function readPendingBatch(
  storage: Pick<Storage, "getItem">,
  key: string,
): PendingAtomicBatch | undefined {
  try {
    const raw = storage.getItem(key);
    if (!raw) return undefined;
    const value = JSON.parse(raw) as PendingAtomicBatch;
    return (
        value &&
          typeof value.account === "string" &&
          typeof value.chainId === "number" &&
          typeof value.submittedAt === "number" &&
          (value.phase === "submitting" ||
            value.phase === "pending" ||
            value.phase === "unknown")
      ) ?
        value
      : undefined;
  } catch {
    return undefined;
  }
}

export function classifyCallsStatus(result: {
  status?: string;
  receipts?: { status: string }[];
}): "pending" | "success" | "failure" {
  if (result.status === "pending" || result.status == null) return "pending";
  if (
    result.status !== "success" ||
    !result.receipts?.length ||
    result.receipts.some((receipt) => receipt.status !== "success")
  )
    return "failure";
  return "success";
}

export const supportsAtomicCalls = (capabilities: AtomicCapability) =>
  capabilities?.atomic?.status === "supported" ||
  capabilities?.atomic?.status === "ready";

export function buildAllowanceCalls({
  token,
  spender,
  amount,
  shortfall,
  action,
}: {
  token: Address;
  spender: Address;
  amount: bigint;
  shortfall: bigint;
  action: "approve" | "increase" | "reset-and-approve";
}): AtomicCall[] {
  if (action === "increase")
    return [
      {
        to: token,
        data: encodeFunctionData({
          abi: increaseAllowanceAbi,
          functionName: "increaseAllowance",
          args: [spender, shortfall],
        }),
      },
    ];
  return [
    ...(action === "reset-and-approve" ?
      [
        {
          to: token,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [spender, 0n],
          }),
        },
      ]
    : []),
    {
      to: token,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [spender, amount],
      }),
    },
  ];
}

export const buildAllowanceBatchCalls = (
  allowance: Parameters<typeof buildAllowanceCalls>[0],
  action: AtomicCall,
): AtomicCall[] => [...buildAllowanceCalls(allowance), action];

export function isExplicitUserRejection(error: unknown): boolean {
  if (error == null || typeof error !== "object") return false;
  const candidate = error as { code?: number; cause?: unknown };
  return candidate.code === 4001 || isExplicitUserRejection(candidate.cause);
}
