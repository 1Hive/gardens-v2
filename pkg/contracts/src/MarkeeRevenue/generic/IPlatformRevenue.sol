// SPDX-License-Identifier: AGPL-3.0-only
pragma solidity ^0.8.19;

struct PlatformEnvelope {
    bytes32 payoutId;
    bytes32 communityKey;
    bytes32 platformId;
    bytes32 communityId;
}

struct PlatformBridgeRequest {
    uint256 destinationChainId;
    address destinationReceiver;
    address refundRecipient;
    uint256 amount;
    uint256 minAmountOut;
    PlatformEnvelope envelope;
}

interface IPlatformTransferAdapter {
    function receiver() external view returns (address);
    function transferToCommunity(bytes32 communityId, bytes32 payoutId, address token, uint256 amount)
        external
        payable
        returns (address beneficiary);
}

interface IPlatformBridgeAdapter {
    function bridgeETH(PlatformBridgeRequest calldata request, bytes calldata quote)
        external
        payable
        returns (bytes32 transferId, uint256 minimumOutput);
}

interface IPlatformRevenueReceiver {
    function receiveNative(PlatformEnvelope calldata envelope) external payable returns (bytes32);
    function receiveToken(PlatformEnvelope calldata envelope, address token, uint256 amount) external returns (bytes32);
}

library PlatformIdentity {
    bytes32 internal constant GARDENS = keccak256("gardens");

    function key(bytes32 platform, uint256 chain, bytes32 community) internal pure returns (bytes32) {
        return keccak256(abi.encode(platform, chain, community));
    }
}
