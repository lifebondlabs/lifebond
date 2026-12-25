// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

interface IAavePool {
    struct ReserveConfiguration { uint256 data; }
    function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode) external;
    function withdraw(address asset, uint256 amount, address to) external returns (uint256);
    function getConfiguration(address asset) external view returns (ReserveConfiguration memory);
    function getVirtualUnderlyingBalance(address asset) external view returns (uint128);
}

interface IAToken is IERC20 {
    function UNDERLYING_ASSET_ADDRESS() external view returns (address);
    function POOL() external view returns (address);
}

/// TEST VERSION. Unaudited, and not yet run against a real Aave deployment.
/// Connects the LendingManager to one Aave V3 market for one token.
/// Limit to know: an Aave shortfall does not lower the aToken balance, so it would
/// show up as money that cannot be withdrawn, not as a lower value.
contract AaveAdapter {
    using SafeERC20 for IERC20;

    IERC20 public immutable token;
    IAavePool public immutable pool;
    IAToken public immutable aToken;
    address public immutable deployer;
    address public manager;

    constructor(IERC20 _token, IAavePool _pool, IAToken _aToken) {
        require(_aToken.UNDERLYING_ASSET_ADDRESS() == address(_token) && _aToken.POOL() == address(_pool), "wrong market");
        token = _token; pool = _pool; aToken = _aToken; deployer = msg.sender;
    }

    function setManager(address m) external {
        require(msg.sender == deployer && manager == address(0), "already set");
        manager = m;
    }

    modifier onlyManager() { require(msg.sender == manager, "manager only"); _; }

    function totalAssets() public view returns (uint256) { return aToken.balanceOf(address(this)); }

    /// The manager sends the tokens first, then calls this.
    function supply(uint256 amount) external onlyManager {
        token.forceApprove(address(pool), amount);
        pool.supply(address(token), amount, address(this), 0);
    }

    function redeem(uint256 amount) external onlyManager {
        require(pool.withdraw(address(token), amount, manager) == amount, "short withdrawal");
    }

    /// What could be taken out now. Zero if Aave has paused or deactivated the market.
    function available() external view returns (uint256) {
        uint256 cfg = pool.getConfiguration(address(token)).data;
        if ((cfg >> 56) & 1 == 0 || (cfg >> 60) & 1 == 1) return 0;
        uint256 cash = token.balanceOf(address(aToken));
        try pool.getVirtualUnderlyingBalance(address(token)) returns (uint128 v) { if (v < cash) cash = v; } catch {}
        uint256 mine = totalAssets();
        return mine < cash ? mine : cash;
    }
}
