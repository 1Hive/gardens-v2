import { describe, expect, it } from "vitest";
import { projectConviction } from "./projectConviction";

describe("projectConviction", () => {
  it("matches the Celo contract for growing conviction on pool 94 proposal 58 at block 84737933", () => {
    expect(
      projectConviction(
        1000n,
        695130122034500536372251716n,
        200000000000000000000000n,
        9998930n,
      ),
    ).toBe(814269939147155916813170188n);
  });

  it("matches the Celo contract after stake is removed from proposal 59", () => {
    expect(
      projectConviction(1000n, 971522494348154521193245590n, 0n, 9998930n),
    ).toBe(872932905584184075099195196n);
  });

  it("keeps the recorded conviction at or before the snapshot block", () => {
    expect(projectConviction(0n, 123n, 456n, 9998930n)).toBe(123n);
    expect(projectConviction(-1n, 123n, 456n, 9998930n)).toBe(123n);
  });
});
