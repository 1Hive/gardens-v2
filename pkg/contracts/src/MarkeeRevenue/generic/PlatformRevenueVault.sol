// SPDX-License-Identifier: AGPL-3.0-only
pragma solidity ^0.8.19;

import {ReentrancyGuard} from "@openzeppelin/contracts/security/ReentrancyGuard.sol";
import {ISETH} from "@superfluid-finance/ethereum-contracts/contracts/interfaces/tokens/ISETH.sol";
import {IWETH9} from "../interfaces/IWETH9.sol";

/// @notice Future platforms only. Existing Gardens vaults remain unchanged.
/// Uses the legacy release ABI so one router can operate both vault generations.
contract PlatformRevenueVault is ReentrancyGuard {
    address public router;
    bytes32 public communityKey;
    ISETH public ethx;
    IWETH9 public weth;
    error InvalidVaultOperation();

    constructor() {
        router = address(1);
    }

    function initialize(bytes32 key, address ethx_, address weth_) external {
        if (router != address(0) || key == bytes32(0) || ethx_.code.length == 0 || weth_.code.length == 0) {
            revert InvalidVaultOperation();
        }
        router = msg.sender;
        communityKey = key;
        ethx = ISETH(ethx_);
        weth = IWETH9(weth_);
    }
    receive() external payable {}

    function availableRevenue() external view returns (uint256 nativeETH, uint256 x, uint256 w, uint256 total) {
        nativeETH = address(this).balance;
        x = ethx.balanceOf(address(this));
        w = weth.balanceOf(address(this));
        total = nativeETH + x + w;
    }

    function releaseRevenue(address payable recipient) external nonReentrant returns (uint256 amount) {
        if (msg.sender != router || recipient == address(0)) revert InvalidVaultOperation();
        uint256 x = ethx.balanceOf(address(this));
        uint256 w = weth.balanceOf(address(this));
        if (x != 0) ethx.downgradeToETH(x);
        if (w != 0) weth.withdraw(w);
        amount = address(this).balance;
        (bool ok,) = recipient.call{value: amount}("");
        if (!ok) revert InvalidVaultOperation();
    }
}
