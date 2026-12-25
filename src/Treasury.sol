// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// TEST VERSION. LifeBond's own money (yield share and fees), apart from member money.
/// Spending is announced, waits, and is capped by category. The admin should be a
/// 2-of-3 multi-signature wallet; the contract cannot check that by itself.
/// There is no emergency withdrawal.
contract Treasury {
    using SafeERC20 for IERC20;

    enum Category { Security, Legal, Development, Operations }
    uint256 public constant DELAY = 2 days;
    uint256 public constant PERIOD = 30 days;

    IERC20 public immutable token;
    address public immutable admin;
    uint256[4] public limit;                    // per category per period, fixed forever
    mapping(uint256 => mapping(uint256 => uint256)) public spentIn; // period => category

    struct Spend { address to; uint256 amount; Category category; uint256 readyAt; }
    Spend[] public spends;

    event Announced(uint256 indexed id, address indexed to, uint256 amount, Category category, string reason);
    event Cancelled(uint256 indexed id);
    event Spent(uint256 indexed id, address indexed to, uint256 amount);

    modifier onlyAdmin() { require(msg.sender == admin, "admin only"); _; }

    constructor(IERC20 _token, address _admin, uint256[4] memory _limit) {
        require(_admin != address(0), "no admin");
        token = _token;
        admin = _admin;
        limit = _limit;
    }

    function announce(address to, uint256 amount, Category category, string calldata reason)
        external onlyAdmin returns (uint256 id)
    {
        require(to != address(0) && amount > 0 && amount <= limit[uint256(category)], "over limit");
        id = spends.length;
        spends.push(Spend(to, amount, category, block.timestamp + DELAY));
        emit Announced(id, to, amount, category, reason);
    }

    function cancel(uint256 id) external onlyAdmin { delete spends[id]; emit Cancelled(id); }

    function execute(uint256 id) external onlyAdmin {
        Spend memory s = spends[id];
        require(s.amount > 0, "nothing");
        require(block.timestamp >= s.readyAt, "wait");
        uint256 p = block.timestamp / PERIOD;
        spentIn[p][uint256(s.category)] += s.amount;
        require(spentIn[p][uint256(s.category)] <= limit[uint256(s.category)], "over limit");
        delete spends[id];
        token.safeTransfer(s.to, s.amount);
        emit Spent(id, s.to, s.amount);
    }
}
