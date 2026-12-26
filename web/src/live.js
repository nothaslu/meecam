// The live camera: the Meebit head follows the face in every camera frame. Nothing is recorded or sent.
// The shutter hands one full-size frame to the photo version (swap.js), which also removes hair and paints the gap.
import * as THREE from '../vendor/three/three.module.js';
import { faceFollower, quickFollower, sortLive, headAndShoulders, makeCanvas } from './face.js';
import { FOV, SIZE, CHIN, lightIn } from './swap.js';
import { clamp } from './masks.js';

const NEAR = 360, FAR = 480;             // the face finder looks at a small copy of the frame: a face that fills a good part of it needs fewer pixels
const SORT = 256;                        // the masks of hands and shoulders are this fine
const SIZES = [1280, 960, 720];          // longest side of the live picture; slower phones step down
const TAN = Math.tan(FOV * Math.PI / 360);

export const canLive = () => Boolean(window.isSecureContext && navigator.mediaDevices?.getUserMedia);

/** One Euro filter: steady when the value rests, quick when it moves. rest = cutoff in Hz at rest, eager = how fast it lets go. */
class Steady {
  constructor(rest, eager) { this.rest = rest; this.eager = eager; this.x = null; this.v = 0; }
  static blend(hz, dt) { const r = 2 * Math.PI * hz * dt; return r / (r + 1); }
  next(x, dt) {
    if (this.x === null) { this.x = x; this.v = 0; return x; }
    this.v += ((x - this.x) / dt - this.v) * Steady.blend(2, dt);
    return (this.x += (x - this.x) * Steady.blend(this.rest + this.eager * Math.abs(this.v), dt));
  }
}

/** Smooths the pose of the head: where it is on screen, how far away, how it is turned. */
export class SteadyPose {
  constructor() { this.x = new Steady(3, 40); this.y = new Steady(3, 40); this.far = new Steady(1, 12); this.q = null; this.spin = 0; this.p = new THREE.Vector3(); this.r = new THREE.Quaternion(); this.s = new THREE.Vector3(); }
  next(matrix, dt, out) {
    out.fromArray(matrix).decompose(this.p, this.r, this.s);
    if (!this.q) this.q = this.r.clone();
    else { const w = this.q.angleTo(this.r) / dt; this.spin += (w - this.spin) * Steady.blend(2, dt); this.q.slerp(this.r, Steady.blend(2 + 8 * this.spin, dt)); }
    const z = Math.exp(this.far.next(Math.log(-this.p.z), dt)), x = this.x.next(-this.p.x / this.p.z, dt), y = this.y.next(-this.p.y / this.p.z, dt);
    return out.compose(this.p.set(x * z, y * z, -z), this.q, this.s);
  }
}

export class Live {
  /** head(): the Meebit to draw, or null. onFace(yes) when the face is found or lost, onEnd(error) when the camera stops by itself. */
  constructor({ stage, video, canvas, head, onFace, onEnd }) {
    Object.assign(this, { stage, video, canvas, head, onFace, onEnd, on: false, turn: 0, stats: {} });
    this.g = canvas.getContext('2d'); this.shot = makeCanvas(1, 1); this.probe = makeCanvas(1, 1); this.crop = makeCanvas(SORT, SORT);
    this.dim = makeCanvas(1, 1); this.soft = makeCanvas(1, 1); this.body = makeCanvas(SORT, SORT);
    // what stays in front of the Meebit, drawn by the graphics chip in one go with the head
    this.front = new THREE.DataTexture(new Uint8Array(SORT * SORT * 4), SORT, SORT); this.front.minFilter = this.front.magFilter = THREE.LinearFilter;
    const u = this.u = { front: { value: this.front }, view: { value: new THREE.Vector2() }, rect: { value: new THREE.Vector4(0, 0, 1, 1) }, moved: { value: new THREE.Vector2() } };
    const look = 'uniform sampler2D front; uniform vec2 view, moved; uniform vec4 rect;\nvec4 mask(vec2 m) { vec2 p = (vec2(gl_FragCoord.x, view.y - gl_FragCoord.y) - m - rect.xy) / rect.zw; return any(lessThan(p, vec2(0.))) || any(greaterThan(p, vec2(1.))) ? vec4(0.) : texture2D(front, p); }\n';
    // shoulders: an unseen card just behind the neck, cut out in the shape of the body, that hides the hair hanging behind it
    this.card = new THREE.Mesh(new THREE.PlaneGeometry(6, 3).translate(0, -1.5, -0.02), new THREE.ShaderMaterial({
      uniforms: u, colorWrite: false, side: THREE.DoubleSide, alphaToCoverage: true,
      vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragmentShader: look + 'void main() { float a = mask(moved).g; if (a < .1) discard; gl_FragColor = vec4(a); }',
    }));
    this.card.renderOrder = -1;
    // hands: rub out the Meebit where a hand is, so the camera picture shows through
    this.rub = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: u, transparent: true, depthTest: false, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.ZeroFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      vertexShader: 'void main() { gl_Position = vec4(position.xy, 0., 1.); }',
      fragmentShader: look + 'void main() { gl_FragColor = vec4(mask(vec2(0.)).r); }',
    }));
    this.rub.renderOrder = 1000;
    for (const m of [this.card, this.rub]) { m.frustumCulled = false; m.visible = false; }
    stage.fit.add(this.card); stage.scene.add(this.rub);
  }

  async start() {
    const me = ++this.turn, late = () => me !== this.turn; this.end();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'user', width: { ideal: 1920 }, height: { ideal: 1440 }, frameRate: { ideal: 30 } } });
    if (late()) { stream.getTracks().forEach(t => t.stop()); return false; }
    this.stream = stream;
    stream.getVideoTracks()[0].addEventListener('ended', () => { if (this.stream === stream) { this.stop(); this.onEnd(new Error('camera ended')); } });
    const v = this.video; v.srcObject = stream; await v.play();
    if (late()) return false;
    this.canvas.width = this.canvas.height = 1;             // until the first frame is ready the bare camera shows
    this.find = await faceFollower();
    if (late()) return false;
    Object.assign(this, { on: true, looking: false, behind: false, pose: new SteadyPose(), M: null, face: null, seen: 0, shown: 0, last: 0, glow: null, lit: 0, mirrored: 0, began: 0, sorted: null, sorting: false, sortFails: 0, level: 0, wrong: 0, tried: false, beat: [], stats: {} });
    this.card.visible = this.rub.visible = false;
    this.stage.key.shadow.mapSize.set(1024, 1024); this.stage.key.shadow.map?.dispose(); this.stage.key.shadow.map = null;
    this.wait(); return true;
  }

  /** Switch the camera off. The last picture stays on the canvas. */
  stop() { this.turn++; this.end(); }
  end() {
    if (this.on) { this.stage.key.shadow.mapSize.set(2048, 2048); this.stage.key.shadow.map?.dispose(); this.stage.key.shadow.map = null; }
    this.on = false; this.card.visible = this.rub.visible = false;
    this.stream?.getTracks().forEach(t => t.stop()); this.stream = null; this.video.srcObject = null;
  }

  /** The current camera frame at full size, not mirrored, with the face as the live view sees it. */
  grab(longest) {
    const v = this.video, k = Math.min(1, longest / Math.max(v.videoWidth, v.videoHeight)), c = makeCanvas(v.videoWidth * k, v.videoHeight * k);
    const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.drawImage(v, 0, 0, c.width, c.height);
    const s = c.width / this.canvas.width, f = this.face, at = p => ({ x: p.x * s, y: p.y * s, z: p.z * s }), b = f.box;
    return { photo: c, face: { points: f.points.map(at), matrix: f.matrix, box: { x0: b.x0 * s, y0: b.y0 * s, x1: b.x1 * s, y1: b.y1 * s } } };
  }

  wait() {
    const me = this.turn, go = (_, about) => { if (this.on && me === this.turn) { this.came = about?.presentedFrames; this.frame(); } };
    if (this.video.requestVideoFrameCallback) this.video.requestVideoFrameCallback(go);
    else requestAnimationFrame(() => { if (this.on && this.video.currentTime === this.clock) this.wait(); else { this.clock = this.video.currentTime; go(); } });
  }

  /** A new camera picture is there. If the last one is still being looked at, the newest one follows as soon as that is done. */
  frame() {
    this.wait(); if (!this.looking) { this.look(); return; }
    this.behind = true; if (performance.now() - this.asked > 8000) this.find.quit?.();          // no answer any more: look() then finds another way
  }

  /** Find the face in the newest camera picture, then draw that very picture with the head on it, so the head never trails behind. */
  async look() {
    const v = this.video, vw = v.videoWidth, vh = v.videoHeight, me = this.turn, now = performance.now(), { shot, probe } = this; if (!vw || !vh) return;
    this.looking = true; this.behind = false; this.asked = now;
    try {
      const css = this.canvas.parentElement.getBoundingClientRect(), dpr = Math.min(3, devicePixelRatio || 1), fits = Math.min(css.width / vw, css.height / vh) * Math.max(vw, vh) * dpr;
      const k = Math.min(1, SIZES[this.level] / Math.max(vw, vh), Math.max(480, Math.ceil(fits / 160) * 160) / Math.max(vw, vh)), W = Math.round(vw * k), H = Math.round(vh * k);
      if (shot.width !== W || shot.height !== H) { shot.width = W; shot.height = H; }
      shot.getContext('2d').drawImage(v, 0, 0, W, H);
      const tall = this.face ? (this.face.box.y1 - this.face.box.y0) / H : 0, pk = Math.min(1, (tall > 0.3 ? NEAR : FAR) / Math.max(W, H)), pw = Math.round(W * pk), ph = Math.round(H * pk);
      if (probe.width !== pw || probe.height !== ph) { probe.width = pw; probe.height = ph; }
      probe.getContext('2d').drawImage(shot, 0, 0, pw, ph);
      const came = this.came, seen = await this.find(probe, W, H, !this.glow || now - this.lit > 400 ? 240 : 0);
      if (!this.on || me !== this.turn) return;
      this.paint(seen, W, H, now, came); this.wrong = 0;
    } catch (e) {
      if (!this.on || me !== this.turn) return;
      console.warn(e); if (++this.wrong > 5) { this.stop(); this.onEnd(e); return; }
      this.find = await faceFollower().catch(() => this.find);
      if (!this.on || me !== this.turn) return;
    }
    this.looking = false; if (this.behind) this.look();
  }

  paint({ face, ms, light }, W, H, now, came) {
    const t0 = performance.now(), dt = clamp((now - (this.last || now - 33)) / 1000, 0.008, 0.25); this.last = now;
    if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; this.sorted = null; this.pose = new SteadyPose(); }
    this.g.drawImage(this.shot, 0, 0);
    if (face) {
      if (!this.face || now - this.seen > 400) this.pose = new SteadyPose();
      this.M = this.pose.next(face.matrix, dt, this.M || new THREE.Matrix4());
      if (!this.face) this.onFace(true);
      this.face = face; this.seen = now;
    } else if (this.face && now - this.seen > 400) { this.face = null; this.onFace(false); }

    const head = this.head(), want = this.face && head ? 1 : 0;
    this.shown = want > this.shown ? Math.min(1, this.shown + dt / 0.18) : Math.max(0, this.shown - (want ? 0 : dt / 0.18));
    if (head && this.M && this.shown > 0) this.drawHead(head, W, H, now, light);
    if (face) this.sort(face, W, H);
    this.pace(now, ms, performance.now() - t0, came);
  }

  drawHead(head, W, H, now, light) {
    const { stage, M, g } = this, e = 1 - (1 - this.shown) ** 3;
    if (light) {
      const n = lightIn(light, W, H, this.face, M), o = this.glow, mix = (a, b) => a + (b - a) * 0.3; this.lit = now;
      this.glow = !o ? n : { dir: o.dir.lerp(n.dir, 0.3).normalize(), side: mix(o.side, n.side), tint: o.tint.map((a, i) => mix(a, n.tint[i])), level: mix(o.level, n.level) };
    }
    const q = this.glow; if (!q) return;
    stage.place(head, M, 0.75 + 0.25 * e); stage.light(q.dir, q.side, q.tint, q.level);
    if (head.children.some(m => m.userData.metal)) {
      if (!this.room || now - this.mirrored > 2000) { this.room = makeCanvas(128, 128); this.room.getContext('2d').drawImage(this.shot, 0, 0, 128, 128); this.mirrored = now; }
      stage.mirror(this.room, q.dir); stage.shine(q.level * 1.3);
    }
    const s = this.sorted, off = this.off ??= { x: 0, y: 0 };
    if (s) {
      const c = this.centre(); off.x = c.x - s.x; off.y = c.y - s.y;         // the shoulders move with the head until the next mask comes
      this.u.view.value.set(W, H); this.u.rect.value.set(s.rect.x, s.rect.y, s.rect.w, s.rect.h); this.u.moved.value.set(off.x, off.y);
    }
    this.card.visible = Boolean(s && head.userData.hasLongHair); this.rub.visible = Boolean(s && s.hands);
    const layer = stage.draw(W, H);
    if (s) this.shade(layer, W, H, SIZE * H / (2 * TAN * -M.elements[14]) * 0.45, s.rect, off, e);
    g.globalAlpha = Math.min(1, e * 1.4); g.drawImage(layer, 0, 0); g.globalAlpha = 1;
  }

  /** Middle of the head on the canvas. */
  centre() { const m = this.M.elements, c = this.canvas, k = c.height / (2 * TAN * -m[14]); return { x: c.width / 2 + m[12] * k, y: c.height / 2 - m[13] * k }; }

  /** The soft shadow of the head on neck and shoulders, as in swap.js but small and quick. */
  shade(layer, W, H, tall, r, off, strength) {
    const t = Math.min(1, 14 / tall), w = Math.max(1, Math.round(W * t)), h = Math.max(1, Math.round(H * t)), { dim, soft } = this, d = this.glow.dir, m = this.M.elements;
    if (dim.width !== w || dim.height !== h) { dim.width = w; dim.height = h; }
    const sw = W >> 1, sh = H >> 1; if (soft.width !== sw || soft.height !== sh) { soft.width = sw; soft.height = sh; }
    const c = dim.getContext('2d'); c.globalCompositeOperation = 'copy'; c.imageSmoothingQuality = 'high';
    c.drawImage(layer, (-m[4] * 0.1 - d.x * 0.08) * tall * t, (m[5] * 0.1 + d.y * 0.05) * tall * t, w, h);
    c.globalCompositeOperation = 'source-in'; c.fillStyle = '#1a1014'; c.fillRect(0, 0, w, h);
    const a = soft.getContext('2d'), o = 0.3 / t; a.globalCompositeOperation = 'source-over'; a.clearRect(0, 0, sw, sh);
    a.globalAlpha = 0.25; for (const [x, y] of [[-o, 0], [o, 0], [0, -o], [0, o]]) a.drawImage(dim, x, y, sw, sh);
    a.globalAlpha = 1; a.globalCompositeOperation = 'destination-in'; a.drawImage(this.body, (r.x + off.x) / 2, (r.y + off.y) / 2, r.w / 2, r.h / 2);
    this.g.globalAlpha = 0.42 * strength; this.g.drawImage(soft, 0, 0, W, H); this.g.globalAlpha = 1;
  }

  /** Ask the worker for new masks as soon as the last ones are back. */
  async sort(face, W, H) {
    if (this.sorting || this.sortFails > 2 || !window.createImageBitmap) return;
    this.sorting = true; const me = this.turn, t0 = performance.now(), rect = headAndShoulders(face, W, H), at = this.centre();
    try {
      const x = this.crop.getContext('2d'); x.drawImage(this.shot, rect.x, rect.y, rect.w, rect.h, 0, 0, SORT, SORT);          // the canvas itself already shows the Meebit
      const p = face.points, inv = new THREE.Matrix4().fromArray(face.matrix).invert().elements;
      const cm = Math.hypot(p[10].x - p[152].x, p[10].y - p[152].y) / 17.7 || 1;
      const a = await sortLive(await createImageBitmap(this.crop), { rect, W, H, inv: Array.from(inv), tan: TAN, chin: p[152].y, cm, low: CHIN });
      if (!this.on || me !== this.turn || W !== this.canvas.width || performance.now() - t0 > 4000) return;          // too old: the model was still on its way
      this.front.image.data.set(a.front); this.front.needsUpdate = true;
      const b = this.pad ??= new ImageData(SORT, SORT), d = b.data; for (let i = 0; i < d.length; i += 4) d[i + 3] = a.front[i + 1];
      this.body.getContext('2d').putImageData(b, 0, 0);
      this.sorted = { rect, hands: a.hands, ...at }; this.sortFails = 0;
      Object.assign(this.stats, { sort: performance.now() - t0, quick: a.quick });
    } catch (e) { console.warn(e); this.sortFails++; } finally { if (me === this.turn) this.sorting = false; }
  }

  /** Count the pictures per second, and draw smaller ones if the phone can't keep up. */
  pace(now, find, draw, came) {
    if (now - (this.began ||= now) < 1500) return;             // the first pictures are always slow
    const b = this.beat; b.push({ at: now, came }); while (b.length > 1 && now - b[0].at > 2000) b.shift();
    const s = this.stats, mix = (a, x) => a === undefined ? x : a + (x - a) * 0.1; s.find = mix(s.find, find); s.draw = mix(s.draw, draw);
    const time = now - b[0].at, done = b.length - 1; s.fps = done ? done * 1000 / time : 0; s.size = `${this.canvas.width}x${this.canvas.height}`; s.camera = `${this.video.videoWidth}x${this.video.videoHeight}`;
    if (s.find > 22 && !this.tried && this.face) this.hurry(s.find);
    // a camera gives fewer pictures in the dark; only frames that were missed count as slow
    s.missed = done ? (came === undefined ? Number(Math.max(find, draw) > 45) : 1 - done / Math.max(done, came - b[0].came)) : 0;
    if (time > 1900 && s.fps < 24 && s.missed > 0.2 && this.level < SIZES.length - 1) { this.level++; b.length = 0; }
  }
  /** This phone takes long to find the face: see if its graphics chip does better. The picture keeps moving meanwhile. */
  async hurry(usual) {
    this.tried = true; const me = this.turn, c = makeCanvas(this.probe.width, this.probe.height); c.getContext('2d').drawImage(this.probe, 0, 0);
    const find = await quickFollower(c, this.canvas.width, this.canvas.height, this.face, usual);
    if (find && this.on && me === this.turn) { this.find = find; this.beat.length = 0; this.stats.find = undefined; this.stats.chip = true; }
  }
}
