# Dependency security backports

## GraphQL Tools utils

The shared patch for 10.11.0 and 11.0.0 backports these upstream security changes,
for both the CJS and ESM distributions:

- [mergeDeep prototype-chain hardening](https://github.com/ardatan/graphql-tools/commit/0b9529f1988fd36186a7c106a6efe0356f1b7f2e)
- [mergeIncrementalResult path validation](https://github.com/ardatan/graphql-tools/commit/20d36a5c6eb8fd5524420988e01a48618c450d70)
- [Property-access `__proto__` guard](https://github.com/ardatan/graphql-tools/commit/19f5b3373fd7ace0688d19950fc529ce8347952a)

Only the security guards are backported. The existing GraphQL 16 variable API,
null/undefined merge behavior, and other package APIs remain unchanged. A blanket
upgrade to utils 12.0.2+ breaks `@include` and `@skip` variables in the installed
older executor, delegate, stitch, and wrap packages. A full upgrade must coordinate
those callers; do not replace these backports with an unchecked global override.

`pnpm --dir apps/web audit:check` first inspects all installed workspace dependency
paths for utils and runs security and ordinary-query regressions against both
module formats. It fails closed if dependency inspection fails, an affected
installed copy is missing, or a security check fails. Only then does the existing
npm audit gate run. Its single path-specific, expiring decision for advisory
1242879 accounts for npm's inability to model pnpm patches; it does not waive the
installed-package checks. The same backport covers `mergeDeep` advisory 1241230;
its separate, expiring decision is also gated by installed-package checks.

Remove the patches, regression compatibility requirement, and audit decision only
after upgrading the entire affected GraphQL Tools caller chain compatibly. Keep
security regression coverage after that migration. The 8.13.1 and 9.2.1
packages use a separate CJS and ESM mergeDeep backport for GHSA-7mx3-vvmw-hjmv.
Those versions predate the incremental merge API.

## decode-uri-component 0.2.2

WalletConnect's `query-string` 6/7 dependencies require the CommonJS decoder.
The fixed 0.5.1 release is ESM-only, so a direct override breaks these callers.
`decode-uri-component-security.patch` backports the upstream 0.5.1 single-pass
decoder while retaining CommonJS exports and the installed plus-to-space behavior.
`audit:check` verifies the installed patch and a 32,000-run malformed input before
applying path-specific, 30-day decisions for advisory 1243857. Remove the patch
and decisions after upgrading the WalletConnect/query-string caller chain.
