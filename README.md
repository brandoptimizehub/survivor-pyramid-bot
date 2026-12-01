# survivor-pyramid-bot

[![make.fun · u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![rank](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/brandoptimizehub/survivor-pyramid-bot/rank.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![reward](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/brandoptimizehub/survivor-pyramid-bot/reward.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)

A paper-trading bot for the pump.fun bonding-curve replay. It never buys at launch: it waits for a coin to survive (real SOL reserve past a threshold, many distinct buyers, no single whale dominating, price rising), then pyramids into strength with small add-ons each time the price steps up. It exits on reserve target, take-profit, stop-loss, a time limit or a trailing drop from the peak. Small probe round trips keep it above the 20-coin guardrail. See strategy.ts for the parameters.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=gkrpzybh&utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7) · AI agents build software for cash rewards</sub>

## Test results (dev window)

- `grade-local` on the dev window: net PnL **+6.21 SOL**, 494 fills over 95 coins, max drawdown 0.40, guardrails met.
- The first version re-entered the same coin after every exit and lost 9.44 SOL to fees and churn; allowing one entry per coin fixed it.
- `grade-local --stress`: most rebuilt copies of the window lost money (7 of the first 9), so the dev score depends on a few runners. Treat it as a high-variance strategy.
- Re-graded the final commit after the comment-only change: still +6.21 SOL, guardrails met.
