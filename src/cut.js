import * as THREE from 'three';
import { half } from './ped.js';

const ROT = new Set([1, 6, 8]);
const WIDE = new Set([5, 7]);

export async function parseCut(buffer) {
  const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
  const v = new DataView(await new Response(stream).arrayBuffer());
  let o = 1;
  const objCount = v.getUint16(o, true);
  const sectionCount = v.getUint16(o + 2, true);
  o += 4;
  const sections = [];
  for (let s = 0; s < sectionCount; s++) {
    const start = v.getFloat32(o, true), end = v.getFloat32(o + 4, true);
    const animCount = v.getUint16(o + 8, true);
    o += 10;
    const parts = [];
    for (let i = 0; i < objCount; i++) {
      const n = v.getUint16(o, true); o += 2;
      const list = [];
      for (let p = 0; p < n; p++) {
        list.push({ anim: v.getUint16(o, true), start: v.getFloat32(o + 2, true), end: v.getFloat32(o + 6, true), rate: v.getFloat32(o + 10, true) || 1 });
        o += 14;
      }
      parts.push(list);
    }
    const anims = [];
    for (let a = 0; a < animCount; a++) {
      const frames = v.getUint16(o, true), duration = v.getFloat32(o + 2, true), trackCount = v.getUint16(o + 6, true);
      o += 8;
      const tracks = [];
      for (let t = 0; t < trackCount; t++) {
        const tag = v.getUint16(o, true), type = v.getUint8(o + 2), n = v.getUint16(o + 3, true);
        o += 5;
        const keys = new Uint16Array(n);
        for (let i = 0; i < n; i++) { keys[i] = v.getUint16(o, true); o += 2; }
        const values = new Float32Array(n * 4);
        for (let i = 0; i < n; i++) {
          if (ROT.has(type)) {
            const x = v.getInt16(o, true) / 32767, y = v.getInt16(o + 2, true) / 32767, z = v.getInt16(o + 4, true) / 32767;
            values.set([x, y, z, Math.sqrt(Math.max(0, 1 - x * x - y * y - z * z))], i * 4);
            o += 6;
          } else if (WIDE.has(type)) {
            values.set([v.getFloat32(o, true), v.getFloat32(o + 4, true), v.getFloat32(o + 8, true), 0], i * 4);
            o += 12;
          } else {
            values.set([half(v.getUint16(o, true)), half(v.getUint16(o + 2, true)), half(v.getUint16(o + 4, true)), 0], i * 4);
            o += 6;
          }
        }
        tracks.push({ tag, type, keys, values });
      }
      anims.push({ frames, duration, tracks });
    }
    sections.push({ start, end, parts, anims });
  }
  return { sections };
}

export function sectionAt(cut, time) {
  let s = cut.sections[0];
  for (const x of cut.sections) if (x.start <= time + 1e-4) s = x;
  return s;
}

const qa = new THREE.Quaternion();
const qb = new THREE.Quaternion();

function sample(t, frame, out) {
  const { keys, values } = t;
  let k = 0;
  if (keys.length > 1) {
    let lo = 0, hi = keys.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (keys[mid] <= frame) lo = mid; else hi = mid; }
    k = lo;
  }
  const k1 = Math.min(k + 1, keys.length - 1);
  const span = keys[k1] - keys[k];
  const f = span > 0 ? Math.min(1, Math.max(0, (frame - keys[k]) / span)) : 0;
  if (ROT.has(t.type)) {
    qa.fromArray(values, k * 4);
    qb.fromArray(values, k1 * 4);
    return out.slerpQuaternions(qa, qb, f);
  }
  const a = k * 4, b = k1 * 4;
  return out.set(values[a] + (values[b] - values[a]) * f, values[a + 1] + (values[b + 1] - values[a + 1]) * f, values[a + 2] + (values[b + 2] - values[a + 2]) * f);
}

const tmpV = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();

export function evaluate(section, objIndex, time, visit) {
  const offset = Math.max(0, time - section.start);
  let n = 0;
  for (const p of section.parts[objIndex] ?? []) {
    const anim = section.anims[p.anim];
    if (!anim) continue;
    const at = Math.min(p.end, p.start + offset * p.rate);
    const frame = anim.duration > 0 ? (at / anim.duration) * (anim.frames - 1) : 0;
    for (const t of anim.tracks) {
      const value = ROT.has(t.type) ? sample(t, frame, tmpQ) : sample(t, frame, tmpV);
      visit(t.tag, t.type, value);
      n++;
    }
  }
  return n;
}

export function buildRig(ped, geometries, material) {
  const root = new THREE.Group();
  const bones = ped.bones.map((b) => {
    const bone = new THREE.Bone();
    bone.position.fromArray(b.t);
    bone.quaternion.fromArray(b.r);
    bone.scale.fromArray(b.s);
    return bone;
  });
  ped.bones.forEach((b, i) => (b.parent >= 0 ? bones[b.parent] : root).add(bones[i]));
  root.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  for (const geo of geometries) {
    const mesh = new THREE.SkinnedMesh(geo, material);
    mesh.frustumCulled = false;
    root.add(mesh);
    mesh.bind(skeleton, root.matrixWorld);
  }
  const rest = bones.map((b) => ({ p: b.position.clone(), q: b.quaternion.clone() }));
  const byTag = new Map(ped.bones.map((b, i) => [b.tag, i]));
  return { root, bones, rest, byTag };
}

export function pedGeometries(ped) {
  return ped.geoms.map((g) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(g.pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(g.nrm, 3));
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(g.skin, 4));
    geo.setAttribute('skinWeight', new THREE.BufferAttribute(g.weight, 4));
    geo.setIndex(new THREE.BufferAttribute(g.idx, 1));
    return geo;
  });
}
