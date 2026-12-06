import { describe, expect, it } from "vitest";
import { decodeFunctionData, erc20Abi } from "viem";
import {
  atomicBatchKey,
  buildAllowanceBatchCalls,
  buildAllowanceCalls,
  classifyCallsStatus,
  isExplicitUserRejection,
  readPendingBatch,
  supportsAtomicCalls,
} from "./atomicBatch";
import { increaseAllowanceAbi } from "./allowance";

const token = "0x0000000000000000000000000000000000000001" as const;
const spender = "0x0000000000000000000000000000000000000002" as const;

describe("atomic call eligibility", () => {
  it("uses only supported or ready atomic capability", () => {
    expect(supportsAtomicCalls({ atomic: { status: "supported" } })).toBe(true);
    expect(supportsAtomicCalls({ atomic: { status: "ready" } })).toBe(true);
    expect(supportsAtomicCalls({ atomic: { status: "unsupported" } })).toBe(
      false,
    );
    expect(supportsAtomicCalls(undefined)).toBe(false);
  });

  it("keeps a rejected request distinct from an uncertain error", () => {
    expect(isExplicitUserRejection({ cause: { code: 4001 } })).toBe(true);
    expect(isExplicitUserRejection({ code: -32000 })).toBe(false);
  });

  it("restores a pending batch ID after a reload", () => {
    const key = atomicBatchKey(1, token, "register:community");
    const pending = {
      account: token,
      chainId: 1,
      id: "0xbatch",
      phase: "pending",
      submittedAt: 123,
    };
    const storage = {
      getItem: (requested: string) =>
        requested === key ? JSON.stringify(pending) : null,
    };
    expect(readPendingBatch(storage, key)).toEqual(pending);
    expect(readPendingBatch(storage, `${key}:other`)).toBeUndefined();
  });

  it("keeps an unknown submission without an ID for duplicate prevention", () => {
    const pending = {
      account: token,
      chainId: 1,
      phase: "unknown",
      submittedAt: 123,
    };
    expect(
      readPendingBatch({ getItem: () => JSON.stringify(pending) }, "key"),
    ).toEqual(pending);
  });

  it("requires every call receipt to succeed", () => {
    expect(classifyCallsStatus({ status: "pending" })).toBe("pending");
    expect(
      classifyCallsStatus({
        status: "success",
        receipts: [{ status: "success" }, { status: "success" }],
      }),
    ).toBe("success");
    expect(
      classifyCallsStatus({
        status: "success",
        receipts: [{ status: "success" }, { status: "reverted" }],
      }),
    ).toBe("failure");
    expect(classifyCallsStatus({ status: "success", receipts: [] })).toBe(
      "failure",
    );
  });
});

describe("allowance batch ordering", () => {
  it("increases only the shortfall before the action", () => {
    const [call] = buildAllowanceCalls({
      token,
      spender,
      amount: 100n,
      shortfall: 40n,
      action: "increase",
    });
    expect(
      decodeFunctionData({ abi: increaseAllowanceAbi, data: call.data }),
    ).toMatchObject({
      functionName: "increaseAllowance",
      args: [spender, 40n],
    });
  });

  it("resets before approving the target amount", () => {
    const calls = buildAllowanceCalls({
      token,
      spender,
      amount: 100n,
      shortfall: 40n,
      action: "reset-and-approve",
    });
    expect(calls).toHaveLength(2);
    expect(
      decodeFunctionData({ abi: erc20Abi, data: calls[0].data }),
    ).toMatchObject({ functionName: "approve", args: [spender, 0n] });
    expect(
      decodeFunctionData({ abi: erc20Abi, data: calls[1].data }),
    ).toMatchObject({ functionName: "approve", args: [spender, 100n] });
  });

  it("places the registration or stake action after every allowance call", () => {
    const action = { to: spender, data: "0x1234" as const };
    const calls = buildAllowanceBatchCalls(
      {
        token,
        spender,
        amount: 100n,
        shortfall: 40n,
        action: "reset-and-approve",
      },
      action,
    );
    expect(calls).toHaveLength(3);
    expect(calls[2]).toBe(action);
  });
});
