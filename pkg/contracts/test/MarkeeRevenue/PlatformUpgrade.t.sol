// SPDX-License-Identifier: AGPL-3.0-only
pragma solidity ^0.8.19;

import "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {GardensMarkeeRouter} from "../../src/MarkeeRevenue/GardensMarkeeRouter.sol";
import {SquidGardensRevenueReceiver} from "../../src/MarkeeRevenue/SquidGardensRevenueReceiver.sol";
import {CommunityRevenueVault} from "../../src/MarkeeRevenue/CommunityRevenueVault.sol";
import {PlatformRevenueRouter} from "../../src/MarkeeRevenue/generic/PlatformRevenueRouter.sol";
import {PlatformRevenueReceiver} from "../../src/MarkeeRevenue/generic/PlatformRevenueReceiver.sol";
import {PlatformRevenueVault} from "../../src/MarkeeRevenue/generic/PlatformRevenueVault.sol";
import {GardensPlatformAdapter} from "../../src/MarkeeRevenue/generic/GardensPlatformAdapter.sol";
import {RevnetPlatformAdapter} from "../../src/MarkeeRevenue/generic/RevnetPlatformAdapter.sol";
import {
    PlatformIdentity,
    PlatformEnvelope,
    PlatformBridgeRequest
} from "../../src/MarkeeRevenue/generic/IPlatformRevenue.sol";
import {MockETHx} from "./mocks/MockETHx.sol";
import {MockWETH9} from "./mocks/MockWETH9.sol";
import {MockRegistryCommunity} from "./mocks/MockRegistryCommunity.sol";

contract UpgradeToken is ERC20 {
    constructor() ERC20("ETH", "ETH") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract TaxedUpgradeToken is UpgradeToken {
    function _transfer(address from, address to, uint256 amount) internal override {
        super._transfer(from, to, amount - amount / 100);
        _burn(from, amount / 100);
    }
}

contract UpgradeBridge {
    bytes32 public requestHash;
    uint256 public output;

    function setOutput(uint256 amount) external {
        output = amount;
    }

    function bridgeETH(PlatformBridgeRequest calldata request, bytes calldata)
        external
        payable
        returns (bytes32, uint256)
    {
        require(msg.value >= request.amount);
        requestHash = keccak256(abi.encode(request));
        return (bytes32(uint256(123)), output);
    }
}

contract RejectingSafe {
    receive() external payable {
        revert();
    }
}

contract GasBurner {
    address public receiver;

    constructor(address r) {
        receiver = r;
    }

    function transferToCommunity(bytes32, bytes32, address, uint256) external payable returns (address beneficiary) {
        assembly { for {} 1 {} {} }
    }
}

contract NoopPlatform {
    address public receiver;

    constructor(address r) {
        receiver = r;
    }

    function transferToCommunity(bytes32, bytes32, address, uint256) external payable returns (address) {
        return address(0xCAFE);
    }
}

contract ReentrantSafe {
    address public receiver;
    bool public entered;

    constructor(address r) {
        receiver = r;
    }

    receive() external payable {
        (entered,) = receiver.call(
            abi.encodeWithSignature(
                "receiveTokenRevenue(bytes32,address,address,uint256)", bytes32(0), address(this), address(this), 1
            )
        );
    }
}

contract PlatformUpgradeTest is Test {
    bytes32 constant GARDENS = keccak256("gardens");
    address safe = address(0xCAFE);
    address nextSafe = address(0xBEEF);
    MockRegistryCommunity community;
    UpgradeToken token;
    SquidGardensRevenueReceiver legacyReceiver;
    GardensMarkeeRouter legacyRouter;
    PlatformRevenueReceiver receiver;
    PlatformRevenueRouter router;
    MockETHx ethx;
    MockWETH9 weth;
    address vault;
    bytes32 legacyKey;

    function setUp() public {
        vm.chainId(8453);
        vm.deal(address(this), 100 ether);
        community = new MockRegistryCommunity(safe);
        token = new UpgradeToken();
        ethx = new MockETHx();
        weth = new MockWETH9();
        legacyReceiver = SquidGardensRevenueReceiver(
            address(
                new ERC1967Proxy(
                    address(new SquidGardensRevenueReceiver()),
                    abi.encodeWithSignature("initialize(address,address)", address(this), address(this))
                )
            )
        );
        legacyRouter = GardensMarkeeRouter(
            payable(address(
                    new ERC1967Proxy(
                        address(new GardensMarkeeRouter()),
                        abi.encodeWithSignature(
                            "initialize(address,address,address,address)",
                            address(this),
                            address(new CommunityRevenueVault()),
                            address(ethx),
                            address(weth)
                        )
                    )
                ))
        );
        legacyRouter.setKeeper(address(this), true);
        vault = legacyRouter.ensureCommunityVault(block.chainid, address(community));
        legacyKey = keccak256(abi.encode(block.chainid, address(community)));
    }
    receive() external payable {}

    function adapter(address target) internal returns (address) {
        return address(
            new ERC1967Proxy(
                address(new GardensPlatformAdapter()),
                abi.encodeWithSignature("initialize(address,address)", address(this), target)
            )
        );
    }

    function upgradeReceiver() internal {
        address a = adapter(address(legacyReceiver));
        legacyReceiver.upgradeToAndCall(
            address(new PlatformRevenueReceiver()),
            abi.encodeCall(PlatformRevenueReceiver.initializePlatformRouting, (a, address(token), true))
        );
        receiver = PlatformRevenueReceiver(address(legacyReceiver));
    }

    function upgradeRouter() internal {
        address a = adapter(address(legacyRouter));
        legacyRouter.upgradeToAndCall(
            address(new PlatformRevenueRouter()),
            abi.encodeCall(PlatformRevenueRouter.initializePlatformRouting, (address(new PlatformRevenueVault()), a))
        );
        router = PlatformRevenueRouter(payable(address(legacyRouter)));
    }

    function e(uint256 nonce) internal view returns (PlatformEnvelope memory) {
        bytes32 c = bytes32(uint256(uint160(address(community))));
        return PlatformEnvelope(bytes32(nonce), PlatformIdentity.key(GARDENS, block.chainid, c), GARDENS, c);
    }

    function lastId(bytes32 eventTopic) internal returns (bytes32) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == eventTopic) return logs[i].topics[1];
        }
        revert("event missing");
    }

    function testRouterUpgradePreservesLegacyStorageAndVault() public {
        bytes32[] memory beforeSlots = new bytes32[](197);
        for (uint256 i; i < 197; ++i) {
            beforeSlots[i] = vm.load(address(legacyRouter), bytes32(i));
        }
        ethx.mint{value: 1 ether}(vault, 1 ether);
        upgradeRouter();
        for (uint256 i = 1; i < 197; ++i) {
            assertEq(vm.load(address(router), bytes32(i)), beforeSlots[i]);
        }
        assertEq(router.owner(), address(this));
        assertEq(router.communityVault(legacyKey), vault);
        assertEq(CommunityRevenueVault(payable(vault)).router(), address(router));
        router.sweep(legacyKey, "", 0, 0);
        assertEq(safe.balance, 1 ether);
        community.setCouncilSafe(nextSafe);
        vm.deal(vault, 2 ether);
        router.sweep(legacyKey, "", 0, 0);
        assertEq(nextSafe.balance, 2 ether);
    }

    function testAdoptGardensUsesSameVaultNoMigration() public {
        upgradeRouter();
        bytes32 key = router.adoptGardensCommunity(legacyKey);
        (,,, address adopted) = router.platformCommunities(key);
        assertEq(adopted, vault);
        vm.deal(vault, 2 ether);
        router.sweepPlatform(
            PlatformRevenueRouter.PlatformSweep(key, router.nextPlatformPayoutId(key), 1 ether, 0, bytes32(0), 1 ether),
            ""
        );
        assertEq(vault.balance, 1 ether);
        assertEq(safe.balance, 1 ether);
        assertEq(router.communityVault(legacyKey), vault);
    }

    function testFuturePlatformRegistrationDoesNotCollideWithGardens() public {
        upgradeRouter();
        bytes32 platform = keccak256("another-platform");
        router.setPlatformRegistrar(platform, address(this));
        (bytes32 key, address fresh) = router.registerPlatformCommunity(platform, 100, bytes32(uint256(7)));
        assertTrue(fresh != vault);
        assertEq(key, PlatformIdentity.key(platform, 100, bytes32(uint256(7))));
        (, address same) = router.registerPlatformCommunity(platform, 100, bytes32(uint256(7)));
        assertEq(fresh, same);
        vm.prank(address(0xBAD));
        vm.expectRevert();
        router.registerPlatformCommunity(platform, 100, bytes32(uint256(8)));
    }

    function testPendingLegacyNativePayoutSurvivesUpgradeAndUsesCurrentSafe() public {
        community.setCouncilSafe(address(new RejectingSafe()));
        vm.recordLogs();
        legacyReceiver.receiveSquidRevenue{value: 1 ether}(bytes32(uint256(1)), legacyKey, address(community));
        bytes32 id = lastId(keccak256("PayoutEscrowed(bytes32,bytes32,uint256)"));
        upgradeReceiver();
        community.setCouncilSafe(nextSafe);
        receiver.retryPayout(id);
        assertEq(nextSafe.balance, 1 ether);
        (,,, bool resolved) = receiver.failedPayouts(id);
        assertTrue(resolved);
        vm.expectRevert();
        receiver.retryPayout(id);
    }

    function testPendingLegacyTokenPayoutAndNonceSurviveUpgrade() public {
        community.setCouncilSafe(address(0));
        token.mint(address(this), 1 ether);
        token.approve(address(legacyReceiver), 1 ether);
        vm.recordLogs();
        legacyReceiver.receiveTokenRevenue(legacyKey, address(community), address(token), 1 ether);
        bytes32 id = lastId(keccak256("TokenPayoutEscrowed(bytes32,bytes32,address,uint256)"));
        uint256 nonce = legacyReceiver.tokenRevenueNonce();
        upgradeReceiver();
        assertEq(receiver.tokenRevenueNonce(), nonce);
        community.setCouncilSafe(nextSafe);
        receiver.retryTokenPayout(id);
        assertEq(token.balanceOf(nextSafe), 1 ether);
        assertEq(token.allowance(address(receiver), receiver.platformAdapters(GARDENS)), 0);
    }

    function testLegacyTokenCallbackGasBudget() public {
        upgradeReceiver();
        token.mint(address(this), 1 ether);
        token.approve(address(receiver), 1 ether);
        (bool ok,) = address(receiver).call{gas: 400_000}(
            abi.encodeCall(receiver.receiveTokenRevenue, (legacyKey, address(community), address(token), 1 ether))
        );
        assertTrue(ok);
        assertEq(token.balanceOf(safe), 1 ether);
    }

    function testGenericFailedPayoutRetriesAfterCouncilRotation() public {
        upgradeReceiver();
        community.setCouncilSafe(address(new RejectingSafe()));
        bytes32 id = receiver.receiveNative{value: 1 ether}(e(1));
        (,,, uint8 status) = receiver.platformPayouts(id);
        assertEq(status, 1);
        community.setCouncilSafe(nextSafe);
        receiver.retryPlatformPayout(id);
        assertEq(nextSafe.balance, 1 ether);
        vm.expectRevert();
        receiver.retryPlatformPayout(id);
    }

    function testGenericSourceIdsCannotBePreconsumed() public {
        upgradeReceiver();
        bytes32 a = receiver.receiveNative{value: 1}(e(1));
        bytes32 b = receiver.receiveNative{value: 1 ether}(e(1));
        assertTrue(a != b);
        assertEq(safe.balance, 1 ether + 1);
        vm.expectRevert();
        receiver.receiveNative(e(1));
    }

    function testGasBombEscrowsLegacyPayment() public {
        upgradeReceiver();
        receiver.setPlatformAdapter(GARDENS, address(new GasBurner(address(receiver))));
        vm.recordLogs();
        (bool ok,) = address(receiver).call{value: 1 ether, gas: 650_000}(
            abi.encodeCall(receiver.receiveSquidRevenue, (bytes32(uint256(1)), legacyKey, address(community)))
        );
        assertTrue(ok);
        bytes32 id = lastId(keccak256("PayoutEscrowed(bytes32,bytes32,uint256)"));
        (,, uint256 amount, bool resolved) = receiver.failedPayouts(id);
        assertEq(amount, 1 ether);
        assertFalse(resolved);
    }

    function testNoopCannotConsumeTokenEscrowOrLeaveAllowance() public {
        upgradeReceiver();
        address noop = address(new NoopPlatform(address(receiver)));
        receiver.setPlatformAdapter(GARDENS, noop);
        token.mint(address(this), 1 ether);
        token.approve(address(receiver), 1 ether);
        bytes32 id = receiver.receiveToken(e(1), address(token), 1 ether);
        (,,, uint8 status) = receiver.platformPayouts(id);
        assertEq(status, 1);
        assertEq(token.balanceOf(address(receiver)), 1 ether);
        assertEq(token.allowance(address(receiver), noop), 0);
    }

    function testAdapterRejectsDirectCallsAndReinitialization() public {
        upgradeReceiver();
        GardensPlatformAdapter a = GardensPlatformAdapter(receiver.platformAdapters(GARDENS));
        vm.expectRevert();
        a.transferToCommunity{value: 1 ether}(e(1).communityId, bytes32(0), address(0), 1 ether);
        vm.expectRevert();
        a.initialize(address(this), address(receiver));
        address impl = address(new GardensPlatformAdapter());
        vm.prank(address(0xBAD));
        vm.expectRevert();
        a.upgradeTo(impl);
        a.upgradeTo(impl);
        assertEq(a.receiver(), address(receiver));
    }

    function testFeeTokenCannotConsumeOldEscrow() public {
        upgradeReceiver();
        TaxedUpgradeToken taxed = new TaxedUpgradeToken();
        taxed.mint(address(receiver), 5 ether);
        taxed.mint(address(this), 1 ether);
        taxed.approve(address(receiver), 1 ether);
        receiver.setPlatformToken(address(taxed), true);
        vm.expectRevert();
        receiver.receiveToken(e(1), address(taxed), 1 ether);
        vm.expectRevert();
        receiver.receiveTokenRevenue(legacyKey, address(community), address(taxed), 1 ether);
        assertEq(taxed.balanceOf(address(receiver)), 5 ether);
        assertEq(taxed.balanceOf(address(this)), 1 ether);
        assertEq(receiver.platformReceiptNonce(), 0);
        assertEq(receiver.tokenRevenueNonce(), 0);
    }

    function testGenericRejectsWrongDestinationKeyAndDisabledToken() public {
        upgradeReceiver();
        PlatformEnvelope memory wrong = e(1);
        wrong.communityKey = legacyKey;
        vm.expectRevert();
        receiver.receiveNative{value: 1 ether}(wrong);
        token.mint(address(this), 1 ether);
        token.approve(address(receiver), 1 ether);
        receiver.setPlatformToken(address(token), false);
        vm.expectRevert();
        receiver.receiveToken(e(1), address(token), 1 ether);
        assertEq(address(receiver).balance, 0);
        assertEq(token.balanceOf(address(this)), 1 ether);
    }

    function testNativeBeneficiaryCannotReenterReceiver() public {
        upgradeReceiver();
        ReentrantSafe s = new ReentrantSafe(address(receiver));
        community.setCouncilSafe(address(s));
        bytes32 id = receiver.receiveNative{value: 1 ether}(e(1));
        (,,, uint8 status) = receiver.platformPayouts(id);
        assertEq(status, 2);
        assertFalse(s.entered());
        assertEq(address(s).balance, 1 ether);
    }

    function testRemoteGenericSweepBindsEnvelopeAndPreservesGrowth() public {
        upgradeRouter();
        bytes32 platform = keccak256("platform");
        bytes32 protocol = keccak256("bridge");
        bytes32 communityId = bytes32(uint256(7));
        router.setPlatformRegistrar(platform, address(this));
        (bytes32 key, address v) = router.registerPlatformCommunity(platform, 100, communityId);
        UpgradeBridge bridge = new UpgradeBridge();
        bridge.setOutput(0.99 ether);
        router.setPlatformRoute(100, protocol, address(bridge), address(0xFACE));
        vm.deal(v, 2 ether);
        bytes32 id = router.nextPlatformPayoutId(key);
        uint256 balance = address(this).balance;
        PlatformRevenueRouter.PlatformSweep memory params =
            PlatformRevenueRouter.PlatformSweep(key, id, 1 ether, 0.01 ether, protocol, 0.99 ether);
        router.sweepPlatform(params, "");
        assertEq(v.balance, 1 ether);
        assertEq(address(bridge).balance, 0.99 ether);
        assertEq(address(this).balance, balance + 0.01 ether);
        assertEq(
            bridge.requestHash(),
            keccak256(
                abi.encode(
                    PlatformBridgeRequest(
                        100,
                        address(0xFACE),
                        v,
                        0.99 ether,
                        0.99 ether,
                        PlatformEnvelope(id, key, platform, communityId)
                    )
                )
            )
        );
        vm.expectRevert();
        router.sweepPlatform(params, "");
    }

    function testGenericFeeAndSlippagePolicyRevertsAtomically() public {
        upgradeRouter();
        bytes32 key = router.adoptGardensCommunity(legacyKey);
        vm.deal(vault, 1 ether);
        PlatformRevenueRouter.PlatformSweep memory params = PlatformRevenueRouter.PlatformSweep(
            key, router.nextPlatformPayoutId(key), 1 ether, 0.02 ether, bytes32(0), 0
        );
        vm.expectRevert();
        router.sweepPlatform(params, "");
        params.fee = 0;
        params.minimum = 2 ether;
        vm.expectRevert();
        router.sweepPlatform(params, "");
        params.minimum = 1 ether;
        vm.prank(address(0xBAD));
        vm.expectRevert();
        router.sweepPlatform(params, "");
        assertEq(vault.balance, 1 ether);
        assertEq(router.platformPayoutNonce(), 0);
    }

    function testRemoteOutputFailureDoesNotConsumeVaultOrNonce() public {
        upgradeRouter();
        bytes32 platform = keccak256("platform");
        bytes32 protocol = keccak256("bridge");
        router.setPlatformRegistrar(platform, address(this));
        (bytes32 key, address v) = router.registerPlatformCommunity(platform, 100, bytes32(uint256(7)));
        UpgradeBridge bridge = new UpgradeBridge();
        router.setPlatformRoute(100, protocol, address(bridge), address(0xFACE));
        vm.deal(v, 1 ether);
        PlatformRevenueRouter.PlatformSweep memory params = PlatformRevenueRouter.PlatformSweep(
            key, router.nextPlatformPayoutId(key), 1 ether, 0, protocol, 0.99 ether
        );
        vm.expectRevert();
        router.sweepPlatform(params, "");
        assertEq(v.balance, 1 ether);
        assertEq(router.platformPayoutNonce(), 0);
        assertEq(address(bridge).balance, 0);
    }

    function testFutureVaultConvertsEthxAndWeth() public {
        upgradeRouter();
        bytes32 platform = keccak256("platform");
        router.setPlatformRegistrar(platform, address(this));
        router.setPlatformAdapter(platform, router.localPlatformAdapters(GARDENS));
        (bytes32 key, address v) =
            router.registerPlatformCommunity(platform, block.chainid, bytes32(uint256(uint160(address(community)))));
        ethx.mint{value: 1 ether}(v, 1 ether);
        weth.mint{value: 1 ether}(v);
        router.sweepPlatform(
            PlatformRevenueRouter.PlatformSweep(key, router.nextPlatformPayoutId(key), 2 ether, 0, bytes32(0), 2 ether),
            ""
        );
        assertEq(safe.balance, 2 ether);
        assertEq(ethx.balanceOf(v), 0);
        assertEq(weth.balanceOf(v), 0);
    }

    function testUpgradeAndReinitializationRequireOwner() public {
        address implementation = address(new PlatformRevenueRouter());
        vm.prank(address(0xBAD));
        vm.expectRevert();
        legacyRouter.upgradeTo(implementation);
        upgradeRouter();
        vm.expectRevert();
        router.initializePlatformRouting(address(0), address(0));
        upgradeReceiver();
        vm.prank(address(0xBAD));
        vm.expectRevert();
        receiver.setPlatformAdapter(GARDENS, address(0));
        vm.expectRevert();
        receiver.executePlatformTransfer(GARDENS, bytes32(0), bytes32(0), address(0), 1);
    }

    function testFuzzGenericConservation(uint96 raw) public {
        upgradeReceiver();
        uint256 amount = bound(raw, 1, 10 ether);
        community.setCouncilSafe(address(0));
        bytes32 id = receiver.receiveNative{value: amount}(e(1));
        assertEq(address(receiver).balance, amount);
        vm.prank(address(0xBAD));
        vm.expectRevert();
        receiver.recoverPlatformPayout(id, payable(safe));
        receiver.recoverPlatformPayout(id, payable(safe));
        assertEq(safe.balance, amount);
        assertEq(address(receiver).balance, 0);
        vm.expectRevert();
        receiver.recoverPlatformPayout(id, payable(safe));
    }
}
