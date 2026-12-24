// Puts a Meebit head where the real one was: works out the pose, the light, what to paint over and what stays in front.
import * as THREE from '../vendor/three/three.module.js';
import { makeCanvas, sortPixels, pixels } from './face.js';
import { clamp, step, boxBlur, dropSpecks } from './masks.js';

export const FOV = 63;            // the camera MediaPipe assumes when it works out the pose of a face
export const CHIN = -9.4;         // the chin in MediaPipe's face model (centimetres; x right, y up, z towards the camera)
export const SIZE = 57;           // centimetres of person per metre of Meebit: a head that covers yours and most of your hair
const NECK_Z = -4;         // the middle of the neck in the same face model

export class Stage {
  constructor() {
    this.gl = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: false });
    this.gl.setPixelRatio(1); this.gl.setClearColor(0, 0);
    this.gl.shadowMap.enabled = true; this.gl.shadowMap.type = THREE.PCFSoftShadowMap;
    this.scene = new THREE.Scene();
    this.soft = new THREE.AmbientLight(0xffffff, 1);
    this.sky = new THREE.HemisphereLight(0xffffff, 0x9a9a9a, 1);
    this.key = new THREE.DirectionalLight(0xffffff, 1); this.key.castShadow = true; this.key.shadow.mapSize.set(2048, 2048);
    this.key.shadow.radius = 5; this.key.shadow.bias = -0.0008;
    this.pose = new THREE.Group(); this.pose.matrixAutoUpdate = false;
    this.fit = new THREE.Group(); this.pose.add(this.fit);
    this.scene.add(this.soft, this.sky, this.key, this.key.target, this.pose);
    this.cam = new THREE.PerspectiveCamera(FOV, 1, 1, 10000);
      }
  setHead(head) {
    if (this.head === head) return;
    if (this.head) this.fit.remove(this.head);
    this.head = head; this.fit.add(head);
  }
  /** Put the head on a face: M is the pose of the face in front of the camera. */
  place(head, M, size = 1) {
    const s = SIZE * size;
    this.setHead(head); head.position.set(0, 0, 0);
    this.pose.matrix.copy(M); this.pose.matrixWorldNeedsUpdate = true;
    this.fit.scale.setScalar(s); this.fit.rotation.set(0, 0, 0);
    this.fit.position.set(0, CHIN - 1.2 - (size - 1) * 6, Math.max(NECK_Z, 6.5 - head.userData.front * s));
  }
  /** Metal needs something to mirror: the photo itself wrapped around the head, with a soft lamp where the light comes from. */
  mirror(photo, d) {
    if (this.mirrors === (photo || 'studio')) return;
    this.mirrors = photo || 'studio';
    const c = makeCanvas(256, 128), g = c.getContext('2d');
    if (photo) for (const s of [0, 1]) { g.save(); g.translate(s ? 256 : 0, 0); g.scale(s ? -1 : 1, 1); g.drawImage(photo, 0, 0, 128, 128); g.restore(); }
    else { const l = g.createLinearGradient(0, 0, 0, 128); l.addColorStop(0, '#dfe8ff'); l.addColorStop(0.5, '#8a93ad'); l.addColorStop(1, '#3a3f52'); g.fillStyle = l; g.fillRect(0, 0, 256, 128); }
    const x = (Math.atan2(d.z, d.x) / (2 * Math.PI) + 0.5) * 256, y = Math.acos(clamp(d.y, -1, 1)) / Math.PI * 128;
    const glow = g.createRadialGradient(x, y, 0, x, y, 40); glow.addColorStop(0, 'rgba(255,255,255,1)'); glow.addColorStop(0.35, 'rgba(255,255,255,.75)'); glow.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = glow; g.fillRect(0, 0, 256, 128);
    const t = new THREE.CanvasTexture(c); t.mapping = THREE.EquirectangularReflectionMapping; t.colorSpace = THREE.SRGBColorSpace;
    this.pmrem ??= new THREE.PMREMGenerator(this.gl); this.room = this.pmrem.fromEquirectangular(t, this.room); t.dispose();
  }
  shine(level) {
    for (const m of this.head.children) {
      if (!m.userData.metal) continue;
      if (m.material.envMap !== this.room.texture) { m.material.envMap = this.room.texture; m.material.needsUpdate = true; }
      m.material.envMapIntensity = 1.5 * level;
    }
  }
  /** Light from direction `d` (towards the light, camera space); `side` 0 = flat light, 1 = strong side light. */
  light(d, side, tint, level) {
    const P = Math.PI, target = new THREE.Vector3().setFromMatrixPosition(this.pose.matrix);
    this.key.target.position.copy(target); this.key.position.copy(d).multiplyScalar(70).add(target);
    const s = this.key.shadow.camera; s.left = s.bottom = -32; s.right = s.top = 32; s.near = 10; s.far = 130; s.updateProjectionMatrix();
    for (const l of [this.soft, this.sky, this.key]) l.color.setRGB(tint[0], tint[1], tint[2]);
    this.soft.intensity = P * level * (0.5 - 0.22 * side);
    this.sky.intensity = P * level * 0.3;
    this.key.intensity = P * level * (0.3 + 0.62 * side);
  }
  draw(w, h) {
    if (this.w !== w || this.h !== h) { this.w = w; this.h = h; this.gl.setSize(w, h, false); }
    this.cam.aspect = w / h; this.cam.updateProjectionMatrix();
    this.gl.render(this.scene, this.cam);
    return this.gl.domElement;
  }
  /** Plain studio light, for pictures without a photo behind them. */
  studio() { const d = new THREE.Vector3(-0.5, 0.7, 0.75).normalize(); this.light(d, 0.75, [1, 1, 1], 1); this.mirror(null, d); this.shine(1); }
  /** The head for the first screen: its chin on the pixel (x, y), drawn at k pixels per metre. */
  bust(w, h, x, y, k, turn, nod) {
    const lens = 26, t = Math.tan(lens * Math.PI / 360), far = SIZE * h / (2 * t * k), cm = SIZE / k;      // a portrait lens: less bulging than a phone's
    this.fit.position.set(0, 0, 0); this.fit.scale.setScalar(SIZE); this.fit.rotation.set(0, 0, 0); this.head.position.set(0, 0, 0);
    this.pose.matrix.compose(new THREE.Vector3((x - w / 2) * cm, (h / 2 - y) * cm, -far), new THREE.Quaternion().setFromEuler(new THREE.Euler(nod, turn, 0)), new THREE.Vector3(1, 1, 1));
    this.pose.matrixWorldNeedsUpdate = true; this.studio();
    this.cam.fov = lens; try { return this.draw(w, h); } finally { this.cam.fov = FOV; }
  }
  /** The whole head, square, for the small pictures on buttons. */
  portrait(size, turn) {
    const b = this.head.userData.box, top = Math.min(b.max.y, 0.75), low = Math.max(b.min.y, -0.12), tall = Math.max(top - low, b.max.x - b.min.x);
    const k = size * 0.74 / tall; return this.bust(size, size, size / 2, size / 2 + (top + low) / 2 * k, k, turn, 0.08);
  }
}

/** Everything about one face in one photo that does not depend on which Meebit is used. */
export class Swap {
  static async make(photo, faces, which, fill) {
    const s = new Swap(); s.photo = photo; s.face = faces[which]; s.W = photo.width; s.H = photo.height;
    s.M = new THREE.Matrix4().fromArray(s.face.matrix);
    s.glow = readLight(photo, s.face, s.M);
    const px = await sortPixels(photo, s.face);
    s.plan(px, faces, which);
    s.plate = await s.paintOver(fill);
    return s;
  }

  /** Where the pixel (x, y) of the photo lands on a flat card through the middle of the head, in centimetres. */
  card() {
    const m = this.M.clone().invert().elements, t = Math.tan(FOV * Math.PI / 360), { W, H } = this;       // the eye is at m[12], m[13], m[14]
    return (x, y, out) => {
      const u = (x / W * 2 - 1) * t * W / H, v = (1 - y / H * 2) * t, k = -m[14] / (m[2] * u + m[6] * v - m[10] || 1e-6);
      out[0] = m[12] + (m[0] * u + m[4] * v - m[8]) * k; out[1] = m[13] + (m[1] * u + m[5] * v - m[9]) * k; return out;
    };
  }

  plan(px, faces, which) {
    const { rect: r, n } = px, N2 = n * n, card = this.card(), at = [0, 0];
    const chin = this.face.points[152], cm = Math.hypot(this.face.points[10].x - chin.x, this.face.points[10].y - chin.y) / 17.7 || 1;   // photo pixels per centimetre
    const mids = faces.map(f => ({ x: (f.box.x0 + f.box.x1) / 2, y: (f.box.y0 + f.box.y1) / 2, s: f.box.y1 - f.box.y0 }));
    const X = new Float32Array(N2), Y = new Float32Array(N2), mine = new Uint8Array(N2);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const k = j * n + i, x = r.x + (i + 0.5) * r.w / n, y = r.y + (j + 0.5) * r.h / n;
      card(x, y, at); X[k] = at[0]; Y[k] = at[1];
      let best = 0, bd = 1e9; if (mids.length > 1) for (let q = 0; q < mids.length; q++) { const m = mids[q], d = Math.hypot(x - m.x, y - m.y) / m.s; if (d < bd) { bd = d; best = q; } }
      mine[k] = best === which ? 1 : 0;            // friends in the photo keep their own hair
    }
    // hands held up in front of the face stay in front of the Meebit head too
    const hand = new Float32Array(N2); let hands = 0;
    for (let k = 0; k < N2; k++) {
      if (!mine[k] || px.skin[k] <= 0.45) continue;
      const y = r.y + ((k / n | 0) + 0.5) * r.h / n;
      const up = step(CHIN + 0.5, CHIN + 3, Y[k]) * step(1, -1, (y - chin.y) / cm);
      hand[k] = step(0.45, 0.75, px.skin[k]) * up;
    }
    dropSpecks(hand, n, 12 * (cm * n / r.w) ** 2);          // a real hand is bigger than 12 square centimetres
    for (let k = 0; k < N2; k++) hands += hand[k];
    const hasHands = hands > N2 * 0.004;
    if (!hasHands) hand.fill(0);
    else for (let k = 0; k < N2; k++) {
      const y = r.y + ((k / n | 0) + 0.5) * r.h / n;
      hand[k] = Math.max(hand[k], step(0.5, 0.8, px.clothes[k]) * step(CHIN + 0.5, CHIN + 3, Y[k]) * step(1, -1, (y - chin.y) / cm));
    }
    // what has to go: this person's face, hair, and any hat, hood or glasses on the head
    const hole = new Uint8Array(N2);
    for (let k = 0; k < N2; k++) {
      if (!mine[k] || hand[k] > 0.5) continue;
      const a = X[k], b = (Y[k] - 1) * 0.9, near = a * a + b * b < 361 && Y[k] > CHIN, u = a / 8, v = (Y[k] - 1) / 10;
      if (Math.abs(X[k]) < 34 && Y[k] > -60 && Y[k] < 34 && px.hair[k] > 0.3) hole[k] = 1;
      else if (px.face[k] > 0.3 && Y[k] > CHIN - 4) hole[k] = 1;
      else if (near && (px.other[k] > 0.4 || (!hasHands && px.clothes[k] > 0.5))) hole[k] = 1;
      else if (u * u + v * v < 1) hole[k] = 1;
    }
    // under long hair: guess where the shoulders run, so clothes are filled with clothes and the room with the room
    const body = new Float32Array(N2);
    for (let k = 0; k < N2; k++) body[k] = Math.max(px.skin[k], px.clothes[k]) * (1 - hand[k]);
    const line = shoulders(body, hole, n, (chin.x - r.x) * n / r.w, (chin.y - r.y) * n / r.h, cm * n / r.w);
    const kind = new Uint8Array(N2);
    for (let k = 0; k < N2; k++) {
      if (hole[k]) kind[k] = (k / n | 0) > line[k % n] ? 2 : 1;
      else if (body[k] > 0.6) kind[k] = 2;
      else if (px.back[k] > 0.6) kind[k] = 1;
    }
    for (let k = 0; k < N2; k++) if (hole[k]) body[k] = kind[k] === 2 ? 1 : 0;
    Object.assign(this, { rect: r, n, hole, kind, hand, hasHands, cm });
    this.body = maskCanvas(boxBlur(body.map(v => step(0.25, 0.65, v)), n, 1), n);
    this.handMask = hasHands ? maskCanvas(hand, n) : null;
  }

  async paintOver(fill) {
    const { rect: r, n, photo } = this, g = photo.getContext('2d', { willReadFrequently: true }), w = n >> 1;
    const small = makeCanvas(w, w), sg = small.getContext('2d', { willReadFrequently: true });
    sg.imageSmoothingQuality = 'high'; sg.drawImage(photo, r.x, r.y, r.w, r.h, 0, 0, w, w);
    const hole = new Uint8Array(w * w), kind = new Uint8Array(w * w);
    for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
      const k = y * 2 * n + x * 2; hole[y * w + x] = this.hole[k] | this.hole[k + 1] | this.hole[k + n] | this.hole[k + n + 1]; kind[y * w + x] = this.kind[k];
    }
    // hands are never copied into the gap
    for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) if (this.hand[y * 2 * n + x * 2] > 0.3) kind[y * w + x] = 0;
    const full = g.getImageData(r.x, r.y, r.w, r.h).data, grow = Math.max(4, Math.round(this.cm * w / r.w * 1.1));
    const out = await fill({ full, fw: r.w, fh: r.h, small: sg.getImageData(0, 0, w, w).data, w, h: w, hole, kind, grow });
    const patch = makeCanvas(r.w, r.h); patch.getContext('2d').putImageData(new ImageData(out, r.w, r.h), 0, 0);
    const plate = makeCanvas(this.W, this.H), p = plate.getContext('2d'); p.drawImage(photo, 0, 0); p.drawImage(patch, r.x, r.y);
    return plate;
  }

  /** Paint the picture. size: 1 = as big as Meebits are drawn by default; dx, dy: moved by hand, in photo pixels. */
  compose(stage, head, { size = 1, dx = 0, dy = 0, longest = 0 } = {}) {
    const k = longest ? Math.min(1, longest / Math.max(this.W, this.H)) : 1, w = Math.round(this.W * k), h = Math.round(this.H * k);
    const out = makeCanvas(w, h), g = out.getContext('2d'), r = this.rect, R = [r.x * k, r.y * k, r.w * k, r.h * k];
    g.imageSmoothingQuality = 'high'; g.drawImage(this.plate, 0, 0, w, h);

    const s = SIZE * size, depth = -this.M.elements[14], cm = 2 * Math.tan(FOV * Math.PI / 360) * depth / this.H;
    const M = this.M.clone(); M.elements[12] += dx * cm; M.elements[13] -= dy * cm;
    stage.place(head, M, size);
    const q = this.glow; stage.light(q.dir, q.side, q.tint, q.level); stage.mirror(this.photo, q.dir); stage.shine(q.level * 1.3);

    const layer = makeCanvas(w, h), a = layer.getContext('2d');
    if (head.userData.hasLongHair) {
      // first all of it, with the shoulders cut out; then only what is in front of the shoulders
      a.drawImage(stage.draw(w, h), 0, 0);
      a.globalCompositeOperation = 'destination-out'; a.imageSmoothingQuality = 'high'; a.drawImage(this.body, ...R); a.globalCompositeOperation = 'source-over';
      a.drawImage(this.inFront(stage, head, w, h), 0, 0);
    } else a.drawImage(stage.draw(w, h), 0, 0);

    this.shade(g, layer, w, h, R, s / cm * k * 0.45);
    g.drawImage(layer, 0, 0);
    if (this.hasHands) {
      const f = makeCanvas(R[2], R[3]), c = f.getContext('2d'); c.imageSmoothingQuality = 'high';
      c.drawImage(this.photo, r.x, r.y, r.w, r.h, 0, 0, f.width, f.height);
      c.globalCompositeOperation = 'destination-in'; c.drawImage(this.handMask, 0, 0, f.width, f.height);
      g.drawImage(f, R[0], R[1], R[2], R[3]);
    }
    return out;
  }

  /** The Meebit without the hair that hangs behind its shoulders. */
  inFront(stage, head, w, h) {
    const mats = head.children.map(c => c.material), z = -0.02;
    stage.pose.updateMatrixWorld(true);
    const planes = [new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Plane(new THREE.Vector3(0, 0, 1), -z)].map(p => p.applyMatrix4(head.matrixWorld));
    stage.gl.localClippingEnabled = true;
    for (const m of mats) { m.clippingPlanes = planes; m.clipIntersection = true; m.needsUpdate = true; }
    const c = stage.draw(w, h);
    for (const m of mats) { m.clippingPlanes = null; m.clipIntersection = false; m.needsUpdate = true; }
    return c;
  }

  /** The soft shadow a big head throws on the neck and shoulders. */
  shade(g, layer, w, h, R, tall) {
    const t = 1 / Math.max(1, tall / 14), sm = makeCanvas(w * t, h * t), c = sm.getContext('2d'); c.imageSmoothingQuality = 'high';
    const d = this.glow.dir, down = new THREE.Vector3(0, -1, 0).transformDirection(this.M);
    c.drawImage(layer, (down.x * 0.1 - d.x * 0.08) * tall * t, (-down.y * 0.1 + d.y * 0.05) * tall * t, sm.width, sm.height);
    c.globalCompositeOperation = 'source-in'; c.fillStyle = '#1a1014'; c.fillRect(0, 0, sm.width, sm.height);
    const s = makeCanvas(w, h), a = s.getContext('2d'); a.imageSmoothingQuality = 'high';
    const o = 0.6 / t; a.globalAlpha = 0.25; for (const [x, y] of [[-o, 0], [o, 0], [0, -o], [0, o]]) a.drawImage(sm, x, y, w, h);
    a.globalAlpha = 1; a.globalCompositeOperation = 'destination-in';
    const m = makeCanvas(w, h), mg = m.getContext('2d'); mg.imageSmoothingQuality = 'high'; mg.drawImage(this.body, ...R); a.drawImage(m, 0, 0);
    g.globalAlpha = 0.42; g.drawImage(s, 0, 0); g.globalAlpha = 1;
  }
}

/** Read the light off the face: which side is brighter, how strong, what colour, how bright the room is. */
export const readLight = (photo, face, M) => lightIn(pixels(photo, 640), photo.width, photo.height, face, M);
const LIN = Float64Array.from({ length: 256 }, (_, v) => (v / 255) ** 2.2), lin = v => LIN[v];
/** The same from the pixels of a smaller copy; the face is in the measure of the W x H picture. */
export function lightIn(c, W, H, face, M) {
  const d = c.data, k = Math.max(c.width, c.height) / Math.max(W, H);
  const mid = new THREE.Vector3(0, -1, -4).applyMatrix4(M), v = new THREE.Vector3(), rows = [];
  const t = Math.tan(FOV * Math.PI / 360), depth = -new THREE.Vector3(0, 0, 4).applyMatrix4(M).z, cmPx = 2 * t * depth / H;     // cm per photo pixel at the face
  const centre = new THREE.Vector3((face.points[1].x / W * 2 - 1) * t * W / H * depth, (1 - face.points[1].y / H * 2) * t * depth, -depth);
  const nose = new THREE.Vector3(0, -1, 7).applyMatrix4(M), shift = centre.sub(nose);
  for (const i of SKIN) {
    const p = face.points[i], x = Math.round(p.x * k), y = Math.round(p.y * k);
    if (x < 1 || y < 1 || x >= c.width - 1 || y >= c.height - 1) continue;
    let s = 0; for (let q = -1; q <= 1; q++) for (let u = -1; u <= 1; u++) { const a = ((y + q) * c.width + x + u) * 4; s += lin(d[a]) * 0.3 + lin(d[a + 1]) * 0.59 + lin(d[a + 2]) * 0.11; }
    v.set((p.x / W * 2 - 1) * t * W / H * depth, (1 - p.y / H * 2) * t * depth, -depth - (p.z - face.points[1].z) * cmPx).sub(shift).sub(mid).normalize();
    rows.push([1, v.x, v.y, v.z, s / 9]);
  }
  const f = leastSquares(rows), dir = new THREE.Vector3(f[1], f[2], Math.max(f[3], 0)), avg = rows.reduce((a, r) => a + r[4], 0) / (rows.length || 1) || 0.2;
  const power = Math.hypot(f[1], f[2]) / avg;
  dir.normalize(); if (!Number.isFinite(dir.x) || dir.lengthSq() < 0.5) dir.set(-0.3, 0.6, 0.7);
  dir.z = Math.max(dir.z, 0.45); dir.y += 0.25; dir.normalize();       // light nearly always comes from a little above
  let R = 0, G = 0, B = 0, n = 0, L = 0; const lum = new Float64Array(Math.ceil(d.length / 16));
  for (let i = 0; i < d.length; i += 16) { const r = lin(d[i]), gg = lin(d[i + 1]), b = lin(d[i + 2]); R += r; G += gg; B += b; lum[n++] = r * 0.3 + gg * 0.59 + b * 0.11; }
  lum.sort(); for (let i = lum.length * 0.1 | 0; i < lum.length * 0.9; i++) L += lum[i]; L /= lum.length * 0.8;
  const m = (R + G + B) / 3, soft = x => clamp(1 + (x / m - 1) * 0.35, 0.86, 1.14);
  return { dir, side: clamp(power * 1.1, 0.15, 1), tint: [soft(R), soft(G), soft(B)], level: clamp((L / 0.2) ** 0.35, 0.62, 1.12) };
}

/**
 * For each column of the crop, the row where neck, shoulders and clothes begin. Where they can be seen that is simply
 * the top of the body; under hanging hair it is a straight line between the places on either side that can be seen.
 */
function shoulders(body, hole, n, cx, cy, cm) {
  const line = new Float32Array(n).fill(cy), neckW = 6 * cm, start = clamp(Math.round(cy), 5, n - 1), top = new Float32Array(n).fill(-1);
  for (let x = 0; x < n; x++) for (let y = start; y < n; y++) {
    if (body[y * n + x] > 0.6) { if (!hole[(y - 1) * n + x] && !hole[(y - 5) * n + x]) top[x] = y; break; }
  }
  for (const s of [-1, 1]) {
    let ax = Math.round(cx + s * neckW), ay = cy + 3 * cm;
    for (let x = ax; x >= 0 && x < n; x += s) {
      if (top[x] < 0) continue;
      for (let q = ax; q !== x; q += s) if (q >= 0 && q < n) line[q] = ay + (top[x] - ay) * (q - ax) / (x - ax);
      line[x] = top[x]; ax = x; ay = top[x];
    }
    for (let x = ax + s; x >= 0 && x < n; x += s) line[x] = ay + Math.abs(x - ax) * 0.5;      // no more body to be seen: slope down
  }
  return line;
}

function maskCanvas(m, n) {
  const c = makeCanvas(n, n), g = c.getContext('2d'), d = g.createImageData(n, n);
  for (let i = 0; i < m.length; i++) d.data[i * 4 + 3] = clamp(m[i], 0, 1) * 255;
  g.putImageData(d, 0, 0); return c;
}

function leastSquares(rows) {       // rows of [1, x, y, z, value]; a small pull towards zero keeps it calm
  const A = Array.from({ length: 4 }, () => new Float64Array(5));
  for (const r of rows) for (let i = 0; i < 4; i++) for (let j = 0; j < 5; j++) A[i][j] += r[i] * r[j];
  for (let i = 1; i < 4; i++) A[i][i] += rows.length * 0.01;
  for (let i = 0; i < 4; i++) {
    let p = i; for (let j = i + 1; j < 4; j++) if (Math.abs(A[j][i]) > Math.abs(A[p][i])) p = j;
    [A[i], A[p]] = [A[p], A[i]];
    if (Math.abs(A[i][i]) < 1e-12) return [0.2, 0, 0, 0];
    for (let j = 0; j < 4; j++) if (j !== i) { const f = A[j][i] / A[i][i]; for (let k = i; k < 5; k++) A[j][k] -= f * A[i][k]; }
  }
  return A.map((r, i) => r[4] / r[i]);
}

// points on the forehead, cheeks, nose and chin: skin only, no eyes, brows or lips
const SKIN = [10, 151, 9, 8, 6, 197, 195, 5, 4, 50, 280, 101, 330, 36, 266, 205, 425, 187, 411, 116, 345, 123, 352, 117, 346, 118, 347,
  67, 297, 103, 332, 109, 338, 69, 299, 104, 333, 108, 337, 227, 447, 137, 366, 177, 401, 213, 433, 192, 416, 152, 175, 199, 200, 208, 428];
