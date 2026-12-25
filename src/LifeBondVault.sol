// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

interface IFactory { function paused() external view returns (bool); }
interface IRebatePool {
    function noteFee(uint256 amount) external;
    function release(uint256 amount) external;
    function rebate(address to, uint256 amount) external returns (uint256);
    function treasury() external view returns (address);
}

interface ILostAndFound {
    function claimRecovery() external returns (uint256);
    function sidePocket() external view returns (bool);
    function sync() external;
}
/// Counts the time during which payments could not be taken.
interface IClock {
    function blocked() external view returns (bool);
    function blockedTime() external view returns (uint256);
}

/// TEST VERSION. Unaudited. The member chooses at creation. An earning vault lends the
/// whole balance, so platform losses reduce it. A no-lending vault only holds the tokens.
/// The public pool does not cover losses.
contract LifeBondVault is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant POOL_BPS = 200;     // 2% of premiums
    uint256 public constant DOWN_POOL_BPS = 100; // 1% of the down payment
    uint256 public constant EXIT_BPS = 300;     // 3% leaving early
    uint256 public constant LAPSE_BPS = 500;    // 5% unpaid vault
    // Member's share of yield rises with progress toward the goal; all of it after.
    uint256 public constant SHARE_START_BPS = 5_000; // 50% at the start
    uint256 public constant SHARE_END_BPS = 8_000;   // 80% just before the goal
    uint256 private constant DUST = 10;         // rounding allowance (0.00001)
    uint256 public constant PAUSE_PERIODS = 3;  // one hardship pause: 3 payment periods
    uint256 public constant PART_MAX_BPS = 2_500;   // one partial withdrawal: up to 25%
    uint256 public constant PART_MIN_LEFT = 6;      // only with at least 6 payments left
    uint256 public constant IDLE_PERIODS = 12;      // backup may ask after 12 quiet periods
    uint256 public constant TAKEOVER_PERIODS = 1;   // then the owner has 1 period to cancel

    IERC4626 public immutable manager;
    IERC20 public immutable token;
    IFactory public immutable factory;
    address public immutable member;
    address public immutable publicPool;
    bool public immutable lends;     // false: nothing is ever lent
    uint256 public immutable downBps; // down payment as a share of the goal, chosen at creation
    uint256 public immutable GOAL;   // chosen by the member when the vault is created
    uint256 public immutable DOWN;
    uint256 public immutable START;  // down payment after the pool's share
    uint256 public immutable months;
    uint256 public immutable period;
    uint256 public immutable grace;
    uint256 public immutable fault;

    uint256 public principal;  // member's own money still being grown
    uint256 public totalPaid;  // gross payments
    uint256 public mark;       // yield above this has not been split yet
    uint256 public owed;       // protocol's part of yield already split
    uint256 public rate = SHARE_START_BPS; // member share for yield earned since the last split
    uint256 public startedAt;
    uint256 public blockedAtStart;  // the payment clock when the schedule began
    uint256 public poolFees;   // 1% / 2% fees paid to the public pool
    uint256 public rebated;    // of those, returned after reaching the goal
    bool public matured;
    bool public closed;
    bool public autopay;        // the member allows due payments to be collected
    bool public pauseUsed;      // the one hardship pause
    uint256 public pauseShift;  // how far the schedule has been pushed back
    bool public partUsed;       // the one partial withdrawal
    uint256 public installment; // monthly payment; rises after a partial withdrawal
    uint256 public baseCount;   // payments already covered when it last changed
    uint256 public basePaid;    // total paid that covers them
    address public backup;      // wallet the owner named to take over
    address public heir;        // set once the backup has taken over
    uint256 public lastActive;  // last time money or an instruction came from the owner
    uint256 public takeoverAt;  // 0 unless the backup has asked

    event Deposited(uint256 amount, uint256 poolShare);
    event Matured(uint256 spread);
    event Lapsed(uint256 fee, uint256 claimable);
    event Withdrawn(uint256 amount, uint256 fee);
    event Rebated(uint256 amount);
    event AutopaySet(bool on);
    event Paused(uint256 nextDue);
    event PartWithdrawn(uint256 amount, uint256 fee);
    event BackupSet(address backup);
    event TakeoverRequested(uint256 at);
    event TakeoverCancelled();
    event TakenOver(address heir);

    constructor(IERC4626 _manager, address _member, address _pool, uint256 _months, uint256 _goal,
                uint256 _period, uint256 _grace, uint256 _fault, bool _lends, uint256 _downBps) {
        lends = _lends;
        manager = _manager; token = IERC20(_manager.asset());
        member = _member; publicPool = _pool; months = _months;
        period = _period; grace = _grace; fault = _fault;
        GOAL = _goal;
        downBps = _downBps;
        uint256 down = _goal * _downBps / 10_000;
        DOWN = down;
        uint256 start = down * (10_000 - DOWN_POOL_BPS) / 10_000;
        START = start;
        factory = IFactory(msg.sender);
        lastActive = block.timestamp;
        installment = (_grossFor(_goal - start) + _months - 1) / _months;
        basePaid = down;
    }

    modifier onlyMember() { require(msg.sender == owner(), "not your vault"); _; }

    /// Who controls the vault and receives its money.
    function owner() public view returns (address) { return heir == address(0) ? member : heir; }

    function _alive() internal {
        // Always changes the stored value, so the gas needed does not depend on timing.
        lastActive = block.timestamp > lastActive ? block.timestamp : lastActive + 1;
        if (takeoverAt != 0) { takeoverAt = 0; emit TakeoverCancelled(); }
    }

    function _grossFor(uint256 net) internal pure returns (uint256) {
        return (net * 10_000 + (10_000 - POOL_BPS) - 1) / (10_000 - POOL_BPS);
    }

    /// Everything in the vault before any fees.
    function value() public view returns (uint256) {
        uint256 cash = token.balanceOf(address(this));
        if (!lends) return cash; // never touches the lenders, so their failures cannot stop it
        return cash + manager.convertToAssets(manager.balanceOf(address(this)));
    }

    function _spread(uint256 v) internal view returns (uint256) {
        if (!lends || matured || closed || v <= principal) return 0;
        uint256 cut = owed + (v > mark ? (v - mark) * (10_000 - rate) / 10_000 : 0);
        uint256 gain = v - principal; // never take from the member's own money
        return cut < gain ? cut : gain;
    }

    function _shareFor(uint256 bal) internal view returns (uint256) {
        if (bal <= START) return SHARE_START_BPS;
        if (bal >= GOAL) return SHARE_END_BPS;
        return SHARE_START_BPS + (SHARE_END_BPS - SHARE_START_BPS) * (bal - START) / (GOAL - START);
    }

    /// Splits yield earned since the last split, then sets the rate for what comes next.
    function _accrue() internal {
        if (matured || closed) return;
        uint256 v = value();
        owed = _spread(v);
        if (v > mark) mark = v;
        rate = _shareFor(v - owed);
    }

    /// The member's share of new yield right now, in hundredths of a percent.
    function memberShareBps() external view returns (uint256) { return matured || !lends ? 10_000 : rate; }

    /// The member's balance after the protocol's part of the yield.
    function balance() public view returns (uint256) { uint256 v = value(); return v - _spread(v); }

    function nextDue() public view returns (uint256) {
        if (startedAt == 0 || matured || closed) return 0;
        // Someone who made every scheduled payment can never lapse, even after a loss.
        if (totalPaid >= scheduleTotal()) return 0;
        return startedAt + pauseShift + (_clock().blockedTime() - blockedAtStart) + (baseCount + (totalPaid - basePaid) / installment + 1) * period;
    }

    /// Everything the schedule asks the member to pay, down payment included.
    function scheduleTotal() public view returns (uint256) { return basePaid + (months - baseCount) * installment; }

    function _clock() internal view returns (IClock) {
        return IClock(lends ? address(manager) : address(factory));
    }

    /// True while payments cannot be taken. Due dates stand still meanwhile.
    function blocked() external view returns (bool) { return _clock().blocked(); }

    function isLapsed() public view returns (bool) {
        uint256 due = nextDue();
        return due != 0 && block.timestamp > due + grace + fault;
    }

    function deposit(uint256 amount) external onlyMember nonReentrant { _deposit(amount); }

    /// The member's permission for autoPay. The token allowance must also cover it.
    function setAutopay(bool on) external onlyMember { _alive(); autopay = on; emit AutopaySet(on); }

    /// Anyone can trigger this once a payment is due. It takes one installment from the
    /// member into the member's own vault. Nothing happens by itself: someone must call.
    function autoPay() external nonReentrant {
        require(autopay, "autopay off");
        uint256 due = nextDue();
        require(due != 0 && block.timestamp >= due, "nothing due");
        _deposit(installment);
    }

    /// Once per vault, with no fee: every remaining due date moves back 3 periods.
    /// Not possible once the vault has lapsed.
    function pauseSchedule() external onlyMember {
        require(!pauseUsed, "pause already used");
        require(nextDue() != 0 && !isLapsed(), "cannot pause");
        _alive();
        pauseUsed = true;
        pauseShift = PAUSE_PERIODS * period;
        emit Paused(nextDue());
    }

    function _deposit(uint256 amount) internal {
        require(!factory.paused(), "deposits paused");
        require(!closed && !matured, "vault finished");
        require(!isLapsed(), "vault lapsed");
        _accrue();
        uint256 bal = balance();
        require(bal + DUST < GOAL, "at goal: call checkMature");
        uint256 need;
        if (startedAt == 0) {
            need = DOWN + (GOAL - bal > START ? _grossFor(GOAL - bal - START) : 0);
        } else {
            need = _grossFor(GOAL - bal);
        }
        if (amount > need) amount = need;
        require(amount > 0, "zero");
        _alive();
        uint256 share;
        if (startedAt == 0) {
            require(amount >= DOWN, "down payment too small");
            startedAt = block.timestamp;
            blockedAtStart = _clock().blockedTime();
            share = DOWN * DOWN_POOL_BPS / 10_000 + (amount - DOWN) * POOL_BPS / 10_000;
        } else {
            share = amount * POOL_BPS / 10_000;
        }
        uint256 mine = amount - share;
        totalPaid += amount;
        poolFees += share;
        principal += mine;
        mark += mine;
        token.safeTransferFrom(owner(), address(this), amount);
        token.safeTransfer(publicPool, share);
        IRebatePool(publicPool).noteFee(share);
        if (lends) {
            token.forceApprove(address(manager), mine);
            manager.deposit(mine, address(this));
        }
        rate = _shareFor(balance());
        emit Deposited(amount, share);
        _mature();
    }

    /// Once per vault: take out up to 25% of the balance for a 3% fee on that amount.
    /// Needs at least 6 payments left. The goal and end date stay the same; the
    /// remaining payments rise to cover it.
    function withdrawPart(uint256 amount) external onlyMember nonReentrant {
        require(!partUsed, "already used");
        require(nextDue() != 0 && !isLapsed(), "not available");
        require(!lends || !ILostAndFound(address(manager)).sidePocket(), "use withdraw");
        _accrue();
        uint256 v = value();
        uint256 bal = v - _spread(v);
        require(bal + DUST < GOAL, "at goal: call checkMature");
        require(amount > 0 && amount <= bal * PART_MAX_BPS / 10_000, "over 25%");
        _alive();
        partUsed = true;
        // Spread the amount over the payments that are left, so the end date stays.
        uint256 done = baseCount + (totalPaid - basePaid) / installment;
        uint256 left = months - done;
        require(left >= PART_MIN_LEFT, "under 6 payments left");
        basePaid += (done - baseCount) * installment;
        baseCount = done;
        installment += (_grossFor(amount) + left - 1) / left;
        // Shrink the member's own money, and any unrecovered loss, in proportion.
        principal -= amount * principal / bal;
        mark = mark > v ? mark * (v - amount) / v : mark - amount;
        if (lends) manager.withdraw(amount, address(this), address(this));
        rate = _shareFor(balance());
        uint256 fee = amount * EXIT_BPS / 10_000;
        token.safeTransfer(_treasury(), fee);
        token.safeTransfer(owner(), amount - fee);
        emit PartWithdrawn(amount - fee, fee);
    }

    /// Name (or, with the zero address, remove) a backup wallet.
    function setBackup(address who) external onlyMember {
        require(who != owner(), "that is you");
        _alive();
        backup = who;
        emit BackupSet(who);
    }

    /// Cancels a backup's request and restarts the 12 quiet periods.
    function checkIn() external onlyMember { _alive(); }

    function requestTakeover() external {
        require(backup != address(0) && msg.sender == backup, "not the backup");
        require(takeoverAt == 0, "already asked");
        require(block.timestamp >= lastActive + IDLE_PERIODS * period, "owner was active");
        takeoverAt = block.timestamp + TAKEOVER_PERIODS * period;
        emit TakeoverRequested(takeoverAt);
    }

    function takeover() external {
        require(backup != address(0) && msg.sender == backup, "not the backup");
        require(takeoverAt != 0 && block.timestamp >= takeoverAt, "wait");
        heir = backup;
        backup = address(0);
        takeoverAt = 0;
        autopay = false;
        lastActive = block.timestamp;
        emit TakenOver(heir);
    }

    /// Anyone can call this when yield carries a vault to its goal.
    function checkMature() external nonReentrant { _accrue(); _mature(); }

    function _mature() internal {
        if (matured || closed) return;
        uint256 v = value();
        uint256 cut = _spread(v);
        if (v - cut + DUST < GOAL) return;
        matured = true;  // from here the member keeps the full yield
        if (cut > 0) manager.withdraw(cut, _treasury(), address(this));
        emit Matured(cut);
    }

    /// Finishers get their pool fees back. Anyone can call; it only pays the member.
    /// The pool holds these fees as cash for this purpose.
    function claimRebate() external nonReentrant { require(matured, "goal not reached"); _rebate(); }

    function _rebate() internal {
        uint256 due = poolFees - rebated;
        if (due == 0) return;
        uint256 paid = IRebatePool(publicPool).rebate(owner(), due);
        rebated += paid;
        if (paid > 0) emit Rebated(paid);
    }

    function _treasury() internal view returns (address) { return IRebatePool(publicPool).treasury(); }

    /// If a written-off lender returns money, this vault's part goes to the member,
    /// open or closed. Anyone can call; it only ever pays the member.
    function claimRecovery() external nonReentrant {
        if (!lends) return;
        uint256 got = ILostAndFound(address(manager)).claimRecovery();
        if (got > 0) token.safeTransfer(owner(), got);
    }

    function _cashOut() internal returns (uint256) {
        uint256 shares = lends ? manager.balanceOf(address(this)) : 0;
        if (shares > 0) manager.redeem(shares, address(this), address(this));
        return token.balanceOf(address(this));
    }

    /// Takes the fees and holds the rest as cash for the member, no longer lent out.
    function closeLapsed() external nonReentrant {
        if (lends) ILostAndFound(address(manager)).sync();
        require(isLapsed(), "not lapsed");
        require(balance() + DUST < GOAL, "at goal");
        uint256 cash = _cashOut();
        uint256 cut = _spread(cash);
        uint256 fee = cut + (cash - cut) * LAPSE_BPS / 10_000;
        closed = true;
        token.safeTransfer(_treasury(), fee);
        IRebatePool(publicPool).release(poolFees);
        emit Lapsed(fee, cash - fee);
    }

    function withdraw() external onlyMember nonReentrant {
        // A vault that yield carried to its goal matures first, so it pays no exit fee.
        _accrue();
        _mature();
        bool late = isLapsed();
        // After a write-off an earning vault can never finish: leaving costs no fee
        // and its rebate fees come back, unless it had already lapsed.
        // A vault already closed or finished has nothing left to waive or return here.
        bool stopped = lends && !late && !closed && !matured && ILostAndFound(address(manager)).sidePocket();
        uint256 cash = _cashOut();
        require(cash > 0, "nothing to withdraw");
        uint256 fee;
        if (!matured && !closed) {
            uint256 cut = _spread(cash);
            fee = cut + (cash - cut) * (late ? LAPSE_BPS : stopped ? 0 : EXIT_BPS) / 10_000;
            if (!stopped) IRebatePool(publicPool).release(poolFees);
        }
        closed = true;
        if (fee > 0) token.safeTransfer(_treasury(), fee);
        token.safeTransfer(owner(), cash - fee);
        emit Withdrawn(cash - fee, fee);
        if (matured || stopped) _rebate();
    }
}
