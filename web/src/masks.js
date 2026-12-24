// Maths on masks (grids of 0..1), shared by the page and the sorting worker. No page or 3D code in here.
export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const step = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

export function resample(m, w, h, n) {
  if (w === n && h === n) return m.slice();
  const o = new Float32Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const u = Math.min(w - 1.001, Math.max(0, (x + 0.5) * w / n - 0.5)), v = Math.min(h - 1.001, Math.max(0, (y + 0.5) * h / n - 0.5));
    const i = u | 0, j = v | 0, a = u - i, b = v - j, k = j * w + i;
    o[y * n + x] = (m[k] * (1 - a) + m[k + 1] * a) * (1 - b) + (m[k + w] * (1 - a) + m[k + w + 1] * a) * b;
  }
  return o;
}

/** Mean over a (2r+1) square, edges clamped to the picture. */
export function boxBlur(src, n, r) {
  const t = new Float32Array(n * n), o = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    let s = 0, c = 0; const k = y * n;
    for (let x = 0; x < r; x++) { s += src[k + x]; c++; }
    for (let x = 0; x < n; x++) {
      if (x + r < n) { s += src[k + x + r]; c++; }
      if (x - r - 1 >= 0) { s -= src[k + x - r - 1]; c--; }
      t[k + x] = s / c;
    }
  }
  // the columns, all side by side: row after row is how the numbers lie in memory, which is several times quicker
  const s = new Float64Array(n); let c = 0;
  for (let y = 0; y < r; y++) { const k = y * n; for (let x = 0; x < n; x++) s[x] += t[k + x]; c++; }
  for (let y = 0; y < n; y++) {
    if (y + r < n) { const k = (y + r) * n; for (let x = 0; x < n; x++) s[x] += t[k + x]; c++; }
    if (y - r - 1 >= 0) { const k = (y - r - 1) * n; for (let x = 0; x < n; x++) s[x] -= t[k + x]; c--; }
    const k = y * n; for (let x = 0; x < n; x++) o[k + x] = s[x] / c;
  }
  return o;
}

const mul = (a, b) => { const o = new Float32Array(a.length); for (let i = 0; i < o.length; i++) o[i] = a[i] * b[i]; return o; };
/** Guided filter: pulls a soft mask onto the edges that are really in the photo. mI, II: the blurred photo, and its square. */
function guided(I, mI, II, p, n, r, eps) {
  const mp = boxBlur(p, n, r), Ip = boxBlur(mul(I, p), n, r);
  const a = new Float32Array(I.length), b = new Float32Array(I.length);
  for (let i = 0; i < a.length; i++) { a[i] = (Ip[i] - mI[i] * mp[i]) / (II[i] - mI[i] * mI[i] + eps); b[i] = mp[i] - a[i] * mI[i]; }
  const ma = boxBlur(a, n, r), mb = boxBlur(b, n, r), o = new Float32Array(I.length);
  for (let i = 0; i < o.length; i++) o[i] = Math.min(1, Math.max(0, ma[i] * I[i] + mb[i]));
  return o;
}

/** Pull all the masks of one picture onto the edges in that picture. px: its RGBA pixels, n x n. */
export function refine(masks, px, n, r) {
  const grey = new Float32Array(n * n);
  for (let i = 0; i < grey.length; i++) grey[i] = (px[i * 4] * 0.3 + px[i * 4 + 1] * 0.59 + px[i * 4 + 2] * 0.11) / 255;
  const soft = boxBlur(grey, n, r), square = boxBlur(mul(grey, grey), n, r);
  return masks.map(m => guided(grey, soft, square, m, n, r, 2e-4));
}

/** Clear the connected patches of a mask that are smaller than `least` cells. */
export function dropSpecks(m, n, least) {
  const seen = new Uint8Array(n * n), stack = [], patch = [];
  for (let s = 0; s < n * n; s++) {
    if (seen[s] || m[s] <= 0.02) continue;
    patch.length = 0; stack.push(s); seen[s] = 1; let area = 0;
    while (stack.length) {
      const i = stack.pop(), x = i % n; patch.push(i); area += m[i];
      for (const j of [x ? i - 1 : -1, x < n - 1 ? i + 1 : -1, i - n, i + n]) if (j >= 0 && j < n * n && !seen[j] && m[j] > 0.02) { seen[j] = 1; stack.push(j); }
    }
    if (area < least) for (const i of patch) m[i] = 0;
  }
}
