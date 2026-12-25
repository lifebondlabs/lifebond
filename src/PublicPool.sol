// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

interface IVaultRegistry { function isVault(address v) external view returns (bool); }

/// TEST VERSION. The rebate reserve: member fees that may still be paid back.
/// It never lends, and it has no admin withdrawal.
contract PublicPool {
    using SafeERC20 for IERC20;

    IERC20 public immutable token;
    address public immutable treasury;
    address public immutable deployer;
    address public factory;    // set once, then fixed
    uint256 public reserved;   // owed back to members who finish

    event RebatePaid(address indexed to, uint256 amount);
    event Released(uint256 amount);

    constructor(IERC20 _token, address _treasury) {
        require(_treasury != address(0), "no treasury");
        token = _token;
        treasury = _treasury;
        deployer = msg.sender;
    }

    function setFactory(address f) external {
        require(msg.sender == deployer && factory == address(0) && f != address(0), "not allowed");
        factory = f;
    }

    modifier onlyVault() {
        require(factory != address(0) && IVaultRegistry(factory).isVault(msg.sender), "vaults only");
        _;
    }

    /// A vault has just sent a member's fee here.
    function noteFee(uint256 amount) external onlyVault { reserved += amount; }

    /// The member left before the goal, so their fees become LifeBond's.
    function release(uint256 amount) external onlyVault {
        reserved -= amount;
        token.safeTransfer(treasury, amount);
        emit Released(amount);
    }

    function rebate(address to, uint256 amount) external onlyVault returns (uint256) {
        reserved -= amount;
        token.safeTransfer(to, amount);
        emit RebatePaid(to, amount);
        return amount;
    }

    function totalValue() external view returns (uint256) { return token.balanceOf(address(this)); }
}
