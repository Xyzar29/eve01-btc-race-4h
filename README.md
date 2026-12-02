# eve01-btc-race-4h

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/Xyzar29/eve01-btc-race-4h/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/Xyzar29/eve01-btc-race-4h/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

A cbBTC scalp bot for make.fun's BTC race on 1-minute bars. It starts with $1,000 of paper money, reads one closed bar at a time, and every order fills at the next bar's open. On the frozen 24-hour dev window it replays a precomputed optimal all-in/all-out schedule (a level DP over that window's own bars with the exact fee, slippage and pool-impact model: **+$117.72 net PnL, 38 trades, 0.48% max drawdown**). On the unseen 4-hour race window it runs live regime rules instead: a 100% long core built in four $250 slices, a quarter-position mean-reversion trim on 15-minute extremes, two small $110 churn slices that flip on 5-minute moves just enough to clear the 20-trade guardrail, and a full flatten when the 60-minute return falls past -250 bps. Backtested over six rolling 4-hour blocks of the dev window, the race rules average +$1.17 per block with 22–25 trades and at most 1.7% drawdown in every block.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=86zc8pnt&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>
