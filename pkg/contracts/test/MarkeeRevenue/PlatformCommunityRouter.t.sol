// SPDX-License-Identifier: AGPL-3.0-only
pragma solidity ^0.8.19;

import "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {GardensMarkeeRouter} from "../../src/MarkeeRevenue/GardensMarkeeRouter.sol";
import {CommunityRevenueVault} from "../../src/MarkeeRevenue/CommunityRevenueVault.sol";
import {PlatformRevenueRouter} from "../../src/MarkeeRevenue/generic/PlatformRevenueRouter.sol";
import {PlatformCommunityRouter} from "../../src/MarkeeRevenue/generic/PlatformCommunityRouter.sol";
import {PlatformRevenueVault} from "../../src/MarkeeRevenue/generic/PlatformRevenueVault.sol";
import {GardensPlatformAdapter} from "../../src/MarkeeRevenue/generic/GardensPlatformAdapter.sol";
import {PlatformIdentity} from "../../src/MarkeeRevenue/generic/IPlatformRevenue.sol";
import {MockETHx} from "./mocks/MockETHx.sol";
import {MockWETH9} from "./mocks/MockWETH9.sol";
import {MockRegistryCommunity} from "./mocks/MockRegistryCommunity.sol";

contract ProvisionedBoard {
    address public admin;
    address public beneficiaryAddress;

    constructor(address a, address b) {
        admin = a;
        beneficiaryAddress = b;
    }
}

contract ProvisionedSeed {}

contract ProvisioningFactory {
    address public ETHX;
    uint256 public count;
    string public lastName;
    string public lastTag;
    bool public fail;
    bool public wrongBeneficiary;
    bool public wrongAdmin;
    bytes public reentry;
    bool public reentered;

    constructor(address token) {
        ETHX = token;
    }

    function setFailure(bool value) external {
        fail = value;
    }

    function setBadBoard(bool beneficiary, bool admin) external {
        wrongBeneficiary = beneficiary;
        wrongAdmin = admin;
    }

    function setReentry(bytes calldata data) external {
        reentry = data;
    }

    function createLeaderboard(address beneficiary, string calldata, string calldata name, string calldata tag)
        external
        returns (address board, address seed)
    {
        require(!fail, "factory failure");
        ++count;
        lastName = name;
        lastTag = tag;
        if (reentry.length != 0) (reentered,) = msg.sender.call(reentry);
        board = address(
            new ProvisionedBoard(wrongAdmin ? address(1) : msg.sender, wrongBeneficiary ? address(1) : beneficiary)
        );
        seed = address(new ProvisionedSeed());
    }
}

contract PlatformCommunityRouterTest is Test {
    bytes32 constant PLATFORM = keccak256("another-platform");
    bytes32 constant GARDENS = keccak256("gardens");
    bytes32 constant COMMUNITY = bytes32(uint256(7));
    address constant REGISTRAR = address(0xCAFE);
    address constant KEEPER = address(0xBEEF);
    PlatformCommunityRouter router;
    PlatformRevenueRouter old;
    ProvisioningFactory factory;
    MockETHx ethx;
    MockWETH9 weth;

    function setUp() public {
        vm.chainId(8453);
        ethx = new MockETHx();
        weth = new MockWETH9();
        old = PlatformRevenueRouter(
            payable(address(
                    new ERC1967Proxy(
                        address(new PlatformRevenueRouter()),
                        abi.encodeCall(
                            GardensMarkeeRouter.initialize,
                            (address(this), address(new CommunityRevenueVault()), address(ethx), address(weth))
                        )
                    )
                ))
        );
        old.initializePlatformRouting(address(new PlatformRevenueVault()), address(0));
        old.setKeeper(KEEPER, true);
        factory = new ProvisioningFactory(address(ethx));
        old.setStreamingLeaderboardFactory(address(factory));
        old.upgradeTo(address(new PlatformCommunityRouter()));
        router = PlatformCommunityRouter(payable(address(old)));
        router.configurePlatform(PLATFORM, "Other platform", "other", REGISTRAR);
    }

    function create(bytes32 platform, uint256 chain, bytes32 community)
        internal
        returns (bytes32 key, PlatformCommunityRouter.PlatformIntegration memory i)
    {
        vm.prank(platform == GARDENS ? KEEPER : router.platformRegistrars(platform));
        return router.createPlatformLeaderboard(platform, chain, community, "Community sign");
    }

    function testAtomicProvisioningBindsBoardVaultAndAdmin() public {
        address predicted = router.predictPlatformVault(PLATFORM, 100, COMMUNITY);
        (bytes32 key, PlatformCommunityRouter.PlatformIntegration memory i) = create(PLATFORM, 100, COMMUNITY);
        assertEq(key, PlatformIdentity.key(PLATFORM, 100, COMMUNITY));
        assertEq(i.vault, predicted);
        assertEq(i.factory, address(factory));
        assertEq(ProvisionedBoard(i.leaderboard).admin(), address(router));
        assertEq(ProvisionedBoard(i.leaderboard).beneficiaryAddress(), i.vault);
        assertEq(PlatformRevenueVault(payable(i.vault)).router(), address(router));
        assertEq(abi.encode(router.platformIntegration(PLATFORM, 100, COMMUNITY)), abi.encode(i));
        assertEq(factory.lastName(), "Other platform");
        assertEq(factory.lastTag(), "other");
    }

    function testRepeatDoesNotDeployOrChangeExistingBoardAfterFactoryOrMetadataChange() public {
        (, PlatformCommunityRouter.PlatformIntegration memory before_) = create(PLATFORM, 100, COMMUNITY);
        router.configurePlatform(PLATFORM, "Renamed", "renamed", REGISTRAR);
        router.setStreamingLeaderboardFactory(address(new ProvisioningFactory(address(ethx))));
        (, PlatformCommunityRouter.PlatformIntegration memory after_) = create(PLATFORM, 100, COMMUNITY);
        assertEq(abi.encode(before_), abi.encode(after_));
        assertEq(factory.count(), 1);
    }

    function testV2RegisteredVaultAndAccruedBalanceReused() public {
        vm.prank(REGISTRAR);
        (, address v) = router.registerPlatformCommunity(PLATFORM, 100, COMMUNITY);
        vm.deal(v, 1 ether);
        assertEq(router.platformIntegration(PLATFORM, 100, COMMUNITY).vault, v);
        (, PlatformCommunityRouter.PlatformIntegration memory i) = create(PLATFORM, 100, COMMUNITY);
        assertEq(i.vault, v);
        assertEq(v.balance, 1 ether);
    }

    function testExistingVaultCannotBeAttachedToDifferentStreamingToken() public {
        vm.prank(REGISTRAR);
        (, address v) = router.registerPlatformCommunity(PLATFORM, 100, COMMUNITY);
        vm.deal(v, 1 ether);
        MockETHx replacement = new MockETHx();
        router.setTokens(address(replacement), address(weth));
        router.setStreamingLeaderboardFactory(address(new ProvisioningFactory(address(replacement))));
        vm.prank(REGISTRAR);
        vm.expectRevert();
        router.createPlatformLeaderboard(PLATFORM, 100, COMMUNITY, "Wrong token");
        assertEq(v.balance, 1 ether);
        assertEq(router.platformIntegration(PLATFORM, 100, COMMUNITY).leaderboard, address(0));
    }

    function testOnlyOwnPlatformRegistrarCanCreate() public {
        router.configurePlatform(keccak256("different"), "Different", "different", address(0xBAD));
        vm.prank(address(0xBAD));
        vm.expectRevert();
        router.createPlatformLeaderboard(PLATFORM, 100, COMMUNITY, "Spoof");
        vm.prank(KEEPER);
        vm.expectRevert();
        router.createPlatformLeaderboard(PLATFORM, 100, COMMUNITY, "Not the registrar");
        vm.expectRevert();
        router.createPlatformLeaderboard(PLATFORM, 100, COMMUNITY, "Owner is not registrar");
        assertEq(factory.count(), 0);
    }

    function testRegistrarRevocationAndRotation() public {
        create(PLATFORM, 100, COMMUNITY);
        router.setPlatformRegistrar(PLATFORM, address(0));
        vm.prank(REGISTRAR);
        vm.expectRevert();
        router.createPlatformLeaderboard(PLATFORM, 100, COMMUNITY, "repeat");
        router.setPlatformRegistrar(PLATFORM, address(0x123));
        vm.prank(REGISTRAR);
        vm.expectRevert();
        router.createPlatformLeaderboard(PLATFORM, 100, bytes32(uint256(8)), "new");
        create(PLATFORM, 100, bytes32(uint256(8)));
        assertEq(factory.count(), 2);
    }

    function testGardensOldAndGenericEntryPointsShareOneDeployment() public {
        address registry = address(0x1234);
        vm.prank(KEEPER);
        (address v, address b, address s) = router.createCommunityLeaderboard(100, registry, "Garden", "Gardens");
        (bytes32 key, PlatformCommunityRouter.PlatformIntegration memory i) =
            create(GARDENS, 100, bytes32(uint256(uint160(registry))));
        assertEq(i.vault, v);
        assertEq(i.leaderboard, b);
        assertEq(i.seedMarkee, s);
        (,,, address aliasVault) = router.platformCommunities(key);
        assertEq(aliasVault, v);
        assertEq(factory.count(), 1);
        assertEq(router.predictPlatformVault(GARDENS, 100, bytes32(uint256(uint160(registry)))), v);
    }

    function testGardensGenericThenLegacyAlsoIdempotent() public {
        (, PlatformCommunityRouter.PlatformIntegration memory i) = create(GARDENS, 100, COMMUNITY);
        vm.prank(KEEPER);
        (address v, address b,) = router.createCommunityLeaderboard(100, address(7), "Changed", "Changed");
        assertEq(i.vault, v);
        assertEq(i.leaderboard, b);
        assertEq(factory.count(), 1);
    }

    function testGardensStillRequiresKeeperNotOtherRegistrar() public {
        vm.prank(REGISTRAR);
        vm.expectRevert();
        router.createPlatformLeaderboard(GARDENS, 100, COMMUNITY, "Gardens");
        vm.expectRevert();
        router.configurePlatform(GARDENS, "Hijack", "Hijack", REGISTRAR);
    }

    function testInvalidIdentitiesAndMetadataRejected() public {
        vm.expectRevert();
        router.configurePlatform(bytes32(0), "a", "b", REGISTRAR);
        vm.expectRevert();
        router.configurePlatform(PLATFORM, "", "b", REGISTRAR);
        vm.expectRevert();
        router.configurePlatform(PLATFORM, "a", "12345678901234567890123456789012", REGISTRAR);
        vm.expectRevert();
        router.configurePlatform(PLATFORM, "a", "b", address(0));
        vm.prank(REGISTRAR);
        vm.expectRevert();
        router.configurePlatform(PLATFORM, "a", "b", REGISTRAR);
        vm.expectRevert();
        router.createPlatformLeaderboard(PLATFORM, 0, COMMUNITY, "sign");
        vm.expectRevert();
        router.createPlatformLeaderboard(PLATFORM, 100, bytes32(0), "sign");
        vm.expectRevert();
        router.createPlatformLeaderboard(bytes32(0), 100, COMMUNITY, "sign");
        vm.expectRevert();
        router.createPlatformLeaderboard(GARDENS, 100, bytes32(uint256(1) << 160 | 7), "collision");
    }

    function testBareV2RegistrarCannotCreateBoardWithoutMetadata() public {
        bytes32 other = keccak256("unconfigured");
        router.setPlatformRegistrar(other, REGISTRAR);
        vm.prank(REGISTRAR);
        vm.expectRevert();
        router.createPlatformLeaderboard(other, 100, COMMUNITY, "sign");
    }

    function testFactoryFailureRollsBackVaultDeploymentAndCanRetry() public {
        address predicted = router.predictPlatformVault(PLATFORM, 100, COMMUNITY);
        factory.setFailure(true);
        vm.prank(REGISTRAR);
        vm.expectRevert();
        router.createPlatformLeaderboard(PLATFORM, 100, COMMUNITY, "sign");
        assertEq(predicted.code.length, 0);
        assertEq(router.platformIntegration(PLATFORM, 100, COMMUNITY).vault, address(0));
        factory.setFailure(false);
        create(PLATFORM, 100, COMMUNITY);
        assertGt(predicted.code.length, 0);
    }

    function testMismatchedTokenOrBoardWiringReverts() public {
        router.setStreamingLeaderboardFactory(address(new ProvisioningFactory(address(0xBAD))));
        vm.prank(REGISTRAR);
        vm.expectRevert();
        router.createPlatformLeaderboard(PLATFORM, 100, COMMUNITY, "sign");
        router.setStreamingLeaderboardFactory(address(factory));
        factory.setBadBoard(true, false);
        vm.prank(REGISTRAR);
        vm.expectRevert();
        router.createPlatformLeaderboard(PLATFORM, 100, COMMUNITY, "sign");
        factory.setBadBoard(false, true);
        vm.prank(REGISTRAR);
        vm.expectRevert();
        router.createPlatformLeaderboard(PLATFORM, 100, COMMUNITY, "sign");
        assertEq(factory.count(), 0);
    }

    function testReentryCannotCreateSecondBoardEvenForAuthorizedFactory() public {
        router.setPlatformRegistrar(PLATFORM, address(factory));
        factory.setReentry(abi.encodeCall(router.createPlatformLeaderboard, (PLATFORM, 100, COMMUNITY, "reentry")));
        create(PLATFORM, 100, COMMUNITY);
        assertFalse(factory.reentered());
        assertEq(factory.count(), 1);
    }

    function testFuzzNamespaceIsolation(bytes32 other, uint64 chain) public {
        vm.assume(other != PLATFORM && other != GARDENS && other != bytes32(0));
        vm.assume(chain != 0 && chain != 100);
        router.configurePlatform(other, "Second", "second", REGISTRAR);
        (, PlatformCommunityRouter.PlatformIntegration memory a) = create(PLATFORM, 100, COMMUNITY);
        (, PlatformCommunityRouter.PlatformIntegration memory b) = create(other, 100, COMMUNITY);
        (, PlatformCommunityRouter.PlatformIntegration memory c) = create(PLATFORM, chain, COMMUNITY);
        assertTrue(a.vault != b.vault && b.vault != c.vault && a.vault != c.vault);
        assertTrue(a.leaderboard != b.leaderboard && b.leaderboard != c.leaderboard);
    }

    function testCreatedBoardRevenueUsesDynamicCommunityAdapter() public {
        MockRegistryCommunity community = new MockRegistryCommunity(address(0x111));
        address a = address(
            new ERC1967Proxy(
                address(new GardensPlatformAdapter()),
                abi.encodeCall(GardensPlatformAdapter.initialize, (address(this), address(router)))
            )
        );
        router.setPlatformAdapter(PLATFORM, a);
        (, PlatformCommunityRouter.PlatformIntegration memory i) =
            create(PLATFORM, block.chainid, bytes32(uint256(uint160(address(community)))));
        vm.deal(i.vault, 1 ether);
        community.setCouncilSafe(address(0x222));
        bytes32 key = PlatformIdentity.key(PLATFORM, block.chainid, bytes32(uint256(uint160(address(community)))));
        bytes32 payoutId = router.nextPlatformPayoutId(key);
        vm.prank(KEEPER);
        router.sweepPlatform(PlatformRevenueRouter.PlatformSweep(key, payoutId, 1 ether, 0, bytes32(0), 1 ether), "");
        assertEq(address(0x111).balance, 0);
        assertEq(address(0x222).balance, 1 ether);
        assertEq(i.vault.balance, 0);
    }
}
