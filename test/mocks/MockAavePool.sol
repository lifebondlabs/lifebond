// SPDX-License-Identifier: UNLICENSED
// TEST ONLY. A small stand-in for an Aave V3 market.
pragma solidity ^0.8.24;
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

contract MockAToken is ERC20("Test aUSDC", "taUSDC") {
    address public immutable POOL;
    address public immutable UNDERLYING_ASSET_ADDRESS;
    constructor(address underlying) { POOL = msg.sender; UNDERLYING_ASSET_ADDRESS = underlying; }
    function decimals() public pure override returns (uint8) { return 6; }
    function mint(address to, uint256 a) external { require(msg.sender == POOL); _mint(to, a); }
    function burn(address from, uint256 a) external { require(msg.sender == POOL); _burn(from, a); }
    function lend(address to, uint256 a) external { require(msg.sender == POOL); require(IERC20(UNDERLYING_ASSET_ADDRESS).transfer(to, a)); }
}

contract MockAavePool {
    struct ReserveConfiguration { uint256 data; }
    IERC20 public immutable token;
    MockAToken public immutable aToken;
    uint256 public config = 1 << 56; // active
    constructor(IERC20 _token) { token = _token; aToken = new MockAToken(address(_token)); }
    function supply(address, uint256 amount, address to, uint16) external {
        require(config == 1 << 56, "paused");
        require(token.transferFrom(msg.sender, address(aToken), amount));
        aToken.mint(to, amount);
    }
    function withdraw(address, uint256 amount, address to) external returns (uint256) {
        require((config >> 60) & 1 == 0, "paused");
        aToken.burn(msg.sender, amount);
        aToken.lend(to, amount);
        return amount;
    }
    function getConfiguration(address) external view returns (ReserveConfiguration memory) { return ReserveConfiguration(config); }
    function getVirtualUnderlyingBalance(address) external view returns (uint128) { return uint128(token.balanceOf(address(aToken))); }
    // test switches
    function setPaused(bool p) external { config = p ? (1 << 56) | (1 << 60) : 1 << 56; }
    function accrue(address to, uint256 a) external { aToken.mint(to, a); } // send matching tokens to aToken
    function borrowOut(uint256 a) external { aToken.lend(address(0xbeef), a); } // lent to borrowers
}
