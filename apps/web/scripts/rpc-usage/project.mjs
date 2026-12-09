import { readFile } from "node:fs/promises";
import { projectFreshMonth } from "./fresh-month.mjs";

if (!process.argv[2])
  throw new Error("Provide the path to a fresh-month scenario JSON file");
const input = JSON.parse(await readFile(process.argv[2], "utf8"));
const report = projectFreshMonth(input);
console.log(JSON.stringify(report, null, 2));
if (report.status !== "passed") process.exitCode = 1;
