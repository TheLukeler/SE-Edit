'use strict';
// A video's folder: made, filled from camera cards, and read back. Originals are only ever copied.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { DIRS, dirFor, fileType, safeName, cameraOf, guessRole } = require('./kinds');
const { probe, probeAudio } = require('./media');

const TYPES = { vlog: 'Travel vlog', short: 'Short-form', long: 'Main channel long-form' };

const BRIEF = 'Story: \nKeep: \nCut: \nFeel: \nLinks: \n';

function today(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

class Project {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dirFor(dir, 'data'), 'project.json');
    this.data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
  }

  static create(root, { name, type = 'vlog', date = today() }) {
    if (!TYPES[type]) type = 'vlog';
    const clean = safeName(name);
    let dir = path.join(root, `${date} ${clean}`);
    for (let i = 2; fs.existsSync(dir); i++) dir = path.join(root, `${date} ${clean} (${i})`);
    for (const k of Object.keys(DIRS)) fs.mkdirSync(dirFor(dir, k), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Brief.txt'), BRIEF);
    fs.writeFileSync(path.join(dir, 'Sources.txt'), 'Everything SE EDIT brought in from outside, with where it came from.\r\n');
    const data = { app: 'SE EDIT', format: 1, name: clean, type, created: new Date().toISOString(), version: 0, state: 'new', cameras: {}, needs: [], history: [] };
    fs.writeFileSync(path.join(dirFor(dir, 'data'), 'project.json'), JSON.stringify(data, null, 2));
    return new Project(dir);
  }

  static is(dir) { return fs.existsSync(path.join(dirFor(dir, 'data'), 'project.json')); }

  save(patch) {
    Object.assign(this.data, patch || {});
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
    return this.data;
  }

  path(kind, ...rest) { return path.join(dirFor(this.dir, kind), ...rest); }
  brief() { try { return fs.readFileSync(path.join(this.dir, 'Brief.txt'), 'utf8'); } catch (_) { return ''; } }
  setBrief(t) { fs.writeFileSync(path.join(this.dir, 'Brief.txt'), String(t || '')); }
  /** Is there anything in the brief beyond the empty headings? */
  hasBrief() { return this.brief().split(/\r?\n/).some((l) => l.replace(/^(story|keep|cut|feel|links|video):/i, '').trim()); }

  cacheRead(name) { try { return JSON.parse(fs.readFileSync(this.path('data', name), 'utf8')); } catch (_) { return null; } }
  cacheWrite(name, v) {
    const f = this.path('data', name);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(`${f}.tmp`, JSON.stringify(v)); fs.renameSync(`${f}.tmp`, f);
  }

  source(line) { fs.appendFileSync(path.join(this.dir, 'Sources.txt'), `${line}\r\n`); }
}

/** Every usable file under a card or folder. Skips proxies, thumbnails and SE EDIT's own folders. */
async function walk(p, out = []) {
  const st = await fsp.stat(p);
  if (!st.isDirectory()) { const t = fileType(p); if (t) out.push({ path: p, type: t, size: st.size, mtime: st.mtimeMs }); return out; }
  if (/^(SUB|THMBNL|Proxy|Proxies|\$RECYCLE\.BIN|System Volume Information|\.Trashes|\.Spotlight-V100)$/i.test(path.basename(p))) return out;
  for (const n of (await fsp.readdir(p)).sort()) if (!n.startsWith('.')) { try { await walk(path.join(p, n), out); } catch (_) { /* unreadable: skip */ } }
  return out;
}

/** Copies one file beside its final name, checks its size, then puts it in place. */
async function copyChecked(from, to, size, onBytes, signal) {
  const part = `${to}.part`;
  await new Promise((resolve, reject) => {
    const r = fs.createReadStream(from, { highWaterMark: 4 << 20 }), w = fs.createWriteStream(part);
    const stop = () => { r.destroy(); w.destroy(); const e = new Error('Cancelled'); e.cancelled = true; reject(e); };
    if (signal) { if (signal.aborted) return stop(); signal.addEventListener('abort', stop, { once: true }); }
    r.on('data', (d) => onBytes(d.length)); r.on('error', reject); w.on('error', reject);
    w.on('finish', () => { if (signal) signal.removeEventListener('abort', stop); resolve(); });
    r.pipe(w);
  }).catch((e) => { try { fs.rmSync(part, { force: true }); } catch (_) {} throw e; });
  if (fs.statSync(part).size !== size) { fs.rmSync(part, { force: true }); throw new Error(`${path.basename(from)} didn't copy completely.`); }
  fs.renameSync(part, to);
}

/**
 * Copies cards or folders into the video's folder, sorted by camera.
 * roles: { cameraKey: 'main'|'hero'|'other'|'gameplay' } remembered from earlier videos.
 */
async function importMedia(project, sources, { ffprobe, roles = {}, onProgress = () => {}, signal } = {}) {
  const files = [];
  for (const s of sources) {
    if (path.resolve(s).startsWith(path.resolve(project.dir) + path.sep)) continue;
    await walk(s, files);
  }
  if (!files.length) return { copied: 0, skipped: 0, cameras: project.data.cameras, failed: [] };
  const total = files.reduce((a, f) => a + f.size, 0);
  try {
    const fsStat = await fsp.statfs(project.dir);
    const free = fsStat.bavail * fsStat.bsize;
    if (free < total * 1.02 + 2e9) throw new Error(`Not enough room: this import needs ${(total / 1e9).toFixed(0)} GB and the drive has ${(free / 1e9).toFixed(0)} GB free.`);
  } catch (e) { if (/Not enough room/.test(e.message)) throw e; }
  const known = new Map((project.data.imports || []).map((i) => [`${i.name}|${i.size}`, i]));
  const imports = project.data.imports || [];
  const cameras = { ...project.data.cameras };
  let done = 0, copied = 0, skipped = 0;
  const failed = [];
  for (const f of files) {
    const name = path.basename(f.path);
    const was = known.get(`${name}|${f.size}`);
    if (was && fs.existsSync(path.join(project.dir, was.to))) { done += f.size; skipped++; continue; }
    let kind = f.type === 'image' ? 'images' : 'voice', cam = null, meta = {};
    if (f.type === 'video') {
      try {
        const info = await probe(ffprobe, f.path);
        cam = cameraOf(info);
        kind = roles[cam.key] || (cameras[cam.key] && cameras[cam.key].role) || guessRole(cam);
        meta = { gamma: info.gamma, make: info.make, model: info.model };
        cameras[cam.key] = { label: cam.label, role: kind, clips: ((cameras[cam.key] || {}).clips || 0) + 1 };
      } catch (e) { failed.push(`${name}: ${e.message}`); done += f.size; continue; }
    }
    let to = project.path(kind, name);
    for (let i = 2; fs.existsSync(to); i++) to = project.path(kind, `${path.parse(name).name} (${i})${path.extname(name)}`);
    let local = 0;
    try {
      await copyChecked(f.path, to, f.size, (n) => { local += n; onProgress({ pct: Math.min(100, ((done + local) / total) * 100), name }); }, signal);
      fs.utimesSync(to, new Date(), new Date(f.mtime));
      copied++;
      imports.push({ name, size: f.size, to: path.relative(project.dir, to), camera: cam ? cam.key : '', ...meta });
    } catch (e) { if (e.cancelled) { project.save({ imports, cameras }); throw e; } failed.push(`${name}: ${e.message}`); }
    done += f.size;
  }
  // a lone camera is the main camera, whatever it is
  const keys = Object.keys(cameras);
  if (keys.length && !keys.some((k) => cameras[k].role === 'main')) {
    const top = keys.filter((k) => cameras[k].role !== 'gameplay').sort((a, b) => cameras[b].clips - cameras[a].clips)[0];
    if (top) setRole(project, cameras, imports, top, 'main');
  }
  project.save({ imports, cameras });
  return { copied, skipped, cameras, failed };
}

/** Moves a camera's clips to another folder when its job changes. */
function setRole(project, cameras, imports, key, role) {
  if (!cameras[key] || !['main', 'hero', 'other', 'gameplay'].includes(role)) return;
  for (const i of imports) {
    if (i.camera !== key) continue;
    const from = path.join(project.dir, i.to);
    let to = project.path(role, path.basename(i.to));
    if (from === to || !fs.existsSync(from)) continue;
    for (let n = 2; fs.existsSync(to); n++) to = project.path(role, `${path.parse(i.to).name} (${n})${path.extname(i.to)}`);
    fs.renameSync(from, to);
    i.to = path.relative(project.dir, to);
  }
  cameras[key].role = role;
}

/** What's in the folder now, including anything dropped in by hand. The folder a file sits in says what it is. */
async function scan(project, { ffprobe, signal } = {}) {
  const cache = project.cacheRead('media.json') || {};
  const fresh = {};
  const byPath = new Map((project.data.imports || []).map((i) => [i.to, i]));
  const clips = [], stills = [], sounds = [], bad = [];
  for (const kind of ['main', 'hero', 'other', 'gameplay', 'trailers', 'images', 'articles', 'quotes', 'voice', 'music', 'graphics']) {
    const dir = dirFor(project.dir, kind);
    if (!fs.existsSync(dir)) continue;
    for (const f of await walk(dir)) {
      if (signal && signal.aborted) { const e = new Error('Cancelled'); e.cancelled = true; throw e; }
      const rel = path.relative(project.dir, f.path);
      if (/ \(steady\)\.mp4$/i.test(rel)) continue;           // our own even-frame-rate copies
      const key = `${rel}|${f.size}|${Math.round(f.mtime)}`;
      let info = cache[key];
      if (!info) {
        try {
          info = f.type === 'video' ? await probe(ffprobe, f.path) : f.type === 'audio' ? await probeAudio(ffprobe, f.path) : {};
          const imp = byPath.get(rel);
          if (imp) for (const k of ['gamma', 'make', 'model']) if (!info[k] && imp[k]) info[k] = imp[k];
        } catch (e) { bad.push(`${rel}: ${e.message}`); continue; }
      }
      fresh[key] = info;
      const item = { rel, kind, type: f.type, name: path.basename(rel), size: f.size, mtime: f.mtime, ...info };
      if (f.type === 'video') clips.push(item); else if (f.type === 'audio') sounds.push(item); else stills.push(item);
    }
  }
  const when = (c) => Date.parse(c.created) || c.mtime || 0;
  clips.sort((a, b) => when(a) - when(b) || a.name.localeCompare(b.name));
  let n = 0;
  for (const c of clips) c.id = `c${++n}`;
  n = 0; for (const s of stills) s.id = `i${++n}`;
  n = 0; for (const s of sounds) s.id = `v${++n}`;
  project.cacheWrite('media.json', fresh);
  return { clips, stills, sounds, bad };
}

module.exports = { Project, TYPES, BRIEF, importMedia, setRole, scan, walk, today };
