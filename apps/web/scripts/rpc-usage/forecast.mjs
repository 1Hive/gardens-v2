import assert from "node:assert/strict";

export const MONTHLY_LIMIT_CU = 36_000_000;
export const HOUR = 3_600_000;
const PRODUCT = "SUPERNODE_CU";
const UNIT = "ALCHEMY_COMPUTE_UNIT";
const BASE = "https://admin-api.alchemy.com/v1/usage";

function time(value) {
  assert.equal(typeof value, "string", "Alchemy timestamp is missing");
  const parsed = Date.parse(value);
  assert.ok(Number.isFinite(parsed), "Alchemy timestamp is invalid");
  return parsed;
}

function amount(row) {
  assert.equal(row?.unit, UNIT, "Expected Alchemy compute units");
  assert.ok(
    typeof row.amount === "string" && /^\d+$/.test(row.amount),
    "Invalid CU amount",
  );
  const cu = Number(row.amount);
  assert.ok(Number.isSafeInteger(cu), "CU amount exceeds safe precision");
  return cu;
}

export async function fetchAlchemyUsage(accessKey, fetcher = fetch) {
  assert.ok(accessKey?.trim(), "Set the server-side ALCHEMY_ACCESS_KEY");
  async function request(path, query) {
    let response;
    try {
      response = await fetcher(`${BASE}/${path}`, {
        method: query ? "POST" : "GET",
        headers: {
          Authorization: `Bearer ${accessKey}`,
          ...(query && { "Content-Type": "application/json" }),
        },
        ...(query && { body: JSON.stringify(query) }),
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new Error(`Alchemy ${path} request failed`);
    }
    if (!response.ok)
      throw new Error(`Alchemy ${path} returned HTTP ${response.status}`);
    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new Error(`Alchemy ${path} returned invalid JSON`);
    }
    assert.ok(
      payload?.data && typeof payload.data === "object",
      "Alchemy usage data is missing",
    );
    return payload.data;
  }

  const summary = await request("summary");
  const end = Math.floor(time(summary.freshness?.dataThrough) / HOUR) * HOUR;
  const hourly = await request("time-series", {
    startTime: new Date(end - 24 * HOUR).toISOString(),
    endTime: new Date(end).toISOString(),
    granularity: "hour",
    products: [PRODUCT],
    metrics: ["amount"],
  });
  // The ungrouped 24-hour request must be complete regardless of provider pagination.
  return { summary, hourly };
}

export function forecastAlchemyUsage({ summary, hourly }, now = Date.now()) {
  const period = summary?.billingPeriod;
  const start = time(period?.startTime);
  const end = time(period?.endTime);
  const observed = time(summary?.freshness?.dataThrough);
  assert.ok(
    start < observed &&
      observed <= now &&
      now < end &&
      now - observed < 24 * HOUR,
    "Alchemy summary is stale or outside the current billing period",
  );

  const query = hourly?.query;
  assert.equal(query?.granularity, "hour", "Hourly Alchemy data is required");
  assert.deepEqual(
    query.products,
    [PRODUCT],
    "Unexpected Alchemy product scope",
  );
  assert.deepEqual(query.metrics, ["amount"], "Unexpected Alchemy metric");
  assert.ok(
    !query.groupBy?.length && !Object.keys(query.filters ?? {}).length,
    "Live forecast must cover all Alchemy apps",
  );
  const windowStart = time(query.startTime);
  const windowEnd = time(query.endTime);
  assert.ok(
    windowEnd - windowStart === 24 * HOUR &&
      windowEnd === Math.floor(observed / HOUR) * HOUR &&
      time(hourly.freshness?.dataThrough) >= windowEnd,
    "Expected the latest 24 complete hours",
  );
  assert.ok(
    Array.isArray(hourly.data) && hourly.data.length === 24 && !hourly.cursor,
    "Alchemy hour count is incomplete",
  );

  const buckets = [...hourly.data].sort(
    (a, b) => time(a.startTime) - time(b.startTime),
  );
  const last24HoursCU = buckets.reduce((total, row, index) => {
    const bucketStart = windowStart + index * HOUR;
    assert.ok(
      row.isPartial === false &&
        !Object.keys(row.dimensions ?? {}).length &&
        time(row.startTime) === bucketStart &&
        time(row.endTime) === bucketStart + HOUR,
      "Alchemy hourly buckets contain a partial interval, gap, or duplicate",
    );
    return total + amount(row);
  }, 0);
  const usedCU = amount(summary.totals.monthToDate);
  const ratesCUPerHour = {
    monthToDate: usedCU / ((observed - start) / HOUR),
    lastSevenDays: amount(summary.totals.last7Days) / 168,
    last24Hours: last24HoursCU / 24,
  };
  const billingPeriodHours = (end - start) / HOUR;
  const projectedMonthEndCU = Math.ceil(
    usedCU +
      (Math.max(...Object.values(ratesCUPerHour)) * (end - observed)) / HOUR,
  );

  return {
    status: projectedMonthEndCU < MONTHLY_LIMIT_CU ? "passed" : "over-limit",
    source: "alchemy-admin-api",
    scope: "all-apps",
    asOf: new Date(observed).toISOString(),
    billingPeriod: period,
    billingPeriodHours,
    usedCU,
    last24HoursCU,
    ratesCUPerHour,
    projectedMonthEndCU,
    recentFullMonthRunRateCU: Math.ceil(
      ratesCUPerHour.last24Hours * billingPeriodHours,
    ),
    thresholdCU: MONTHLY_LIMIT_CU,
    headroomCU: MONTHLY_LIMIT_CU - projectedMonthEndCU,
    alreadyOverLimit: usedCU >= MONTHLY_LIMIT_CU,
  };
}
