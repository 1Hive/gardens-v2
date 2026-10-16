// SPDX-License-Identifier: AGPL-3.0-only
pragma solidity ^0.8.19;

import "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {GardensMarkeeRouter} from "../../src/MarkeeRevenue/GardensMarkeeRouter.sol";
import {SquidGardensRevenueReceiver} from "../../src/MarkeeRevenue/SquidGardensRevenueReceiver.sol";
import {CommunityRevenueVault} from "../../src/MarkeeRevenue/CommunityRevenueVault.sol";
import {IGardensMarkeeRouter} from "../../src/MarkeeRevenue/interfaces/IGardensMarkeeRouter.sol";
import {PlatformRevenueRouter} from "../../src/MarkeeRevenue/generic/PlatformRevenueRouter.sol";
import {PlatformRevenueReceiver} from "../../src/MarkeeRevenue/generic/PlatformRevenueReceiver.sol";
import {PlatformRevenueVault} from "../../src/MarkeeRevenue/generic/PlatformRevenueVault.sol";
import {GardensPlatformAdapter} from "../../src/MarkeeRevenue/generic/GardensPlatformAdapter.sol";
import {RevnetPlatformAdapter} from "../../src/MarkeeRevenue/generic/RevnetPlatformAdapter.sol";

interface IPilotBoard {
    function admin() external view returns (address);
    function beneficiaryAddress() external view returns (address);
}

interface IPilotCommunity {
    function councilSafe() external view returns (address);
}

interface IJBStoreRead {
    function balanceOf(address terminal, uint256 project, address token) external view returns (uint256);
}

/// @dev Opt-in RPC tests. Pinned before the upgrade; never broadcast.
contract PlatformUpgradeForkTest is Test {
    address constant OWNER = 0x00BcC26E792E393217bA895f5e85AE628FC994E9;
    address constant ROUTER = 0xa9d9b3a9CE7edA7000A4baD8Af0863F716eA9d30;
    address constant RECEIVER = 0xd6DD4D4364D2bbB8C95086E52C877fb41ec3b7aE;
    address constant COMMUNITY = 0xE2396fe2169ca026962971d3B2E373Ba925B6257;
    address constant WETH = 0x6A023CCd1ff6F2045C3309768eAd9E68F978f6e1;
    bytes32 constant IMPLEMENTATION = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;
    bytes32 constant GARDENS = keccak256("gardens");

    function adapter(address receiver) internal returns (address) {
        return address(
            new ERC1967Proxy(
                address(new GardensPlatformAdapter()),
                abi.encodeWithSignature("initialize(address,address)", OWNER, receiver)
            )
        );
    }

    function testForkBaseInPlaceUpgradePreservesPilotAndBridge() public {
        vm.skip(!vm.envOr("MARKEE_UPGRADE_FORK_TESTS", false));
        vm.createSelectFork(vm.envOr("MARKEE_BASE_RPC", string("https://mainnet.base.org")), 52697218);
        assertEq(address(uint160(uint256(vm.load(ROUTER, IMPLEMENTATION)))), 0xd80B3130E4Ad844d891Ca5D2333c6d91F4202ae7);
        GardensMarkeeRouter old = GardensMarkeeRouter(payable(ROUTER));
        bytes32 key = keccak256(abi.encode(uint256(100), COMMUNITY));
        IGardensMarkeeRouter.CommunityIntegration memory beforeIntegration = old.communityIntegration(key);
        assertEq(beforeIntegration.vault, 0xb7Ea02d34772F9Eeb0A6e270b0D9eB6804b70eDC);
        assertEq(beforeIntegration.leaderboard, 0x5B9eF23a155Fd97d29fa463af824cFA53C4FAA11);
        (address bridge, IGardensMarkeeRouter.BridgeProtocol protocol) = old.bridgeConfiguration(100);
        bytes32[] memory slots = new bytes32[](197);
        for (uint256 i; i < 197; ++i) {
            slots[i] = vm.load(ROUTER, bytes32(i));
        }
        uint256 balance = beforeIntegration.vault.balance;
        address a = adapter(ROUTER);
        address impl = address(new PlatformRevenueRouter());
        address vaultImpl = address(new PlatformRevenueVault());
        vm.prank(OWNER);
        old.upgradeToAndCall(impl, abi.encodeCall(PlatformRevenueRouter.initializePlatformRouting, (vaultImpl, a)));
        PlatformRevenueRouter upgraded = PlatformRevenueRouter(payable(ROUTER));
        for (uint256 i = 1; i < 197; ++i) {
            assertEq(vm.load(ROUTER, bytes32(i)), slots[i]);
        }
        assertEq(abi.encode(upgraded.communityIntegration(key)), abi.encode(beforeIntegration));
        assertEq(upgraded.owner(), OWNER);
        assertEq(upgraded.remoteReceivers(100), RECEIVER);
        (address afterBridge, IGardensMarkeeRouter.BridgeProtocol afterProtocol) = upgraded.bridgeConfiguration(100);
        assertEq(afterBridge, bridge);
        assertEq(uint256(afterProtocol), uint256(protocol));
        assertEq(CommunityRevenueVault(payable(beforeIntegration.vault)).router(), ROUTER);
        assertEq(IPilotBoard(beforeIntegration.leaderboard).admin(), ROUTER);
        assertEq(IPilotBoard(beforeIntegration.leaderboard).beneficiaryAddress(), beforeIntegration.vault);
        assertEq(beforeIntegration.vault.balance, balance);
        vm.prank(OWNER);
        bytes32 genericKey = upgraded.adoptGardensCommunity(key);
        (,,, address sameVault) = upgraded.platformCommunities(genericKey);
        assertEq(sameVault, beforeIntegration.vault);
    }

    function setUp() public {
        if (!vm.envOr("MARKEE_UPGRADE_FORK_TESTS", false)) return;
        vm.createSelectFork(vm.envOr("MARKEE_GNOSIS_RPC", string("https://rpc.gnosischain.com")), 48792178);
        assertEq(
            address(uint160(uint256(vm.load(RECEIVER, IMPLEMENTATION)))), 0x66F536A248e044091c8C7FDE7c133Bf9ED7AB4e1
        );
        address safe = IPilotCommunity(COMMUNITY).councilSafe();
        assertEq(safe, 0xc6c2E9EFB898A42DB4137B07b727b45e0C353d81);
        bytes32[] memory slots = new bytes32[](201);
        for (uint256 i; i < 201; ++i) {
            slots[i] = vm.load(RECEIVER, bytes32(i));
        }
        address a = adapter(RECEIVER);
        address impl = address(new PlatformRevenueReceiver());
        vm.prank(OWNER);
        SquidGardensRevenueReceiver(RECEIVER)
            .upgradeToAndCall(impl, abi.encodeCall(PlatformRevenueReceiver.initializePlatformRouting, (a, WETH, false)));
        PlatformRevenueReceiver upgraded = PlatformRevenueReceiver(RECEIVER);
        for (uint256 i = 1; i < 201; ++i) {
            assertEq(vm.load(RECEIVER, bytes32(i)), slots[i]);
        }
        assertEq(upgraded.owner(), OWNER);
        assertTrue(upgraded.platformTokens(WETH));
        assertFalse(upgraded.platformNativeEnabled());
    }

    function testForkGnosisUpgradeAndExisting400kTokenCallback() public {
        vm.skip(!vm.envOr("MARKEE_UPGRADE_FORK_TESTS", false));
        // Deployment happened in setUp: code/adapter/community accesses are cold.
        PlatformRevenueReceiver upgraded = PlatformRevenueReceiver(RECEIVER);
        address safe = 0xc6c2E9EFB898A42DB4137B07b727b45e0C353d81;
        deal(WETH, address(this), 0.001 ether);
        IERC20(WETH).approve(RECEIVER, 0.001 ether);
        uint256 beforeBalance = IERC20(WETH).balanceOf(safe);
        uint256 gasBefore = gasleft();
        (bool ok,) = RECEIVER.call{gas: 400_000}(
            abi.encodeCall(
                upgraded.receiveTokenRevenue,
                (keccak256(abi.encode(uint256(100), COMMUNITY)), COMMUNITY, WETH, 0.001 ether)
            )
        );
        emit log_named_uint("Legacy Gnosis callback gas", gasBefore - gasleft());
        assertTrue(ok, "existing bridge callback reverted");
        assertEq(IERC20(WETH).balanceOf(safe), beforeBalance + 0.001 ether, "must deliver, not merely escrow");
        assertEq(IERC20(WETH).allowance(RECEIVER, upgraded.platformAdapters(GARDENS)), 0);
    }

    function testForkRevnetAddToBalanceCreditsProject() public {
        vm.skip(!vm.envOr("MARKEE_UPGRADE_FORK_TESTS", false));
        vm.createSelectFork(vm.envOr("MARKEE_BASE_RPC", string("https://mainnet.base.org")), 52697218);
        address directory = 0x5AfF29060E023e6FB87BE5596652B33c65Af535B;
        address terminal = 0x130f5Dd2bD8805443Cf41755253D778a75a67f53;
        IJBStoreRead store = IJBStoreRead(0x7497ae014A60561925B51C0A3B4adE7460B9927C);
        RevnetPlatformAdapter a = RevnetPlatformAdapter(
            address(
                new ERC1967Proxy(
                    address(new RevnetPlatformAdapter()),
                    abi.encodeCall(RevnetPlatformAdapter.initialize, (OWNER, address(this), directory))
                )
            )
        );
        uint256 beforeBalance = store.balanceOf(terminal, 7, address(0xEEEe));
        vm.deal(address(this), 1 ether);
        address result = a.transferToCommunity{value: 0.001 ether}(
            bytes32(uint256(7)), bytes32(uint256(1)), address(0), 0.001 ether
        );
        assertEq(result, terminal);
        assertEq(store.balanceOf(terminal, 7, address(0xEEEe)), beforeBalance + 0.001 ether);
    }
}
