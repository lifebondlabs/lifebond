// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {LifeBondVault} from "./LifeBondVault.sol";

interface IClockLink {
    function factory() external view returns (address);
    function setFactoryPaused(bool p) external;
}

contract LifeBondFactory {
    uint256 public constant MIN_GOAL = 1_000e6;
    uint256 public constant MAX_GOAL = 20_000e6;
    uint256 public constant MIN_MONTHS = 6;
    uint256 public constant MAX_MONTHS = 60;
    uint256 public constant MIN_DOWN_BPS = 1_000;  // down payment: 10% to 50% of the goal,
    uint256 public constant MAX_DOWN_BPS = 5_000;  // in whole percents

    IERC4626 public immutable manager;
    address public immutable admin;   // use a multi-signature wallet
    address public immutable publicPool;
    uint256 public immutable period;
    uint256 public immutable grace;
    uint256 public immutable fault;
    bool public paused;               // blocks deposits only
    uint256 public blockedSince;      // payment clock for no-lending vaults
    uint256 public blockedBefore;
    mapping(address => address) public vaultOf;
    mapping(address => bool) public isVault;
    address[] public allVaults;       // every vault ever created, for public statistics

    event VaultCreated(address indexed member, address vault, uint256 months);
    event Paused(bool paused);

    /// Real timing: 30 days each for period and grace, 90 days fault.
    constructor(IERC4626 _manager, address _admin, address _pool, uint256 _period, uint256 _grace, uint256 _fault) {
        require(_admin != address(0) && _period > 0, "bad setup");
        manager = _manager; admin = _admin; period = _period; grace = _grace; fault = _fault;
        require(_pool != address(0), "no pool");
        publicPool = _pool;
    }

    function createVault(uint256 months, uint256 goal, bool lends, uint256 downBps) external returns (address vault) {
        require(!paused, "deposits paused");
        require(IClockLink(address(manager)).factory() == address(this), "not linked");
        require(months >= MIN_MONTHS && months <= MAX_MONTHS, "term");
        require(downBps >= MIN_DOWN_BPS && downBps <= MAX_DOWN_BPS && downBps % 100 == 0, "down payment range");
        require(goal >= MIN_GOAL && goal <= MAX_GOAL, "goal range");
        address old = vaultOf[msg.sender];
        require(old == address(0) || LifeBondVault(old).closed(), "vault exists");
        vault = address(new LifeBondVault(manager, msg.sender, publicPool, months, goal, period, grace, fault, lends, downBps));
        vaultOf[msg.sender] = vault;
        allVaults.push(vault);
        isVault[vault] = true;
        emit VaultCreated(msg.sender, vault, months);
    }

    function vaultCount() external view returns (uint256) { return allVaults.length; }

    function setPaused(bool p) external {
        require(msg.sender == admin, "admin only");
        if (p && !paused) blockedSince = block.timestamp;
        if (!p && paused) { blockedBefore = blockedTime() + 1; blockedSince = 0; }
        paused = p;
        IClockLink(address(manager)).setFactoryPaused(p);
        emit Paused(p);
    }

    function blocked() external view returns (bool) { return paused; }

    /// Each stoppage counts one extra second, so the stored total always changes and
    /// the gas needed does not depend on when the transaction is mined.
    function blockedTime() public view returns (uint256) {
        return blockedBefore + (blockedSince == 0 ? 0 : block.timestamp - blockedSince);
    }
}
