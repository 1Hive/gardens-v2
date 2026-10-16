// SPDX-License-Identifier: AGPL-3.0-only
pragma solidity ^0.8.19;

import "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {PlatformRevenueRouter} from "../../src/MarkeeRevenue/generic/PlatformRevenueRouter.sol";
import {
    PlatformCommunityRouter,
    IPlatformLeaderboard
} from "../../src/MarkeeRevenue/generic/PlatformCommunityRouter.sol";
import {RevnetPlatformAdapter} from "../../src/MarkeeRevenue/generic/RevnetPlatformAdapter.sol";
import {PlatformIdentity} from "../../src/MarkeeRevenue/generic/IPlatformRevenue.sol";
import {IGardensMarkeeRouter} from "../../src/MarkeeRevenue/interfaces/IGardensMarkeeRouter.sol";

interface IProvisionedBoardFactory {
    function leaderboardCount() external view returns (uint256);
    function boardPlatform(address board) external view returns (string memory name, string memory id);
}

interface IProjectBalanceStore {
    function balanceOf(address terminal, uint256 project, address token) external view returns (uint256);
}

/// @notice Forks AFTER the completed V2 upgrade; no production writes.
contract PlatformCommunityForkTest is Test {
    address constant OWNER = 0x00BcC26E792E393217bA895f5e85AE628FC994E9;
    address constant ROUTER = 0xa9d9b3a9CE7edA7000A4baD8Af0863F716eA9d30;
    address constant V2 = 0xA5ac50DD53D90fd889Ff53bb0359CF448858de47;
    address constant COMMUNITY = 0xE2396fe2169ca026962971d3B2E373Ba925B6257;
    bytes32 constant IMPLEMENTATION = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;
    bytes32 constant GARDENS = keccak256("gardens");
    PlatformCommunityRouter router;

    function setUp() public {
        if (!vm.envOr("MARKEE_UPGRADE_FORK_TESTS", false)) return;
        vm.createSelectFork(vm.envOr("MARKEE_BASE_RPC", string("https://mainnet.base.org")), 52697600);
        assertEq(address(uint160(uint256(vm.load(ROUTER, IMPLEMENTATION)))), V2);
        bytes32[] memory slots = new bytes32[](247);
        for (uint256 i; i < slots.length; ++i) {
            slots[i] = vm.load(ROUTER, bytes32(i));
        }
        PlatformRevenueRouter old = PlatformRevenueRouter(payable(ROUTER));
        bytes32 key = PlatformIdentity.key(GARDENS, 100, bytes32(uint256(uint160(COMMUNITY))));
        (bytes32 p, bytes32 c, uint256 chain, address v) = old.platformCommunities(key);
        address implementation = address(new PlatformCommunityRouter());
        vm.prank(OWNER);
        old.upgradeTo(implementation);
        router = PlatformCommunityRouter(payable(ROUTER));
        // No initializer or existing field changes, including V2's gap.
        for (uint256 i; i < slots.length; ++i) {
            assertEq(vm.load(ROUTER, bytes32(i)), slots[i]);
        }
        (bytes32 p2, bytes32 c2, uint256 chain2, address v2) = router.platformCommunities(key);
        assertEq(p, p2);
        assertEq(c, c2);
        assertEq(chain, chain2);
        assertEq(v, v2);
        assertEq(router.owner(), OWNER);
        assertEq(router.platformVaultImplementation(), 0x265aCDaa90AAEbD48a1eb52CbD7B97f6e7a11c82);
        assertEq(router.localPlatformAdapters(GARDENS), 0x21d463F373d46734a2A921C99aBE540238ea5952);
    }

    function testForkV3PreservesPilotAndLegacyRoute() public {
        vm.skip(!vm.envOr("MARKEE_UPGRADE_FORK_TESTS", false));
        PlatformCommunityRouter.PlatformIntegration memory i =
            router.platformIntegration(GARDENS, 100, bytes32(uint256(uint160(COMMUNITY))));
        assertEq(i.vault, 0xb7Ea02d34772F9Eeb0A6e270b0D9eB6804b70eDC);
        assertEq(i.leaderboard, 0x5B9eF23a155Fd97d29fa463af824cFA53C4FAA11);
        assertEq(IPlatformLeaderboard(i.leaderboard).beneficiaryAddress(), i.vault);
        assertEq(IPlatformLeaderboard(i.leaderboard).admin(), ROUTER);
        (address bridge, IGardensMarkeeRouter.BridgeProtocol protocol) = router.bridgeConfiguration(100);
        assertEq(bridge, 0x6D1fAd96b037547EFAcC8aa3394Bd10776a135A3);
        assertEq(uint256(protocol), 3);
        assertEq(router.remoteReceivers(100), 0xd6DD4D4364D2bbB8C95086E52C877fb41ec3b7aE);
        vm.prank(OWNER);
        router.setKeeper(address(this), true);
        (, PlatformCommunityRouter.PlatformIntegration memory repeated) =
            router.createPlatformLeaderboard(GARDENS, 100, bytes32(uint256(uint160(COMMUNITY))), "not renamed");
        assertEq(abi.encode(i), abi.encode(repeated));
    }

    function testForkRealFactoryCreatesOnlyOneBoardPerPlatformCommunity() public {
        vm.skip(!vm.envOr("MARKEE_UPGRADE_FORK_TESTS", false));
        bytes32 platform = keccak256("fork-test-platform");
        vm.prank(OWNER);
        router.configurePlatform(platform, "Fork platform", "fork-platform", address(this));
        IProvisionedBoardFactory factory = IProvisionedBoardFactory(router.streamingLeaderboardFactory());
        uint256 count = factory.leaderboardCount();
        address predicted = router.predictPlatformVault(platform, 100, bytes32(uint256(7)));
        (, PlatformCommunityRouter.PlatformIntegration memory i) =
            router.createPlatformLeaderboard(platform, 100, bytes32(uint256(7)), "Fork community");
        assertEq(factory.leaderboardCount(), count + 1);
        assertEq(i.vault, predicted);
        assertEq(IPlatformLeaderboard(i.leaderboard).admin(), ROUTER);
        assertEq(IPlatformLeaderboard(i.leaderboard).beneficiaryAddress(), i.vault);
        (string memory name, string memory tag) = factory.boardPlatform(i.leaderboard);
        assertEq(name, "Fork platform");
        assertEq(tag, "fork-platform");
        (, PlatformCommunityRouter.PlatformIntegration memory again) =
            router.createPlatformLeaderboard(platform, 100, bytes32(uint256(7)), "ignored");
        assertEq(abi.encode(i), abi.encode(again));
        assertEq(factory.leaderboardCount(), count + 1);
    }

    function testForkCreatedRevnetCommunityAddsToRealProjectBalance() public {
        vm.skip(!vm.envOr("MARKEE_UPGRADE_FORK_TESTS", false));
        bytes32 platform = keccak256("revnet");
        address a = address(
            new ERC1967Proxy(
                address(new RevnetPlatformAdapter()),
                abi.encodeCall(
                    RevnetPlatformAdapter.initialize,
                    (OWNER, ROUTER, address(0x5AfF29060E023e6FB87BE5596652B33c65Af535B))
                )
            )
        );
        vm.startPrank(OWNER);
        router.configurePlatform(platform, "Revnet", "revnet", address(this));
        router.setKeeper(address(this), true);
        router.setPlatformAdapter(platform, a);
        vm.stopPrank();
        (bytes32 key, PlatformCommunityRouter.PlatformIntegration memory i) =
            router.createPlatformLeaderboard(platform, 8453, bytes32(uint256(7)), "Project 7");
        vm.deal(i.vault, 0.001 ether);
        IProjectBalanceStore store = IProjectBalanceStore(0x7497ae014A60561925B51C0A3B4adE7460B9927C);
        address terminal = 0x130f5Dd2bD8805443Cf41755253D778a75a67f53;
        uint256 before_ = store.balanceOf(terminal, 7, address(0xEEEe));
        router.sweepPlatform(
            PlatformRevenueRouter.PlatformSweep(
                key, router.nextPlatformPayoutId(key), 0.001 ether, 0, bytes32(0), 0.001 ether
            ),
            ""
        );
        assertEq(store.balanceOf(terminal, 7, address(0xEEEe)), before_ + 0.001 ether);
        assertEq(i.vault.balance, 0);
    }
}
