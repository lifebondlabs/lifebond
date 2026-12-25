# LifeBond

A savings vault protocol: members set a goal and build it with monthly payments.

> **Test version. Unaudited. Not live on mainnet. Test funds only.**
> Nothing here is an offer of insurance, banking or investment. Funds can be lost.

## How a vault works
- Goal of 1,000 to 20,000 (test USD), any whole term from 6 to 60 months, and a down payment of 10% to 50% in whole percents. All three are fixed once the vault is created.
- The member chooses at creation: an **earning** vault (lent out, can gain or lose) or a **no-lending** vault (held, no yield).
- Earning vaults: the member keeps 50% of yield rising to 80% while building, and 100% after the goal.
- 1% of the down payment and 2% of monthly payments are held as cash in the rebate reserve. Members who finish can get them back. Not guaranteed (bugs, stablecoin failure).
- Leaving early costs 3%. A lapsed vault costs 5%, after a 30-day grace and 90-day fault period.

- **Automatic payments** (off by default): after `setAutopay(true)` and a token allowance, anyone can call `autoPay()` to collect one due installment. Something has to call it.
- **Hardship pause:** once per vault, before lapse, remaining due dates move back 3 periods.

- **Payment clock:** time when payments cannot be taken (factory pause; for earning vaults also a lending pause, a recorded unreadable platform, or a write-off) does not count toward due dates or lapse. An unreadable platform counts from when someone calls `LendingManager.sync()`.
- After a write-off, an earning vault that has not lapsed pays no exit fee and gets its rebate fees back.
- Deployment must call `LendingManager.setFactory(factory)`; vaults cannot be created without it.

- **Partial withdrawal:** once per vault, up to 25% of the balance, 3% fee, only with at least 6 payments left; remaining installments rise so the end date stays. Full rules and a worked example: [STATES.md](STATES.md).
- **Recovery wallet** (`backup` in the code): after 12 quiet periods it can request the vault, and takes control one period later unless the owner acts. A recovery wallet is a technical access setting, not a will, trust or beneficiary designation. It does not decide who legally owns the money.
- Goals run from 1,000 to 20,000.

## Contracts
| File | Role |
| --- | --- |
| `src/LifeBondFactory.sol` | Creates one vault per member |
| `src/LifeBondVault.sol` | Payments, goal, fees, withdrawal |
| `src/LendingManager.sol` | Spreads earning deposits across lending adapters (50% cap each, 20% kept idle) |
| `src/AaveAdapter.sol` | Aave V3 connector. Tested against a mock only; not part of the test deployment |
| `src/PublicPool.sol` | Rebate reserve. No lending, no admin withdrawal |
| `src/Treasury.sol` | LifeBond's own revenue: 2-day delay, limits per category |
| `test/mocks/` | **Test only.** `MockUSDC` (anyone can mint) `MockAdapter` (stand-in lender with failure switches, used by the test version instead of Aave) and `MockAavePool` |

## Admin and risks
- The admin can pause deposits (not withdrawals), move funds between approved adapters, spend Treasury money within limits, and write off a platform that cannot be read (7-day public notice, once only).
- The admin address cannot be changed. A real launch needs a 2-of-3 multi-signature wallet set up **before** deployment.
- A lending loss is carried by earning-vault members. If liquidity is short, a withdrawal is refused without a fee and can be retried.
- The Aave adapter has not been run against a real Aave market (no fork or testnet test). An Aave shortfall would show as money that cannot be withdrawn, not as a lower value. Aave's test market uses its own test token, not `MockUSDC`.

## Known issues
Not fixed yet. These must be resolved or accepted before any real money.

- Only one platform write-off is possible. If a second lending platform became unreadable, withdrawals from all earning vaults would freeze.
- The payment clock is not backdated. A deadline that passes during an outage nobody has recorded can still be charged the 5% lapse fee.
- The Aave adapter has only been tested against a mock.
- Automatic payments need someone to trigger them; no trigger service exists yet.

## Setup and tests
Requires Node 20.

```
npm ci
npm test
```

The full test run takes several minutes.

## Deployment
Testnet target: January 1, 2027, on Arbitrum Sepolia. Deployment is currently done from the deploy page on the LifeBond website. A deployment script will be added to this repository later.

## License
All rights reserved. No permission to use or copy is granted. See `LICENSE`.
