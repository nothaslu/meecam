// Worker: sorts the pixels of a picture into background, hair, skin, face, clothes and other things (MediaPipe).
//   warm   get the model ready
//   photo  { pixels: ImageData n x n } -> { masks: six n x n grids }
//   live   { crop: ImageBitmap n x n, rect, W, H, inv, tan, chin, cm } -> { front: RGBA n x n; red = hand, green = shoulders }
let tools, maths, exact, quick;
const here = p => new URL(p, self.location.href).href;
// a download that failed is forgotten, so the next picture tries again
const load = () => (tools ??= Promise.all([import('../vendor/mediapipe/vision_bundle.mjs'), import('./masks.js')]).then(async ([v, m]) =>
  ({ ...m, v, files: await v.FilesetResolver.forVisionTasks(here('../vendor/mediapipe')) })).catch(e => { tools = undefined; throw e; }));
const make = async delegate => { const t = await load(); return t.v.ImageSegmenter.createFromOptions(t.files, {
  baseOptions: { modelAssetPath: here('../models/selfie_multiclass_256x256.tflite'), delegate },
  runningMode: 'IMAGE', outputConfidenceMasks: true, outputCategoryMask: false,
}); };
const getExact = () => (exact ??= make('CPU').catch(e => { exact = undefined; throw e; }));

function run(seg, picture, n) {
  const r = seg.segment(picture), out = r.confidenceMasks.map(m => maths.resample(m.getAsFloat32Array(), m.width, m.height, n));
  r.close(); return out;
}

/** The graphics chip is far quicker but not every phone gets it right: use it only if it agrees with the exact version. */
async function getQuick(picture, n) {
  const slow = await getExact();
  try {
    const fast = await make('GPU'); run(fast, picture, n);
    const a = run(slow, picture, n), b = run(fast, picture, n); let off = 0;
    for (let m = 0; m < a.length; m++) for (let i = 0; i < n * n; i++) off += Math.abs(a[m][i] - b[m][i]);
    if (off / (n * n) < 0.12) return fast;
    console.warn('graphics chip disagrees, staying exact', off / (n * n)); fast.close();
  } catch (e) { console.warn('no graphics chip for sorting', e); }
  return slow;
}

let pad;
async function live(d) {
  const { step, clamp, refine, dropSpecks } = maths, n = d.crop.width, N2 = n * n;
  pad ??= new OffscreenCanvas(n, n).getContext('2d', { willReadFrequently: true });
  pad.drawImage(d.crop, 0, 0); d.crop.close();
  const px = pad.getImageData(0, 0, n, n);
  const seg = await (quick ??= getQuick(px, n).catch(e => { quick = undefined; throw e; })), raw = run(seg, px, n);
  const [skin, clothes] = refine([raw[2], raw[4]], px.data, n, 3);

  // the same rules as for photos (swap.js, plan): skin above the chin that isn't the face is a hand held up in front of it
  const { rect: r, inv: m, tan, chin, cm, low } = d, hand = new Float32Array(N2), high = new Float32Array(N2); let hands = 0;
  for (let j = 0; j < n; j++) {
    const y = r.y + (j + 0.5) * r.h / n, above = step(1, -1, (y - chin) / cm), v = (1 - y / d.H * 2) * tan;
    if (!above) break;
    for (let i = 0; i < n; i++) {
      const u = ((r.x + (i + 0.5) * r.w / n) / d.W * 2 - 1) * tan * d.W / d.H;
      const dy = m[1] * u + m[5] * v - m[9], dz = m[2] * u + m[6] * v - m[10], Y = m[13] - dy * m[14] / (dz || 1e-6), k = j * n + i;
      high[k] = step(low + 0.5, low + 3, Y) * above; hand[k] = step(0.45, 0.75, skin[k]) * high[k];
    }
  }
  dropSpecks(hand, n, 12 * (cm * n / r.w) ** 2);
  for (let k = 0; k < N2; k++) hands += hand[k];
  const has = hands > N2 * 0.004, front = new Uint8ClampedArray(N2 * 4);
  for (let k = 0; k < N2; k++) {
    const h = has ? Math.max(hand[k], step(0.5, 0.8, clothes[k]) * high[k]) : 0;
    front[k * 4] = h * 255; front[k * 4 + 1] = step(0.25, 0.65, Math.max(skin[k], clothes[k]) * (1 - h)) * 255; front[k * 4 + 3] = 255;
  }
  return { front, hands: has, quick: seg !== await exact };
}

self.onmessage = async ({ data: d }) => {
  try {
    const t = maths = await load(), t0 = performance.now();
    let out = {}, move = [];
    if (d.kind === 'warm') await getExact();
    else if (d.kind === 'photo') {
      const n = d.pixels.width; out.masks = t.refine(run(await getExact(), d.pixels, n), d.pixels.data, n, 6); move = out.masks.map(m => m.buffer);
    } else { out = await live(d); move = [out.front.buffer]; }
    self.postMessage({ id: d.id, ms: performance.now() - t0, ...out }, move);
  } catch (e) { self.postMessage({ id: d.id, error: String(e && e.message || e) }); }
};
