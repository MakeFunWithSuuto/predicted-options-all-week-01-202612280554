// A dress rehearsal: the real bot and HTTP client against a local stand-in for the venue, on past sessions.
// The stand-in fills at the touch, caps each opening order, fills resting sales only through their limit,
// and refuses what the venue refuses. Usage: node rehearse.mjs [number of past sessions] [desk]

import { mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { DESKS, VOL_SCALE } from './desks.mjs';
import { FEE_PER_CONTRACT } from './ladder.mjs';
import { chart } from './market.mjs';
import { sessionVol, smiledValue } from './pricing.mjs';

const OPENING_CAP = 90; // contracts one order may take, to exercise topping up
const CLOSE = 960;

class StandIn {
  tape = null; // { spot, minute, vol }
  accounts = new Map();
  lostAnswers = 0;

  account(key) {
    if (!this.accounts.has(key)) this.accounts.set(key, { cash: 100_000, lots: new Map(), orders: [], problems: [] });
    return this.accounts.get(key);
  }

  quote(symbol) {
    const [, right, strike] = symbol.match(/([CP])(\d{8})$/);
    const { spot, minute, vol } = this.tape;
    const mid = smiledValue(right, spot, Number(strike) / 1000, sessionVol(vol, CLOSE - minute));
    const bid = Math.max(0, Math.floor(mid * 100 - 0.5) / 100);
    return { bid, ask: bid + 0.02 };
  }

  equity(acc) {
    return [...acc.lots].reduce((sum, [symbol, lot]) => sum + lot.qty * this.quote(symbol).bid * 100, acc.cash);
  }

  fill(acc, order, qty, price) {
    const sign = order.side === 'buy' ? 1 : -1;
    const lot = acc.lots.get(order.symbol) ?? { qty: 0, cost: 0 };
    acc.cash -= sign * qty * price * 100 + qty * FEE_PER_CONTRACT;
    lot.cost += sign > 0 ? qty * price * 100 : -lot.cost * (qty / lot.qty);
    lot.qty += sign * qty;
    if (lot.qty === 0) acc.lots.delete(order.symbol);
    else acc.lots.set(order.symbol, lot);
    if (lot.qty < 0) acc.problems.push(`short ${order.symbol}`);
    Object.assign(order, { filled_qty: String(qty), avg_fill_price: String(price), status: qty === Number(order.qty) ? 'filled' : 'cancelled' });
    if (order.status === 'cancelled') order.reason = 'volume_cap';
  }

  submit(acc, body) {
    const refuse = (reason) => ({ status: 422, body: { code: 'order_refused', message: reason, details: { reason } } });
    if (!/^mf1\.[0-9a-f]{8}\.\d+$/.test(body.client_order_id)) acc.problems.push(`untagged ${body.client_order_id}`);
    const same = acc.orders.find((o) => o.client_order_id === body.client_order_id);
    if (same && (same.symbol !== body.symbol || same.side !== body.side)) acc.problems.push(`reused ${body.client_order_id}`);
    if (same) return { status: 202, body: { order: same, receipt: {} } };
    const { bid, ask } = this.quote(body.symbol);
    const qty = Number(body.qty);
    if (body.side === 'buy' && qty * ask * 100 > 0.25 * this.equity(acc)) return refuse('size_cap');
    if (body.side === 'sell' && qty > (acc.lots.get(body.symbol)?.qty ?? 0)) acc.problems.push('sold more than held');
    const order = { ...body, id: `ord_${acc.orders.length}`, status: 'accepted', filled_qty: '0' };
    acc.orders.push(order);
    if (body.type === 'market' && (body.side === 'buy' || bid > 0)) {
      this.fill(acc, order, body.side === 'buy' ? Math.min(qty, OPENING_CAP) : qty, body.side === 'buy' ? ask : bid);
    }
    return { status: 202, body: { order, receipt: {} } };
  }

  /** Resting sales fill once the bid goes strictly through their limit. */
  move(tape) {
    this.tape = tape;
    for (const acc of this.accounts.values()) {
      for (const o of acc.orders) {
        if (o.status === 'accepted' && o.type === 'limit' && this.quote(o.symbol).bid > Number(o.limit_price)) {
          this.fill(acc, o, Number(o.qty), Number(o.limit_price));
        }
      }
    }
  }

  answer(method, path, key, body) {
    const acc = this.account(key);
    const id = path.split('/')[3]?.split('?')[0];
    if (path === '/v1/account') return { body: { cash: String(acc.cash), equity: String(this.equity(acc)) } };
    if (path === '/v1/positions') {
      return { body: { items: [...acc.lots].map(([symbol, lot]) => ({
        symbol, asset_class: 'option', qty: String(lot.qty), avg_cost: String(lot.cost / lot.qty / 100),
        cost_basis: String(lot.cost), market_value: String(lot.qty * this.quote(symbol).bid * 100),
      })) } };
    }
    if (path.startsWith('/v1/instruments/')) return { body: { symbol: id, status: 'active', tradable: true } };
    if (path === '/v1/orders' && method === 'POST') return this.submit(acc, body);
    if (path.startsWith('/v1/orders?status=open')) return { body: { items: acc.orders.filter((o) => o.status === 'accepted') } };
    const order = acc.orders.find((o) => o.id === id);
    if (method === 'DELETE' && order.status === 'accepted') order.status = 'cancelled';
    return { body: order };
  }

  listen() {
    const server = createServer(async (req, res) => {
      let text = '';
      for await (const part of req) text += part;
      const { status = 200, body } = this.answer(req.method, req.url, req.headers.authorization, text ? JSON.parse(text) : null);
      if (req.method === 'POST' && this.lostAnswers > 0) {
        this.lostAnswers -= 1; // the order stands, but the bot never hears
        res.destroy();
        return;
      }
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
    return new Promise((ready) => server.listen(0, '127.0.0.1', () => ready(server)));
  }
}

const venue = new StandIn();
const server = await venue.listen();
process.env.PREDICTED_API_URL = `http://127.0.0.1:${server.address().port}`;
const { DeskRun } = await import('./bot.mjs');

const wanted = Number(process.argv[2] ?? 4);
const [spy, qqq, vol] = await Promise.all([chart('SPY', '1mo', '5m'), chart('QQQ', '1mo', '5m'), chart('^VIX1D', '1mo', '5m')]);
const tapes = { SPY: Map.groupBy(spy.bars, (b) => b.day), QQQ: Map.groupBy(qqq.bars, (b) => b.day) };
const vols = Map.groupBy(vol.bars, (b) => b.day);
const days = [...tapes.SPY.keys()].filter((d) => vols.has(d) && tapes.SPY.get(d).length >= 78 && tapes.QQQ.get(d).length >= 78).slice(-wanted);

mkdirSync(new URL('../.race/', import.meta.url), { recursive: true });
const say = console.log;
let failures = 0;
for (const desk of DESKS.filter((d) => !process.argv[3] || d.key === process.argv[3])) {
  const file = `rehearsal-${desk.key}.json`;
  const where = new URL(`../.race/${file}`, import.meta.url);
  for (const day of days) {
    rmSync(where, { force: true });
    const key = `${desk.key}-${day}`;
    const bars = tapes[desk.underlying].get(day).filter((b) => b.minute >= 570 && b.minute < CLOSE);
    const readSpot = async () => ({ spot: venue.tape.spot, open: bars[0].o });
    const start = () => new DeskRun(desk, { commit: 'abcdef12', key, readSpot, file });
    let run = start();
    let lost = 0;
    const acc = () => venue.account(`Bearer ${key}`);
    console.log = () => {};
    // On the first session every retry of the opening purchase is cut off after the venue has taken it.
    if (day === days[0]) venue.lostAnswers = 4;
    for (const [i, bar] of bars.entries()) {
      if (i === 20) run = start(); // the bot dies and comes back mid-session
      const v = (vols.get(day).findLast((b) => b.minute <= bar.minute) ?? vols.get(day)[0]).c * VOL_SCALE[desk.underlying];
      for (const [spot, after] of [[bar.o, 0], [bar.l, 1], [bar.h, 3], [bar.c, 4]]) {
        const minute = bar.minute + after;
        venue.move({ spot, minute, vol: v });
        await run.step({ day, minute }, []).catch((err) => {
          if (!/fetch failed/.test(err.message)) throw err;
          if (++lost > 1) acc().problems.push('lost more answers than planned');
        });
      }
    }
    console.log = say;
    const end = acc();
    const goal = run.state.goal;
    if (end.lots.size && venue.equity(end) - end.cash > 0) end.problems.push('carried value past the close');
    failures += end.problems.length;
    say(desk.key.padEnd(11), day, `end ${Math.round(venue.equity(end))}`.padEnd(12), venue.equity(end) >= goal - 1 ? 'goal met' : 'missed  ',
      `rungs ${run.state.rungs}`, `orders ${end.orders.length}`, end.problems.join('; ') || 'clean');
    rmSync(where, { force: true });
  }
}
server.close();
if (failures) {
  say(`${failures} problems`);
  process.exitCode = 1;
}
