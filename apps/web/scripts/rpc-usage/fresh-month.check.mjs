import assert from "node:assert/strict";
import test from "node:test";
import { projectFreshMonth } from "./fresh-month.mjs";

// Public pool 94, 30 seconds per browser after settling. Daily volumes below
// are test inputs. The fresh-month CLI accepts measured account traffic.
const cohort = {
  name: "pool-94",
  dailyCU: 8_000_000,
  testedShare: 1,
  before: { seconds: 30, calls: { eth_call: 1200, eth_blockNumber: 54 } },
  after: { seconds: 30, calls: { eth_call: 28 } },
};
const scenario = {
  baselineDailyCU: 8_650_000,
  addedDailyCU: 50_000,
  cohorts: [cohort],
};

test("projects a full 31-day month with untouched traffic and a reserve for server reads", () => {
  const result = projectFreshMonth(scenario);
  assert.equal(result.cohorts[0].beforeCU, 31_740);
  assert.equal(result.cohorts[0].afterCU, 728);
  assert.equal(result.unmodeledDailyCU, 650_000);
  assert.equal(result.projectedCU, 27_388_217);
  assert.equal(result.status, "passed");
});

test("carries unverified traffic at full cost and fails if the budget is exceeded", () => {
  const result = projectFreshMonth({
    ...scenario,
    cohorts: [{ ...cohort, testedShare: 0.95 }],
  });
  assert.equal(result.unmodeledDailyCU, 1_050_000);
  assert.equal(result.status, "over-limit");
});

test("rejects overlapping traffic, unequal windows, and unpriced methods", () => {
  assert.throws(
    () => projectFreshMonth({ ...scenario, cohorts: [cohort, cohort] }),
    /named once/,
  );
  assert.throws(
    () =>
      projectFreshMonth({
        ...scenario,
        cohorts: [{ ...cohort, dailyCU: 9_000_000 }],
      }),
    /exceed the account baseline/,
  );
  assert.throws(
    () =>
      projectFreshMonth({
        ...scenario,
        cohorts: [{ ...cohort, after: { ...cohort.after, seconds: 20 } }],
      }),
    /equally long/,
  );
  assert.throws(
    () =>
      projectFreshMonth({
        ...scenario,
        cohorts: [
          { ...cohort, after: { ...cohort.after, calls: { newMethod: 1 } } },
        ],
      }),
    /Missing CU price/,
  );
});
