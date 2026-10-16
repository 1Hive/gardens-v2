// SPDX-License-Identifier: AGPL-3.0-only
pragma solidity ^0.8.19;

import {PlatformRevenueRouter} from "./PlatformRevenueRouter.sol";
import {PlatformRevenueVault} from "./PlatformRevenueVault.sol";
import {PlatformIdentity} from "./IPlatformRevenue.sol";
import {IStreamingLeaderboardFactory} from "../interfaces/IStreamingLeaderboardFactory.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";

interface IPlatformLeaderboard {
    function admin() external view returns (address);
    function beneficiaryAddress() external view returns (address);
}

interface IPlatformLeaderboardFactory is IStreamingLeaderboardFactory {
    function ETHX() external view returns (address);
}

/// @notice V3: platform-independent, per-community vault AND leaderboard setup.
/// @dev Append after the deployed V2 gap. No reinitializer is needed: empty
/// configuration disables new platforms; existing Gardens entry points stay live.
contract PlatformCommunityRouter is PlatformRevenueRouter {
    struct PlatformMetadata {
        string name;
        string tag;
    }

    struct PlatformIntegration {
        address vault;
        address factory;
        address leaderboard;
        address seedMarkee;
    }

    mapping(bytes32 => PlatformMetadata) public platformMetadata;
    mapping(bytes32 => PlatformIntegration) private _platformIntegrations;
    uint256[48] private __communityGap;

    event PlatformConfigured(bytes32 indexed platformId, string name, string tag, address registrar);
    event PlatformLeaderboardRegistered(
        bytes32 indexed key,
        bytes32 indexed platformId,
        uint256 indexed destinationChainId,
        bytes32 communityId,
        address vault,
        address factory,
        address leaderboard,
        address seedMarkee
    );

    function provisioningVersion() external pure returns (uint256) {
        return 3;
    }

    /// @notice Owner curates platform identity and authorizes its registrar.
    /// The registrar authenticates community opt-in; a display tag is NOT proof
    /// of membership. Revoke/rotate it with the existing setPlatformRegistrar.
    function configurePlatform(bytes32 platform, string calldata name, string calldata tag, address registrar)
        external
        onlyOwner
    {
        if (
            platform == bytes32(0) || platform == PlatformIdentity.GARDENS || registrar == address(0)
                || bytes(name).length == 0 || bytes(name).length > 31 || bytes(tag).length == 0
                || bytes(tag).length > 31 || platformVaultImplementation == address(0)
        ) revert InvalidPlatformConfiguration();
        platformMetadata[platform] = PlatformMetadata(name, tag);
        platformRegistrars[platform] = registrar;
        emit PlatformRegistrarSet(platform, registrar);
        emit PlatformConfigured(platform, name, tag, registrar);
    }

    /// @notice Creates exactly one board and vault per (platform, chain, community).
    /// A repeat returns the original deployment, without changing its name or tags.
    /// Gardens uses its existing keeper authorization and legacy registry/storage.
    function createPlatformLeaderboard(bytes32 platform, uint256 chain, bytes32 community, string calldata name)
        external
        nonReentrant
        returns (bytes32 key, PlatformIntegration memory integration)
    {
        _validateIdentity(platform, chain, community);
        key = PlatformIdentity.key(platform, chain, community);
        if (platform == PlatformIdentity.GARDENS) {
            if (!keepers[msg.sender]) revert NotKeeper();
            address registry = address(uint160(uint256(community)));
            _createCommunityLeaderboard(chain, registry, name, "Gardens");
            _aliasGardens(chain, registry);
            return (key, platformIntegration(platform, chain, community));
        }

        if (msg.sender != platformRegistrars[platform]) revert InvalidPlatformConfiguration();
        integration = _platformIntegrations[key];
        if (integration.leaderboard != address(0)) return (key, integration);
        PlatformMetadata memory metadata = platformMetadata[platform];
        if (bytes(metadata.name).length == 0 || bytes(name).length == 0) revert InvalidPlatformConfiguration();
        address factory = streamingLeaderboardFactory;
        if (factory.code.length == 0) revert StreamingLeaderboardFactoryNotConfigured();
        // Revenue vault conversion must use the SAME token as the board's stream.
        if (IPlatformLeaderboardFactory(factory).ETHX() != ethx) revert InvalidPlatformConfiguration();
        (, address vault) = _registerPlatformCommunity(platform, chain, community);
        // V2 vaults retain their original token configuration even if the owner
        // changes router defaults before a board is created for that vault.
        if (address(PlatformRevenueVault(payable(vault)).ethx()) != ethx) revert InvalidPlatformConfiguration();
        (address board, address seed) =
            IStreamingLeaderboardFactory(factory).createLeaderboard(vault, name, metadata.name, metadata.tag);
        if (
            board.code.length == 0 || seed.code.length == 0 || IPlatformLeaderboard(board).admin() != address(this)
                || IPlatformLeaderboard(board).beneficiaryAddress() != vault
        ) revert InvalidPlatformConfiguration();
        integration = PlatformIntegration(vault, factory, board, seed);
        _platformIntegrations[key] = integration;
        emit PlatformLeaderboardRegistered(key, platform, chain, community, vault, factory, board, seed);
    }

    /// @dev Same selector, parameters, return values, keeper gating and legacy
    /// event as before. Also exposes future Gardens boards in the generic registry.
    function createCommunityLeaderboard(uint256 chain, address registry, string calldata name, string calldata tag)
        public
        override
        onlyKeeper
        nonReentrant
        returns (address vault, address leaderboard, address seedMarkee)
    {
        if (chain == 0) revert InvalidPlatformConfiguration();
        (vault, leaderboard, seedMarkee) = _createCommunityLeaderboard(chain, registry, name, tag);
        _aliasGardens(chain, registry);
    }

    /// @notice Unified view, including Gardens boards created BEFORE this upgrade.
    function platformIntegration(bytes32 platform, uint256 chain, bytes32 community)
        public
        view
        returns (PlatformIntegration memory)
    {
        _validateIdentity(platform, chain, community);
        if (platform == PlatformIdentity.GARDENS) {
            CommunityIntegration memory old =
                communityIntegration(keccak256(abi.encode(chain, address(uint160(uint256(community))))));
            return PlatformIntegration(old.vault, old.factory, old.leaderboard, old.seedMarkee);
        }
        bytes32 key = PlatformIdentity.key(platform, chain, community);
        PlatformIntegration memory result = _platformIntegrations[key];
        // V2 allowed registering a vault before creating its board.
        if (result.vault == address(0)) result.vault = platformCommunities[key].vault;
        return result;
    }

    function predictPlatformVault(bytes32 platform, uint256 chain, bytes32 community) external view returns (address) {
        _validateIdentity(platform, chain, community);
        bytes32 key = PlatformIdentity.key(platform, chain, community);
        address existing;
        address implementation = platformVaultImplementation;
        if (platform == PlatformIdentity.GARDENS) {
            key = keccak256(abi.encode(chain, address(uint160(uint256(community)))));
            existing = vaults[key];
            implementation = vaultImplementation;
        } else {
            existing = platformCommunities[key].vault;
        }
        if (existing != address(0)) return existing;
        if (implementation == address(0)) revert InvalidPlatformConfiguration();
        return Clones.predictDeterministicAddress(implementation, key, address(this));
    }

    function _aliasGardens(uint256 chain, address registry) internal {
        bytes32 community = bytes32(uint256(uint160(registry)));
        bytes32 key = PlatformIdentity.key(PlatformIdentity.GARDENS, chain, community);
        CommunityIntegration memory old = communityIntegration(keccak256(abi.encode(chain, registry)));
        if (platformCommunities[key].vault == old.vault) return;
        if (platformCommunities[key].vault != address(0)) revert InvalidPlatformConfiguration();
        platformCommunities[key] = PlatformCommunity(PlatformIdentity.GARDENS, community, chain, old.vault);
        emit PlatformCommunityRegistered(key, PlatformIdentity.GARDENS, community, chain, old.vault);
        emit PlatformLeaderboardRegistered(
            key, PlatformIdentity.GARDENS, chain, community, old.vault, old.factory, old.leaderboard, old.seedMarkee
        );
    }

    function _validateIdentity(bytes32 platform, uint256 chain, bytes32 community) internal pure {
        if (
            platform == bytes32(0) || chain == 0 || community == bytes32(0)
                || (platform == PlatformIdentity.GARDENS && uint256(community) > type(uint160).max)
        ) revert InvalidPlatformConfiguration();
    }
}
