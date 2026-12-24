// Finds the face in a photo and separates hair, skin and clothes. Everything runs on the phone.
import { FilesetResolver, FaceLandmarker, ImageSegmenter } from '../vendor/mediapipe/vision_bundle.mjs';
import { resample, refine } from './masks.js';

const at = p => new URL(p, import.meta.url).href;
let files, landmarker, segmenter, sorter, mode = 'IMAGE';
const fileset = () => (files ??= FilesetResolver.forVisionTasks(at('../vendor/mediapipe')));

const getLandmarker = () => (landmarker ??= fileset().then(f => FaceLandmarker.createFromOptions(f, {
  baseOptions: { modelAssetPath: at('../models/face_landmarker.task'), delegate: 'CPU' },
  runningMode: 'IMAGE', numFaces: 6, outputFacialTransformationMatrixes: true,
})));
const getSegmenter = () => (segmenter ??= fileset().then(f => ImageSegmenter.createFromOptions(f, {
  baseOptions: { modelAssetPath: at('../models/selfie_multiclass_256x256.tflite'), delegate: 'CPU' },
  runningMode: 'IMAGE', outputConfidenceMasks: true, outputCategoryMask: false,
})));

/** Start downloading the models early, so they are ready by the time the selfie is taken. */
export async function warmUp() {
  try { await Promise.all([getLandmarker(), ask({ kind: 'warm' }).catch(getSegmenter)]); }
  catch (e) { landmarker = segmenter = files = undefined; throw e; }
}

// Sorting pixels takes a moment, so it happens in a worker. Browsers that can't do that sort photos on the page itself.
let asked = 0; const answers = new Map();
function ask(msg, move = []) {
  if (sorter === null) return Promise.reject(new Error('no sorting worker'));
  if (!sorter) {
    sorter = new Worker(new URL('./sort.js', import.meta.url));
    sorter.onmessage = ({ data: d }) => { const a = answers.get(d.id); answers.delete(d.id); if (d.error) a.no(new Error(d.error)); else a.ok(d); };
    sorter.onerror = e => { sorter = null; for (const a of answers.values()) a.no(new Error(e.message || 'sorting worker')); answers.clear(); };
  }
  return new Promise((ok, no) => { const id = ++asked; answers.set(id, { ok, no }); sorter.postMessage({ ...msg, id }, move); });
}

/** Switch the face finder between single photos (up to 6 faces) and moving pictures (follows one face). */
async function setMode(m) {
  const lm = await getLandmarker();
  if (mode !== m) { await lm.setOptions({ runningMode: m, numFaces: m === 'VIDEO' ? 1 : 6 }); mode = m; }
  return lm;
}

const asFace = (pts, matrix, W, H) => {
  const points = pts.map(p => ({ x: p.x * W, y: p.y * H, z: p.z * W })), box = { x0: 1e9, y0: 1e9, x1: -1e9, y1: -1e9 };
  for (const p of points) { box.x0 = Math.min(box.x0, p.x); box.y0 = Math.min(box.y0, p.y); box.x1 = Math.max(box.x1, p.x); box.y1 = Math.max(box.y1, p.y); }
  return { points, matrix: Array.from(matrix.data), box };
};

/** For the live camera: a function that finds the face in the next frame, or null. W, H: the size to give points in. */
export const faceFollower = async () => follow(await setMode('VIDEO'));
const follow = lm => {
  let clock = 0;
  return (frame, W, H) => {
    clock = Math.max(clock + 1, performance.now());
    const r = lm.detectForVideo(frame, clock);
    return r.faceLandmarks.length ? asFace(r.faceLandmarks[0], r.facialTransformationMatrixes[0], W, H) : null;
  };
};

/**
 * For slower phones: the same face finder on the graphics chip. usual: milliseconds the normal one takes.
 * Gives null unless it is clearly quicker and puts the face in the same place.
 */
let chip;
export async function quickFollower(frame, W, H, usual) {
  try {
    const lm = await (chip ??= fileset().then(f => FaceLandmarker.createFromOptions(f, {
      baseOptions: { modelAssetPath: at('../models/face_landmarker.task'), delegate: 'GPU' },
      runningMode: 'VIDEO', numFaces: 1, outputFacialTransformationMatrixes: true,
    })));
    const find = follow(lm), same = (await faceFollower())(frame, W, H); let a, ms;
    for (let i = 0; i < 4; i++) { const t = performance.now(); a = find(frame, W, H); ms = performance.now() - t; }
    if (!a || !same) return null;
    const tall = same.box.y1 - same.box.y0, off = a.points.reduce((s, p, i) => s + Math.hypot(p.x - same.points[i].x, p.y - same.points[i].y), 0) / a.points.length / tall;
    return ms < usual * 0.7 && off < 0.04 ? find : null;
  } catch (e) { console.warn('no graphics chip for the face', e); return null; }
}

/** For the live camera: which pixels are hands in front of the face, and which are shoulders. See sort.js. */
export const sortLive = (crop, about) => ask({ kind: 'live', crop, ...about }, [crop]);

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  return c;
}

/** Every face in the photo, biggest first: { points: [{x,y,z}] in photo pixels, matrix: 16 numbers, box }. */
export async function findFaces(photo) {
  const lm = await setMode('IMAGE'), W = photo.width, H = photo.height;
  const k = Math.min(1, 1280 / Math.max(W, H)), small = makeCanvas(W * k, H * k);
  small.getContext('2d').drawImage(photo, 0, 0, small.width, small.height);
  const r = lm.detect(small);
  return r.faceLandmarks.map((pts, i) => asFace(pts, r.facialTransformationMatrixes[i], W, H))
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
  const masks = await ask({ kind: 'photo', pixels }).then(d => d.masks, async e => {
    console.warn('sorting on the page instead', e);
    const r = (await getSegmenter()).segment(crop), m = r.confidenceMasks.map(m => resample(m.getAsFloat32Array(), m.width, m.height, N));
    r.close(); return refine(m, pixels.data, N, 6);
  });
  const [back, hair, skin, faceSkin, clothes, other] = masks;
  return { rect, n: N, back, hair, skin, face: faceSkin, clothes, other };
}
