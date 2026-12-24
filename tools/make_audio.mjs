// Records takes of the key sounds with ElevenLabs. Pick and trim them afterwards with cut_audio.mjs.
//
//   cd "Anything Meebits" && node --env-file=toybox/.env meebit-selfie/tools/make_audio.mjs <folder> [takes] [names...]
//
// Runs on this Mac only and borrows the ElevenLabs package and key of toybox/. The app only plays the finished files.
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const toybox = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'toybox', 'tools', 'x.js');
const { ElevenLabsClient } = await import(pathToFileURL(createRequire(toybox).resolve('@elevenlabs/elevenlabs-js')).href);
const DRY = 'Real recorded foley, very close microphone, completely dry, no room echo, no music, no beep, no electronic tone, no tape hiss, silence before and after.';
const TAKES = {
  play: [1.5, 'A finger firmly presses the chunky PLAY button of a 1980s portable cassette player: one solid spring-loaded mechanical clunk as the plastic key latches down against the metal mechanism.'],
  stop: [1.5, 'The STOP button of a 1980s portable cassette tape player is pressed: a short, snappy plastic clack and the latched key springs back up with a light metal spring release.'],
  record: [1.5, 'The heavy red RECORD key of a vintage cassette recorder is pushed down: one deep, solid, chunky mechanical ka-chunk of plastic, springs and metal levers locking in place.'],
  small: [1.0, 'One small plastic slide-and-push button on a vintage portable cassette player is clicked once: a short, light, tactile plastic click with a tiny spring.'],
};
const [folder, takes = '2', ...only] = process.argv.slice(2);
if (!folder || !process.env.ELEVENLABS_API_KEY) { console.error('Usage: see the top of this file.'); process.exit(1); }
mkdirSync(folder, { recursive: true });
const client = new ElevenLabsClient();
const jobs = Object.entries(TAKES).filter(([n]) => !only.length || only.includes(n)).flatMap(([n, t]) => Array.from({ length: Number(takes) }, (_, i) => [n, i + 1, t]));
let failed = 0;
const one = async ([name, i, [secs, text]]) => {
  try {
    const parts = []; for await (const c of await client.textToSoundEffects.convert({ text: `${text} ${DRY}`, modelId: 'eleven_text_to_sound_v3', durationSeconds: secs, promptInfluence: 0.6 })) parts.push(Buffer.from(c));
    writeFileSync(join(folder, `${name}_${i}.mp3`), Buffer.concat(parts)); console.log(`${name}_${i}.mp3`);
  } catch (e) { failed++; console.error(`${name}_${i} FAILED ${e?.statusCode ?? ''} ${String(e?.message ?? e).slice(0, 200)}`); }
};
while (jobs.length) await Promise.all(jobs.splice(0, 3).map(one));          // three at a time
process.exit(failed ? 1 : 0);
