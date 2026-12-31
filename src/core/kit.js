'use strict';
// The shared kit: music, sound effects, graphics and effects in one folder. Tags and "cleared for YouTube" live in kit.json beside them.
const fs = require('fs');
const path = require('path');
const { walk } = require('./project');
const { probe, probeAudio } = require('./media');
const { loudness } = require('./audio');
const { fileType } = require('./kinds');

const EXTRA = new Set(['.mogrt', '.prfpreset', '.cube', '.look']);
const SUBS = ['Music', 'Sound effects', 'Graphics', 'VFX', 'Templates', 'LUTs'];

class Kit {
  constructor(dir, starter) { this.dir = dir; this.starter = starter; this.items = []; }
  file() { return path.join(this.dir, 'kit.json'); }
  read() { try { return JSON.parse(fs.readFileSync(this.file(), 'utf8')); } catch (_) { return { items: {} }; } }
  write(d) { fs.writeFileSync(`${this.file()}.tmp`, JSON.stringify(d, null, 1)); fs.renameSync(`${this.file()}.tmp`, this.file()); }

  /** Makes the folder on first use, with SE EDIT's own starter sounds in it. */
  ensure() {
    const fresh = !fs.existsSync(this.file());
    for (const s of SUBS) fs.mkdirSync(path.join(this.dir, s), { recursive: true });
    if (fresh && this.starter && fs.existsSync(this.starter)) for (const n of fs.readdirSync(this.starter)) if (n.endsWith('.wav')) { const to = path.join(this.dir, 'Sound effects', n); if (!fs.existsSync(to)) fs.copyFileSync(path.join(this.starter, n), to); }
    if (fresh) this.write({ items: {} });
  }

  async scan({ ffprobe, ffmpeg, onProgress = () => {} }) {
    this.ensure();
    const d = this.read(), out = [], next = {};
    const files = await walk(this.dir);
    (function more(p) { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const f = path.join(p, e.name); if (e.isDirectory()) more(f); else if (EXTRA.has(path.extname(e.name).toLowerCase())) files.push({ path: f, type: 'template', size: fs.statSync(f).size }); } }(this.dir));
    let n = 0;
    for (const f of files) {
      onProgress((n++ / files.length) * 100);
      const rel = path.relative(this.dir, f.path).split(path.sep).join('/'), old = d.items[rel] || {};
      let it = old.size === f.size && old.type ? { ...old } : { ...old, size: f.size };
      if (!it.type) {
        try {
          if (f.type === 'audio') {
            Object.assign(it, await probeAudio(ffprobe, f.path));
            it.type = /music|song|track|bed/i.test(rel) && !/sound effect|sfx/i.test(rel) ? 'music' : /sound effect|sfx|foley/i.test(rel) || it.duration < 25 ? 'sfx' : 'music';
            const l = await loudness(ffmpeg, f.path); it.lufs = l.lufs; it.peak = l.peak;
          } else if (f.type === 'video') { const p = await probe(ffprobe, f.path); Object.assign(it, { width: p.width, height: p.height, fps: p.fps, duration: p.duration, hasAudio: p.hasAudio, audioChannels: p.audioChannels, type: 'vfx' }); }
          else it.type = f.type === 'image' ? 'graphic' : 'template';
        } catch (_) { continue; }
      }
      if (it.tags == null) it.tags = path.basename(rel).replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').toLowerCase();
      next[rel] = it;
      out.push(this._item(rel, it));
    }
    this.write({ items: next });
    this.items = out;
    return out;
  }
  _item(rel, it) { return { ...it, rel, name: path.basename(rel), file: path.join(this.dir, ...rel.split('/')), cleared: it.type !== 'music' || !!it.cleared, gain: it.type === 'sfx' ? Math.max(-30, Math.min(6, -11 - (it.peak ?? -3))) : undefined }; }
  set(rel, patch) {
    const d = this.read(); if (!d.items[rel]) return;
    for (const k of ['tags', 'cleared', 'from', 'type']) if (k in patch) d.items[rel][k] = patch[k];
    this.write(d); this.items = this.items.map((i) => (i.rel === rel ? this._item(rel, d.items[rel]) : i));
  }
  /** What the editor may use: cleared music only. */
  usable() { return this.items.filter((i) => i.cleared); }
  /** Copies files in, sorted by what they are. Used to gather each editor's library. */
  async add(paths, from = '') {
    this.ensure(); let n = 0; const d = this.read(); const have = new Map(Object.entries(d.items).map(([r, i]) => [`${path.basename(r)}|${i.size}`, r]));
    for (const p of paths) for (const f of await walk(p)) {
      if (have.has(`${path.basename(f.path)}|${f.size}`)) continue;
      const sub = f.type === 'audio' ? (/sfx|sound.?effect|foley|whoosh|hit|impact|riser/i.test(f.path) || f.size < 3e6 ? 'Sound effects' : 'Music') : f.type === 'image' ? 'Graphics' : 'VFX';
      let to = path.join(this.dir, sub, path.basename(f.path)); for (let i = 2; fs.existsSync(to); i++) to = path.join(this.dir, sub, `${path.parse(f.path).name} (${i})${path.extname(f.path)}`);
      fs.copyFileSync(f.path, to); n++;
      d.items[path.relative(this.dir, to).split(path.sep).join('/')] = { from };
    }
    this.write(d); return n;
  }
}
module.exports = { Kit, fileType };
