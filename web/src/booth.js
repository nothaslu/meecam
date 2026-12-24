// The picture on the first screen: only the Meebit's head, drawn in dots like an old handheld console's screen, as small as the speaker holes next to it.
const ACROSS = 64, PITCH = 8;                                    // at least 64 dots across the short side, and never more than 8 px apart: a dot is then about 7 px, like a speaker hole (#grille in style.css)
const FINE = 4, BEAT = 100;                         // FINE: each dot's colour is picked from 4 x 4 finer pixels. BEAT: a new drawing every 100 ms
const DOT = 0.86, CORNER = 0.24, BACK = [40, 40, 39];            // a dot is a rounded square: its width and corners in parts of the spacing; and the solid dark grey between the dots
const GRID = [60, 60, 58];                                       // the dots of the backdrop, on the same grid as the head
const LEFT = -0.6, RIGHT = 0.45;                                 // how far the head looks to each side
const sheetOf = () => { const c = document.createElement('canvas'); return [c, c.getContext('2d', { willReadFrequently: true })]; };

/** How much room the head needs while it turns, in metres. Measured on its real shape once, then kept with the head. */
function room(head) {
  if (head.userData.room) return head.userData.room;
  let side = 0; const turns = []; for (let a = LEFT; a <= RIGHT + 0.01; a += 0.15) turns.push([Math.cos(a), Math.sin(a)]);
  for (const m of head.children) { const v = m.geometry.attributes.position; for (let i = 0; i < v.count; i++) for (const [c, s] of turns) side = Math.max(side, Math.abs(v.getX(i) * c + v.getZ(i) * s)); }
  return head.userData.room = { wide: side * 2, top: head.userData.box.max.y, low: head.userData.box.min.y };
}

/** The colour most of these fine pixels share, so edges stay crisp instead of blurring together. Null: mostly empty. */
function pick(d, W, x0, y0) {
  const heaps = new Map(); let full = 0, best = null;
  for (let y = y0; y < y0 + FINE; y++) for (let x = x0; x < x0 + FINE; x++) {
    const i = (y * W + x) * 4; if (d[i + 3] < 128) continue;
    full++; const key = (d[i] >> 5) << 6 | (d[i + 1] >> 5) << 3 | d[i + 2] >> 5; let h = heaps.get(key); if (!h) heaps.set(key, h = [0, 0, 0, 0]);
    h[0]++; h[1] += d[i]; h[2] += d[i + 1]; h[3] += d[i + 2]; if (!best || h[0] > best[0]) best = h;
  }
  return full * 2 < FINE * FINE ? null : [best[1] / best[0], best[2] / best[0], best[3] / best[0]];
}

/** The glass between the dots: a sheet with a rounded square hole for every pixel, laid over the picture. */
function grid(w, h, p, x0, cols, rows) {
  const [c, g] = sheetOf(); c.width = w; c.height = h;
  g.beginPath(); g.rect(0, 0, w, h);
  const d = DOT * p, edge = (p - d) / 2; for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) { const X = x0 + x * p + edge, Y = y * p + edge; if (g.roundRect) g.roundRect(X, Y, d, d, CORNER * p); else g.rect(X, Y, d, d); }
  g.fillStyle = `rgb(${BACK})`; g.fill('evenodd'); return c;
}

export class Booth {
  constructor(stage, canvas, head) {
    Object.assign(this, { stage, canvas, head, on: false, shown: null, since: 0, last: '' }); this.still = matchMedia('(prefers-reduced-motion: reduce)');
    [this.fine, this.fineG] = sheetOf(); [this.small, this.smallG] = sheetOf();
  }
  start() { if (this.on) return; this.on = true; this.last = ''; const go = ms => { if (!this.on) return; this.draw(ms); requestAnimationFrame(go); }; requestAnimationFrame(go); }
  stop() { this.on = false; }

  draw(ms) {
    const c = this.canvas, dpr = Math.min(2, devicePixelRatio || 1), w = Math.round(c.clientWidth * dpr), h = Math.round(c.clientHeight * dpr); if (!w || !h) return;
    const head = this.head(), still = this.still.matches;
    if (head !== this.shown) { this.shown = head; this.since = ms; }
    const now = `${w} ${h} ${head?.uuid} ${still ? '' : Math.floor(ms / BEAT)}`; if (now === this.last) return;
    this.last = now; if (c.width !== w || c.height !== h) { c.width = w; c.height = h; this.glass = null; }

    const p = Math.min(Math.min(w, h) / ACROSS, PITCH * dpr), across = Math.min(w, h) / p, cols = 2 * Math.ceil(w / p / 2 - 1e-6), rows = Math.ceil(h / p - 1e-6), g = this.smallG;
    this.small.width = cols; this.small.height = rows;
    const out = g.createImageData(cols, rows), free = rows - Math.ceil(64 * dpr / p), mid = free / 2;          // free: the rows above the number
    const put = (x, y, [r, gr, b]) => { const i = (y * cols + x) * 4; out.data[i] = r; out.data[i + 1] = gr; out.data[i + 2] = b; out.data[i + 3] = 255; };
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) put(x, y, GRID);
    if (head) this.dots(head, ms, still, across, cols, rows, free, put);
    else {                                                       // the Meebit is on its way
      const half = Math.round(across * 0.22); if (still || Math.floor(ms / 400) % 2) for (let y = -half; y < half; y++) for (let x = -half; x < half; x++) put(cols / 2 + x, Math.round(mid) + y, [200, 200, 197]);
    }
    g.putImageData(out, 0, 0);
    const s = c.getContext('2d'), x0 = (w - cols * p) / 2; s.imageSmoothingEnabled = false; s.drawImage(this.small, x0, 0, cols * p, rows * p);
    s.drawImage(this.glass ??= grid(w, h, p, x0, cols, rows), 0, 0);
  }

  dots(head, ms, still, across, cols, rows, free, put) {
    const t = still ? 0 : ms / 1000, pop = still ? 1 : 1 - (1 - Math.min(1, (ms - this.since) / 500)) ** 3, { wide, top, low } = room(head);
    const k = Math.min(across * 0.91 / wide, (free - across * 0.09) / (top - low)) * 0.92 * (0.7 + 0.3 * pop);              // pixels per metre; 0.92: what is close to the lens looks bigger
    const turn = still ? -0.4 : (LEFT + RIGHT) / 2 + Math.sin(t * 0.8) * (RIGHT - LEFT) / 2 + (1 - pop) * 1.6, W = cols * FINE, H = rows * FINE;
    this.stage.setHead(head); this.fine.width = W; this.fine.height = H;
    this.fineG.drawImage(this.stage.bust(W, H, W / 2, (free / 2 + (top + low) / 2 * k) * FINE, k * FINE, turn, Math.sin(t * 0.5) * 0.05), 0, 0);
    const d = this.fineG.getImageData(0, 0, W, H).data;
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) { const colour = pick(d, W, x * FINE, y * FINE); if (colour) put(x, y, colour); }
  }
}

/** A small picture of the Meebit for buttons, see-through around the head. */
export function thumbnail(stage, head) {
  stage.setHead(head); const c = document.createElement('canvas'); c.width = c.height = 168;
  c.getContext('2d').drawImage(stage.portrait(168, -0.45), 0, 0);
  return c.toDataURL('image/webp', 0.9);
}
