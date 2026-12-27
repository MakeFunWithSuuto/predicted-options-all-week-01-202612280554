// The session rule: one same-day option at a time, bought at the money, sold the moment the day's goal is met.
// Pure decisions only. The live bot and the backtest both call `nextMove`, so they cannot drift apart.

export const RULES = Object.freeze({
  entryMinute: 9 * 60 + 45,      // opening spreads have settled
  lastBuildMinute: 15 * 60,      // a rung bought later has too little time to pay
  flatMinute: 15 * 60 + 50,      // nothing is carried into expiry
  premiumShare: 0.70,            // of equity, per rung
  rebuildBelow: 0.50,            // of the premium paid for the rung
  maxRungs: 4,
});

/** Commission and pass-through fees per contract and side, in dollars. */
export const FEE_PER_CONTRACT = 0.70;

/**
 * @param now { minute, equity, goal, rungs, holding: null | { value, paid } }
 * @returns 'wait' | 'build' | 'rebuild' | 'hold' | 'bank' | 'flatten' | 'done'
 */
export function nextMove({ minute, equity, goal, rungs, holding }, rules = RULES) {
  if (equity >= goal) return holding ? 'bank' : 'done';
  if (minute >= rules.flatMinute) return holding ? 'flatten' : 'done';
  if (minute < rules.entryMinute) return 'wait';
  const canBuild = rungs < rules.maxRungs && minute <= rules.lastBuildMinute;
  if (!holding) return canBuild ? 'build' : 'done';
  return canBuild && holding.value < rules.rebuildBelow * holding.paid ? 'rebuild' : 'hold';
}

/** The first rung is the desk's own side; later rungs follow the way the session has gone. */
export function rungRight(rungs, first, spot, sessionOpen) {
  if (rungs === 0) return first;
  return spot >= sessionOpen ? 'C' : 'P';
}

/** Lowest cent price that takes the account to its goal once `qty` contracts are sold and charged for. */
export function goalPrice({ cash, goal, qty }) {
  return Math.ceil(((goal - cash) / qty + FEE_PER_CONTRACT) - 1e-9) / 100;
}

/** Whole contracts for `share` of equity at a per-share price. */
export function contractsFor(equity, share, price) {
  return Math.floor((equity * share) / (price * 100 + FEE_PER_CONTRACT));
}
