// Finds the face in a photo and separates hair, skin and clothes. Everything runs on the phone.
import { resample, refine } from './masks.js';

const at = p => new URL(p, import.meta.url).href;
let files, landmarker, segmenter, mode = 'IMAGE';
/** Which models have arrived. The first time, on a slow connection, that is what takes long, and the app says so. */
export const arrived = { finder: false, sorter: false };
const here = name => model => { arrived[name] = true; return model; };
const load = () => (files ??= import('../vendor/mediapipe/vision_bundle.mjs').then(async v => ({ v, files: await v.FilesetResolver.forVisionTasks(at('../vendor/mediapipe')) })));

// The heavy work happens in workers, next to the page. Where a browser can't do that, the page does it itself with these two.
const getLandmarker = () => (landmarker ??= load().then(({ v, files }) => v.FaceLandmarker.createFromOptions(files, {
  baseOptions: { modelAssetPath: at('../models/face_landmarker.task'), delegate: 'CPU' },
  runningMode: 'IMAGE', numFaces: 6, outputFacialTransformationMatrixes: true,
})).then(here('finder')).catch(e => { landmarker = files = undefined; throw e; }));
const getSegmenter = () => (segmenter ??= load().then(({ v, files }) => v.ImageSegmenter.createFromOptions(files, {
  baseOptions: { modelAssetPath: at('../models/selfie_multiclass_256x256.tflite'), delegate: 'CPU' },
  runningMode: 'IMAGE', outputConfidenceMasks: true, outputCategoryMask: false,
})).then(here('sorter')).catch(e => { segmenter = files = undefined; throw e; }));

/** A worker that answers questions. After it breaks down, ask() refuses, and the page does the work. */
class Helper {
  constructor(file, model) { this.file = file; this.model = model; this.no = 0; this.answers = new Map(); }
  ask(msg, move = []) {
    if (this.worker === null) return Promise.reject(new Error(`no worker ${this.file}`));
    if (!this.worker) {
      const w = this.worker = new Worker(new URL(this.file, import.meta.url)), { answers } = this;
      w.onmessage = ({ data: d }) => { const a = answers.get(d.id); answers.delete(d.id); if (d.error) a?.no(new Error(d.error)); else { arrived[this.model] = true; a?.ok(d); } };
      w.onerror = e => { this.worker = null; for (const a of answers.values()) a.no(new Error(e.message || this.file)); answers.clear(); };
    }
    return new Promise((ok, no) => { const id = ++this.no; this.answers.set(id, { ok, no }); this.worker.postMessage({ ...msg, id }, move); });
  }
  end() { this.worker?.terminate(); this.worker = null; for (const a of this.answers.values()) a.no(new Error('ended')); this.answers.clear(); }
}
const finder = new Helper('./find.js', 'finder'), sorter = new Helper('./sort.js', 'sorter');

/**
 * Start downloading the models early, so they are ready by the time the selfie is taken. One after the other: the live camera can start
 * with the face finder alone (8 MB with its engine), which must not share a slow connection with the 16 MB for hair, skin and clothes.
 */
export const warmUp = () => finder.ask({ kind: 'warm' }).catch(getLandmarker).then(() => sorter.ask({ kind: 'warm' }).catch(getSegmenter));

/** On the page: switch the face finder between single photos (up to 6 faces) and moving pictures (follows one face). */
async function setMode(m) {
  const lm = await getLandmarker();
  if (mode !== m) { await lm.setOptions({ runningMode: m, numFaces: m === 'VIDEO' ? 1 : 6 }); mode = m; }
  return lm;
}

/** From parts of the picture to pixels. points: x, y, z of every point in a row. */
const asFace = ({ points: q, matrix }, W, H) => {
  const points = new Array(q.length / 3), box = { x0: 1e9, y0: 1e9, x1: -1e9, y1: -1e9 };
  for (let i = 0; i < points.length; i++) {
    const p = points[i] = { x: q[i * 3] * W, y: q[i * 3 + 1] * H, z: q[i * 3 + 2] * W };
    box.x0 = Math.min(box.x0, p.x); box.y0 = Math.min(box.y0, p.y); box.x1 = Math.max(box.x1, p.x); box.y1 = Math.max(box.y1, p.y);
  }
  return { points, matrix, box };
};
const facesOf = r => r.faceLandmarks.map((pts, i) => ({ points: pts.flatMap(p => [p.x, p.y, p.z]), matrix: Array.from(r.facialTransformationMatrixes[i].data) }));

/**
 * For the live camera: a function that finds the face in the next frame. It gives { face, ms, light }: face is null when there is none;
 * light is the picture `light` pixels long, for reading the light off it. W, H: the size to give points in.
 * quit() ends a worker that no longer answers; ask for a new faceFollower() then.
 */
export async function faceFollower() {
  try { await finder.ask({ kind: 'warm', live: true }); return follow(finder); }
  catch (e) {
    console.warn('finding faces on the page instead', e);
    const lm = await setMode('VIDEO'); let clock = 0;
    return async (frame, W, H, light) => {
      const t0 = performance.now(), [f] = facesOf(lm.detectForVideo(frame, clock = Math.max(clock + 1, t0))), ms = performance.now() - t0;
      return { face: f ? asFace(f, W, H) : null, ms, light: f && light ? pixels(frame, light) : null };
    };
  }
}
const follow = helper => Object.assign(async (frame, W, H, light = 0) => {
  const picture = await createImageBitmap(frame), { faces: [f], ms, light: l } = await helper.ask({ kind: 'live', picture, light }, [picture]);
  return { face: f ? asFace(f, W, H) : null, ms, light: l };
}, { quit: () => helper.end() });

/** The pixels of a picture, at most `longest` long. */
export function pixels(photo, longest) {
  const k = Math.min(1, longest / Math.max(photo.width, photo.height)), c = makeCanvas(photo.width * k, photo.height * k), g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(photo, 0, 0, c.width, c.height); return g.getImageData(0, 0, c.width, c.height);
}

/**
 * For slower phones: the same face finder on the graphics chip, tried out in a worker of its own so the picture keeps moving.
 * face: where the normal one sees the face in this frame, usual: milliseconds it takes.
 * Gives null unless the chip is clearly quicker and puts the face in the same place.
 */
let chip;
export async function quickFollower(frame, W, H, face, usual) {
  if (chip === null) return null;
  try {
    if (!chip) { chip = new Helper('./find.js', 'finder'); await chip.ask({ kind: 'warm', live: true, chip: true }); }
    const find = follow(chip); let a; for (let i = 0; i < 4; i++) a = await find(frame, W, H);
    if (a.face) {
      const tall = face.box.y1 - face.box.y0, off = a.face.points.reduce((s, p, i) => s + Math.hypot(p.x - face.points[i].x, p.y - face.points[i].y), 0) / a.face.points.length / tall;
      if (a.ms < usual * 0.7 && off < 0.04) return find;
    }
  } catch (e) { console.warn('no graphics chip for the face', e); }
  chip?.end(); chip = null; return null;
}

/** For the live camera: which pixels are hands in front of the face, and which are shoulders. See sort.js. */
export const sortLive = (crop, about) => sorter.ask({ kind: 'live', crop, ...about }, [crop]);

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  return c;
}

/** Every face in the photo, biggest first: { points: [{x,y,z}] in photo pixels, matrix: 16 numbers, box }. */
export async function findFaces(photo) {
  const W = photo.width, H = photo.height;
  const k = Math.min(1, 1280 / Math.max(W, H)), small = makeCanvas(W * k, H * k);
  small.getContext('2d').drawImage(photo, 0, 0, small.width, small.height);
  let found;
  try { const picture = await createImageBitmap(small); found = (await finder.ask({ kind: 'photo', picture }, [picture])).faces; }
  catch (e) { console.warn('finding faces on the page instead', e); found = facesOf((await setMode('IMAGE')).detect(small)); }
  return found.map(f => asFace(f, W, H))
    .sort((a, b) => (b.box.y1 - b.box.y0) * (b.box.x1 - b.box.x0) - (a.box.y1 - a.box.y0) * (a.box.x1 - a.box.x0));
}

/** The square of the photo around one head and its shoulders. */
export function headAndShoulders(face, W, H) {
  const p = face.points, tall = Math.hypot(p[10].x - p[152].x, p[10].y - p[152].y, p[10].z - p[152].z);
  const side = tall * 4.3, w = Math.min(W, side), h = Math.min(H, side);
  const cx = (face.box.x0 + face.box.x1) / 2, cy = (face.box.y0 + face.box.y1) / 2 + tall * 0.35;
  return {
    x: Math.round(Math.min(W - w, Math.max(0, cx - w / 2))), y: Math.round(Math.min(H - h, Math.max(0, cy - h / 2))),
    w: Math.floor(w), h: Math.floor(h),
  };
}

const N = 512;      // the masks are N x N over the crop
/**
 * Head and shoulders around one face, sorted into kinds of pixel.
 * Returns { rect: {x,y,w,h} in photo pixels, n, hair, skin (neck and hands), face, clothes, other, back }, each mask 0..1.
 */
export async function sortPixels(photo, face) {
  const rect = headAndShoulders(face, photo.width, photo.height);
  const crop = makeCanvas(N, N), ctx = crop.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(photo, rect.x, rect.y, rect.w, rect.h, 0, 0, N, N);
  const pixels = ctx.getImageData(0, 0, N, N);
  const masks = await sorter.ask({ kind: 'photo', pixels }).then(d => d.masks, async e => {
    console.warn('sorting on the page instead', e);
    const r = (await getSegmenter()).segment(crop), m = r.confidenceMasks.map(m => resample(m.getAsFloat32Array(), m.width, m.height, N));
    r.close(); return refine(m, pixels.data, N, 6);
  });
  const [back, hair, skin, faceSkin, clothes, other] = masks;
  return { rect, n: N, back, hair, skin, face: faceSkin, clothes, other };
}
