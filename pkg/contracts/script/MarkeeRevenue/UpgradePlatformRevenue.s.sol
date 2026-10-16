// SPDX-License-Identifier: AGPL-3.0-only
pragma solidity ^0.8.19;

import "forge-std/Script.sol";
import "forge-std/console2.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {GardensMarkeeRouter} from "../../src/MarkeeRevenue/GardensMarkeeRouter.sol";
import {SquidGardensRevenueReceiver} from "../../src/MarkeeRevenue/SquidGardensRevenueReceiver.sol";
import {PlatformRevenueRouter} from "../../src/MarkeeRevenue/generic/PlatformRevenueRouter.sol";
import {PlatformRevenueReceiver} from "../../src/MarkeeRevenue/generic/PlatformRevenueReceiver.sol";
import {PlatformRevenueVault} from "../../src/MarkeeRevenue/generic/PlatformRevenueVault.sol";
import {GardensPlatformAdapter} from "../../src/MarkeeRevenue/generic/GardensPlatformAdapter.sol";

/// @notice Pilot-only in-place upgrade. Run with FOUNDRY_PROFILE=markee_upgrade,
/// then repeat the identical simulation with --broadcast only after verification.
/// Proxy arguments must be resolved from config/networks.json. Initializing the
/// new functionality is atomic with changing the implementation. No funds swept.
contract UpgradePlatformRevenue is Script {
    address constant OWNER = 0x00BcC26E792E393217bA895f5e85AE628FC994E9;
    bytes32 constant IMPLEMENTATION = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;
    bytes32 constant GARDENS = keccak256("gardens");

    function run(address proxy, address expectedImplementation) external {
        require(block.chainid == 8453 || block.chainid == 100, "pilot chains only");
        address requiredProxy = block.chainid == 8453
            ? 0xa9d9b3a9CE7edA7000A4baD8Af0863F716eA9d30
            : 0xd6DD4D4364D2bbB8C95086E52C877fb41ec3b7aE;
        require(proxy == requiredProxy && proxy.code.length != 0, "wrong pilot proxy");
        require(
            address(uint160(uint256(vm.load(proxy, IMPLEMENTATION)))) == expectedImplementation,
            "implementation changed"
        );
        require(GardensMarkeeRouter(payable(proxy)).owner() == OWNER, "owner changed");
        require(uint8(uint256(vm.load(proxy, bytes32(0)))) == 1, "already initialized or unexpected version");

        vm.startBroadcast(OWNER);
        address adapterImplementation = address(new GardensPlatformAdapter());
        address adapter = address(
            new ERC1967Proxy(adapterImplementation, abi.encodeCall(GardensPlatformAdapter.initialize, (OWNER, proxy)))
        );
        address implementation;
        address vaultImplementation;
        if (block.chainid == 8453) {
            vaultImplementation = address(new PlatformRevenueVault());
            implementation = address(new PlatformRevenueRouter());
            GardensMarkeeRouter(payable(proxy))
                .upgradeToAndCall(
                    implementation,
                    abi.encodeCall(PlatformRevenueRouter.initializePlatformRouting, (vaultImplementation, adapter))
                );
            // Alias the existing pilot vault; leave the legacy key/keeper route intact.
            PlatformRevenueRouter(payable(proxy))
                .adoptGardensCommunity(
                    keccak256(abi.encode(uint256(100), address(0xE2396fe2169ca026962971d3B2E373Ba925B6257)))
                );
        } else {
            implementation = address(new PlatformRevenueReceiver());
            SquidGardensRevenueReceiver(proxy)
                .upgradeToAndCall(
                    implementation,
                    abi.encodeCall(
                        PlatformRevenueReceiver.initializePlatformRouting,
                        (adapter, address(0x6A023CCd1ff6F2045C3309768eAd9E68F978f6e1), false)
                    )
                );
        }
        vm.stopBroadcast();

        require(address(uint160(uint256(vm.load(proxy, IMPLEMENTATION)))) == implementation, "upgrade not applied");
        require(GardensMarkeeRouter(payable(proxy)).owner() == OWNER, "owner not preserved");
        require(GardensPlatformAdapter(adapter).receiver() == proxy, "adapter binding mismatch");
        console2.log("Chain", block.chainid);
        console2.log("Unchanged proxy", proxy);
        console2.log("Previous implementation", expectedImplementation);
        console2.log("New implementation", implementation);
        console2.log("Gardens adapter proxy", adapter);
        console2.log("Gardens adapter implementation", adapterImplementation);
        if (vaultImplementation != address(0)) {
            console2.log("Future platform vault implementation", vaultImplementation);
        }
    }
}
