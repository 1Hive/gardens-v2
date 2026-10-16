// SPDX-License-Identifier: AGPL-3.0-only
pragma solidity ^0.8.19;

import {ProxyOwnableUpgrader} from "../../ProxyOwnableUpgrader.sol";
import {
    ReentrancyGuardUpgradeable
} from "openzeppelin-contracts-upgradeable/contracts/security/ReentrancyGuardUpgradeable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IRegistryCommunitySafe} from "../interfaces/IRegistryCommunitySafe.sol";

/// @notice Only Gardens-specific behavior: resolve the current council at delivery time.
contract GardensPlatformAdapter is ProxyOwnableUpgrader, ReentrancyGuardUpgradeable {
    using SafeERC20 for IERC20;
    address public receiver;
    uint256[49] private __gap;
    error InvalidDelivery();
    event CommunityRevenueTransferred(
        bytes32 indexed payoutId, address indexed community, address indexed beneficiary, address token, uint256 amount
    );

    function initialize(address owner_, address receiver_) external initializer {
        if (owner_ == address(0) || receiver_.code.length == 0) revert InvalidDelivery();
        ProxyOwnableUpgrader.initialize(owner_);
        __ReentrancyGuard_init();
        receiver = receiver_;
    }

    function transferToCommunity(bytes32 communityId, bytes32 payoutId, address token, uint256 amount)
        external
        payable
        nonReentrant
        returns (address beneficiary)
    {
        if (msg.sender != receiver || amount == 0 || uint256(communityId) >> 160 != 0) revert InvalidDelivery();
        address community = address(uint160(uint256(communityId)));
        beneficiary = IRegistryCommunitySafe(community).councilSafe();
        if (beneficiary == address(0) || beneficiary == receiver || beneficiary == address(this)) {
            revert InvalidDelivery();
        }
        if (token == address(0)) {
            if (msg.value != amount) revert InvalidDelivery();
            (bool ok,) = payable(beneficiary).call{value: amount}("");
            if (!ok) revert InvalidDelivery();
        } else {
            if (msg.value != 0) revert InvalidDelivery();
            IERC20(token).safeTransferFrom(receiver, beneficiary, amount);
        }
        emit CommunityRevenueTransferred(payoutId, community, beneficiary, token, amount);
    }
}
