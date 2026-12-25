// SPDX-License-Identifier: UNLICENSED
// TEST ONLY. Never deploy on a live network or treat as part of the protocol.
pragma solidity ^0.8.24;
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// Play money for testing. Anyone can mint. Never use on a live network.
contract MockUSDC is ERC20("Test USD Coin", "tUSDC") {
    function decimals() public pure override returns (uint8) { return 6; }
    function mint(address to, uint256 amount) external { _mint(to, amount); }
}
