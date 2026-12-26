// MeeCam: take a photo, swap the head, save it.
import { warmUp, arrived, findFaces, makeCanvas } from './face.js';
import { loadHead, LAST_TOKEN } from './meebit.js';
import { Stage, Swap } from './swap.js';
import { Live, canLive } from './live.js';
import { Booth, thumbnail } from './booth.js';
import { click, clicks } from './click.js';

const $ = id => document.getElementById(id);
const app = $('app'), picture = $('picture'), sheet = $('sheet');
const PHOTO_MAX = 2560, SCREEN_MAX = 1280, FIRST_TOKEN = 8506, SMALL = 0.8, BIG = 1.5;
const touch = matchMedia('(pointer: coarse)').matches;
const memory = { get(k) { try { return localStorage.getItem('meebit-selfie-' + k); } catch { return null; } }, set(k, v) { try { localStorage.setItem('meebit-selfie-' + k, v); } catch { /* private browsing */ } } };
let stage; try { stage = new Stage(); } catch (e) { console.warn(e); }
let head = null, token = 0, swap = null, faces = [], photo = null, which = 0, file = null, fileFor = 0, turnNo = 0;
let look = { size: 1, dx: 0, dy: 0 }, live = null, came = 'live';           // came: how the last photo was made (live, camera, library)
const booth = stage && new Booth(stage, $('turn'), () => head);

// ---- messages ---------------------------------------------------------------------------------
const say = (t, wait = false) => { $('status').textContent = t || ''; $('status').toggleAttribute('data-wait', Boolean(t && wait)); };
let hinting = 0;
const hint = (t, ms = 3500) => { say(t); clearTimeout(hinting); hinting = setTimeout(() => { if ($('status').textContent === t) say(''); }, ms); };
/** Say what is being done, and after a moment, if its model is still being downloaded, that this is what takes so long. */
const doing = (t, model) => { say(t, true); setTimeout(() => { if (!arrived[model] && $('status').textContent === t) say('Still loading, first time only…', true); }, 1200); };
const note = t => { $('note').textContent = t || ''; };
/** Something went wrong: say so where the person is looking. */
const trouble = t => { if (sheet.open) $('oops').textContent = t; else if (app.dataset.state === 'start') note(t); else hint(t, 6000); };
const breathe = () => new Promise(r => setTimeout(r, 30));      // lets the phone draw the message before the hard work

// ---- the screens: start, live, busy, result, saved ----------------------------------------------
let inside = Boolean(history.state?.inside);                     // the phone's back button goes to the first screen before it leaves the app
const state = s => {
  if (s !== 'busy') delete app.dataset.held;
  if (s !== 'live') { live?.stop(); delete app.dataset.lost; }   // the camera is only on while its picture is on screen
  app.dataset.state = s; $('dock').inert = s === 'busy';
  if (s === 'start') booth?.start(); else booth?.stop();
  if (s === 'live') $('stage').focus({ preventScroll: true });
  if (s !== 'start' && !inside) { history.pushState({ inside: true }, ''); inside = true; }
};
function leave() { turnNo++; if (sheet.open) sheet.close(); say(''); note(''); state('start'); }
addEventListener('popstate', e => {
  const out = inside && !e.state?.inside; inside = Boolean(e.state?.inside); if (!out) return;
  if (app.dataset.state === 'start') history.back(); else leave();
});
const ratio = r => { if (r > 0) $('frame').style.setProperty('--ratio', r); };

// ---- the painting-over worker ---------------------------------------------------------------
const jobs = new Map(); let worker, jobNo = 0;
function fill(msg) {
  if (!worker) {
    worker = new Worker(new URL('./fill.js', import.meta.url));
    worker.onmessage = e => { jobs.get(e.data.id).ok(e.data.out); jobs.delete(e.data.id); };
    worker.onerror = e => { for (const j of jobs.values()) j.no(new Error(e.message || 'worker')); jobs.clear(); worker = null; };
  }
  return new Promise((ok, no) => { const id = ++jobNo; jobs.set(id, { ok, no }); worker.postMessage({ ...msg, id }, [msg.full.buffer, msg.small.buffer]); });
}

// ---- the Meebit -------------------------------------------------------------------------------
let coming = Promise.resolve(), asked = 0;         // the Meebit on its way; a photo taken early waits for it
const useToken = raw => (coming = fetchToken(raw));
const names = () => {
  const t = app.dataset.loading; $('tag').ariaLabel = token && !t ? `Meebit #${token}, change it` : null; $('tag').firstElementChild.textContent = t ? `Loading #${t}…` : token ? `Meebit #${token}` : 'No Meebit yet';
  $('mine').ariaLabel = token ? `Change Meebit, now #${token}` : 'Choose a Meebit';
  $('use').toggleAttribute('data-wait', Boolean(t));
};
async function fetchToken(raw) {
  const t = Number(String(raw).trim() || NaN);
  if (!Number.isInteger(t) || t < 1 || t > LAST_TOKEN) { trouble(`Type a number from 1 to ${LAST_TOKEN}.`); return; }
  const me = ++asked; $('oops').textContent = ''; note(''); app.dataset.loading = t; names();
  try {
    const h = await loadHead(t); if (me !== asked) return;
    head = h; token = t; $('token').value = t; memory.set('token', t); remember(t);
    delete app.dataset.loading; names(); if (sheet.open) sheet.close();
    if (swap && app.dataset.state === 'result') show();
  } catch (e) {
    if (me !== asked) return;
    console.warn(e); delete app.dataset.loading; names();
    trouble(`Couldn't load Meebit #${t}. Check the number and your connection.`);
  }
}

// the ones used before, with their pictures, kept on this device
let recent = []; try { recent = JSON.parse(memory.get('recent')) || []; } catch { /* first visit */ }
function remember(t) {
  if (live) live.card.visible = live.rub.visible = false;         // what hides the head behind hands in the live view must not be in this picture
  const img = thumbnail(stage, head); $('mine').querySelector('img').src = img;
  recent = [{ t, img }, ...recent.filter(r => r.t !== t)].slice(0, 8); memory.set('recent', JSON.stringify(recent));
}
function openSheet(problem = '') {
  if (sheet.open) return;
  $('oops').textContent = problem; $('token').value = token || '';
  $('recent').replaceChildren(...(recent.length < 2 ? [] : recent).map(({ t, img }) => {
    const b = document.createElement('button'), f = document.createElement('span'), i = document.createElement('img'); b.type = 'button'; b.className = 'side'; f.className = 'face'; i.src = img; i.alt = ''; f.append(i); b.append(f, `#${t}`); b.ariaLabel = `Meebit #${t}`; b.ariaPressed = t === token;
    b.addEventListener('click', () => { if (t === token) sheet.close(); else { $('token').value = t; useToken(t); } }); return b;
  }));
  sheet.showModal(); $('recent').scrollLeft = 0;
  if (!touch || recent.length < 2) { $('token').focus(); $('token').select(); } else $('sheet-title').focus();         // on a phone the keyboard would cover the ones used before
}
for (const b of [$('tag'), $('mine')]) b.addEventListener('click', () => { if (app.dataset.state === 'saved') $('done').click(); openSheet(); });
$('sheet-close').addEventListener('click', () => sheet.close());
sheet.addEventListener('click', e => { if (e.target === sheet) sheet.close(); });        // a tap next to the sheet
$('pick').addEventListener('submit', e => { e.preventDefault(); useToken($('token').value); });
$('token').addEventListener('input', e => { const v = e.target.value.replace(/\D/g, ''); if (v !== e.target.value) e.target.value = v; $('oops').textContent = ''; });
// keep the sheet above the phone's keyboard
const eye = window.visualViewport, lift = () => sheet.style.setProperty('--keys', `${eye.scale > 1.01 ? 0 : Math.max(0, innerHeight - eye.height - eye.offsetTop)}px`);
eye?.addEventListener('resize', lift); eye?.addEventListener('scroll', lift);

// ---- the photo --------------------------------------------------------------------------------
async function readPhoto(blob) {
  const src = URL.createObjectURL(blob), img = new Image();
  try {
    img.src = src; await img.decode();
    const k = Math.min(1, PHOTO_MAX / Math.max(img.naturalWidth, img.naturalHeight)), c = makeCanvas(img.naturalWidth * k, img.naturalHeight * k);
    const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally { URL.revokeObjectURL(src); }
}

export async function usePhoto(blob, from = 'library') {
  const me = ++turnNo, late = () => me !== turnNo;
  if (!blob) return;
  await coming;
  if (late()) return;
  if (!head) { openSheet('Choose your Meebit first, then the photo.'); return; }
  const before = app.dataset.state;
  try {
    say('Opening your photo…', true); await breathe();
    let c; try { c = await readPhoto(blob); } catch { say(''); trouble("That file couldn't be opened as a photo. Try another one."); return; }
    if (late()) return;
    came = from; note(''); drop(); swap = null; paint(c); state('busy');
    await lookAt(c, me);
  } catch (e) { broken(e, me, before); }
}
function broken(e, me, before) {
  console.error(e); if (me !== turnNo) return;
  say(''); state(before === 'busy' || before === 'live' || (before === 'result' && !swap) ? 'start' : before);
  trouble('Something went wrong with that photo. Check your connection and try again.');
}

/** Find the faces and swap one. mine: the face the live camera was following, so the same person gets the Meebit head. */
async function lookAt(c, me, mine = null) {
  doing(mine ? 'Finishing your photo…' : 'Finding your face…', 'finder'); await breathe();
  let found = await findFaces(c);
  if (me !== turnNo) return;
  if (!found.length && mine) found = [mine];
  if (!found.length) { say(''); state('start'); note('No face found. Try a closer photo where your whole face shows.'); return; }
  photo = c; faces = found; which = 0;
  if (mine) {
    const far = f => Math.hypot(f.box.x0 + f.box.x1 - mine.box.x0 - mine.box.x1, f.box.y0 + f.box.y1 - mine.box.y0 - mine.box.y1);
    faces.forEach((f, i) => { if (far(f) < far(faces[which])) which = i; });
  }
  await swapFace(me);
}

async function swapFace(me) {
  adjust({ size: 1, dx: 0, dy: 0 });
  if (!app.dataset.held) state('busy');
  doing(app.dataset.held ? 'Finishing your photo…' : 'Swapping your head…', 'sorter');
  await breathe();
  const s = await Swap.make(photo, faces, which, fill);
  if (me !== turnNo) return;
  swap = s; markOthers(); $('again-text').textContent = came === 'library' ? 'New photo' : 'Retake';
  show(); state('result');
  hint(faces.length > 1 ? 'Tap another face to swap it instead' : touch ? 'Drag to move, pinch to resize' : 'Drag to move, scroll to resize', 4500);
}

/** Corner marks on the other people in the photo: tap one to swap that head instead. They are not in the saved photo. */
function markOthers() {
  $('others').replaceChildren(...faces.flatMap(({ box: b }, i) => {
    if (i === which) return [];
    const e = document.createElement('button'), w = b.x1 - b.x0, h = b.y1 - b.y0, pc = (v, of) => `${v / of * 100}%`; e.type = 'button'; e.ariaLabel = 'Swap this face instead';
    e.append(...[0, 1, 2, 3].map(() => document.createElement('i')));
    Object.assign(e.style, { left: pc(b.x0 - w * 0.25, photo.width), top: pc(b.y0 - h * 0.35, photo.height), width: pc(w * 1.5, photo.width), height: pc(h * 1.55, photo.height) });
    e.addEventListener('click', () => {
      which = i; drop(); swap = null; paint(photo);
      swapFace(++turnNo).catch(err => { console.error(err); say(''); state('start'); note('Something went wrong with that face. Try the photo again.'); });
    });
    return [e];
  }));
}

function paint(c) {
  const k = Math.min(1, SCREEN_MAX / Math.max(c.width, c.height));
  picture.width = Math.round(c.width * k); picture.height = Math.round(c.height * k); ratio(c.width / c.height);
  picture.getContext('2d').drawImage(c, 0, 0, picture.width, picture.height);
}

let waiting = 0, later = 0;
function show() {
  drop();
  if (!waiting) waiting = requestAnimationFrame(() => { waiting = 0; if (swap) paint(swap.compose(stage, head, { ...look, longest: SCREEN_MAX })); });
  clearTimeout(later); fileSoon();
}
/** Have the big one ready before Save is pressed, but not while a finger is still moving the head. */
function fileSoon() { later = setTimeout(() => { if (fingers.size) fileSoon(); else makeFile(); }, 350); }
function drop() { file = null; fileFor++; clearTimeout(later); }
function makeFile() {
  const mine = fileFor, s = swap; if (!s) return Promise.resolve(null);
  return new Promise(ok => s.compose(stage, head, look).toBlob(b => {
    if (b && mine === fileFor) file = new File([b], `meecam-${token}.jpg`, { type: 'image/jpeg' });
    ok(file);
  }, 'image/jpeg', 0.93));
}

// ---- saving -------------------------------------------------------------------------------------
const canShare = touch && Boolean(navigator.canShare?.({ files: [new File(['.'], 'a.jpg', { type: 'image/jpeg' })] }));
if (canShare) { $('save-text').textContent = 'Save or share'; $('save-icon').setAttribute('href', '#i-share'); }
async function save() {
  const f = file || await makeFile(); if (!f) return;
  if (canShare) {
    try { await navigator.share({ files: [f] }); } catch (e) { if (e.name !== 'AbortError') hold(f); }
  } else if (touch) hold(f);
  else {
    const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000); hint('Saved to your downloads');
  }
}
/** Phones without a share sheet: show the finished picture so it can be saved with a long press. */
function hold(f) {
  const i = $('saved'); if (i.src) URL.revokeObjectURL(i.src);
  i.src = URL.createObjectURL(f); state('saved'); say('Press and hold the picture to save it');
}
$('save').addEventListener('click', save);
$('done').addEventListener('click', () => { say(''); state('result'); });

// ---- the live camera ---------------------------------------------------------------------------
const LOOKING = 'Put your face in the frame', STARTING = 'Starting the camera…', ALLOW = 'Allow the camera to start';
if (stage) live = new Live({
  stage, video: $('cam'), canvas: $('live'), head: () => head,
  onFace: yes => { $('shutter').disabled = !yes; app.toggleAttribute('data-lost', !yes); if (!yes) say(LOOKING); else if ($('status').textContent === LOOKING) say(''); },
  onEnd: () => { say(''); state('start'); note('The camera stopped. Open it again to go on.'); },
});
const TROUBLE = {
  NotAllowedError: "The camera is blocked. Allow it for this site in your browser's settings, then try again.",
  NotFoundError: 'No camera found on this device. Choose a photo instead.',
  NotReadableError: 'Another app is using the camera. Close it, then try again.',
};
/** The live camera doesn't start: offer to try again, and on a phone its own camera app, which may still work. */
function blocked(yes) {
  $('open-text').textContent = yes ? 'Try again' : 'Open camera'; $('shoot-text').textContent = yes ? 'Use the camera app' : 'Take a selfie';
  app.toggleAttribute('data-fallback', yes && touch);
}
const shape = () => { const v = $('cam'); if (app.dataset.state === 'live' && v.videoWidth) ratio(v.videoWidth / v.videoHeight); };
for (const e of ['loadedmetadata', 'resize']) $('cam').addEventListener(e, shape);
// the camera is on, but the face finder may still be on its way
$('cam').addEventListener('loadedmetadata', () => { if (app.dataset.state === 'live' && [STARTING, ALLOW].includes($('status').textContent)) doing(STARTING, 'finder'); });
async function openLive() {
  const me = ++turnNo, fresh = app.dataset.state === 'start';
  note(''); drop(); swap = null; $('shutter').disabled = true; came = 'live';
  if (fresh) ratio(innerWidth < innerHeight ? 3 / 4 : 4 / 3);
  $('live').width = $('live').height = 1;                          // not the last picture from before
  state('live'); say(STARTING, true);
  setTimeout(() => { if (me === turnNo && $('status').textContent === STARTING && !live.stream) say(ALLOW, true); }, 1500);
  try { if (await live.start() && me === turnNo) { app.dataset.lost = ''; say(LOOKING); blocked(false); } }
  catch (e) {
    if (me !== turnNo) return;
    console.warn(e); say(''); state('start'); note(TROUBLE[e.name] || "The camera couldn't start. Check your connection and try again.");
    blocked(true);
  }
}
async function shoot() {
  if (app.dataset.state !== 'live' || !live.face) return;
  const me = ++turnNo; await coming.catch(() => {});
  if (me !== turnNo || !live.face) return;
  if (!head) { openSheet('Choose your Meebit first, then take the photo.'); return; }
  try {
    const { photo: c, face } = live.grab(PHOTO_MAX);
    app.dataset.held = 'live'; state('busy'); $('shutter').disabled = true;         // the last live picture stays up until the finished one is ready
    await lookAt(c, me, face);
  } catch (e) { broken(e, me, 'live'); }
}
$('open').addEventListener('click', openLive);
$('shutter').addEventListener('click', shoot);
$('close').addEventListener('click', leave);
$('again').addEventListener('click', () => { if (came === 'live') openLive(); else $(came).click(); });
$('pics').addEventListener('click', () => $('library').click());
$('shoot').addEventListener('click', () => $('camera').click());
addEventListener('keydown', e => {
  if (sheet.open || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'Escape' && app.dataset.state !== 'start') leave();
  if (e.key === ' ' && app.dataset.state === 'live' && !e.target.closest?.('button')) { e.preventDefault(); if (!$('shutter').disabled) click($('shutter')); shoot(); }
});
// the camera goes off when you switch to another app, and comes back when you return
document.addEventListener('visibilitychange', () => {
  if (app.dataset.state !== 'live') return;
  if (document.hidden) live.stop(); else openLive();
});
app.dataset.camera = canLive() && stage ? 'live' : 'none'; app.toggleAttribute('data-touch', touch);
if (new URLSearchParams(location.search).has('speed')) setInterval(() => {      // open the app with ?speed to see how fast this phone is
  const s = live?.stats, on = app.dataset.state === 'live' && s?.fps; $('speed').hidden = !on; if (!on) return;
  $('speed').textContent = `${s.fps.toFixed(0)} pictures a second\nface ${(s.find || 0).toFixed(0)} ms${s.chip ? ' (chip)' : ''}, drawing ${s.draw.toFixed(0)} ms\nhands ${s.sort ? s.sort.toFixed(0) + ' ms' + (s.quick ? '' : ' (slow way)') : 'off'}\n${s.size} from ${s.camera}`;
}, 500);

// ---- hands on the picture: drag to move, pinch or scroll to resize ---------------------------------
function adjust(to) {
  Object.assign(look, to); look.size = Math.min(BIG, Math.max(SMALL, look.size)); $('size').value = look.size;
  $('reset').disabled = look.size === 1 && !look.dx && !look.dy; if (swap) show();
}
const fingers = new Map(); let grip = null;
const middle = () => { const p = [...fingers.values()], n = p.length; return { x: p.reduce((s, q) => s + q.x, 0) / n, y: p.reduce((s, q) => s + q.y, 0) / n, wide: n > 1 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0 }; };
const grab = moving => { grip = { ...middle(), dx: look.dx, dy: look.dy, size: look.size, moving }; };
picture.addEventListener('pointerdown', e => {
  if (app.dataset.state !== 'result' || fingers.size > 1 || e.button > 0) return;
  picture.setPointerCapture(e.pointerId); picture.classList.add('held');
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY }); grab(Boolean(grip?.moving));
});
picture.addEventListener('pointermove', e => {
  if (!fingers.has(e.pointerId) || !swap) return;
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const m = middle(), x = m.x - grip.x, y = m.y - grip.y, k = swap.W / picture.getBoundingClientRect().width;
  if (!grip.moving && Math.hypot(x, y) < 5 && Math.abs(m.wide - grip.wide) < 5) return;          // a tap is not a drag
  grip.moving = true; adjust({ dx: grip.dx + x * k, dy: grip.dy + y * k, size: grip.wide ? grip.size * m.wide / grip.wide : look.size });
});
const letGo = e => { if (!fingers.delete(e.pointerId)) return; if (fingers.size) grab(true); else { grip = null; picture.classList.remove('held'); } };
picture.addEventListener('pointerup', letGo); picture.addEventListener('pointercancel', letGo);
picture.addEventListener('wheel', e => { if (!swap) return; e.preventDefault(); adjust({ size: look.size * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)) }); }, { passive: false });
$('size').addEventListener('input', e => adjust({ size: Number(e.target.value) }));
$('reset').addEventListener('click', () => adjust({ size: 1, dx: 0, dy: 0 }));

// ---- go -------------------------------------------------------------------------------------------
const take = input => { const f = input.files[0]; input.value = ''; if (f) usePhoto(f, input.id); };
const inputs = [$('camera'), $('library')];
for (const i of inputs) i.addEventListener('change', () => take(i));

// The app opened on #7823 until 2026-12-23 and saved that as if it had been picked: those visitors get the new first Meebit, once.
if (memory.get('first') !== String(FIRST_TOKEN)) { if (memory.get('token') === '7823') memory.set('token', FIRST_TOKEN); memory.set('first', FIRST_TOKEN); }
$('token').value = Number(memory.get('token')) || FIRST_TOKEN;
clicks();
state('start');
if (!stage) { for (const b of ['tag', 'deck']) $(b).hidden = true; note("This browser has 3D graphics switched off, so the Meebit can't be drawn. Try another browser."); }
else useToken($('token').value).then(warmUp).catch(e => console.warn('models will load with the first photo', e));
inputs.forEach(take);        // a photo picked while the page was still loading
