// Worker: paints over the real head and hair with what is around them, so nothing shows behind the Meebit head.
// It looks for patches elsewhere in the photo that continue the surroundings (PatchMatch), first on a tiny copy of the
// picture and then on bigger ones, and at the end copies the real, full-size pixels from the places it found.
const R = 3;        // patches are 7 x 7

let seed = 12345;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

function dilate(m, w, h, r) {
  const t = new Uint8Array(w * h), o = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0, last = -1e9; x < w; x++) {
    if (m[y * w + x]) last = x;
    if (x - last <= r) t[y * w + x] = 1;
  }
  for (let y = 0; y < h; y++) for (let x = w - 1, last = 1e9; x >= 0; x--) {
    if (m[y * w + x]) last = x;
    if (last - x <= r) t[y * w + x] = 1;
  }
  for (let x = 0; x < w; x++) for (let y = 0, last = -1e9; y < h; y++) {
    if (t[y * w + x]) last = y;
    if (y - last <= r) o[y * w + x] = 1;
  }
  for (let x = 0; x < w; x++) for (let y = h - 1, last = 1e9; y >= 0; y--) {
    if (t[y * w + x]) last = y;
    if (last - y <= r) o[y * w + x] = 1;
  }
  return o;
}

/** Half-size copy that only averages known pixels; a cell stays a hole if any of its pixels is. */
function half(L) {
  const w = L.w >> 1, h = L.h >> 1, rgb = new Float32Array(w * h * 3), hole = new Uint8Array(w * h), kind = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; let n = 0, r = 0, g = 0, b = 0;
    for (let q = 0; q < 4; q++) {
      const k = (y * 2 + (q >> 1)) * L.w + x * 2 + (q & 1);
      if (L.hole[k]) { hole[i] = 1; continue; }
      n++; r += L.rgb[k * 3]; g += L.rgb[k * 3 + 1]; b += L.rgb[k * 3 + 2];
    }
    if (n) { rgb[i * 3] = r / n; rgb[i * 3 + 1] = g / n; rgb[i * 3 + 2] = b / n; }
    kind[i] = L.kind[(y * 2) * L.w + x * 2];
  }
  return { w, h, rgb, hole, kind };
}

/** First guess for the smallest picture: let the surrounding colours run into the hole. */
function bleed(L) {
  const { w, h, rgb } = L, known = Uint8Array.from(L.hole, v => 1 - v);
  for (let left = 1; left;) {
    left = 0; const add = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x; if (known[i]) continue;
      let n = 0, r = 0, g = 0, b = 0;
      for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) {
        const X = x + u, Y = y + v; if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const k = Y * w + X; if (!known[k]) continue;
        n++; r += rgb[k * 3]; g += rgb[k * 3 + 1]; b += rgb[k * 3 + 2];
      }
      if (n) add.push(i, r / n, g / n, b / n); else left = 1;
    }
    if (!add.length) break;
    for (let q = 0; q < add.length; q += 4) { const i = add[q]; rgb[i * 3] = add[q + 1]; rgb[i * 3 + 1] = add[q + 2]; rgb[i * 3 + 2] = add[q + 3]; known[i] = 1; }
  }
}

/** How far each hole pixel is from the rim, as a trust value: 1 at the rim, less towards the middle. */
function trustOf(hole, w, h) {
  const d = new Float32Array(w * h).fill(0);
  for (let i = 0; i < d.length; i++) if (hole[i]) d[i] = 1e6;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (x) d[i] = Math.min(d[i], d[i - 1] + 1); if (y) d[i] = Math.min(d[i], d[i - w] + 1); }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) { const i = y * w + x; if (x < w - 1) d[i] = Math.min(d[i], d[i + 1] + 1); if (y < h - 1) d[i] = Math.min(d[i], d[i + w] + 1); }
  return d.map(v => 1.3 ** -Math.min(v, 60));
}

function dist(L, x, y, sx, sy, best) {
  const { w, h, rgb } = L; let d = 0;
  if (x >= R && y >= R && x < w - R && y < h - R) {          // nearly always: all of the patch is inside the picture
    for (let v = -R; v <= R; v++) {
      let a = ((y + v) * w + x - R) * 3, b = ((sy + v) * w + sx - R) * 3;
      for (const end = a + (2 * R + 1) * 3; a < end; a += 3, b += 3) {
        const p = rgb[a] - rgb[b], q = rgb[a + 1] - rgb[b + 1], r = rgb[a + 2] - rgb[b + 2];
        d += p * p + q * q + r * r;
      }
      if (d >= best) return best;
    }
    return d;
  }
  for (let v = -R; v <= R; v++) {
    const Y = y + v; if (Y < 0 || Y >= h) continue;
    for (let u = -R; u <= R; u++) {
      const X = x + u; if (X < 0 || X >= w) continue;
      const a = (Y * w + X) * 3, b = ((sy + v) * w + sx + u) * 3;
      const p = rgb[a] - rgb[b], q = rgb[a + 1] - rgb[b + 1], r = rgb[a + 2] - rgb[b + 2];
      d += p * p + q * q + r * r;
    }
    if (d >= best) return best;
  }
  return d;
}

function solve(levels) {
  let prev = null;
  for (let l = levels.length - 1; l >= 0; l--) {
    const L = levels[l], { w, h, rgb, hole, kind } = L, n = w * h;
    const bad = dilate(hole, w, h, R), ok = new Uint8Array(n), list = [];
    for (let y = R; y < h - R; y++) for (let x = R; x < w - R; x++) { const i = y * w + x; if (!bad[i]) { ok[i] = 1; list.push(i); } }
    if (!prev) bleed(L);
    if (!list.length) { if (prev) bleed(L); prev = prev || { nn: null, L }; continue; }
    // a patch may only be copied from the same kind of place: background for background, clothes for clothes
    const fits = (i, s) => ok[s] && (!kind[i] || kind[s] === kind[i]);
    const byKind = [list, [], []];
    for (const s of list) if (kind[s]) byKind[kind[s]].push(s);
    const cells = [], nn = new Int32Array(n).fill(-1), cost = new Float32Array(n).fill(1e12);
    for (let i = 0; i < n; i++) if (bad[i]) cells.push(i);
    const pool = i => (byKind[kind[i]].length > 20 ? byKind[kind[i]] : list);
    const strict = [true, byKind[1].length > 20, byKind[2].length > 20];
    const may = (i, s) => (strict[kind[i]] ? fits(i, s) : ok[s]);
    for (const i of cells) {
      let s = -1;
      if (prev && prev.nn) {
        const x = i % w, y = (i / w) | 0, P = prev.L, px = Math.min(P.w - 1, x >> 1), py = Math.min(P.h - 1, y >> 1), t = prev.nn[py * P.w + px];
        if (t >= 0) {
          const tx = Math.min(w - 1 - R, Math.max(R, (t % P.w) * 2 + (x & 1))), ty = Math.min(h - 1 - R, Math.max(R, ((t / P.w) | 0) * 2 + (y & 1)));
          if (may(i, ty * w + tx)) s = ty * w + tx;
        }
      }
      if (s < 0) { const p = pool(i); s = p[(rnd() * p.length) | 0]; }
      nn[i] = s;
    }
    const trust = trustOf(hole, w, h), weight = new Float64Array(n);
    const vote = () => {
      const next = new Float32Array(n * 3), some = [];
      for (let q = 0; q < cells.length; q += 7) some.push(cost[cells[q]]);
      some.sort((a, b) => a - b);
      const loose = Math.max(60, some[some.length * 0.7 | 0] || 1);     // patches that fit much worse than most hardly count
      for (const i of cells) weight[i] = trust[i] * Math.exp(-cost[i] / loose) + 1e-12;
      for (const i of cells) {
        if (!hole[i]) continue;
        const x = i % w, y = (i / w) | 0; let W = 0, r = 0, g = 0, b = 0;
        for (let v = -R; v <= R; v++) for (let u = -R; u <= R; u++) {
          const X = x + u, Y = y + v; if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
          const c = Y * w + X, s = nn[c]; if (s < 0) continue;
          const k = ((s / w | 0) - v) * w + (s % w) - u, q = weight[c];
          W += q; r += rgb[k * 3] * q; g += rgb[k * 3 + 1] * q; b += rgb[k * 3 + 2] * q;
        }
        if (W) { next[i * 3] = r / W; next[i * 3 + 1] = g / W; next[i * 3 + 2] = b / W; }
      }
      for (const i of cells) if (hole[i]) { rgb[i * 3] = next[i * 3]; rgb[i * 3 + 1] = next[i * 3 + 1]; rgb[i * 3 + 2] = next[i * 3 + 2]; }
    };
    if (prev) { cost.fill(1); vote(); }
    const rounds = l === 0 ? 3 : l === 1 ? 6 : 14;
    for (let e = 0; e < rounds; e++) {
      for (const i of cells) cost[i] = dist(L, i % w, (i / w) | 0, nn[i] % w, (nn[i] / w) | 0, 1e12);
      for (let it = 0; it < 3; it++) {
        const back = it & 1, step = back ? 1 : -1;
        for (let q = 0; q < cells.length; q++) {
          const i = cells[back ? cells.length - 1 - q : q], x = i % w, y = (i / w) | 0;
          let best = cost[i], bs = nn[i];
          const test = (sx, sy) => {
            if (sx < R || sy < R || sx >= w - R || sy >= h - R) return;
            const s = sy * w + sx; if (s === bs || !may(i, s)) return;
            const d = dist(L, x, y, sx, sy, best); if (d < best) { best = d; bs = s; }
          };
          const X = x + step, Y = y + step;
          if (X >= 0 && X < w && nn[y * w + X] >= 0) { const s = nn[y * w + X]; test(s % w - step, (s / w) | 0); }
          if (Y >= 0 && Y < h && nn[Y * w + x] >= 0) { const s = nn[Y * w + x]; test(s % w, ((s / w) | 0) - step); }
          for (let r = Math.max(w, h) >> 1; r >= 1; r >>= 1) {
            test((bs % w) + ((rnd() * 2 - 1) * r | 0), ((bs / w) | 0) + ((rnd() * 2 - 1) * r | 0));
          }
          cost[i] = best; nn[i] = bs;
        }
      }
      vote();
    }
    prev = { nn, L };
  }
  return prev;
}

function smoothMask(m, w, h, r) {     // two box blurs, 0..1
  let a = Float32Array.from(m);
  for (let pass = 0; pass < 2; pass++) {
    const t = new Float32Array(w * h), o = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0; for (let u = -r; u <= r; u++) s += a[y * w + Math.min(w - 1, Math.max(0, x + u))]; t[y * w + x] = s / (2 * r + 1); }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0; for (let v = -r; v <= r; v++) s += t[Math.min(h - 1, Math.max(0, y + v)) * w + x]; o[y * w + x] = s / (2 * r + 1); }
    a = o;
  }
  return a;
}

/**
 * msg: { full: RGBA of the crop at photo size, fw, fh, small: RGBA at w x h, w, h, hole: w x h (1 = paint over),
 *        kind: w x h (0 any, 1 background, 2 body), grow: cells to widen the hole by }
 * answer: RGBA at photo size, see-through where the photo should stay.
 */
self.onmessage = ({ data: m }) => {
  const { w, h, fw, fh } = m, n = w * h;
  const wide = dilate(m.hole, w, h, m.grow), rgb = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { rgb[i * 3] = m.small[i * 4]; rgb[i * 3 + 1] = m.small[i * 4 + 1]; rgb[i * 3 + 2] = m.small[i * 4 + 2]; }
  const levels = [{ w, h, rgb, hole: wide, kind: m.kind }];
  while (Math.min(levels.at(-1).w, levels.at(-1).h) > 48) levels.push(half(levels.at(-1)));
  const { nn, L } = solve(levels);
  const soft = smoothMask(dilate(m.hole, w, h, Math.max(1, m.grow >> 1)), w, h, Math.max(1, m.grow >> 2));

  const src = m.full, out = new Uint8ClampedArray(fw * fh * 4), kx = w / fw, ky = h / fh, exact = nn && L.w === w;
  for (let y = 0; y < fh; y++) {
    const v = Math.min(h - 1.001, Math.max(0, (y + 0.5) * ky - 0.5)), j = v | 0, b = v - j;
    for (let x = 0; x < fw; x++) {
      const u = Math.min(w - 1.001, Math.max(0, (x + 0.5) * kx - 0.5)), i = u | 0, a = u - i, c = j * w + i;
      const alpha = (soft[c] * (1 - a) + soft[c + 1] * a) * (1 - b) + (soft[c + w] * (1 - a) + soft[c + w + 1] * a) * b;
      if (alpha < 0.004) continue;
      let r = 0, g = 0, bl = 0, W = 0;
      for (let q = 0; q < 4; q++) {
        const cx = i + (q & 1), cy = j + (q >> 1), cell = cy * w + cx, wt = (q & 1 ? a : 1 - a) * (q >> 1 ? b : 1 - b) + 1e-6;
        if (exact && nn[cell] >= 0) {
          const s = nn[cell], X = Math.min(fw - 1, Math.max(0, x + Math.round((s % w - cx) / kx))), Y = Math.min(fh - 1, Math.max(0, y + Math.round(((s / w | 0) - cy) / ky)));
          const k = (Y * fw + X) * 4; r += src[k] * wt; g += src[k + 1] * wt; bl += src[k + 2] * wt;
        } else { const k = cell * 3; r += rgb[k] * wt; g += rgb[k + 1] * wt; bl += rgb[k + 2] * wt; }
        W += wt;
      }
      const k = (y * fw + x) * 4; out[k] = r / W; out[k + 1] = g / W; out[k + 2] = bl / W; out[k + 3] = alpha * 255;
    }
  }
  self.postMessage({ id: m.id, out }, [out.buffer]);
};
