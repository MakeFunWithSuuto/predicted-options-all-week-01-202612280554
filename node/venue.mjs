// predicted.gg over HTTP for one agent. Keys live in ~/.predicted/<slug>/<desk>.json, never in the repository.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const SLUG = 'predicted-options-all-week-01';
const BASE = process.env.PREDICTED_API_URL ?? 'https://api.predicted.gg';
const KEY_DIR = join(homedir(), '.predicted', SLUG);
const FINAL = new Set(['filled', 'cancelled', 'rejected', 'expired']);

export const pause = (ms) => new Promise((done) => setTimeout(done, ms));

export function readKeys(desk) {
  return JSON.parse(readFileSync(join(KEY_DIR, `${desk}.json`), 'utf8'));
}

/** Refuses to overwrite: a venue key is shown once. */
export function saveKeys(desk, registered) {
  mkdirSync(KEY_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(join(KEY_DIR, `${desk}.json`), JSON.stringify(registered, null, 2), { mode: 0o600, flag: 'wx' });
}

export class Refused extends Error {
  constructor(status, body) {
    super(`${status} ${body.code ?? ''} ${body.details?.reason ?? ''} ${body.message ?? ''}`.trim());
    this.status = status;
    this.reason = body.details?.reason ?? body.code;
    this.details = body.details ?? {};
  }
}

/** One call, retried on dropped connections, 429 and 5xx. Orders carry a client id, so a repeat is safe. */
export async function call(method, path, { key, json, bytes, type } = {}) {
  const headers = { accept: 'application/json' };
  if (key) headers.authorization = `Bearer ${key}`;
  if (json) headers['content-type'] = 'application/json';
  if (bytes) headers['content-type'] = type;
  for (let attempt = 1; ; attempt += 1) {
    let res;
    try {
      res = await fetch(BASE + path, {
        method, headers, body: json ? JSON.stringify(json) : bytes, signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      if (attempt >= 4) throw err;
      await pause(400 * 2 ** attempt);
      continue;
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      await pause(1000 * Number(res.headers.get('retry-after') ?? 2 ** attempt / 2));
      continue;
    }
    const text = await res.text();
    const body = text ? JSON.parse(text) : {};
    if (!res.ok) throw new Refused(res.status, body);
    return body;
  }
}

/** The race's view of one agent: account, its single option position, and tagged orders. */
export class Agent {
  #key;
  #nextTag;

  constructor({ key, nextTag }) {
    this.#key = key;
    this.#nextTag = nextTag;
  }

  #call(method, path, json) {
    return call(method, path, { key: this.#key, json });
  }

  async snapshot() {
    const [account, positions] = await Promise.all([
      this.#call('GET', '/v1/account'), this.#call('GET', '/v1/positions'),
    ]);
    const options = positions.items.filter((p) => p.asset_class === 'option' && Number(p.qty) !== 0).map((p) => {
      const paid = Math.abs(Number(p.cost_basis ?? Number(p.avg_cost) * Number(p.qty) * 100));
      return { symbol: p.symbol, qty: Number(p.qty), paid, worth: Number(p.market_value ?? paid) };
    });
    // A rung that no longer finds a buyer stays behind at nothing; the live one is worth the most.
    options.sort((a, b) => b.worth - a.worth);
    return { cash: Number(account.cash), equity: Number(account.equity), held: options[0] ?? null };
  }

  /** Looking a contract up also subscribes its quotes at the venue. */
  contract(symbol) {
    return this.#call('GET', `/v1/instruments/${encodeURIComponent(symbol)}`);
  }

  async order({ symbol, side, qty, limit }) {
    const sent = await this.#call('POST', '/v1/orders', {
      client_order_id: this.#nextTag(), symbol, asset_class: 'option', side, qty: String(qty), time_in_force: 'day',
      ...(limit === undefined ? { type: 'market' } : { type: 'limit', limit_price: limit.toFixed(2) }),
    });
    return sent.order;
  }

  /** Waits for an order to reach a final state; returns it as it stands when time runs out. */
  async settle(order, seconds = 12) {
    let seen = order;
    for (const until = Date.now() + seconds * 1000; !FINAL.has(seen.status) && Date.now() < until;) {
      await pause(600);
      seen = await this.#call('GET', `/v1/orders/${order.id}`);
    }
    return seen;
  }

  async openOrders() {
    return (await this.#call('GET', '/v1/orders?status=open')).items.filter((o) => o.asset_class === 'option');
  }

  async cancelAll() {
    for (const open of await this.openOrders()) {
      try {
        await this.#call('DELETE', `/v1/orders/${open.id}`);
      } catch (err) {
        if (err.status !== 409) throw err; // 409: it finished first
      }
      await this.settle(open);
    }
  }
}
