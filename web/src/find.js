// Worker: finds faces (MediaPipe), so the page stays free to draw and to answer your finger while it looks.
//   warm   { chip, live } get the model ready; chip: on the graphics chip instead of the processor
//   live   { picture: ImageBitmap, light } -> the face it follows from picture to picture; light: also the picture itself, this many pixels long
//   photo  { picture: ImageBitmap } -> every face, up to 6
let tools, finder, mode = 'IMAGE', clock = 0;
const here = p => new URL(p, self.location.href).href;
// a download that failed is forgotten, so the next picture tries again
const load = () => (tools ??= import('../vendor/mediapipe/vision_bundle.mjs').then(async v => ({ v, files: await v.FilesetResolver.forVisionTasks(here('../vendor/mediapipe')) })).catch(e => { tools = undefined; throw e; }));
const get = chip => (finder ??= load().then(({ v, files }) => v.FaceLandmarker.createFromOptions(files, {
  baseOptions: { modelAssetPath: here('../models/face_landmarker.task'), delegate: chip ? 'GPU' : 'CPU' },
  runningMode: 'IMAGE', numFaces: 6, outputFacialTransformationMatrixes: true,
})).catch(e => { finder = undefined; throw e; }));

/** Switch between single photos (up to 6 faces) and moving pictures (follows one face). */
async function ready(m, chip) {
  const f = await get(chip);
  if (mode !== m) { await f.setOptions({ runningMode: m, numFaces: m === 'VIDEO' ? 1 : 6 }); mode = m; }
  return f;
}

let pad;
function shrink(picture, longest) {
  const k = Math.min(1, longest / Math.max(picture.width, picture.height)), w = Math.max(1, Math.round(picture.width * k)), h = Math.max(1, Math.round(picture.height * k));
  if (!pad || pad.canvas.width !== w || pad.canvas.height !== h) pad = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
  pad.drawImage(picture, 0, 0, w, h); return pad.getImageData(0, 0, w, h);
}

self.onmessage = async ({ data: d }) => {
  try {
    const f = await ready(d.kind === 'live' || d.live ? 'VIDEO' : 'IMAGE', d.chip), t0 = performance.now(), out = {}, move = [];
    if (d.picture) {
      const r = d.kind === 'live' ? f.detectForVideo(d.picture, clock = Math.max(clock + 1, t0)) : f.detect(d.picture);
      out.ms = performance.now() - t0;
      out.faces = r.faceLandmarks.map((points, i) => {
        const p = new Float32Array(points.length * 3); points.forEach((q, j) => { p[j * 3] = q.x; p[j * 3 + 1] = q.y; p[j * 3 + 2] = q.z; });
        move.push(p.buffer); return { points: p, matrix: Array.from(r.facialTransformationMatrixes[i].data) };
      });
      if (d.light && out.faces.length) { out.light = shrink(d.picture, d.light); move.push(out.light.data.buffer); }
      d.picture.close();
    }
    self.postMessage({ id: d.id, ...out }, move);
  } catch (e) { self.postMessage({ id: d.id, error: String(e && e.message || e) }); }
};
