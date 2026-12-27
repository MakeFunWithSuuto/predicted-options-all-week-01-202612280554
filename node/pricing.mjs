// Black-Scholes in total-volatility form, with the same-day smile the desk assumes.
// `s` is always the total standard deviation to expiry (annual vol times sqrt of years left).

const SESSIONS_PER_YEAR = 252;
export const SESSION_MINUTES = 390;

export function normCdf(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const poly = t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const upper = Math.exp((-x * x) / 2) * 0.3989422804014327 * poly;
  return x >= 0 ? 1 - upper : upper;
}

export function optionValue(right, spot, strike, s) {
  if (s <= 1e-9) return Math.max(0, right === 'C' ? spot - strike : strike - spot);
  const d1 = Math.log(spot / strike) / s + s / 2;
  const call = spot * normCdf(d1) - strike * normCdf(d1 - s);
  return right === 'C' ? call : call - spot + strike;
}

/** Total at-the-money volatility left today, from the one-day vol index (in percent) and minutes to the close. */
export function sessionVol(vix1d, minutesLeft, richness = 1) {
  return (vix1d / 100) * richness * Math.sqrt(Math.max(0, minutesLeft) / SESSION_MINUTES / SESSIONS_PER_YEAR);
}

/**
 * Same-day smile: volatility multiplier by how many at-the-money deviations a strike sits from spot.
 * Downside strikes trade richer, upside strikes slightly cheaper until the wing turns up.
 */
export function smile(spot, strike, s) {
  if (s <= 1e-9) return 1;
  const m = Math.log(strike / spot) / s;
  return m < 0 ? 1 - 0.10 * m + 0.015 * m * m : 1 - 0.05 * m + 0.03 * m * m;
}

export function smiledValue(right, spot, strike, s) {
  return optionValue(right, spot, strike, s * smile(spot, strike, s));
}
