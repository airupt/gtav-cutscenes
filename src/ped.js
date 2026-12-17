export function parsePed(buffer) {
  const v = new DataView(buffer);
  let o = 0;
  const boneCount = v.getUint16(o, true); o += 2;
  const bones = [];
  for (let i = 0; i < boneCount; i++) {
    const f = [];
    const tag = v.getUint16(o, true);
    const parent = v.getInt16(o + 2, true);
    o += 4;
    for (let k = 0; k < 10; k++) { f.push(v.getFloat32(o, true)); o += 4; }
    bones.push({ tag, parent, t: f.slice(0, 3), r: f.slice(3, 7), s: f.slice(7, 10) });
  }
  const geomCount = v.getUint16(o, true); o += 2;
  const geoms = [];
  for (let g = 0; g < geomCount; g++) {
    const n = v.getInt32(o, true);
    const ni = v.getInt32(o + 4, true);
    o += 8;
    const pos = new Float32Array(n * 3);
    const nrm = new Float32Array(n * 3);
    const skin = new Uint16Array(n * 4);
    const weight = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 3; k++) pos[i * 3 + k] = v.getFloat32(o + k * 4, true);
      o += 12;
      for (let k = 0; k < 3; k++) nrm[i * 3 + k] = v.getInt8(o + k) / 127;
      o += 4;
      for (let k = 0; k < 4; k++) skin[i * 4 + k] = v.getUint8(o + k);
      o += 4;
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += v.getUint8(o + k);
      for (let k = 0; k < 4; k++) weight[i * 4 + k] = sum ? v.getUint8(o + k) / sum : k === 0 ? 1 : 0;
      o += 4;
    }
    const idx = new Uint16Array(ni);
    for (let i = 0; i < ni; i++) { idx[i] = v.getUint16(o, true); o += 2; }
    geoms.push({ pos, nrm, skin, weight, idx });
  }
  return { bones, geoms };
}

export function half(h) {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, f = h & 0x3ff;
  if (e === 0) return s * 2 ** -14 * (f / 1024);
  if (e === 31) return f ? NaN : s * Infinity;
  return s * 2 ** (e - 15) * (1 + f / 1024);
}

