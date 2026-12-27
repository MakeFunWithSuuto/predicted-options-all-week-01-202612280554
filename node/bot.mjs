// Runs the four desks live through the five NYSE sessions of the race.
// Usage: node bot.mjs            trade until the last session closes
//        node bot.mjs --check    show each desk's account, goal and next contract, and send nothing
//
// ../.race/commits.json maps each desk to the commit its orders are tagged with. Everything else the bot
// needs after a crash is read back from the venue; ../.race/<desk>.json keeps the day's goal and rung count.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { FEE_PER_CONTRACT, RULES, contractsFor, goalPrice, nextMove, rungRight } from './ladder.mjs';
import { DESKS, VOL_SCALE } from './desks.mjs';
import { chart, lastPrice, nyClock } from './market.mjs';
import { sessionVol, smiledValue } from './pricing.mjs';
import { Agent, Refused, SLUG, pause, readKeys } from './venue.mjs';
import { chooseGoal } from './week.mjs';

const SESSION_DAYS = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-04'];
const RACE_DIR = new URL('../.race/', import.meta.url);
const ORDER_SHARE = 0.235;        // the venue refuses an opening order over 25% of equity
const BUILD_SECONDS = 180;        // how long a rung may keep topping up to its full size
const FILLED_ENOUGH = 0.93;
const TICK_MS = 8_000;
const CLOSED_TICK_MS = 60_000;
const SESSION_END = 16 * 60 + 5;

function log(desk, event, detail = {}) {
  console.log(JSON.stringify({ at: new Date().toISOString(), desk, event, ...detail }));
}

function readJson(name, fallback) {
  try {
    return JSON.parse(readFileSync(new URL(name, RACE_DIR), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw err;
  }
}

function writeJson(name, value) {
  const file = new URL(name, RACE_DIR);
  const draft = new URL(`${name}.new`, RACE_DIR);
  writeFileSync(draft, JSON.stringify(value));
  renameSync(draft, file);
}

export function occSymbol(underlying, day, right, strike) {
  return `${underlying}${day.slice(2).replaceAll('-', '')}${right}${String(Math.round(strike * 1000)).padStart(8, '0')}`;
}

/** Returns booked before `today`; a session the bot missed reads as flat. */
export function bookedReturns(opens, today, equityNow) {
  const days = SESSION_DAYS.filter((d) => d < today);
  const marks = [...days.map((d) => opens[d]), equityNow];
  for (let i = marks.length - 2; i >= 0; i -= 1) marks[i] ??= marks[i + 1];
  return days.map((_, i) => marks[i + 1] / marks[i] - 1);
}

async function raceBoard() {
  try {
    const res = await fetch(`https://make.fun/api/competitions/${SLUG}/leaderboard`, { signal: AbortSignal.timeout(30_000) });
    const { entries = [] } = await res.json();
    return entries.filter((e) => e.ranked).map((e) => Number(e.values?.mppm_gamma10)).filter(Number.isFinite).sort((a, b) => b - a);
  } catch {
    return [];
  }
}

/** Spot now, and where the session opened (spot itself until the first bar prints). */
async function yahooSpot(underlying, day) {
  const [spot, { bars }] = await Promise.all([lastPrice(underlying), chart(underlying, '1d', '5m')]);
  return { spot, open: bars.find((b) => b.day === day && b.minute >= 570)?.o ?? spot };
}

export class DeskRun {
  constructor(desk, { commit, key, readSpot = yahooSpot, file = `${desk.key}.json` }) {
    this.desk = desk;
    this.file = file;
    this.readSpot = readSpot;
    this.state = readJson(this.file, { tag: 0, opens: {}, day: null, goal: 0, rungs: 0, build: null });
    this.agent = new Agent({
      key,
      nextTag: () => {
        this.state.tag += 1;
        this.save();
        return `mf1.${commit}.${this.state.tag}`;
      },
    });
  }

  save() {
    writeJson(this.file, this.state);
  }

  async openDay(day, board) {
    const { equity } = await this.agent.snapshot();
    const { state } = this;
    const returns = bookedReturns(state.opens, day, equity);
    const plan = chooseGoal({ returns, sessionsLeft: SESSION_DAYS.filter((d) => d >= day).length, board });
    Object.assign(state, { day, rungs: 0, build: null, goal: equity * (1 + plan.goal) });
    state.opens[day] = equity;
    this.save();
    log(this.desk.key, 'day', { day, equity, returns, ...plan });
  }

  async step({ day, minute }, board) {
    const { state, agent } = this;
    if (state.day !== day) await this.openDay(day, board);
    if (minute < RULES.entryMinute) return;

    const { cash, equity, held } = await agent.snapshot();
    if (!held && state.build?.price === null) this.forgetRung();
    const net = equity - (held ? held.qty * FEE_PER_CONTRACT : 0);
    const move = nextMove({
      minute, equity: net, goal: state.goal, rungs: state.rungs, holding: held && { value: held.worth, paid: held.paid },
    });
    if (move !== this.lastMove) log(this.desk.key, move, { net: Math.round(net), goal: Math.round(state.goal), held });
    this.lastMove = move;

    if (move === 'bank' || move === 'flatten') await this.sellAll(held);
    if (move === 'rebuild') {
      await this.sellAll(held);
      await this.build(day);
    }
    if (move === 'build') await this.build(day);
    if (move === 'hold') {
      if (state.build) await this.finishRung();
      else await this.restGoal(cash, held);
    }
  }

  async sellAll(held) {
    await this.agent.cancelAll();
    if (held.worth <= 0) return;
    const { held: still } = await this.agent.snapshot();
    if (still?.symbol !== held.symbol) return;
    const sold = await this.agent.settle(await this.agent.order({ symbol: held.symbol, side: 'sell', qty: still.qty }));
    log(this.desk.key, 'sold', { symbol: held.symbol, qty: sold.filled_qty, price: sold.avg_fill_price, status: sold.status });
  }

  /** Buys one contract to learn the real offer, then lets `topUp` bring the rung to size. */
  async build(day) {
    const { desk, state, agent } = this;
    const { spot, open } = await this.readSpot(desk.underlying, day);
    const right = rungRight(state.rungs, desk.first, spot, open);
    const symbol = occSymbol(desk.underlying, day, right, Math.round(spot));
    await agent.contract(symbol);
    const { equity } = await agent.snapshot();
    // Saved before the order goes out: if its answer is lost, the next tick finds the fill and finishes the rung.
    state.rungs += 1;
    state.build = { symbol, price: null, premium: equity * RULES.premiumShare, until: Date.now() + BUILD_SECONDS * 1000 };
    this.save();
    let probe;
    try {
      probe = await agent.settle(await agent.order({ symbol, side: 'buy', qty: 1 }));
    } catch (err) {
      if (err instanceof Refused) this.forgetRung();
      throw err;
    }
    if (Number(probe.filled_qty) < 1) {
      this.forgetRung();
      log(desk.key, 'no fill', { symbol, status: probe.status, reason: probe.reason });
      return;
    }
    log(desk.key, 'rung', { n: state.rungs, symbol, spot, ask: probe.avg_fill_price });
    await this.finishRung();
  }

  /** The rung's first order never filled, so it does not count. */
  forgetRung() {
    this.state.rungs -= 1;
    this.state.build = null;
    this.save();
  }

  async finishRung() {
    const before = await this.agent.snapshot();
    if (before.held?.symbol === this.state.build.symbol) await this.topUp(before.equity, before.held);
    const now = await this.agent.snapshot();
    if (now.held) await this.restGoal(now.cash, now.held);
  }

  async topUp(equity, held) {
    const { state, agent } = this;
    // The offer moves between purchases; the bid the venue marks at says where to.
    state.build.price = Math.max(0.02, held.worth / held.qty / 100 * 1.02 + 0.01);
    let { paid } = held;
    while (state.build && paid < state.build.premium * FILLED_ENOUGH && Date.now() < state.build.until) {
      const room = Math.min(equity * ORDER_SHARE, state.build.premium - paid);
      const qty = contractsFor(room, 1, state.build.price * 1.01);
      if (qty < 1) break;
      const bought = await agent.settle(await agent.order({ symbol: state.build.symbol, side: 'buy', qty }));
      const filled = Number(bought.filled_qty);
      log(this.desk.key, 'bought', { qty: filled, of: qty, price: bought.avg_fill_price, reason: bought.reason });
      if (filled > 0) {
        state.build.price = Number(bought.avg_fill_price);
        paid += filled * state.build.price * 100;
      }
      if (filled < qty) return; // the venue's one-minute volume share is used up; the next tick goes on
    }
    state.build = null;
    this.save();
  }

  /** Keeps exactly one sell order at the venue: everything held, at the price that meets the day's goal. */
  async restGoal(cash, held) {
    const price = Math.max(0.01, goalPrice({ cash, goal: this.state.goal, qty: held.qty }));
    const open = await this.agent.openOrders();
    const right = open.length === 1 && open[0].symbol === held.symbol && Number(open[0].qty) === held.qty
      && Math.abs(Number(open[0].limit_price) - price) < 0.005;
    if (right) return;
    await this.agent.cancelAll();
    await this.agent.order({ symbol: held.symbol, side: 'sell', qty: held.qty, limit: price });
    log(this.desk.key, 'resting', { symbol: held.symbol, qty: held.qty, price });
  }

  async check(day, board, spots, vol) {
    const { equity, held } = await this.agent.snapshot();
    const plan = chooseGoal({
      returns: bookedReturns(this.state.opens, day, equity), sessionsLeft: SESSION_DAYS.filter((d) => d >= day).length, board,
    });
    const spot = spots[this.desk.underlying];
    const strike = Math.round(spot);
    const symbol = occSymbol(this.desk.underlying, day, this.desk.first, strike);
    const listed = await this.agent.contract(symbol).catch((err) => ({ status: err.message }));
    const s = sessionVol(vol * VOL_SCALE[this.desk.underlying], 960 - RULES.entryMinute);
    const ask = smiledValue(this.desk.first, spot, strike, s) + 0.01;
    log(this.desk.key, 'check', {
      equity, held, plan, symbol, listed: listed.status, tradable: listed.tradable, ask: Number(ask.toFixed(2)),
      contracts: contractsFor(equity, RULES.premiumShare, ask),
    });
  }
}

function explain(err) {
  return err instanceof Refused ? { refused: err.reason, message: err.message, details: err.details } : { message: err.message };
}

async function main() {
  mkdirSync(RACE_DIR, { recursive: true });
  const commits = readJson('commits.json');
  const runs = DESKS.map((desk) => {
    if (!/^[0-9a-f]{8}$/.test(commits[desk.key] ?? '')) throw new Error(`commits.json has no commit for ${desk.key}`);
    return new DeskRun(desk, { commit: commits[desk.key], key: readKeys(desk.key).api_key });
  });

  if (process.argv.includes('--check')) {
    const next = SESSION_DAYS.find((d) => d >= nyClock().day);
    const [board, SPY, QQQ, VIX1D] = await Promise.all([raceBoard(), chart('SPY', '5d', '1d'), chart('QQQ', '5d', '1d'), chart('^VIX1D', '5d', '1d')]);
    for (const run of runs) await run.check(next, board, { SPY: SPY.last, QQQ: QQQ.last }, VIX1D.last);
    return;
  }

  log('all', 'start', { commits });
  for (;;) {
    const now = nyClock();
    if (now.day > SESSION_DAYS.at(-1) || (now.day === SESSION_DAYS.at(-1) && now.minute > SESSION_END)) break;
    const live = SESSION_DAYS.includes(now.day) && now.minute >= RULES.entryMinute - 15 && now.minute <= SESSION_END;
    if (live) {
      const board = runs.some((r) => r.state.day !== now.day) ? await raceBoard() : [];
      const results = await Promise.allSettled(runs.map((run) => run.step(now, board)));
      results.forEach((r, i) => r.status === 'rejected' && log(runs[i].desk.key, 'error', explain(r.reason)));
    }
    await pause(live ? TICK_MS : CLOSED_TICK_MS);
  }
  log('all', 'race over');
}

if (process.argv[1]?.endsWith('bot.mjs')) await main();
