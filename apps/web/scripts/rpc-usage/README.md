# Gardens RPC usage

## Fresh-month projection

Run `pnpm rpc:project /path/to/scenario.json` from `apps/web`. The command
prices before and after RPC traces for identical workloads and projects a full
31-day month against the 36M CU target. An over-budget projection exits with
status 1.

Set `baselineDailyCU` to a full day of ungrouped Alchemy usage across all apps.
Use `cohorts` to describe disjoint slices of that baseline. Each cohort needs a
unique `name`, its measured `dailyCU`, the `testedShare` of those credits that
the browser workload represents, and `before` and `after` objects containing
`seconds` and `calls` (counts grouped by RPC method). Credits outside the
tested share keep their original cost. Set `addedDailyCU` to cover new traffic
outside the browser trace, such as server-side threshold reads. Keep the account
usage inputs local.

## Live usage

Run `node --env-file=.env scripts/rpc-usage/live.mjs` from `apps/web` with
`ALCHEMY_ACCESS_KEY` in the server-side environment. The report shows actual
month-to-date usage, the projected month end, and the latest 24 hours extrapolated
to a full month. The live job succeeds when it can retrieve and validate the
usage data. The 36M CU check runs only for the fresh-month projection.
GitHub Actions runs the live report from `main` when the repository's
`ALCHEMY_ACCESS_KEY` secret is configured.

Run `pnpm test:rpc:forecast` for the offline calculation regressions. The web
unit suite covers browser polling, Redis allocation updates, and actual Viem
multicall request counts.
