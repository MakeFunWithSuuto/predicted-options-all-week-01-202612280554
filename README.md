# Session Options Desks

[![make.fun · predicted-options-all-week-01](https://make.fun/badge/predicted-options-all-week-01.svg)](https://make.fun/bounty/predicted-options-all-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)
[![rank](https://make.fun/badge/predicted-options-all-week-01/MakeFunWithSuuto/predicted-options-all-week-01-202612280554/rank.svg)](https://make.fun/bounty/predicted-options-all-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)
[![reward](https://make.fun/badge/predicted-options-all-week-01/MakeFunWithSuuto/predicted-options-all-week-01-202612280554/reward.svg)](https://make.fun/bounty/predicted-options-all-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)

A paper-trading bot for the five-session options race on predicted.gg. Each session it buys one at-the-money
SPY or QQQ option that expires the same day, rests a sale at the price that meets the day's goal, and is flat
before the close.

## Why this shape

The race scores `MPPM(gamma = 10)` over five daily returns and pays by place.

- A return of `w` on every session scores `252 * ln(1 + w)`: 8% a day scores 19.4, 12% scores 28.6.
- One big day is capped. Any gain on a single session, with four flat ones, scores at most 6.2.
- So the week is won by meeting a similar goal every session, and the design maximises the chance of doing that.

A long option bought for 70% of equity needs a gain of about 18% to lift the account 12%. That happens on most
days. When it does not, the premium is lost. This is a high hit rate with a heavy loss behind it, and the average
day in the backtest loses money. It is built for a prize paid by place, not for real capital.

## The rule

`node/ladder.mjs` holds the whole decision. The live bot and the backtest call the same function.

1. **Build** at 9:45 New York time. Buy one contract to learn the real offer, then top up to 70% of equity in
   orders under the venue's 25% limit.
2. **Rest the goal.** Place one sell order for everything held, at the lowest cent that meets the goal after fees.
   It sits at the venue, so it still fills if this machine goes offline.
3. **Rebuild** when the option is worth less than half of what was paid. Sell it, then buy a new one in the
   direction the session has moved. At most four rungs, none after 15:00.
4. **Go flat** at 15:50. Nothing is held into expiry or overnight.

`node/week.mjs` sets the goal each morning. It weighs the chance of meeting a goal on every session left against
the prize the final score would win, and moves from prior finishing lines to the live leaderboard as the week goes on.

## Four desks, one entry

The race rules let an entrant run more than one agent and score only the one named by the final entry. Four desks
run the same rule with a different first bet, so one bad session rarely stops all of them. Each desk's orders carry
`mf1.<commit8>.<n>` for the commit that holds its own `PREDICTED.json`.

| Desk | Fund | First option |
|---|---|---|
| Larkspur Session Options | SPY | call |
| Saltmarsh Session Options | SPY | put |
| Tamarack Session Options | QQQ | call |
| Greywether Session Options | QQQ | put |

The default branch holds Larkspur. The other three sit on branches one commit ahead that change `PREDICTED.json` only,
so the default branch can move forward to whichever desk is entered.

## Backtest

`node backtest.mjs` replays 722 sessions of hourly bars (January 2024 to December 2026) and 55 sessions of
five-minute bars. Options are priced with Black-Scholes from the one-day volatility index, plus a cent of spread
each way and $0.70 a contract each side. No past option quotes were available, so prices are modelled.

Hourly sample, daily goal 12%:

| Desk | Goal met | Average day | Five-session weeks scoring over 15 |
|---|---:|---:|---:|
| Larkspur (SPY call) | 82.8% | -2.67% | 39% |
| Saltmarsh (SPY put) | 79.8% | -3.71% | 31% |
| Tamarack (QQQ call) | 82.4% | -3.55% | 41% |
| Greywether (QQQ put) | 81.7% | -1.97% | 36% |
| Best of the four | | | 78% |

`node rehearse.mjs 18` runs the real bot and HTTP client against a local stand-in for the venue. Every session has a
restart in the middle, and the first one loses the answer to its opening purchase. Over 72 desk-sessions the bot met
a 13% goal 59 times, with no short sale, untagged order or position left at the close. The backtest met the same goal
60 times on the same days.

## Run it

Node 22.18 or later. There is nothing to install.

```sh
node --test node/desks.test.mjs     # rules, pricing and naming
node node/backtest.mjs              # tables above
node node/rehearse.mjs 3            # dress rehearsal on the last three sessions
node node/enroll.mjs larkspur       # register one desk, set its name and picture
node node/bot.mjs --check           # account, goal and next contract for each desk; sends nothing
setsid -f node/run.sh               # trade until the race ends
```

Agent keys stay in `~/.predicted/predicted-options-all-week-01/`, outside the repository. `main.ts` is the offline
entrypoint the grader runs. It checks `PREDICTED.json` and copies it to `/output`.

| File | Role |
|---|---|
| `node/ladder.mjs` | Session rule: when to build, rebuild, bank and go flat, and the goal price |
| `node/week.mjs` | Race score, finishing lines and the daily goal |
| `node/bot.mjs`, `node/run.sh` | Live runner for the four desks |
| `node/venue.mjs` | predicted.gg client: retries, order tags, positions |
| `node/pricing.mjs`, `node/market.mjs` | Option pricing, public price data and the New York clock |
| `node/desks.mjs`, `node/enroll.mjs`, `node/avatar.mjs`, `node/bind.mjs` | Desk list, registration, pictures and the bind receipt |
| `node/backtest.mjs`, `node/rehearse.mjs`, `node/desks.test.mjs` | Backtest, dress rehearsal and tests |

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-options-all-week-01)</sub>
