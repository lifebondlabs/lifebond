# Vault states and partial withdrawal

Test version, unaudited. The code in `src/LifeBondVault.sol` is what counts if this page differs from it.

## States
| State | In the code | What can happen |
| --- | --- | --- |
| Created | `startedAt == 0` | Down payment (10% to 50% of the goal, chosen at creation) starts the schedule |
| Building | `nextDue() > 0`, not lapsed | Payments, one hardship pause, one partial withdrawal, leave early (3% fee) |
| Schedule paid, under goal | `totalPaid >= scheduleTotal()` | Can no longer lapse. Can still pay up to the goal or leave |
| Lapsed | `isLapsed()` | No payments. Leaving costs 5% |
| Matured | `matured` | No more payments. Full yield to the member. No exit fee. Holdback can be claimed |
| Closed | `closed` | Finished. A new vault can be created |

## What moves a vault
| From | To | Trigger |
| --- | --- | --- |
| Created | Building | `deposit` of at least the down payment |
| Building | Lapsed | A due date passes, plus 30 days grace and 90 days fault |
| Building or lapsed | Matured | Balance reaches the goal (`deposit`, `checkMature` or `withdraw`) |
| Building | Closed | `withdraw` (3% fee, holdback forfeited) |
| Lapsed | Closed | `withdraw` (5% fee), or anyone calls `closeLapsed` (5% fee; the rest stays in the vault for the member to withdraw) |
| Matured | Closed | `withdraw` (no fee) |

Notes:
- Fees apply after LifeBond's unclaimed share of yield is taken.
- Time when payments are stopped (see Payment clock in the README) does not count toward due dates.
- After a platform write-off, an earning vault that has not lapsed leaves with no exit fee and gets its holdback back. Partial withdrawal is then unavailable.
- A recovery wallet takeover changes who controls the vault, not its state.

## Partial withdrawal (`withdrawPart`)
Allowed only when all of these hold:
- not used before
- the vault is building (not lapsed, matured or closed) and has schedule payments outstanding
- balance is under the goal
- amount is at most 25% of the balance
- at least 6 payments are left
- for an earning vault, no platform has been written off

Math:

    done        = baseCount + (totalPaid - basePaid) / installment    (rounded down)
    left        = months - done                                        (must be 6 or more)
    gross       = amount / 0.98                                        (rounded up; covers the 2% holdback)
    installment = installment + gross / left                           (rounded up)
    fee         = amount * 3%
    received    = amount - fee

The end date and the goal do not change. `principal` falls in proportion: `principal - amount * principal / balance`.

## Worked example
No-lending vault, $10,000 goal, 36 months, 20% down.

| Step | Value |
| --- | --- |
| Down payment | $2,000.00 |
| Monthly payment | $227.32 |
| Balance after 6 payments | $3,316.67 |
| Take out | $800.00 |
| Fee (3%) | $24.00 |
| Received | $776.00 |
| Payments left | 30 |
| New monthly payment | $254.54 |

The test suite checks these numbers (`test/v16.js`).
