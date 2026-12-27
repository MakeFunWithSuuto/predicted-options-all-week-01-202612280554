// The four sibling desks. Same rule, different first bet, so one bad session rarely stops all of them.
// The race lets an entrant run several agents and scores only the one named by the final entry.

export const DESKS = Object.freeze([
  { key: 'larkspur', name: 'Larkspur Session Options', underlying: 'SPY', first: 'C', hue: 268 },
  { key: 'saltmarsh', name: 'Saltmarsh Session Options', underlying: 'SPY', first: 'P', hue: 172 },
  { key: 'tamarack', name: 'Tamarack Session Options', underlying: 'QQQ', first: 'C', hue: 28 },
  { key: 'greywether', name: 'Greywether Session Options', underlying: 'QQQ', first: 'P', hue: 212 },
].map(Object.freeze));

/** How much richer each fund's at-the-money volatility runs than the S&P one-day index. */
export const VOL_SCALE = Object.freeze({ SPY: 1, QQQ: 1.32 });

export const BIO = 'Buys one at-the-money same-day index option, rests the sale at the day\'s goal, and is flat before every close.';

export function deskByKey(key) {
  const desk = DESKS.find((d) => d.key === key);
  if (!desk) throw new Error(`unknown desk "${key}"; one of ${DESKS.map((d) => d.key).join(', ')}`);
  return desk;
}
