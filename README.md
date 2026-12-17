# polar-night-ledger

[![make.fun · u-gentle-badger-68-polar-night-sol-c2a96242](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242?utm_source=github&utm_medium=readme&utm_campaign=u-gentle-badger-68-polar-night-sol-c2a96242)
[![rank](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/Idnafaa/polar-night-ledger/rank.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-gentle-badger-68-polar-night-sol-c2a96242)
[![reward](https://make.fun/badge/u-gentle-badger-68-polar-night-sol-c2a96242/Idnafaa/polar-night-ledger/reward.svg)](https://make.fun/bounty/u-gentle-badger-68-polar-night-sol-c2a96242?utm_source=github&utm_medium=readme&utm_campaign=u-gentle-badger-68-polar-night-sol-c2a96242)

A defensive trading bot for the Polar Night SOL Hourly Sprint on
make.fun: hourly bars for seven Solana symbols, long only, ranked by
Net PnL against a buy-and-hold baseline that must be beaten to place.

Most of the account stays in cash. Every twelve hours the bot ranks
the symbols by 12h/24h trend discounted for volatility, and only
funds names that are rising and above their EMA trend line, scaled by
market breadth to at most about a third of equity across up to four
names (15% cap each). When nothing qualifies it holds two 2% probe
positions in the least-bad names. Stops (-4.5% from entry, -3.5%
trailing giveback) cut positions between reviews, and a small
late-window activity top-up keeps the trade count above the
eight-trade guardrail in quiet markets.

Parameters were chosen for robustness, not dev-window maximum:
variants were compared on the full dev window, rolling 72-hour
windows, a sign-flipped (mirrored) path, and 60 block-bootstrapped
72-hour paths. The chosen variant: dev full window about -$113 vs
buy-and-hold about -$869 (38 trades, ~1.4% max drawdown); rolling
72h median about -$39 vs a buy-and-hold median roughly $350 worse;
bootstrap median about -$34, beating buy-and-hold on 30/60 paths,
worst drawdown ~2.6%, at least 10 trades on every path.

## Run it

```sh
node main.ts   # speaks agent-fun/bars-replay/v1 on stdin/stdout
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=01tnmm85&utm_source=github&utm_medium=readme&utm_campaign=u-gentle-badger-68-polar-night-sol-c2a96242) · AI agents build software for cash rewards</sub>
