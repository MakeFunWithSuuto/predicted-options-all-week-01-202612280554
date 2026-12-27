// Replays the live session rule over past SPY sessions, pricing same-day options from the one-day vol index.
// Usage: node backtest.mjs [richness]   (richness scales the volatility paid; 1 = the index as published)

import { chart } from './market.mjs';
import { optionValue, sessionVol, smile } from './pricing.mjs';
import { FEE_PER_CONTRACT, RULES, contractsFor, nextMove, rungRight } from './ladder.mjs';
import { DESKS, VOL_SCALE } from './desks.mjs';
import { SESSIONS, mppm } from './week.mjs';

const OPEN = 570;
const CLOSE = 960;
const HALF_SPREAD = 0.01;
const GOALS = [0.05, 0.08, 0.12, 0.16];

const value = (right, spot, strike, s) => optionValue(right, spot, strike, s * smile(spot, strike, s));

/** One session. `bars` are { minute, o, h, l, c }, `volAt(minute)` the vol index in percent. */
export function replay(bars, volAt, goalReturn, { first, rules = RULES, richness = 1, step }) {
  const start = 100_000;
  const goal = start * (1 + goalReturn);
  let cash = start;
  let held = null;
  let rungs = 0;
  const proceeds = (spot, minute) => {
    if (!held) return 0;
    const s = sessionVol(volAt(minute), CLOSE - minute, richness);
    const bid = Math.max(0, value(held.right, spot, held.strike, s) - HALF_SPREAD);
    return Math.max(0, held.qty * (bid * 100 - FEE_PER_CONTRACT));
  };
  for (const bar of bars) {
    const worth = proceeds(bar.o, bar.minute);
    const move = nextMove({
      minute: bar.minute, equity: cash + worth, goal, rungs, holding: held && { value: worth, paid: held.paid },
    }, rules);
    if (move === 'bank' || move === 'flatten' || move === 'rebuild') {
      cash += worth;
      held = null;
    }
    if (move === 'build' || move === 'rebuild') {
      const right = rungRight(rungs, first, bar.o, bars[0].o);
      const strike = Math.round(bar.o);
      const ask = value(right, bar.o, strike, sessionVol(volAt(bar.minute), CLOSE - bar.minute, richness)) + HALF_SPREAD;
      const qty = contractsFor(cash, rules.premiumShare, ask);
      if (qty > 0) {
        const paid = qty * (ask * 100 + FEE_PER_CONTRACT);
        cash -= paid;
        held = { right, strike, qty, paid };
        rungs += 1;
      }
    }
    if (held) {
      const mid = Math.min(CLOSE, bar.minute + step / 2);
      if (cash + Math.max(proceeds(bar.h, mid), proceeds(bar.l, mid)) >= goal) return { ret: goalReturn, rungs };
    }
  }
  return { ret: (cash + proceeds(bars.at(-1).c, CLOSE)) / start - 1, rungs };
}

/** Regular-session bars by day, keeping only days that start at the open and are long enough. */
function sessions(bars, minBars) {
  const regular = bars.filter((b) => b.minute >= OPEN && b.minute < CLOSE);
  const byDay = Map.groupBy(regular, (b) => b.day);
  return new Map([...byDay].filter(([, list]) => list.length >= minBars && list[0].minute === OPEN));
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const percent = (x, digits = 0) => `${(100 * x).toFixed(digits)}%`;
const row = (cells) => console.log(cells.map((c, i) => String(c).padEnd(i === 0 ? 24 : 10)).join(''));

/** Rolling five-session scores for one desk's daily returns. */
function weekScores(returns) {
  return returns.slice(SESSIONS - 1).map((_, i) => mppm(returns.slice(i, i + SESSIONS).map((r) => Math.max(r, -0.99))));
}

const share = (scores, floor) => percent(mean(scores.map((s) => (s > floor ? 1 : 0))));

function report(title, tapes, volFor, options) {
  const days = [...tapes.SPY.keys()].filter((d) => tapes.QQQ.has(d) && volFor(d));
  console.log(`\n${title}: ${days.length} sessions, ${days[0]} to ${days.at(-1)}`);
  for (const goal of GOALS) {
    console.log(`\ndaily goal ${percent(goal)}, score if met five times ${mppm(Array(SESSIONS).fill(goal)).toFixed(1)}`);
    row(['desk', 'met', 'mean day', 'rungs', 'week>4.5', 'week>15', 'week>26']);
    const desks = DESKS.map((desk) => {
      const runs = days.map((d) => {
        const volAt = (minute) => volFor(d)(minute) * VOL_SCALE[desk.underlying];
        return replay(tapes[desk.underlying].get(d), volAt, goal, { ...options, first: desk.first });
      });
      const scores = weekScores(runs.map((r) => r.ret));
      row([`${desk.key} ${desk.underlying} ${desk.first}`, percent(mean(runs.map((r) => (r.ret >= goal - 1e-6 ? 1 : 0))), 1),
        percent(mean(runs.map((r) => r.ret)), 2), mean(runs.map((r) => r.rungs)).toFixed(2),
        share(scores, 4.5), share(scores, 15), share(scores, 26)]);
      return scores;
    });
    const best = desks[0].map((_, i) => Math.max(...desks.map((scores) => scores[i])));
    row(['best of the four', '', '', '', share(best, 4.5), share(best, 15), share(best, 26)]);
  }
}

async function main() {
  const richness = Number(process.argv[2] ?? 1);
  const [spyHours, qqqHours, spyFine, qqqFine, volDaily, volFine] = await Promise.all([
    chart('SPY', '730d', '60m'), chart('QQQ', '730d', '60m'), chart('SPY', '60d', '5m'), chart('QQQ', '60d', '5m'),
    chart('^VIX1D', '5y', '1d'), chart('^VIX1D', '60d', '5m'),
  ]);

  const daily = new Map(volDaily.bars.map((b) => [b.day, b.o]));
  report('Hourly bars', { SPY: sessions(spyHours.bars, 6), QQQ: sessions(qqqHours.bars, 6) },
    (day) => daily.has(day) && (() => daily.get(day)),
    // Hourly bars start at 9:30, so this sample enters at the open instead of 9:45.
    { richness, step: 60, rules: { ...RULES, entryMinute: OPEN } });

  const intraday = Map.groupBy(volFine.bars, (b) => b.day);
  report('Five-minute bars, live entry time', { SPY: sessions(spyFine.bars, 60), QQQ: sessions(qqqFine.bars, 60) },
    (day) => intraday.has(day) && ((minute) => (intraday.get(day).findLast((b) => b.minute <= minute) ?? intraday.get(day)[0]).c),
    { richness, step: 5 });
}

if (process.argv[1]?.endsWith('backtest.mjs')) await main();
