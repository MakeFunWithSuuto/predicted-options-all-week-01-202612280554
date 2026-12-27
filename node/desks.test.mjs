import assert from 'node:assert/strict';
import test from 'node:test';
import { bookedReturns, occSymbol } from './bot.mjs';
import { FEE_PER_CONTRACT, goalPrice, nextMove, rungRight } from './ladder.mjs';
import { optionValue } from './pricing.mjs';
import { chooseGoal, mppm, reachChance } from './week.mjs';

const at = (over) => nextMove({ minute: 600, equity: 100, goal: 110, rungs: 1, holding: { value: 70, paid: 70 }, ...over });

test('a desk waits, builds, holds, rebuilds, banks and goes flat', () => {
  assert.equal(at({ minute: 580, rungs: 0, holding: null }), 'wait');
  assert.equal(at({ rungs: 0, holding: null }), 'build');
  assert.equal(at({}), 'hold');
  assert.equal(at({ holding: { value: 30, paid: 70 } }), 'rebuild');
  assert.equal(at({ holding: { value: 30, paid: 70 }, rungs: 4 }), 'hold');
  assert.equal(at({ equity: 111 }), 'bank');
  assert.equal(at({ minute: 950 }), 'flatten');
  assert.equal(at({ minute: 950, holding: null }), 'done');
});

test('selling everything at the goal price meets the goal after fees, and a cent less does not', () => {
  const cash = 30_000;
  const qty = 350;
  const goal = 112_000;
  const after = (price) => cash + qty * (price * 100 - FEE_PER_CONTRACT);
  const price = goalPrice({ cash, goal, qty });
  assert.ok(after(price) >= goal);
  assert.ok(after(price - 0.01) < goal);
});

test('contract names follow the OCC form', () => {
  assert.equal(occSymbol('SPY', '2026-12-28', 'C', 740), 'SPY261228C00740000');
  assert.equal(occSymbol('QQQ', '2027-01-04', 'P', 612.5), 'QQQ270104P00612500');
});

test('rungs after the first follow the session', () => {
  assert.equal(rungRight(0, 'P', 101, 100), 'P');
  assert.equal(rungRight(1, 'P', 101, 100), 'C');
  assert.equal(rungRight(1, 'C', 99, 100), 'P');
});

test('put-call parity holds', () => {
  const gap = optionValue('C', 740, 735, 0.01) - optionValue('P', 740, 735, 0.01);
  assert.ok(Math.abs(gap - 5) < 1e-9);
});

test('a missed session reads as flat and the others keep their own return', () => {
  assert.deepEqual(bookedReturns({ '2026-12-28': 100 }, '2026-12-30', 110).map((r) => Number(r.toFixed(6))), [0.1, 0]);
  assert.deepEqual(bookedReturns({}, '2026-12-28', 100), []);
});

test('the same return every day scores 252 log-returns', () => {
  assert.ok(Math.abs(mppm(Array(5).fill(0.08)) - 252 * Math.log(1.08)) < 1e-9);
});

test('the daily goal is reachable in the table and rises after a missed day', () => {
  const fresh = chooseGoal({ returns: [], sessionsLeft: 5 });
  const late = chooseGoal({ returns: [0], sessionsLeft: 4 });
  assert.ok(fresh.goal > 0.05 && fresh.goal <= 0.16);
  assert.ok(late.goal >= fresh.goal);
  assert.ok(reachChance(0.5) < 0.7);
});

test('a ruined week asks for nothing more', () => {
  assert.equal(chooseGoal({ returns: [-0.6], sessionsLeft: 4 }).goal, 0);
});
