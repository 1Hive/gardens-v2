import assert from "node:assert/strict";
import test from "node:test";
import { fetchAlchemyUsage, forecastAlchemyUsage, HOUR } from "./forecast.mjs";

const start = Date.UTC(2026, 11, 1);
const end = Date.UTC(2027, 0, 1);
const observed = start + 96 * HOUR + 5 * 60_000;
const latestHour = start + 96 * HOUR;
const iso = (stamp) => new Date(stamp).toISOString();
const quantity = (amount) => ({
  amount: String(amount),
  unit: "ALCHEMY_COMPUTE_UNIT",
});

function fixture(usedCU = 500_000) {
  return {
    summary: {
      billingPeriod: { startTime: iso(start), endTime: iso(end) },
      totals: { monthToDate: quantity(usedCU), last7Days: quantity(950_000) },
      freshness: { dataThrough: iso(observed) },
    },
    hourly: {
      query: {
        startTime: iso(latestHour - 24 * HOUR),
        endTime: iso(latestHour),
        granularity: "hour",
        products: ["SUPERNODE_CU"],
        metrics: ["amount"],
      },
      freshness: { dataThrough: iso(latestHour) },
      data: Array.from({ length: 24 }, (_, i) => ({
        ...quantity(7000),
        startTime: iso(latestHour + (i - 24) * HOUR),
        endTime: iso(latestHour + (i - 23) * HOUR),
        isPartial: false,
      })),
    },
  };
}

test("uses the highest observed hourly rate and reports the separate 24-hour run rate", () => {
  const forecast = forecastAlchemyUsage(fixture(), observed);
  assert.equal(forecast.ratesCUPerHour.last24Hours, 7000);
  assert.equal(
    forecast.projectedMonthEndCU,
    Math.ceil(500_000 + (7000 * (end - observed)) / HOUR),
  );
  assert.equal(forecast.recentFullMonthRunRateCU, 7000 * 744);
  assert.equal(forecast.status, "reported");
});

test("reports high live usage without applying a budget check", () => {
  const forecast = forecastAlchemyUsage(fixture(50_000_000), observed);
  assert.equal(forecast.status, "reported");
  assert.equal(forecast.usedCU, 50_000_000);
  assert.ok(forecast.projectedMonthEndCU >= forecast.usedCU);
  assert.equal(Object.hasOwn(forecast, "thresholdCU"), false);
});

test("rejects stale, filtered, partial, duplicate, and USD-valued data", () => {
  assert.throws(
    () => forecastAlchemyUsage(fixture(), observed + 25 * HOUR),
    /stale/,
  );
  for (const [mutate, message] of [
    [
      (x) => {
        x.hourly.query.filters = { appIds: ["client"] };
      },
      /all Alchemy apps/,
    ],
    [
      (x) => {
        x.hourly.data[0].isPartial = true;
      },
      /partial/,
    ],
    [
      (x) => {
        x.hourly.data[1] = x.hourly.data[0];
      },
      /duplicate/,
    ],
    [
      (x) => {
        x.summary.totals.monthToDate.unit = "USD";
      },
      /compute units/,
    ],
  ]) {
    const input = fixture();
    mutate(input);
    assert.throws(() => forecastAlchemyUsage(input, observed), message);
  }
});

test("queries the latest 24 complete hours and rejects malformed or denied responses without leaking them", async () => {
  const data = fixture();
  const fetcher = async (url, opts) => {
    assert.equal(opts.redirect, "error");
    if (url.endsWith("/summary")) return Response.json({ data: data.summary });
    assert.deepEqual(JSON.parse(opts.body), data.hourly.query);
    return Response.json({ data: data.hourly });
  };
  assert.deepEqual(await fetchAlchemyUsage("fixture-key", fetcher), data);
  await assert.rejects(
    () =>
      fetchAlchemyUsage(
        "fixture-key",
        async () =>
          new Response("fixture-key should never be exposed", { status: 403 }),
      ),
    /^Error: Alchemy summary returned HTTP 403$/,
  );
});
