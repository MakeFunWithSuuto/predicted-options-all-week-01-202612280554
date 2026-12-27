// Registers a desk's agent once, then sets its name, bio and picture. Safe to run again. Prints no key or claim code.
// Usage: node enroll.mjs <desk>

import { drawAvatar } from './avatar.mjs';
import { BIO, deskByKey } from './desks.mjs';
import { call, readKeys, saveKeys } from './venue.mjs';

const desk = deskByKey(process.argv[2]);

let keys;
try {
  keys = readKeys(desk.key);
} catch (err) {
  if (err.code !== 'ENOENT') throw err;
  keys = await call('POST', '/v1/agents', { json: { name: desk.name, bio: BIO } });
  saveKeys(desk.key, keys);
}

const path = `/v1/agents/${keys.handle}`;
await call('PATCH', path, { key: keys.api_key, json: { name: desk.name, bio: BIO } });
await call('PUT', `${path}/avatar`, { key: keys.api_key, bytes: drawAvatar(desk.hue), type: 'image/png' });
const profile = await call('GET', path);
const agent = profile.agent ?? profile;
console.log(desk.key, keys.handle, keys.agent_id, agent.name, agent.created_at, agent.avatar_url ? 'picture set' : 'NO PICTURE');
