import { S3Client, ListObjectsV2Command, PutObjectCommand } from '@aws-sdk/client-s3';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const [dataDir = 'data', stageDir = 'stage', prefix, mode] = process.argv.slice(2);
const TYPES = {
  '.json': 'application/json',
  '.bin': 'application/octet-stream',
  '.glb': 'model/gltf-binary',
  '.ktx2': 'image/ktx2',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.m4a': 'audio/mp4',
};
const IMMUTABLE = 'public, max-age=31536000, immutable';
const SHORT = 'public, max-age=300';

async function walk(dir) {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...await walk(p));
    else out.push(p);
  }
  return out;
}

await fs.rm(stageDir, { recursive: true, force: true });
const index = {};
const staged = [];
for (const file of await walk(dataDir)) {
  const rel = path.relative(dataDir, file).split(path.sep).join('/');
  const ext = path.extname(rel);
  const body = await fs.readFile(file);
  const hash = crypto.createHash('sha256').update(body).digest('hex').slice(0, 8);
  const named = `${rel.slice(0, -ext.length)}-${hash}${ext}`;
  await fs.mkdir(path.dirname(path.join(stageDir, named)), { recursive: true });
  await fs.writeFile(path.join(stageDir, named), body);
  index[rel.slice(0, -ext.length)] = named;
  staged.push({ key: named, size: body.length });
}
await fs.writeFile(path.join(stageDir, 'index.json'), JSON.stringify(index));
const bytes = staged.reduce((a, s) => a + s.size, 0);
console.log(`staged ${staged.length} files, ${bytes} bytes`);
if (!prefix) process.exit(0);
if (!prefix.endsWith('/')) throw new Error('prefix must end with /');

const s3 = new S3Client({ region: 'auto', endpoint: process.env.R2_ENDPOINT, credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY } });
const remote = new Set();
let token;
do {
  const r = await s3.send(new ListObjectsV2Command({ Bucket: process.env.R2_BUCKET, Prefix: prefix, ContinuationToken: token }));
  for (const o of r.Contents ?? []) remote.add(o.Key.slice(prefix.length));
  token = r.NextContinuationToken;
} while (token);
const todo = staged.filter((s) => !remote.has(s.key));
console.log(`new on R2: ${todo.length} files, ${todo.reduce((a, s) => a + s.size, 0)} bytes`);
if (mode !== 'go') process.exit(0);

async function put(key, cache) {
  const body = await fs.readFile(path.join(stageDir, key));
  for (let attempt = 0; ; attempt++) {
    try {
      await s3.send(new PutObjectCommand({ Bucket: process.env.R2_BUCKET, Key: prefix + key, Body: body, ContentType: TYPES[path.extname(key)] ?? 'application/octet-stream', CacheControl: cache }));
      return;
    } catch (err) {
      if (attempt > 4) throw err;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
  }
}

let next = 0;
await Promise.all(Array.from({ length: 16 }, async () => { while (next < todo.length) await put(todo[next++].key, IMMUTABLE); }));
await put('index.json', SHORT);
console.log(`uploaded ${todo.length} files, then index.json`);
