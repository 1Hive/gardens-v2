# Per-community Markee platform integration

`PlatformCommunityRouter` is an append-only V3 extension of the deployed
`PlatformRevenueRouter`. It adds atomic leaderboard creation to the existing
platform revenue infrastructure. It does not replace the router proxy, receiver,
adapters, existing vaults, leaderboards or message contracts.

## Live deployment — 2026-10-16

The existing Base proxy `0xa9d9b3a9CE7edA7000A4baD8Af0863F716eA9d30` now uses
implementation `0x9097C4604A37346674Da94DD9ec22B6Fe67b893F`.
The [upgrade transaction](https://basescan.org/tx/0x6c2b70435a137f35e317e383a1a015437c5f296f5f4a7ad48f91416e1a183aa5)
succeeded at block **52698037**. Source verification returned a Sourcify `match`.
Ownership and the existing proxy address did not change.

The implementation deployment and upgrade cost **0.000025137557323557 ETH**
including L1 fees. No community revenue was moved and no new platform was enabled.
`config/networks.json` records the current implementation; public receipts are
in `deployments/markee-community-provisioning.json`.

Validation: **204 tests passed**, including six fork tests and 256 runs of each
fuzz test. Two RPC providers agreed on the deployed runtime bytecode, version,
owner, vault template, pilot integration, adapter and legacy bridge route.
Successful receipts were confirmed through the primary RPC; PublicNode returned
an archive-access restriction for receipt lookup, but its latest-state and
bytecode checks succeeded. No live revenue sweep was performed.

## Deployment model

- Shared source router and Markee streaming factory on Base.
- One separate vault and leaderboard per `(platform, destination chain, community)`.
- Shared receiver per destination chain, with an adapter for each platform.
- Gardens adapter: resolve the community's **current** `councilSafe()` at delivery
  or retry time, then transfer the revenue.
- Revnet adapter: resolve the project's current native terminal and call
  `addToBalanceOf`, not `pay` and not a plain transfer. Currently supports native
  ETH, not Gnosis xDAI or arbitrary ERC-20 terminal accounting.

Only the shared router needs this V3 upgrade. The V2 destination receiver and
platform adapters already implement the generic payout interface. Community
vaults and Markee boards remain fixed clones; upgrading the router does not
change their code or move their funds.

## New platform onboarding

1. Choose a stable `bytes32 platformId`, normally `keccak256("platform-name")`.
   Choose the platform's encoding for its nonzero `bytes32 communityId`: a
   zero-padded address, project number, or canonical identifier hash. The chain
   is the **beneficiary destination**, not necessarily Base.
2. The router owner calls
   `configurePlatform(platformId, name, tag, registrar)`. Name and tag are each
   1–31 bytes, matching the Markee factory. Registrars cannot choose another
   platform's identity or override its owner-approved tags. These display tags
   are not authentication proofs.
3. The registrar validates community opt-in using that platform's authorization
   rules, then calls
   `createPlatformLeaderboard(platformId, destinationChainId, communityId, name)`.
   It returns `(communityKey, integration)`; integration contains `vault`,
   `factory`, `leaderboard`, and `seedMarkee`.
4. The same transaction deploys/initializes the vault and creates the board with
   that vault as beneficiary and the shared router as admin. A factory failure
   rolls everything back. An existing V2 vault is reused with its balance intact.
5. Repeating the call returns the original deployment, even after a factory or
   metadata change. It never replaces a board, resets messages, or retags it.

The registrar is a **trusted platform-specific authorization boundary**, not a
permissionless registration endpoint. The router does not invent one universal
community membership/signature scheme. The owner can rotate or revoke this role
with `setPlatformRegistrar`; revocation also blocks repeated creation calls.
The owner and existing Gardens keeper are not implicitly registrars for other
platforms.

`platformIntegration(platformId, chainId, communityId)` provides one read API,
including Gardens boards created before these upgrades. `predictPlatformVault`
returns the existing vault when one exists, otherwise its deterministic address.
There is no on-chain enumeration; consume `PlatformLeaderboardRegistered` for
new generic deployments and the existing Gardens events for historical boards.

## Gardens compatibility

The reserved platform ID is `keccak256("gardens")`; its community ID is the
zero-padded RegistryCommunity address. High-bit aliases are rejected. The
existing `createCommunityLeaderboard(chain, registry, name, tag)` selector,
return values, keeper authorization and legacy event remain supported.
It now also registers the generic vault alias for newly created boards.

Gardens can use the generic creation entry point too, but it still requires a
Gardens keeper and uses the **same legacy key, vault and board**. Calling either
entry point first and the other later cannot create a duplicate. Existing
Gardens UI/API and keeper calls require no change; the subgraph currently does
not consume the new generic interface, so no generated bindings are changed.

## Revenue activation is a separate step

Provisioning does not authorize a new adapter, route or keeper transaction.
Before making a platform live:

- Configure its destination adapter, bound to the correct receiver (or Base
  router for local payouts). Verify its beneficiary resolution and asset support.
- For remote payouts, configure and test a bridge implementing
  `IPlatformBridgeAdapter`, its quote validation, destination receiver and token
  allowlist. The existing Gardens LI.FI adapter uses the **legacy** request and
  callback ABI; it cannot be plugged directly into a generic route.
- Extend the keeper's discovery, quoting and authorization for the new platform.
  Generic sweeps bind the exact quoted amount and expected payout ID; later
  accrued revenue stays in the community vault. Current Gardens keeper calls
  continue using the unchanged legacy bridge path.
- Run a platform-specific fork test and a deliberately authorized live pilot
  before enabling unattended payouts.

The Gardens pilot remains the only enabled platform. No Revnet project,
generic cross-chain route, or additional platform registrar is enabled by V3.

## Upgrade and validation

V3 fields start at slot **247**, after all 26 V2 fields including its entire
reserved gap. There is no new initializer: empty metadata disables new
platforms safely. `provisioningVersion()` returns `3`; the inherited initializer
version remains `2`. `check-platform-upgrade-layout.mjs` freezes both V1 and the
actually deployed V2 layout, including recursive mapping types and gaps.

```sh
FOUNDRY_PROFILE=markee_upgrade forge test --skip script
FOUNDRY_PROFILE=markee_upgrade MARKEE_UPGRADE_FORK_TESTS=true forge test --skip script
node pkg/contracts/scripts/check-platform-upgrade-layout.mjs
```

The new fork tests pin Base block 52697600, after V2 was deployed. They check
storage preservation, the unchanged Gardens pilot/bridge, actual Markee factory
creation/idempotency, and a full new-community vault → Revnet adapter → actual
project balance credit. Fork tests do not broadcast.

`UpgradePlatformCommunity.s.sol` is restricted to the Base pilot proxy and its
expected V2 implementation. Simulate it before broadcasting. It deploys one
implementation and upgrades the existing proxy; it does not create a live
community, change a route, or sweep any revenue. Receivers on other chains are
not upgraded by this script. A partially completed broadcast must be inspected
before resuming; do not blindly redeploy after an uncertain outcome.

Do not roll back below V3 while a new platform relies on the V3 integration
registry: V2 retains the vaults and payout records but cannot read the new
leaderboard mapping. Never recreate a board to compensate for a rollback.
