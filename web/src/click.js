// The keys sound like the buttons of an old portable cassette player: a clunk when a key goes down, a lighter clack when it
// springs back. Recorded with ElevenLabs (tools/make_audio.mjs), trimmed by tools/cut_audio.mjs into web/sounds/.
const Audio = window.AudioContext || window.webkitAudioContext, Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
const sounds = {};
async function load() {
  const reader = new Offline(1, 1, 44100);                       // reads the files before the first tap, when real sound isn't allowed yet
  await Promise.all(['big', 'red', 'small'].flatMap(k => ['down', 'up'].map(async way => {
    const r = await fetch(new URL(`../sounds/${k}_${way}.wav`, import.meta.url)); if (!r.ok) throw new Error(`${r.status} for ${r.url}`);
    const data = await r.arrayBuffer(); sounds[`${k}_${way}`] = await new Promise((ok, no) => reader.decodeAudioData(data, ok, no));
  })));
}

let ctx = null;
/** Browsers keep sound off until the first tap, and phones switch it off again when the app was away. */
function wake() {
  ctx ??= new Audio({ latencyHint: 'interactive' });
  if (ctx.state !== 'running') ctx.resume().catch(() => {});
}
function hit(key, way, later = 0) {
  const has = c => key.classList.contains(c), sound = sounds[`${has('red') ? 'red' : has('side') ? 'big' : 'small'}_${way}`]; if (!sound) return;
  const s = ctx.createBufferSource(); s.buffer = sound; s.playbackRate.value = 0.97 + Math.random() * 0.06;          // no two presses are quite the same
  s.connect(ctx.destination); s.start(ctx.currentTime + later);
}
/** The whole click at once, for a key pressed without a finger or mouse on it. */
export function click(key) { if (!Audio) return; wake(); hit(key, 'down'); hit(key, 'up', 0.13); }

export function clicks() {
  if (!Audio) return;
  load().catch(e => console.warn('the keys stay silent', e));
  let held = null, heard = false; const keyAt = e => e.target.closest?.('button:enabled');
  document.addEventListener('pointerdown', e => {
    const key = keyAt(e); heard = false; held = null; if (!key || e.button || !e.isPrimary) return;
    wake();
    // Not yet: a phone still has its sound off at the first touch, and a touch on the row of Meebits may be a swipe. The click below catches both.
    if (e.pointerType === 'touch' && (ctx.state !== 'running' || key.closest('#recent'))) return;
    hit(key, 'down'); held = key;
  }, true);
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => { if (!held) return; hit(held, 'up'); held = null; heard = true; }, true);
  document.addEventListener('keydown', () => { heard = false; }, true);
  document.addEventListener('click', e => { const key = keyAt(e); if (key && e.isTrusted && !heard) click(key); heard = false; }, true);
}
