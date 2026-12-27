// Offline entrypoint: check that PREDICTED.json is a signed bind receipt, then copy it byte for byte to /output.
// The live desks run elsewhere, from node/bot.mjs.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type Bind = {
  handle?: string;
  order?: { client_order_id?: string };
  receipt?: { client_order_id?: string; signature?: string };
};

const from = join(process.env.MAKEFUN_BOT_DIR ?? '/bot', 'PREDICTED.json');
const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

function complaint(bind: Bind): string | null {
  const nonce = bind.order?.client_order_id ?? '';
  if (!/^mf1:[a-z2-7]{40}$/.test(nonce)) return 'the order carries no bind nonce';
  if (bind.receipt?.client_order_id !== nonce) return 'the receipt is for another order';
  if (!/^[A-Za-z0-9+/]{86}==$/.test(bind.receipt?.signature ?? '')) return 'the receipt is not signed';
  if (!bind.handle) return 'the agent handle is missing';
  return null;
}

const bytes = readFileSync(from);
const wrong = complaint(JSON.parse(bytes.toString('utf8')) as Bind);
if (wrong) {
  console.error(`PREDICTED.json: ${wrong}`);
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'PREDICTED.json'), bytes);
