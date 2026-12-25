// SPDX-License-Identifier: UNLICENSED
// TEST ONLY. Never deploy on a live network or treat as part of the protocol.
pragma solidity ^0.8.24;
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// Fake lending platform for tests. "Interest" is extra test money sent to it.
contract MockAdapter {
    IERC20 public immutable token;
    address public immutable deployer;
    address public manager;

    constructor(IERC20 _token) { token = _token; deployer = msg.sender; }

    function setManager(address m) external {
        require(msg.sender == deployer && manager == address(0), "already set");
        manager = m;
    }
    modifier onlyManager() { require(msg.sender == manager, "manager only"); _; }

    bool public broken;
    /// Test only: pretend the platform cannot even report its balance.
    function setBroken(bool b) external { require(msg.sender == deployer); broken = b; }
    function totalAssets() external view returns (uint256) { require(!broken, "broken"); return token.balanceOf(address(this)); }
    function supply(uint256) external onlyManager {}
    function redeem(uint256 amount) external onlyManager { require(!frozen && amount <= limit, "frozen"); limit -= amount; require(token.transfer(manager, amount)); }

    bool public frozen;
    uint256 public limit = type(uint256).max;
    /// Test only: only this much can still be taken out.
    function setLimit(uint256 l) external { require(msg.sender == deployer); limit = l; }
    function available() external view returns (uint256) {
        uint256 b = token.balanceOf(address(this));
        return b < limit ? b : limit;
    }
    /// Test only: pretend the platform stopped withdrawals.
    function setFrozen(bool f) external { require(msg.sender == deployer); frozen = f; }

    /// Test only: pretend the platform lost money.
    function simulateLoss(uint256 amount) external {
        require(msg.sender == deployer);
        require(token.transfer(address(0xdead), amount));
    }
}
