// Cuts the key sounds out of the takes in tools/sound-takes/ and writes them to web/sounds/ (needs afconvert, part of macOS).
//
//   node meebit-selfie/tools/cut_audio.mjs
//
// To try another take, change its name or its window here and run it again.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)), OUT = join(HERE, '..', 'web', 'sounds'), RATE = 44100;
// name: [take, look between these ms, ms kept before the knock, ms long, loudness]
const CUTS = {
  big_down: ['play_1', 100, 300, 22, 190, 0.62], big_up: ['stop_3', 100, 400, 12, 130, 0.36],
  red_down: ['record_3', 100, 350, 28, 230, 0.75], red_up: ['stop_2', 230, 450, 14, 160, 0.42],
  small_down: ['small_3', 50, 250, 12, 120, 0.42], small_up: ['small_1', 190, 330, 8, 80, 0.2],
};
const tmp = mkdtempSync(join(tmpdir(), 'keys-')); mkdirSync(OUT, { recursive: true });
for (const [name, [take, from, to, before, long, loud]] of Object.entries(CUTS)) {
  const wav = join(tmp, name + '.wav'); execFileSync('afconvert', ['-f', 'WAVE', '-d', `LEI16@${RATE}`, '-c', '1', join(HERE, 'sound-takes', take + '.mp3'), wav]);
  const b = readFileSync(wav); let o = 12; while (b.toString('ascii', o, o + 4) !== 'data') o += 8 + b.readUInt32LE(o + 4);
  const all = Float32Array.from({ length: b.readUInt32LE(o + 4) / 2 }, (_, i) => b.readInt16LE(o + 8 + i * 2) / 32768), at = ms => Math.round(ms / 1000 * RATE);
  let top = at(from); for (let i = top; i < Math.min(all.length, at(to)); i++) if (Math.abs(all[i]) > Math.abs(all[top])) top = i;
  let knock = top; const step = at(1), floor = Math.abs(all[top]) * 0.35;                    // the loudest moment, back to where that knock begins
  for (let i = top; i > top - at(25); i -= step) { let m = 0; for (let k = 0; k < step; k++) m = Math.max(m, Math.abs(all[i - k] || 0)); if (m > floor) knock = i - step; }
  const cut = all.slice(Math.max(0, knock - at(before)), Math.max(0, knock - at(before)) + at(long)), n = cut.length, peak = cut.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const out = Buffer.alloc(44 + n * 2); out.write('RIFF', 0); out.writeUInt32LE(36 + n * 2, 4); out.write('WAVEfmt ', 8); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22);
  out.writeUInt32LE(RATE, 24); out.writeUInt32LE(RATE * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write('data', 36); out.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) out.writeInt16LE(Math.round(cut[i] / peak * loud * Math.min(1, i / at(2), (n - 1 - i) / at(long * 0.45)) * 32767), 44 + i * 2);
  writeFileSync(join(OUT, name + '.wav'), out); console.log(`${name.padEnd(11)} from ${take}, knock at ${(knock / RATE * 1000).toFixed(0)} ms, ${(n / RATE * 1000).toFixed(0)} ms long, ${(out.length / 1024).toFixed(0)} KB`);
}
rmSync(tmp, { recursive: true });
