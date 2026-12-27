// Draws a desk's profile picture: four rungs climbing to a bell, in the desk's own hue. PNG, no dependencies.

import { crc32, deflateSync } from 'node:zlib';

const SIZE = 512;

function hsl(h, s, l) {
  const a = s * Math.min(l, 1 - l);
  return [0, 8, 4].map((n) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  });
}

function chunk(tag, data) {
  const body = Buffer.concat([Buffer.from(tag), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

function shade(x, y, hue) {
  for (let rung = 0; rung < 4; rung += 1) {
    const left = 88 + rung * 88;
    const top = 372 - rung * 72;
    if (x >= left && x < left + 72 && y >= top && y < 424) return hsl(hue, 0.62, 0.42 + rung * 0.09);
  }
  if ((x - 388) ** 2 + (y - 104) ** 2 < 34 ** 2) return hsl((hue + 150) % 360, 0.85, 0.62);
  if (y >= 432 && y < 440 && x >= 72 && x < 440) return hsl(hue, 0.25, 0.75);
  return hsl(hue, 0.38, 0.11 + 0.06 * (1 - y / SIZE));
}

export function drawAvatar(hue) {
  const rows = Buffer.alloc(SIZE * (SIZE * 3 + 1));
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      rows.set(shade(x, y, hue), y * (SIZE * 3 + 1) + 1 + x * 3);
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(SIZE, 0);
  head.writeUInt32BE(SIZE, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head), chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}
