# In-place Markee platform routing pilot

## Latest follow-up

The Base router was subsequently upgraded to `PlatformCommunityRouter` V3 at
`0x9097C4604A37346674Da94DD9ec22B6Fe67b893F`, adding generic per-community
vault-and-leaderboard setup. The Gnosis receiver and both adapters below remain
unchanged. See [community provisioning](markee-community-provisioning.md) for
the current router deployment and onboarding API. The following section records
the original V2 rollout, not the latest Base implementation.

## V2 deployment — 2026-10-16

The existing Base router and Gnosis Squid/LI.FI receiver were upgraded in place.
Only these two chain-level proxies were upgraded; receivers on other chains were
not changed. The proxy addresses, ownership configuration, keeper authorization,
legacy bridge settings, vaults, leaderboards, messages and stream beneficiaries
were retained. No community funds were swept as part of deployment.

The effective upgrade owner was `0x00BcC26E792E393217bA895f5e85AE628FC994E9`.
The original proxies retain their existing ProxyOwner references. The newly
deployed Gardens adapter proxies are owned directly by that pilot owner.

| Contract                       | Base (8453)                                  | Gnosis (100)                                 |
| ------------------------------ | -------------------------------------------- | -------------------------------------------- |
| Existing proxy                 | `0xa9d9b3a9CE7edA7000A4baD8Af0863F716eA9d30` | `0xd6DD4D4364D2bbB8C95086E52C877fb41ec3b7aE` |
| New implementation             | `0xA5ac50DD53D90fd889Ff53bb0359CF448858de47` | `0xE70DF19DAB3cdf40A076A3555541C7b86A25DbB3` |
| Gardens adapter proxy          | `0x21d463F373d46734a2A921C99aBE540238ea5952` | `0x996eBf28f24190b829E5761790A2F53b8A1Ce725` |
| Gardens adapter implementation | `0x8c62107BF2Ce1206e01566E734DA519764662158` | `0xB7807C0f506290649Ccba2ECd411a6552FCf4Dd9` |
| Future-platform vault template | `0x265aCDaa90AAEbD48a1eb52CbD7B97f6e7a11c82` | —                                            |

- [Gnosis upgrade, block 48792292](https://gnosisscan.io/tx/0x7ae43018cd6936b4601e3489fbb613702093abe49823da0f601f5b95f2801774)
- [Base upgrade, block 52697557](https://basescan.org/tx/0xb825772e01714ff26877a34148dcdcb0448f13e6b3f0a51e53fd07328f8faf2e)
- [Existing pilot vault alias registration](https://basescan.org/tx/0x56c576adf7e4fce97b19a0a97a2e1f3fe4d9b110b4fd783342b9795ad7109e06)

Canonical addresses are recorded in `config/networks.json`: singleton proxy
addresses under `ENVS`, and logic/template addresses under `IMPLEMENTATIONS`.
Public deployment receipts are summarized in `deployments/markee-platform-pilot.json`.
All seven newly deployed contracts (implementations, adapters, adapter proxies,
and the future-platform vault template) have a successful Sourcify source match.
This is source/bytecode verification, not an independent security audit.

## Pilot and compatibility

The Gnosis community is `0xE2396fe2169ca026962971d3B2E373Ba925B6257`.
Its Base leaderboard remains `0x5B9eF23a155Fd97d29fa463af824cFA53C4FAA11` and
its revenue vault remains `0xb7Ea02d34772F9Eeb0A6e270b0D9eB6804b70eDC`.

The existing keeper continues to call `sweep` with its existing Gardens key and
LI.FI quote. The destination continues accepting the existing
`receiveTokenRevenue` / Squid selectors. Those deliveries, including retries of
pre-upgrade pending payouts, now dispatch through `GardensPlatformAdapter`.
It reads the community's `councilSafe()` at delivery time, then transfers the
funds. No Safe address is cached by the adapter.

Gnosis receives ETH value as WETH (`0x6A023CCd1ff6F2045C3309768eAd9E68F978f6e1`),
not native xDAI. The new generic native entry point is disabled on Gnosis; legacy
native callback selectors remain available for backward compatibility.

The pilot has an additional namespaced alias pointing to its **same vault**:

- Legacy Gardens key: `0xa969f929c1bda427222571f0f023e1010f92609bb24d3a7ab53cd46126d57781`
- Generic key: `0x2e1022f7311161996413e6d1e6f16543dc70f53615ee9efeff454dade12202e3`

The generic alias does not switch the keeper to a new bridge path. Existing UI,
API, environment variables and bridge calldata need no change for this pilot.
The subgraph does not consume the new generic entry points. No generated web ABI
refresh is required for the unchanged calls currently consumed by Gardens.

## Extension model

`PlatformRevenueRouter` and `PlatformRevenueReceiver` inherit the deployed
Gardens implementations with append-only storage. The router's first new slot is
197; the receiver's first new slot is 201. Existing gaps are retained, not reused.
They use the same OpenZeppelin v4/ProxyOwnableUpgrader inheritance as the deployed
contracts. Do **not** replace these proxies with standalone OpenZeppelin v5
revenue implementations: their storage layouts are incompatible.

Each platform has a `bytes32` identifier, usually `keccak256("platform-name")`.
Its community key is `keccak256(abi.encode(platformId, destinationChainId,
communityId))`. Gardens uses a zero-padded RegistryCommunity address; Revnet uses
a project ID.

- An owner-approved registrar creates future-platform vaults idempotently.
- The owner configures trusted bridge adapters and per-chain receivers for the
  generic path, independently of the existing Gardens routes.
- A destination platform adapter is bound to its receiver/router and can only
  be invoked by that contract. Adapters themselves are UUPS-upgradeable.
- The legacy Gardens vaults and leaderboards remain fixed clones. They were not
  replaced. New `PlatformRevenueVault` instances are also fixed clones.
- Generic sweeps bind the expected payout ID and exact quoted amount, return
  subsequently accrued revenue to the same vault, and cap keeper reimbursement
  at 1% and the minimum-output discount at 1%. Existing signed-claim fee policy
  on `sweep` is unchanged.
- Destination calls must supply fresh funds. Caller-provided source IDs are
  correlation IDs, not replay/authentication proofs. A receiver-local receipt ID
  prevents dust payments from pre-consuming a legitimate bridge payout ID.
- Failed deliveries are escrowed with permissionless retry; owner recovery is
  scoped to a specific unresolved payout. Token pull/debit accounting is exact,
  temporary allowances are cleared, and adapter execution has a bounded gas
  budget so a failing adapter cannot consume the escrow-recording reserve.

`RevnetPlatformAdapter` resolves the project's current primary native terminal
and calls `addToBalanceOf` with `shouldReturnHeldFees=false`. It does not use
`pay`, mint project tokens, or make an unaccounted transfer. Its live Base
terminal behavior was tested on a fork, but **no Revnet adapter or Revnet route
was deployed or enabled** in this Gardens pilot.

Future-platform bridge adapters, registrars, keeper quoting and destination
allowlists must be configured and tested before enabling another platform.
The upgraded router exposes that extension interface, but this deployment does
not silently enable new generic cross-chain routes or change any other receiver.

## Validation and operations

From the repository root:

```sh
FOUNDRY_PROFILE=markee_upgrade forge test --skip script
FOUNDRY_PROFILE=markee_upgrade MARKEE_UPGRADE_FORK_TESTS=true forge test --skip script
node pkg/contracts/scripts/check-platform-upgrade-layout.mjs
git diff --check
```

The frozen storage hashes include recursive mapping/struct layouts, offsets,
and gaps. The ordinary diamond-layout checker does not cover these UUPS proxies.
The 185-test suite includes 20 upgrade/adapter tests and 3 opt-in live-fork tests.
Those fork tests pin the pre-upgrade Base block 52697218 and Gnosis block 48792178;
they do not broadcast. The actual Gnosis WETH callback delivered to the pilot
Safe in approximately 197,500 gas within the existing 400,000-gas budget.

`script/MarkeeRevenue/UpgradePlatformRevenue.s.sol` is a pilot-specific,
one-time deployment script. It checks the chain, existing proxy, owner,
expected implementation and initializer version, then upgrades and initializes
atomically. After a completed deployment it intentionally refuses to run again.
Do not rerun the script to repair a partially completed broadcast: first inspect
receipts, the implementation slot, initializer version and sender nonce, then
resume only the missing transaction(s).

Each deployment receipt succeeded. Post-deployment checks used two independent
RPC providers per chain and compared deployed runtime bytecode with the tested
artifacts (including the UUPS implementation-address immutable). They also
verified owners, adapter bindings, original configuration, board beneficiary,
board admin, vault router and the pilot's generic alias. No paid live sweep was
performed as a smoke test; delivery behavior was verified on forks.

Do not roll the receiver back to an older implementation while generic payouts
are unresolved: older code cannot access the newly appended payout records.
Disable new generic routes first and resolve outstanding payouts before any
rollback. Setting a destination platform adapter to zero escrows deliveries;
for the legacy Base-local Gardens path, zero selects the original direct
transfer fallback, not a pause.
