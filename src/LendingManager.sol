// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// One adapter per lending platform (mock now, Aave next).
interface IAdapter {
    function totalAssets() external view returns (uint256);
    function supply(uint256 amount) external;   // tokens are sent first
    function redeem(uint256 amount) external;   // returns tokens to the manager
    function available() external view returns (uint256); // what can be taken out now
}

/// TEST VERSION. Unaudited. Depositors hold shares; yield or losses change share value.
contract LendingManager is ERC4626, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant CAP_BPS = 5_000;      // 50% per platform
    uint256 public constant MIN_IDLE_BPS = 2_000; // keep 20% ready
    address public immutable admin;               // multi-signature wallet
    IAdapter[] public adapters;                   // fixed at deployment
    bool public paused;                           // deposits only

    // The payment clock. While payments cannot be taken, it runs, and vaults move
    // their due dates by the same amount.
    address public factory;
    bool public factoryPaused;
    bool public unreadable;        // as last recorded by sync()
    uint256 public blockedSince;   // 0 while payments can be taken
    uint256 public blockedBefore;  // total of earlier stoppages
    event BlockedChanged(bool blocked);

    function blocked() public view returns (bool) { return blockedSince != 0; }

    /// Each stoppage counts one extra second, so the stored total always changes and
    /// the gas needed does not depend on when the transaction is mined.
    function blockedTime() public view returns (uint256) {
        return blockedBefore + (blockedSince == 0 ? 0 : block.timestamp - blockedSince);
    }

    function _tick() internal {
        bool b = paused || factoryPaused || sidePocket || unreadable;
        if (b == blocked()) return;
        if (b) blockedSince = block.timestamp;
        else { blockedBefore = blockedTime() + 1; blockedSince = 0; }
        emit BlockedChanged(b);
    }

    /// Set once, so the factory's deposit pause stops the clock too.
    function setFactory(address f) external onlyAdmin {
        require(factory == address(0) && f != address(0), "already set");
        factory = f;
    }

    function setFactoryPaused(bool p) external {
        require(msg.sender == factory, "factory only");
        factoryPaused = p;
        _tick();
    }

    /// Anyone can call: records whether every platform can report its balance.
    /// The clock can only start once someone has recorded the problem.
    function sync() public {
        bool bad;
        for (uint256 i; i < adapters.length; i++) if (!writtenOff[i] && !readable(i)) bad = true;
        unreadable = bad;
        _tick();
    }

    /// A deposit that succeeds shows the platforms can be read again.
    function _deposit(address caller, address receiver, uint256 assets, uint256 shares) internal override {
        super._deposit(caller, receiver, assets, shares);
        if (unreadable) { unreadable = false; _tick(); }
    }

    event Allocated(uint256 indexed id, uint256 amount);
    event Deallocated(uint256 indexed id, uint256 amount);
    event RedeemFailed(uint256 indexed id, uint256 amount);

    // A platform that cannot report its balance makes share prices unknown, so every
    // price-based action stops rather than guess. If it stays that way, the admin can
    // write it off after a public waiting period.
    uint256 public constant WRITE_OFF_DELAY = 7 days;
    mapping(uint256 => bool) public writtenOff;
    mapping(uint256 => uint256) public writeOffAt;
    error PlatformUnreadable(uint256 id);
    event WriteOffAnnounced(uint256 indexed id, uint256 at, string reason, string evidence);
    event WriteOffCancelled(uint256 indexed id, string reason);
    event WrittenOff(uint256 indexed id);
    event Recovered(uint256 amount);
    event RecoveryPaid(address indexed holder, uint256 amount);

    // Recovery after a write-off belongs to whoever held shares at that moment,
    // whether they have left since or not. The books are never re-opened for that
    // platform, and no new shares are ever made, so nobody can buy into it.
    bool public sidePocket;        // true after the one possible write-off
    uint256 public lostId;         // the written-off platform
    uint256 public pocketSupply;   // shares that existed at the write-off
    uint256 public recovered;      // all money got back so far
    uint256 public recoveryPaid;   // of that, already claimed
    mapping(address => uint256) public burnedSince;
    mapping(address => uint256) public claimed;

    function readable(uint256 id) public view returns (bool) {
        try adapters[id].totalAssets() returns (uint256) { return true; } catch { return false; }
    }

    /// A reason and a link to the evidence are required and stay in the public record.
    /// A write-off only removes an unreadable platform from the books. No function
    /// lets the admin change any one member's balance.
    function announceWriteOff(uint256 id, string calldata reason, string calldata evidence) external onlyAdmin {
        require(bytes(reason).length > 0 && bytes(evidence).length > 0, "reason and evidence needed");
        require(!sidePocket, "one write-off only: deploy a new system");
        require(!readable(id), "platform is readable");
        writeOffAt[id] = block.timestamp + WRITE_OFF_DELAY;
        emit WriteOffAnnounced(id, writeOffAt[id], reason, evidence);
    }

    function cancelWriteOff(uint256 id, string calldata reason) external onlyAdmin {
        require(writeOffAt[id] != 0, "nothing announced");
        writeOffAt[id] = 0;
        emit WriteOffCancelled(id, reason);
    }

    function writeOff(uint256 id) external onlyAdmin {
        require(writeOffAt[id] != 0 && block.timestamp >= writeOffAt[id], "wait");
        require(!sidePocket && !readable(id), "platform is readable");
        writtenOff[id] = true;
        writeOffAt[id] = 0;
        sidePocket = true;
        lostId = id;
        pocketSupply = totalSupply();
        unreadable = false;
        _tick();
        emit WrittenOff(id);
    }

    constructor(IERC20 token, address _admin, IAdapter[] memory _adapters)
        ERC20("LifeBond Test Shares", "lbSHARE") ERC4626(token)
    {
        require(_admin != address(0), "no admin");
        admin = _admin;
        adapters = _adapters;
    }

    modifier onlyAdmin() { require(msg.sender == admin, "admin only"); _; }

    function _decimalsOffset() internal pure override returns (uint8) { return 6; }

    /// Cash that belongs to current shares. Recovery money waiting to be claimed is not.
    function idle() public view returns (uint256) {
        return IERC20(asset()).balanceOf(address(this)) - (recovered - recoveryPaid);
    }

    /// Anyone can call this to pull back whatever a written-off platform will give.
    function recover() external nonReentrant {
        require(sidePocket, "nothing written off");
        IAdapter a = adapters[lostId];
        uint256 before = IERC20(asset()).balanceOf(address(this));
        a.redeem(a.available());
        uint256 got = IERC20(asset()).balanceOf(address(this)) - before;
        recovered += got;
        emit Recovered(got);
    }

    /// Pays the caller its part of what has been recovered.
    function claimRecovery() external nonReentrant returns (uint256 due) {
        if (pocketSupply == 0) return 0;
        uint256 units = balanceOf(msg.sender) + burnedSince[msg.sender];
        due = recovered * units / pocketSupply - claimed[msg.sender];
        if (due == 0) return 0;
        claimed[msg.sender] += due;
        recoveryPaid += due;
        IERC20(asset()).safeTransfer(msg.sender, due);
        emit RecoveryPaid(msg.sender, due);
    }

    /// After a write-off shares can only be cashed in, never made or moved.
    function _update(address from, address to, uint256 value) internal override {
        if (sidePocket) {
            require(to == address(0), "shares are frozen");
            burnedSince[from] += value;
        }
        super._update(from, to, value);
    }

    function totalAssets() public view override returns (uint256 total) {
        total = idle();
        for (uint256 i; i < adapters.length; i++) {
            if (writtenOff[i]) continue;
            try adapters[i].totalAssets() returns (uint256 v) { total += v; }
            catch { revert PlatformUnreadable(i); }
        }
    }

    function maxDeposit(address a) public view override returns (uint256) { return paused || sidePocket ? 0 : super.maxDeposit(a); }
    function maxMint(address a) public view override returns (uint256) { return paused || sidePocket ? 0 : super.maxMint(a); }
    function setPaused(bool p) external onlyAdmin { paused = p; _tick(); }

    function allocate(uint256 id, uint256 amount) external onlyAdmin nonReentrant {
        require(!writtenOff[id], "written off");
        require(amount <= idle(), "not enough idle");
        IAdapter a = adapters[id];
        IERC20(asset()).safeTransfer(address(a), amount);
        a.supply(amount);
        uint256 total = totalAssets();
        require(a.totalAssets() * 10_000 <= total * CAP_BPS, "over platform cap");
        require(idle() * 10_000 >= total * MIN_IDLE_BPS, "keep a reserve");
        emit Allocated(id, amount);
    }

    function deallocate(uint256 id, uint256 amount) external onlyAdmin nonReentrant {
        require(!writtenOff[id], "use recover");
        adapters[id].redeem(amount);
        emit Deallocated(id, amount);
    }

    /// Withdrawals pull from platforms automatically. No admin approval needed.
    function _withdraw(address caller, address receiver, address owner, uint256 assets, uint256 shares)
        internal override nonReentrant
    {
        uint256 have = idle();
        for (uint256 i; i < adapters.length && have < assets; i++) {
            if (writtenOff[i]) continue;
            uint256 there;
            try adapters[i].available() returns (uint256 v) { there = v; } catch { continue; }
            uint256 need = assets - have;
            uint256 take = need < there ? need : there;
            // A platform that refuses is skipped, so it cannot block the others.
            if (take > 0) try adapters[i].redeem(take) {} catch { emit RedeemFailed(i, take); }
            have = idle();
        }
        require(idle() >= assets, "not enough available now");
        super._withdraw(caller, receiver, owner, assets, shares);
    }
}
