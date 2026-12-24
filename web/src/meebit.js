// Loads a Meebit by token number and keeps only what sits on its head: head, hair, hat, glasses, beard.
import * as THREE from '../vendor/three/three.module.js';
import { GLTFLoader } from '../vendor/three/GLTFLoader.js';
import { MeshoptDecoder } from '../vendor/three/meshopt_decoder.module.js';

export const LAST_TOKEN = 20000;
const url = t => `https://cdn.meebco.com/meebco-site/glb/${String(t).padStart(5, '0')}.glb`;
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const cache = new Map();

/**
 * The head as a group in metres: the middle of the neck, level with the chin, is at 0,0,0. The face looks along +Z.
 * userData: { box, front (z of the face), hasLongHair }
 */
export function loadHead(token) {
  if (!cache.has(token)) {
    const p = fetchModel(url(token)).then(g => cutHead(g.scene));
    p.catch(() => cache.delete(token));
    cache.set(token, p);
  }
  return cache.get(token);
}

/** Phones lose their connection for a moment all the time: give up on a stalled try after 12 s and try again, twice. */
async function fetchModel(address) {
  for (let left = 2; ; left--) {
    try {
      const r = await fetch(address, { signal: AbortSignal.timeout(12000) });
      if (r.status === 404 || r.status === 403) left = 0;
      if (!r.ok) throw new Error(`${r.status} for ${address}`);
      return await loader.parseAsync(await r.arrayBuffer(), '');
    } catch (e) {
      if (!left) throw e;
      await new Promise(ok => setTimeout(ok, 600));
    }
  }
}

/**
 * Dissected Meebits have see-through skin over their anatomy, but in the web models that skin is plain solid grey.
 * Moves the grey triangles out of `mesh` into a glassy mesh of their own.
 */
function glassSkin(mesh) {
  const img = mesh.material.map?.image, g = mesh.geometry; if (!img || !g.index || !g.attributes.uv) return null;
  const S = 512, c = document.createElement('canvas'); c.width = c.height = S;
  const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingEnabled = false; x.drawImage(img, 0, 0, S, S);
  const d = x.getImageData(0, 0, S, S).data, uv = g.attributes.uv, ix = g.index, solid = [], glass = [], p = new THREE.Vector2(), q = new THREE.Vector2();
  if (mesh.material.map.matrixAutoUpdate) mesh.material.map.updateMatrix();
  for (let i = 0; i < ix.count; i += 3) {
    p.set(0, 0); for (let k = 0; k < 3; k++) p.add(q.fromBufferAttribute(uv, ix.getX(i + k)).applyMatrix3(mesh.material.map.matrix));
    const wrap = v => Math.min(S - 1, Math.floor((v / 3 - Math.floor(v / 3)) * S)), k = (wrap(p.y) * S + wrap(p.x)) * 4;
    const grey = Math.abs(d[k] - d[k + 1]) < 8 && Math.abs(d[k + 1] - d[k + 2]) < 8 && d[k] > 90 && d[k] < 140;
    (grey ? glass : solid).push(ix.getX(i), ix.getX(i + 1), ix.getX(i + 2));
  }
  if (!glass.length || !solid.length) return null;
  const shell = g.clone(); shell.setIndex(glass); g.setIndex(solid);
  const mat = mesh.material.clone(); Object.assign(mat, { transparent: true, opacity: 0.24, alphaTest: 0, depthWrite: false, side: THREE.FrontSide, map: null });
  mat.color.set(0xdfe6ee);
  const skin = new THREE.Mesh(shell, mat); skin.name = 'skin'; skin.frustumCulled = false; skin.renderOrder = 1; return skin;
}

/** Robots and the like: is this part mostly metal? The blue channel of its surface map says so. */
function isMetal(mat) {
  const img = mat.metalnessMap?.image; if (!img) return mat.metalness > 0.4;
  const c = document.createElement('canvas'); c.width = c.height = 16;
  const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0, 16, 16);
  const d = g.getImageData(0, 0, 16, 16).data; let s = 0;
  for (let i = 2; i < d.length; i += 4) s += d[i];
  return s / 256 / 255 * mat.metalness > 0.3;
}

function cutHead(scene) {
  scene.updateMatrixWorld(true);
  let head; scene.traverse(o => { if (o.isBone && o.name === 'head') head = o; });
  const onHead = new Set(); head.traverse(b => onHead.add(b));
  const chin = head.getWorldPosition(new THREE.Vector3()); chin.x = chin.z = 0;
  const group = new THREE.Group();
  let dissected = false; scene.traverse(o => { if (/dissected/.test(o.name)) dissected = true; });

  scene.traverse(m => {
    if (!m.isSkinnedMesh) return;
    const g = m.geometry, count = g.attributes.position.count, { skinIndex: si, skinWeight: sw } = g.attributes;
    let held = 0;
    for (let i = 0; i < count; i++) for (let k = 0; k < 4; k++) if (onHead.has(m.skeleton.bones[si.getComponent(i, k)])) held += sw.getComponent(i, k);
    if (held / count < 0.6) return;

    // freeze the skinned part into a plain mesh, in metres
    m.skeleton.update();
    const pos = new Float32Array(count * 3), nor = new Float32Array(count * 3), v = new THREE.Vector3(), q = new THREE.Vector3(), M = new THREE.Matrix4(), N = new THREE.Matrix3();
    for (let i = 0; i < count; i++) {
      m.getVertexPosition(i, v).applyMatrix4(m.matrixWorld).sub(chin).toArray(pos, i * 3);
      let best = 0; for (let k = 1; k < 4; k++) if (sw.getComponent(i, k) > sw.getComponent(i, best)) best = k;
      const b = si.getComponent(i, best);
      M.multiplyMatrices(m.skeleton.bones[b].matrixWorld, m.skeleton.boneInverses[b]);
      q.fromBufferAttribute(g.attributes.normal, i).applyMatrix3(N.getNormalMatrix(M)).normalize().toArray(nor, i * 3);
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    for (const k of ['uv', 'uv1', 'color']) if (g.attributes[k]) out.setAttribute(k, g.attributes[k]);
    out.setIndex(g.index);
    const mesh = new THREE.Mesh(out, m.material);
    mesh.castShadow = mesh.receiveShadow = true; mesh.frustumCulled = false; mesh.name = m.material.name;
    if (m.material.map) m.material.map.anisotropy = 8;
    mesh.userData.metal = isMetal(m.material);
    group.add(mesh);
    if (dissected) { const skin = glassSkin(mesh); if (skin) group.add(skin); }
  });

  const box = new THREE.Box3().setFromObject(group), skull = group.children.find(c => c.name.startsWith('head')) || group.children[0];
  skull.geometry.computeBoundingBox();
  group.userData = { box, front: skull.geometry.boundingBox.max.z, top: skull.geometry.boundingBox.max.y, hasLongHair: box.min.y < -0.02 };
  return group;
}
