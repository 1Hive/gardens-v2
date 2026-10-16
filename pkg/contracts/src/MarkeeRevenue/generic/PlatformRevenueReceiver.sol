// SPDX-License-Identifier: AGPL-3.0-only
pragma solidity ^0.8.19;

import {SquidGardensRevenueReceiver} from "../SquidGardensRevenueReceiver.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IPlatformTransferAdapter, PlatformEnvelope, PlatformIdentity} from "./IPlatformRevenue.sol";

/// @notice Append-only upgrade. Legacy bridge selectors and payout mappings
/// remain usable; legacy Gardens receipts/retries dispatch through its adapter.
contract PlatformRevenueReceiver is SquidGardensRevenueReceiver {
    using SafeERC20 for IERC20;

    struct PlatformPayout {
        PlatformEnvelope envelope;
        address token;
        uint256 amount;
        uint8 status;
    }
    bool public platformRoutingInitialized;
    bool public platformNativeEnabled;
    uint256 public platformReceiptNonce;
    mapping(bytes32 => address) public platformAdapters;
    mapping(address => bool) public platformTokens;
    mapping(bytes32 => PlatformPayout) public platformPayouts;
    uint256[45] private __platformGap;
    error InvalidPlatformConfiguration();
    event PlatformAdapterSet(bytes32 indexed platformId, address indexed adapter);
    event PlatformTokenSet(address indexed token, bool enabled);
    event PlatformRevenueReceived(
        bytes32 indexed receiptId, bytes32 indexed sourceId, bytes32 indexed communityKey, address token, uint256 amount
    );
    event PlatformPayoutDelivered(bytes32 indexed receiptId, address indexed beneficiary);
    event PlatformPayoutEscrowed(bytes32 indexed receiptId);
    event PlatformPayoutRecovered(bytes32 indexed receiptId, address indexed recipient);

    function initializePlatformRouting(address gardensAdapter, address token, bool nativeEnabled)
        external
        onlyOwner
        reinitializer(2)
    {
        if (gardensAdapter == address(0) || token.code.length == 0) revert InvalidPlatformConfiguration();
        platformRoutingInitialized = true;
        platformNativeEnabled = nativeEnabled;
        _setAdapter(PlatformIdentity.GARDENS, gardensAdapter);
        platformTokens[token] = true;
        emit PlatformTokenSet(token, true);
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
        platformAdapters[platform] = adapter;
        emit PlatformAdapterSet(platform, adapter);
    }

    function setPlatformToken(address token, bool enabled) external onlyOwner {
        if (token.code.length == 0) revert InvalidPlatformConfiguration();
        platformTokens[token] = enabled;
        emit PlatformTokenSet(token, enabled);
    }

    // Each invocation must bring fresh funds. Shared bridge dispatchers do not
    // authenticate source routers; supplied IDs are correlation, not replay keys.
    function receiveNative(PlatformEnvelope calldata envelope) external payable nonReentrant returns (bytes32) {
        if (!platformNativeEnabled) revert InvalidPlatformConfiguration();
        return _record(envelope, address(0), msg.value);
    }

    function receiveToken(PlatformEnvelope calldata envelope, address token, uint256 amount)
        external
        nonReentrant
        returns (bytes32)
    {
        if (!platformTokens[token]) revert InvalidPlatformConfiguration();
        _pullTokens(token, amount);
        return _record(envelope, token, amount);
    }

    function _record(PlatformEnvelope memory e, address token, uint256 amount) internal returns (bytes32 id) {
        if (
            !platformRoutingInitialized || amount == 0 || e.payoutId == bytes32(0) || e.platformId == bytes32(0)
                || e.communityId == bytes32(0)
                || e.communityKey != PlatformIdentity.key(e.platformId, block.chainid, e.communityId)
        ) revert InvalidPlatformConfiguration();
        id = keccak256(abi.encode(block.chainid, address(this), "platform-v2", platformReceiptNonce++));
        platformPayouts[id] = PlatformPayout(e, token, amount, 1);
        emit PlatformRevenueReceived(id, e.payoutId, e.communityKey, token, amount);
        (bool ok, address beneficiary) = _attempt(e.platformId, e.communityId, id, token, amount);
        if (ok) {
            platformPayouts[id].status = 2;
            emit PlatformPayoutDelivered(id, beneficiary);
        } else {
            emit PlatformPayoutEscrowed(id);
        }
    }

    function retryPlatformPayout(bytes32 id) external nonReentrant {
        PlatformPayout storage p = platformPayouts[id];
        if (p.status != 1) revert InvalidPlatformConfiguration();
        p.status = 2;
        (bool ok, address beneficiary) = _attempt(p.envelope.platformId, p.envelope.communityId, id, p.token, p.amount);
        if (!ok) revert TransferFailed();
        emit PlatformPayoutDelivered(id, beneficiary);
    }

    function recoverPlatformPayout(bytes32 id, address payable recipient) external onlyOwner nonReentrant {
        PlatformPayout storage p = platformPayouts[id];
        if (p.status != 1 || recipient == address(0) || recipient == address(this)) {
            revert InvalidPlatformConfiguration();
        }
        p.status = 3;
        if (p.token == address(0)) {
            (bool ok,) = recipient.call{value: p.amount}("");
            if (!ok) revert TransferFailed();
        } else {
            IERC20(p.token).safeTransfer(recipient, p.amount);
        }
        emit PlatformPayoutRecovered(id, recipient);
    }

    function _deliverNative(address community, bytes32 id, uint256 amount) internal override returns (bool, address) {
        if (!platformRoutingInitialized) return super._deliverNative(community, id, amount);
        return _attempt(PlatformIdentity.GARDENS, bytes32(uint256(uint160(community))), id, address(0), amount);
    }

    function _deliverToken(address community, bytes32 id, address token, uint256 amount)
        internal
        override
        returns (bool, address)
    {
        if (!platformRoutingInitialized) return super._deliverToken(community, id, token, amount);
        return _attempt(PlatformIdentity.GARDENS, bytes32(uint256(uint160(community))), id, token, amount);
    }

    /// @dev Approval, adapter effects and exact token accounting share one
    /// isolated subcall. Failure cannot leave approvals or partial transfers.
    function executePlatformTransfer(bytes32 platform, bytes32 community, bytes32 id, address token, uint256 amount)
        external
        returns (address beneficiary)
    {
        if (msg.sender != address(this)) revert InvalidPlatformConfiguration();
        address adapter = platformAdapters[platform];
        if (adapter.code.length == 0) revert InvalidPlatformConfiguration();
        if (token == address(0)) {
            beneficiary =
                IPlatformTransferAdapter(adapter).transferToCommunity{value: amount}(community, id, token, amount);
        } else {
            uint256 beforeBalance = IERC20(token).balanceOf(address(this));
            IERC20(token).forceApprove(adapter, amount);
            beneficiary = IPlatformTransferAdapter(adapter).transferToCommunity(community, id, token, amount);
            IERC20(token).forceApprove(adapter, 0);
            if (IERC20(token).balanceOf(address(this)) != beforeBalance - amount) revert TransferFailed();
        }
        if (beneficiary == address(0) || beneficiary == address(this) || beneficiary == adapter) {
            revert TransferFailed();
        }
    }

    function _attempt(bytes32 platform, bytes32 community, bytes32 id, address token, uint256 amount)
        internal
        returns (bool ok, address beneficiary)
    {
        uint256 available = gasleft();
        if (available < 280_000) return (false, address(0));
        uint256 limit = available - 180_000;
        if (limit > 900_000) limit = 900_000;
        bytes memory data = abi.encodeCall(this.executePlatformTransfer, (platform, community, id, token, amount));
        address target = address(this);
        assembly ("memory-safe") {
            let out := mload(0x40)
            mstore(out, 0)
            ok := call(limit, target, 0, add(data, 32), mload(data), out, 32)
            beneficiary := mload(out)
        }
    }
}
