import assert from "node:assert/strict";
import { MONTHLY_LIMIT_CU } from "./forecast.mjs";

// https://www.alchemy.com/docs/reference/compute-unit-costs
const COST_CU = { eth_blockNumber: 10, eth_call: 26, eth_getCode: 20 };
const DAYS = 31;

function cuForTrace(calls) {
  return Object.entries(calls).reduce((total, [method, count]) => {
    assert.ok(Object.hasOwn(COST_CU, method), `Missing CU price for ${method}`);
    assert.ok(
      Number.isSafeInteger(count) && count >= 0,
      "Invalid method count",
    );
    return total + count * COST_CU[method];
  }, 0);
}

export function projectFreshMonth({ baselineDailyCU, addedDailyCU, cohorts }) {
  assert.ok(
    Number.isSafeInteger(baselineDailyCU) && baselineDailyCU > 0,
    "Invalid daily baseline",
  );
  assert.ok(
    Number.isSafeInteger(addedDailyCU) && addedDailyCU >= 0,
    "Invalid allowance for added traffic",
  );
  assert.ok(
    Array.isArray(cohorts) && cohorts.length > 0,
    "Missing tested traffic cohorts",
  );

  const names = new Set();
  let eligibleDailyCU = 0;
  let savedDailyCU = 0;
  let modeledDailyCU = 0;
  const projections = cohorts.map(
    ({ name, dailyCU, testedShare, before, after }) => {
      assert.ok(
        name && !names.has(name),
        "Each traffic cohort must be named once",
      );
      names.add(name);
      assert.ok(
        Number.isSafeInteger(dailyCU) && dailyCU >= 0,
        "Invalid cohort baseline",
      );
      assert.ok(
        Number.isFinite(testedShare) && testedShare >= 0 && testedShare <= 1,
        "Tested share must be between 0 and 1",
      );
      assert.ok(
        Number.isSafeInteger(before.seconds) &&
          before.seconds > 0 &&
          before.seconds === after.seconds,
        "Use equally long before and after traces",
      );

      const beforeCU = cuForTrace(before.calls);
      const afterCU = cuForTrace(after.calls);
      assert.ok(beforeCU > 0, "Missing test baseline");

      const testedDailyCU = dailyCU * testedShare;
      const dailySavings = testedDailyCU * (1 - afterCU / beforeCU);
      eligibleDailyCU += dailyCU;
      modeledDailyCU += testedDailyCU;
      savedDailyCU += dailySavings;
      return { name, beforeCU, afterCU, dailyCU, testedShare, dailySavings };
    },
  );
  assert.ok(
    eligibleDailyCU <= baselineDailyCU,
    "Cohorts overlap or exceed the account baseline",
  );

  const projectedCU = Math.ceil(
    (baselineDailyCU - savedDailyCU + addedDailyCU) * DAYS,
  );
  return {
    status: projectedCU < MONTHLY_LIMIT_CU ? "passed" : "over-limit",
    days: DAYS,
    baselineCU: baselineDailyCU * DAYS,
    projectedCU,
    limitCU: MONTHLY_LIMIT_CU,
    headroomCU: MONTHLY_LIMIT_CU - projectedCU,
    unmodeledDailyCU: baselineDailyCU - modeledDailyCU,
    addedDailyCU,
    cohorts: projections,
  };
}
