import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { fetchAlchemyUsage, forecastAlchemyUsage } from "./forecast.mjs";

const output =
  process.env.RPC_USAGE_REPORT_DIR ?? "../../test-results/alchemy-usage";

let report;
try {
  report = forecastAlchemyUsage(
    await fetchAlchemyUsage(process.env.ALCHEMY_ACCESS_KEY),
  );
} catch (error) {
  report = { status: "unavailable", error: error.message };
}

await mkdir(output, { recursive: true });
const json = JSON.stringify(report, null, 2) + "\n";
await writeFile(`${output}/forecast.json`, json);
console.log(json);

const summary = [
  "## Gardens Alchemy usage and projection",
  "",
  `**${report.status}**`,
];
if (report.status !== "unavailable") {
  summary.push(
    "",
    "| Actual used | Projected month end | Full month at last 24h rate | Target |",
    "| ---: | ---: | ---: | ---: |",
    "| " +
      [
        report.usedCU,
        report.projectedMonthEndCU,
        report.recentFullMonthRunRateCU,
        report.thresholdCU,
      ]
        .map((value) => value.toLocaleString("en-US") + " CU")
        .join(" | ") +
      " |",
    "",
    `Alchemy account, all apps, observed ${report.asOf}.`,
    "The month-end projection uses the highest of the month-to-date, seven-day, and 24-hour rates.",
    "The full-month run rate uses the latest 24 complete hours. Both figures reflect deployed traffic.",
  );
}
if (process.env.GITHUB_STEP_SUMMARY) {
  await appendFile(process.env.GITHUB_STEP_SUMMARY, summary.join("\n") + "\n");
}
if (report.status === "unavailable") process.exitCode = 1;
