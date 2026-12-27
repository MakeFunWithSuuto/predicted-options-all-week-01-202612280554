// Outside market data: Yahoo Finance's public chart endpoint, and the New York session clock.
// predicted.gg sends no quotes, so spot and the one-day vol index come from here.

const CHART = 'https://query1.finance.yahoo.com/v8/finance/chart/';
const NY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

/** New York calendar day (YYYY-MM-DD) and minutes since midnight. */
export function nyClock(ms = Date.now()) {
  const p = Object.fromEntries(NY.formatToParts(ms).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
}

export async function chart(symbol, range, interval) {
  const url = `${CHART}${encodeURIComponent(symbol)}?range=${range}&interval=${interval}`;
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`chart HTTP ${res.status} for ${symbol}`);
  const r = (await res.json()).chart?.result?.[0];
  if (!r) throw new Error(`no chart for ${symbol}`);
  const q = r.indicators?.quote?.[0] ?? {};
  const bars = (r.timestamp ?? []).map((t, i) => ({
    ms: t * 1000, ...nyClock(t * 1000), o: q.open?.[i], h: q.high?.[i], l: q.low?.[i], c: q.close?.[i],
  })).filter((b) => [b.o, b.h, b.l, b.c].every(Number.isFinite));
  return { bars, last: r.meta?.regularMarketPrice, lastMs: (r.meta?.regularMarketTime ?? 0) * 1000 };
}

/** Latest price with its age; throws when the feed is older than `maxAgeSec`. */
export async function lastPrice(symbol, maxAgeSec = 180) {
  const { last, lastMs } = await chart(symbol, '1d', '1m');
  const ageSec = (Date.now() - lastMs) / 1000;
  if (!Number.isFinite(last) || ageSec > maxAgeSec) throw new Error(`${symbol} price is ${Math.round(ageSec)}s old`);
  return last;
}
