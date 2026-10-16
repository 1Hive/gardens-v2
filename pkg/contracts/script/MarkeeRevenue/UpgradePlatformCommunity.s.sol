// SPDX-License-Identifier: AGPL-3.0-only
pragma solidity ^0.8.19;

import "forge-std/Script.sol";
import "forge-std/console2.sol";
import {PlatformRevenueRouter} from "../../src/MarkeeRevenue/generic/PlatformRevenueRouter.sol";
import {PlatformCommunityRouter} from "../../src/MarkeeRevenue/generic/PlatformCommunityRouter.sol";

/// @notice V2 -> V3 Base pilot upgrade only. No platform is enabled and no
/// community is created, migrated or swept. Simulate before --broadcast.
contract UpgradePlatformCommunity is Script {
    address constant OWNER = 0x00BcC26E792E393217bA895f5e85AE628FC994E9;
    address constant ROUTER = 0xa9d9b3a9CE7edA7000A4baD8Af0863F716eA9d30;
    address constant V2 = 0xA5ac50DD53D90fd889Ff53bb0359CF448858de47;
    bytes32 constant IMPLEMENTATION = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;

    function run(address proxy, address expectedImplementation) external {
        require(block.chainid == 8453 && proxy == ROUTER, "Base pilot only");
        require(expectedImplementation == V2, "wrong V2 baseline");
        require(address(uint160(uint256(vm.load(proxy, IMPLEMENTATION)))) == V2, "implementation changed");
        require(uint8(uint256(vm.load(proxy, bytes32(0)))) == 2, "unexpected initialization version");
        PlatformRevenueRouter old = PlatformRevenueRouter(payable(proxy));
        require(old.owner() == OWNER, "owner changed");
        bytes32 pilotKey = keccak256(abi.encode(uint256(100), address(0xE2396fe2169ca026962971d3B2E373Ba925B6257)));
        bytes32 pilotBefore = keccak256(abi.encode(old.communityIntegration(pilotKey)));
        address templateBefore = old.platformVaultImplementation();
        address adapterBefore = old.localPlatformAdapters(keccak256("gardens"));

        vm.startBroadcast(OWNER);
        address implementation = address(new PlatformCommunityRouter());
        old.upgradeTo(implementation);
        vm.stopBroadcast();

        PlatformCommunityRouter upgraded = PlatformCommunityRouter(payable(proxy));
        require(address(uint160(uint256(vm.load(proxy, IMPLEMENTATION)))) == implementation, "upgrade not applied");
        require(upgraded.provisioningVersion() == 3 && upgraded.owner() == OWNER, "wrong version/owner");
        require(keccak256(abi.encode(upgraded.communityIntegration(pilotKey))) == pilotBefore, "pilot changed");
        require(upgraded.platformVaultImplementation() == templateBefore, "template changed");
        require(upgraded.localPlatformAdapters(keccak256("gardens")) == adapterBefore, "adapter changed");
        console2.log("Base router proxy", proxy);
        console2.log("Previous implementation", V2);
        console2.log("Community provisioning implementation", implementation);
    }
}
