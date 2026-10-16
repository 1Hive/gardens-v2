// SPDX-License-Identifier: AGPL-3.0-only
pragma solidity ^0.8.19;

import {ProxyOwnableUpgrader} from "../../ProxyOwnableUpgrader.sol";
import {
    ReentrancyGuardUpgradeable
} from "openzeppelin-contracts-upgradeable/contracts/security/ReentrancyGuardUpgradeable.sol";

interface IPlatformJBDirectory {
    function primaryTerminalOf(uint256 projectId, address token) external view returns (address);
    function isTerminalOf(uint256 projectId, address terminal) external view returns (bool);
}

interface IPlatformJBTerminal {
    function addToBalanceOf(
        uint256 projectId,
        address token,
        uint256 amount,
        bool shouldReturnHeldFees,
        string calldata memo,
        bytes calldata metadata
    ) external payable;
}

/// @notice Native ETH only. Credits project balance without paying/minting tokens.
contract RevnetPlatformAdapter is ProxyOwnableUpgrader, ReentrancyGuardUpgradeable {
    address public receiver;
    IPlatformJBDirectory public directory;
    uint256[48] private __gap;
    error InvalidDelivery();

    function initialize(address owner_, address receiver_, address directory_) external initializer {
        if (owner_ == address(0) || receiver_.code.length == 0 || directory_.code.length == 0) {
            revert InvalidDelivery();
        }
        ProxyOwnableUpgrader.initialize(owner_);
        __ReentrancyGuard_init();
        receiver = receiver_;
        directory = IPlatformJBDirectory(directory_);
    }

    function transferToCommunity(bytes32 community, bytes32, address token, uint256 amount)
        external
        payable
        nonReentrant
        returns (address beneficiary)
    {
        if (
            msg.sender != receiver || token != address(0) || amount == 0 || msg.value != amount
                || community == bytes32(0)
        ) revert InvalidDelivery();
        address nativeToken = address(0xEEEe);
        uint256 project = uint256(community);
        beneficiary = directory.primaryTerminalOf(project, nativeToken);
        if (beneficiary.code.length == 0 || !directory.isTerminalOf(project, beneficiary)) revert InvalidDelivery();
        IPlatformJBTerminal(beneficiary).addToBalanceOf{value: amount}(
            project, nativeToken, amount, false, "Markee community revenue", ""
        );
    }
}
