// SPDX-License-Identifier: AGPL-3.0-only
pragma solidity ^0.8.19;

import {GardensMarkeeRouter} from "../GardensMarkeeRouter.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {ICommunityRevenueVault} from "../interfaces/ICommunityRevenueVault.sol";
import {PlatformRevenueVault} from "./PlatformRevenueVault.sol";
import {
    IPlatformTransferAdapter,
    IPlatformBridgeAdapter,
    PlatformEnvelope,
    PlatformBridgeRequest,
    PlatformIdentity
} from "./IPlatformRevenue.sol";

/// @notice Append-only upgrade of the existing Gardens router. Legacy keys,
/// calls, vaults and bridge configuration are deliberately untouched.
contract PlatformRevenueRouter is GardensMarkeeRouter {
    struct PlatformCommunity {
        bytes32 platformId;
        bytes32 communityId;
        uint256 chainId;
        address vault;
    }

    struct PlatformSweep {
        bytes32 key;
        bytes32 expectedId;
        uint256 grossAmount;
        uint256 fee;
        bytes32 protocol;
        uint256 minimum;
    }
    address public platformVaultImplementation;
    uint256 public platformPayoutNonce;
    mapping(bytes32 => address) public platformRegistrars;
    mapping(bytes32 => PlatformCommunity) public platformCommunities;
    mapping(bytes32 => address) public localPlatformAdapters;
    mapping(uint256 => address) public platformReceivers;
    mapping(uint256 => mapping(bytes32 => address)) public platformBridges;
    uint256[43] private __platformGap;

    error InvalidPlatformConfiguration();
    event PlatformAdapterSet(bytes32 indexed platformId, address indexed adapter);
    event PlatformRegistrarSet(bytes32 indexed platformId, address indexed registrar);
    event PlatformCommunityRegistered(
        bytes32 indexed key, bytes32 indexed platformId, bytes32 communityId, uint256 chainId, address vault
    );
    event PlatformRouteSet(uint256 indexed chainId, bytes32 indexed protocol, address indexed bridge, address receiver);
    event PlatformRevenueSwept(
        bytes32 indexed payoutId, bytes32 indexed key, bytes32 transferId, uint256 amount, uint256 minimumOutput
    );

    function initializePlatformRouting(address vaultImplementation_, address gardensAdapter)
        external
        onlyOwner
        reinitializer(2)
    {
        if (vaultImplementation_.code.length == 0) revert InvalidPlatformConfiguration();
        platformVaultImplementation = vaultImplementation_;
        _setAdapter(PlatformIdentity.GARDENS, gardensAdapter);
    }

    function setPlatformAdapter(bytes32 platform, address adapter) external onlyOwner {
        _setAdapter(platform, adapter);
    }

    function _setAdapter(bytes32 platform, address adapter) internal {
        if (
            platform == bytes32(0)
                || (adapter != address(0)
                    && (adapter.code.length == 0 || IPlatformTransferAdapter(adapter).receiver() != address(this)))
        ) revert InvalidPlatformConfiguration();
        localPlatformAdapters[platform] = adapter;
        emit PlatformAdapterSet(platform, adapter);
    }

    function setPlatformRegistrar(bytes32 platform, address registrar) external onlyOwner {
        if (platform == bytes32(0) || platform == PlatformIdentity.GARDENS) revert InvalidPlatformConfiguration();
        platformRegistrars[platform] = registrar;
        emit PlatformRegistrarSet(platform, registrar);
    }

    function setPlatformRoute(uint256 chain, bytes32 protocol, address bridge, address receiver) external onlyOwner {
        if (
            chain == 0 || chain == block.chainid || protocol == bytes32(0)
                || (bridge != address(0) && bridge.code.length == 0)
        ) revert InvalidPlatformConfiguration();
        platformBridges[chain][protocol] = bridge;
        platformReceivers[chain] = receiver;
        emit PlatformRouteSet(chain, protocol, bridge, receiver);
    }

    function registerPlatformCommunity(bytes32 platform, uint256 chain, bytes32 community)
        external
        nonReentrant
        returns (bytes32 key, address vault)
    {
        return _registerPlatformCommunity(platform, chain, community);
    }

    function _registerPlatformCommunity(bytes32 platform, uint256 chain, bytes32 community)
        internal
        returns (bytes32 key, address vault)
    {
        if (
            platform == PlatformIdentity.GARDENS || platform == bytes32(0) || community == bytes32(0) || chain == 0
                || msg.sender != platformRegistrars[platform] || platformVaultImplementation == address(0)
        ) revert InvalidPlatformConfiguration();
        key = PlatformIdentity.key(platform, chain, community);
        vault = platformCommunities[key].vault;
        if (vault != address(0)) return (key, vault);
        vault = Clones.cloneDeterministic(platformVaultImplementation, key);
        PlatformRevenueVault(payable(vault)).initialize(key, ethx, weth);
        platformCommunities[key] = PlatformCommunity(platform, community, chain, vault);
        emit PlatformCommunityRegistered(key, platform, community, chain, vault);
    }

    /// @notice Opt-in alias to an EXISTING Gardens vault; no stream or balance migration.
    function adoptGardensCommunity(bytes32 legacyKey) external onlyOwner returns (bytes32 key) {
        CommunityInfo memory info = communities[legacyKey];
        address vault = vaults[legacyKey];
        if (vault == address(0)) revert VaultNotFound();
        bytes32 community = bytes32(uint256(uint160(info.registryCommunity)));
        key = PlatformIdentity.key(PlatformIdentity.GARDENS, info.communityChainId, community);
        platformCommunities[key] = PlatformCommunity(PlatformIdentity.GARDENS, community, info.communityChainId, vault);
        emit PlatformCommunityRegistered(key, PlatformIdentity.GARDENS, community, info.communityChainId, vault);
    }

    function nextPlatformPayoutId(bytes32 key) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), platformPayoutNonce, key));
    }

    /// @dev Existing remote Gardens sweeps keep the current bridge calldata.
    function sweep(bytes32 key, bytes calldata quote, uint256 minimum, uint256 fee) public payable override {
        if (
            communities[key].communityChainId == block.chainid
                && localPlatformAdapters[PlatformIdentity.GARDENS] != address(0)
        ) {
            _sweepGardensLocal(key, fee);
        } else {
            super.sweep(key, quote, minimum, fee);
        }
    }

    function _sweepGardensLocal(bytes32 key, uint256 fee) internal onlyKeeper nonReentrant {
        if (msg.value != 0) revert UnexpectedValue();
        address vault = vaults[key];
        if (vault == address(0)) revert VaultNotFound();
        uint256 amount =
            _reimburseKeeper(key, ICommunityRevenueVault(vault).releaseRevenue(payable(address(this))), fee);
        address beneficiary = IPlatformTransferAdapter(localPlatformAdapters[PlatformIdentity.GARDENS])
        .transferToCommunity{value: amount}(
            bytes32(uint256(uint160(communities[key].registryCommunity))), key, address(0), amount
        );
        emit RevenueSwept(key, beneficiary, amount, false);
    }

    function sweepPlatform(PlatformSweep calldata params, bytes calldata quote)
        external
        payable
        onlyKeeper
        nonReentrant
    {
        PlatformCommunity memory c = platformCommunities[params.key];
        if (c.vault == address(0) || params.expectedId != nextPlatformPayoutId(params.key)) {
            revert InvalidPlatformConfiguration();
        }
        // Conservative initial policy for new generic routes. Legacy signed-claim fee policy is unchanged.
        if (params.grossAmount == 0 || params.fee > params.grossAmount / 100) revert InvalidPlatformConfiguration();
        uint256 released = ICommunityRevenueVault(c.vault).releaseRevenue(payable(address(this)));
        if (released < params.grossAmount) revert InvalidPlatformConfiguration();
        if (released > params.grossAmount) {
            (bool refunded,) = payable(c.vault).call{value: released - params.grossAmount}("");
            if (!refunded) revert RevenueTransferFailed();
        }
        uint256 amount = params.grossAmount - params.fee;
        platformPayoutNonce++;
        bytes32 transferId;
        uint256 output;
        if (c.chainId == block.chainid) {
            address adapter = localPlatformAdapters[c.platformId];
            if (
                adapter == address(0) || msg.value != 0 || params.protocol != bytes32(0) || quote.length != 0
                    || params.minimum > amount
            ) revert InvalidPlatformConfiguration();
            IPlatformTransferAdapter(adapter).transferToCommunity{value: amount}(
                c.communityId, params.expectedId, address(0), amount
            );
            output = amount;
        } else {
            address bridge = platformBridges[c.chainId][params.protocol];
            address receiver = platformReceivers[c.chainId];
            if (
                bridge == address(0) || receiver == address(0) || params.minimum == 0
                    || params.minimum < amount - amount / 100
            ) revert InvalidPlatformConfiguration();
            PlatformBridgeRequest memory request = PlatformBridgeRequest(
                c.chainId,
                receiver,
                c.vault,
                amount,
                params.minimum,
                PlatformEnvelope(params.expectedId, params.key, c.platformId, c.communityId)
            );
            (transferId, output) = IPlatformBridgeAdapter(bridge).bridgeETH{value: amount + msg.value}(request, quote);
            if (output < params.minimum) revert InsufficientOutput(output, params.minimum);
        }
        if (params.fee != 0) {
            (bool ok,) = payable(msg.sender).call{value: params.fee}("");
            if (!ok) revert KeeperReimbursementFailed();
            emit KeeperGasReimbursed(params.key, msg.sender, params.fee);
        }
        emit PlatformRevenueSwept(params.expectedId, params.key, transferId, amount, output);
    }
}
