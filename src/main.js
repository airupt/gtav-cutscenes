import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { parsePed } from './ped.js';
import { buildRig, evaluate, parseCut, pedGeometries, sectionAt } from './cut.js';

const DATA_URL = import.meta.env.VITE_DATA_URL ?? 'https://cdn.airupt.dev/gtav/cutscenes/v1/';
const KINDS = ['Camera', 'Ped', 'Prop', 'Vehicle', 'Weapon'];

const input = document.querySelector('#q');
const count = document.querySelector('#count');
const listEl = document.querySelector('#list');
const view = document.querySelector('#view');
const note = document.querySelector('#note');
const bar = document.querySelector('#bar');
const cast = document.querySelector('#cast');
const nameBtn = document.querySelector('#name');
const metaEl = document.querySelector('#meta');
const playBtn = document.querySelector('#play');
const timeEl = document.querySelector('#time');
const clock = document.querySelector('#clock');
const camBtn = document.querySelector('#camera');
const toast = document.querySelector('#toast');
const params = new URLSearchParams(location.search);
input.value = params.get('q') ?? '';

let toastTimer;
function copy(text) {
  navigator.clipboard?.writeText(text);
  toast.textContent = `Copied ${text}`;
  toast.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('on'), 1400);
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

async function fetchOk(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res;
}

const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
view.append(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xeef0f3);
scene.add(new THREE.HemisphereLight(0xffffff, 0x8a9099, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(3, 6, 4);
scene.add(sun);
const world = new THREE.Group();
world.rotation.x = -Math.PI / 2;
scene.add(world);
const grid = new THREE.GridHelper(200, 200, 0xc4c9d0, 0xd8dce1);
grid.rotation.x = Math.PI / 2;
world.add(grid);

const cutCam = new THREE.PerspectiveCamera(40, 1, 0.05, 2000);
const freeCam = new THREE.PerspectiveCamera(45, 1, 0.05, 2000);
const controls = new OrbitControls(freeCam, renderer.domElement);
controls.enableDamping = true;
controls.enabled = false;
let free = false;
const camMarker = new THREE.Object3D();
world.add(camMarker);
const camLook = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
const camShape = new THREE.Mesh(new THREE.ConeGeometry(0.25, 0.5, 4).rotateX(-Math.PI / 2).translate(0, 0, -0.25), new THREE.MeshBasicMaterial({ color: 0x2f6fdf, wireframe: true }));
camShape.visible = false;
scene.add(camShape);

function resize() {
  renderer.setSize(view.clientWidth, view.clientHeight, false);
  for (const c of [cutCam, freeCam]) { c.aspect = view.clientWidth / Math.max(view.clientHeight, 1); c.updateProjectionMatrix(); }
}
new ResizeObserver(resize).observe(view);

const pedMaterial = new THREE.MeshStandardMaterial({ color: 0xb9bec6, roughness: 0.75 });
const markerMaterials = [null, new THREE.MeshStandardMaterial({ color: 0xc9a46a }), new THREE.MeshStandardMaterial({ color: 0xd9925b }), new THREE.MeshStandardMaterial({ color: 0x6f8fc7 }), new THREE.MeshStandardMaterial({ color: 0x555b64 })];
const markerShapes = [null, new THREE.BoxGeometry(0.4, 0.9, 0.6), new THREE.BoxGeometry(0.3, 0.3, 0.3), new THREE.BoxGeometry(2, 4.6, 1.4), new THREE.BoxGeometry(0.1, 0.6, 0.15)];

let index;
let ped;
let geometries;
let pedFloor = 1;
let cutscenes = [];
let current = null;
let playing = true;
let time = 0;
let last = performance.now();

function setPlaying(on) {
  playing = on;
  playBtn.classList.toggle('on', on);
}

function sync() {
  const p = new URLSearchParams();
  if (input.value) p.set('q', input.value);
  if (current) p.set('cut', current.name);
  history.replaceState(null, '', p.size ? `?${p}` : location.pathname);
}

function clearScene() {
  for (const o of current?.objects ?? []) if (o.node) world.remove(o.node);
}

function setFree(on) {
  free = on;
  controls.enabled = on;
  camShape.visible = on;
  camBtn.textContent = on ? 'Cutscene camera' : 'Free camera';
  if (on) {
    freeCam.position.copy(cutCam.position);
    freeCam.quaternion.copy(cutCam.quaternion);
    const target = cutCam.position.clone().add(new THREE.Vector3(0, 0, -4).applyQuaternion(cutCam.quaternion));
    freeCam.position.add(new THREE.Vector3(0, 1.5, 4).applyQuaternion(cutCam.quaternion));
    controls.target.copy(target);
    controls.update();
  }
}

function pose() {
  const cut = current?.data;
  if (!cut) return;
  const section = sectionAt(cut, time);
  current.objects.forEach((o, i) => {
    if (o.kind === 0) {
      let fov = null;
      const n = evaluate(section, i, time, (tag, type, v) => {
        if (type === 7) camMarker.position.copy(v);
        else if (type === 8) camMarker.quaternion.copy(v).multiply(camLook);
        else if (type === 27) fov = v.x;
      });
      if (n) {
        camMarker.updateMatrixWorld(true);
        camMarker.getWorldPosition(cutCam.position);
        camMarker.getWorldQuaternion(cutCam.quaternion);
        if (fov > 1 && fov < 170 && Math.abs(cutCam.fov - fov) > 0.01) { cutCam.fov = fov; cutCam.updateProjectionMatrix(); }
        camShape.position.copy(cutCam.position);
        camShape.quaternion.copy(cutCam.quaternion);
      }
      return;
    }
    if (!o.node) return;
    if (o.rig) o.rig.bones.forEach((b, k) => { b.position.copy(o.rig.rest[k].p); b.quaternion.copy(o.rig.rest[k].q); });
    let body = 0;
    const n = evaluate(section, i, time, (tag, type, v) => {
      if (type === 5) o.node.position.copy(v);
      else if (type === 6) o.node.quaternion.copy(v);
      else if (o.rig) {
        const bi = o.rig.byTag.get(tag);
        if (bi === undefined) return;
        body++;
        if (type === 1) o.rig.bones[bi].quaternion.copy(v);
        else if (type === 0) o.rig.bones[bi].position.copy(v);
      }
    });
    o.node.visible = o.rig ? body > 0 : n > 0;
  });
}

async function open(name) {
  const entry = cutscenes.find((c) => c.name === name);
  if (!entry) return;
  clearScene();
  current = { ...entry, data: null, objects: [] };
  const mine = current;
  for (const r of listEl.querySelectorAll('.on')) r.classList.remove('on');
  listEl.querySelector(`[data-name="${CSS.escape(name)}"]`)?.classList.add('on');
  nameBtn.textContent = name;
  metaEl.textContent = `${mmss(entry.duration)} · ${entry.at.map((v) => v.toFixed(0)).join(', ')}`;
  bar.hidden = false;
  clock.textContent = `0:00 / ${mmss(entry.duration)}`;
  timeEl.value = 0;
  note.textContent = 'Loading';
  renderCast(entry);
  sync();
  try {
    const data = await parseCut(await (await fetchOk(DATA_URL + index[`cuts/${name}`])).arrayBuffer());
    if (current !== mine) return;
    current.data = data;
    current.objects = entry.objects.map((o) => {
      const obj = { ...o, node: null, rig: null };
      if (o.kind === 1 && !o.model.startsWith('a_c_')) {
        obj.rig = buildRig(ped, geometries, pedMaterial);
        obj.node = obj.rig.root;
      } else if (o.kind > 0) {
        obj.node = new THREE.Mesh(markerShapes[o.model.startsWith('a_c_') ? 1 : o.kind], markerMaterials[o.kind]);
      }
      if (obj.node) { obj.node.visible = false; world.add(obj.node); }
      return obj;
    });
    time = Math.min(Number(params.get('t')) || 0, entry.duration);
    params.delete('t');
    pose();
    let floor = Infinity;
    for (const o of current.objects) if (o.rig && o.node.visible) floor = Math.min(floor, o.node.position.z - pedFloor);
    grid.position.z = Number.isFinite(floor) ? floor : 0;
    setPlaying(true);
    note.textContent = '';
    if (free) setFree(true);
  } catch (err) {
    if (current === mine) note.textContent = `Failed to load: ${err.message}`;
  }
}

function renderCast(entry) {
  const groups = new Map();
  for (const o of entry.objects) {
    if (o.kind === 0) continue;
    const key = `${o.kind}:${o.model}`;
    groups.set(key, { kind: o.kind, model: o.model, n: (groups.get(key)?.n ?? 0) + 1 });
  }
  const rows = [...groups.values()].sort((a, b) => a.kind - b.kind || a.model.localeCompare(b.model));
  const head = el('button', 'casthead', `Cast · ${entry.objects.filter((o) => o.kind > 0).length}`);
  head.type = 'button';
  head.onclick = () => cast.classList.toggle('open');
  const body = el('div', 'castbody');
  for (const r of rows) {
    const b = el('button', 'castrow');
    b.type = 'button';
    b.title = 'Copy model name';
    b.append(el('span', 'kind', KINDS[r.kind]), el('span', 'model', r.model + (r.n > 1 ? ` ×${r.n}` : '')));
    b.onclick = () => copy(r.model);
    body.append(b);
  }
  cast.replaceChildren(head, body);
  cast.hidden = rows.length === 0;
}

function render() {
  const q = input.value.trim().toLowerCase();
  const rows = q ? cutscenes.filter((c) => c.name.includes(q) || c.models.some((m) => m.includes(q))) : cutscenes;
  listEl.replaceChildren(...rows.map((c) => {
    const b = el('button', 'row');
    b.type = 'button';
    b.dataset.name = c.name;
    const hit = q && !c.name.includes(q) ? c.models.filter((m) => m.includes(q)).slice(0, 3).join(', ') : c.peds.slice(0, 4).join(', ');
    b.append(el('span', 'name', c.name), el('span', 'len', mmss(c.duration)), el('span', 'sub', hit));
    if (current?.name === c.name) b.classList.add('on');
    b.onclick = () => { open(c.name); document.body.classList.add('viewing'); };
    return b;
  }));
  count.textContent = q ? `${rows.length.toLocaleString('en')} cutscenes match` : `${cutscenes.length.toLocaleString('en')} cutscenes`;
  sync();
}

renderer.setAnimationLoop((now) => {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (current?.data) {
    if (playing) time = (time + dt) % Math.max(current.duration, 0.01);
    pose();
    if (document.activeElement !== timeEl) timeEl.value = current.duration ? time / current.duration : 0;
    clock.textContent = `${mmss(time)} / ${mmss(current.duration)}`;
  }
  if (free) controls.update();
  renderer.render(scene, free ? freeCam : cutCam);
});

playBtn.onclick = () => setPlaying(!playing);
timeEl.addEventListener('input', () => {
  setPlaying(false);
  if (current) time = Number(timeEl.value) * current.duration;
});
camBtn.onclick = () => setFree(!free);
nameBtn.onclick = () => current && copy(current.name);
document.querySelector('#lua').onclick = () => current && copy(`RequestCutscene("${current.name}", 8)`);
let timer;
input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(render, 120); });

const back = el('button', 'mobileback', '← List');
back.type = 'button';
back.onclick = () => document.body.classList.remove('viewing');
document.querySelector('main').append(back);

async function main() {
  index = await (await fetchOk(`${DATA_URL}index.json?t=${Date.now()}`)).json();
  const [list, pedBuf] = await Promise.all([
    fetchOk(DATA_URL + index.cutscenes).then((r) => r.json()),
    fetchOk(DATA_URL + index.ped).then((r) => r.arrayBuffer()),
  ]);
  ped = parsePed(pedBuf);
  geometries = pedGeometries(ped);
  let minZ = Infinity;
  for (const g of ped.geoms) for (let i = 2; i < g.pos.length; i += 3) minZ = Math.min(minZ, g.pos[i]);
  pedFloor = -minZ;
  cutscenes = list.cutscenes.map(([name, duration, at, rot, objects]) => {
    const objs = objects.map(([kind, label, model, animated]) => ({ kind, label, model, animated }));
    const models = [...new Set(objs.filter((o) => o.kind > 0).map((o) => o.model.toLowerCase()))];
    const peds = [...new Set(objs.filter((o) => o.kind === 1).map((o) => o.model))];
    return { name, duration, at, rot, objects: objs, models, peds };
  });
  resize();
  render();
  open(params.get('cut') ?? 'armenian_1_int');
}

main().catch((err) => { count.textContent = `Failed to load data: ${err.message}`; });
