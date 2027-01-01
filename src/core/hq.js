'use strict';
// SE EDIT's line to HQ: sends a small preview of each draft, and asks what Luke wants from his phone. HQ never calls this computer.
const fs = require('fs'); const os = require('os'); const path = require('path'); const crypto = require('crypto'); const { spawn } = require('child_process');
const cancelled = () => Object.assign(new Error('Cancelled'), { cancelled: true });

/** The connection code from HQ -> { url, key, cfId, cfSecret }, or null. */
function decode(code) {
  const s = String(code || '').trim(); if (!s.startsWith('SE-EDIT1.')) return null;
  try { const o = JSON.parse(Buffer.from(s.slice(9), 'base64url').toString('utf8')); if (!/^https?:\/\//.test(o.u) || !/^sed_[A-Za-z0-9_-]{20,80}$/.test(o.k)) return null; return { url: o.u.replace(/\/+$/, ''), key: o.k, cfId: o.ci || '', cfSecret: o.cs || '' }; } catch (_) { return null; }
}
const sha = (f) => new Promise((ok, no) => { const h = crypto.createHash('sha256'); fs.createReadStream(f).on('data', (d) => h.update(d)).on('error', no).on('end', () => ok(h.digest('hex'))); });

/** Premiere's export -> about 480p for a phone: under 1 Mbps, so 15 minutes is at most about 115 MB. */
function shrink(ffmpeg, from, to, { signal } = {}) {
  return new Promise((ok, no) => {
    const part = `${to}.part`, p = spawn(ffmpeg, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-i', from, '-map', '0:v:0', '-map', '0:a:0?', '-vf', "scale='if(gt(iw,ih),-2,480)':'if(gt(iw,ih),480,-2)',fps='min(30,source_fps)',format=yuv420p", '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '25', '-maxrate', '900k', '-bufsize', '1800k', '-g', '60', '-profile:v', 'main', '-c:a', 'aac', '-b:a', '96k', '-ac', '2', '-ar', '48000', '-movflags', '+faststart', '-f', 'mp4', part], { windowsHide: true });
    let err = ''; const stop = () => p.kill(); if (signal) signal.addEventListener('abort', stop, { once: true }); p.stderr.on('data', (d) => { err = (err + d).slice(-4000); }); p.on('error', no);
    p.on('close', (c) => { if (signal) signal.removeEventListener('abort', stop); if (signal && signal.aborted) { fs.rmSync(part, { force: true }); return no(cancelled()); } if (c !== 0) { fs.rmSync(part, { force: true }); return no(new Error(`Couldn’t make the phone preview: ${err.trim().split('\n').pop()}`)); } fs.renameSync(part, to); ok(to); });
  });
}

class Hq {
  constructor(conn, { machine, name = os.hostname().replace(/\.(local|lan|home)$/i, ''), fetch: f = (...a) => fetch(...a) }) { Object.assign(this, { conn, machine, name, f }); }
  async call(method, p, body, { raw = false, timeout = 30000, signal } = {}) {
    const c = this.conn, t = AbortSignal.timeout(timeout); let r, j = null;
    try {
      r = await this.f(`${c.url}/se-edit/v1${p}`, { method, redirect: 'manual', signal: signal ? AbortSignal.any([t, signal]) : t, body: body == null ? undefined : raw ? body : JSON.stringify(body), headers: { authorization: `Bearer ${c.key}`, ...(body == null ? {} : { 'content-type': raw ? 'application/octet-stream' : 'application/json' }), ...(c.cfId ? { 'CF-Access-Client-Id': c.cfId, 'CF-Access-Client-Secret': c.cfSecret } : {}) } });
      const text = await r.text(); try { j = JSON.parse(text); } catch (_) { /* a Cloudflare page, not HQ */ }
    } catch (e) { if (signal && signal.aborted) throw cancelled(); throw Object.assign(new Error('HQ can’t be reached right now.'), { retry: true }); }
    if (j && r.ok) return j;
    if (!j && (r.status < 500 && r.status !== 429)) throw Object.assign(new Error('Cloudflare turned SE EDIT away before it reached HQ. In HQ, make a new connection code after adding the Cloudflare token.'), { status: 403, login: true });
    throw Object.assign(new Error((j && j.error) || `HQ answered ${r.status}.`), { status: r.status, have: j && j.have, retry: r.status >= 500 && r.status !== 507 || r.status === 429 });
  }
  hello() { return this.call('GET', '/hello'); }
  asks(fresh) { return this.call('GET', `/asks?machine=${encodeURIComponent(this.machine)}&name=${encodeURIComponent(this.name)}${fresh ? '&fresh=1' : ''}`).then((r) => r.asks); }
  answer(id, status, message = '') { return this.call('POST', `/asks/${id}`, { status, message }); }
  work(project, text, pct) { return this.call('POST', '/work', { project, text, pct }); }

  /** Sends a draft. Carries on from wherever it stopped, for as long as it takes. draft: {project,title,kind,version,summary,open,missing}; files: [{file,name,seconds}] */
  async send(draft, files, { signal, onPct = () => {}, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
    const parts = []; for (const f of files) parts.push({ name: f.name, seconds: f.seconds, size: fs.statSync(f.file).size, sha256: await sha(f.file) });
    const total = parts.reduce((n, p) => n + p.size, 0); let tries = 0, bad = 0;
    for (;;) {
      if (signal && signal.aborted) throw cancelled();
      try {
        const d = await this.call('POST', '/drafts', { ...draft, machine: this.machine, parts }, { signal }); if (d.ready) return onPct(100);
        for (let i = 0; i < parts.length; i++) {
          const fd = fs.openSync(files[i].file, 'r');
          try {
            let at = d.have[i];
            while (at < parts[i].size) {
              // small steps: on a bad line a piece that fails costs seconds, not minutes
              const b = Buffer.alloc(Math.min(1024 * 1024, parts[i].size - at)); fs.readSync(fd, b, 0, b.length, at);
              try { at = (await this.call('PUT', `/drafts/${d.id}/${i}?from=${at}`, b, { raw: true, timeout: 180000, signal })).have; tries = 0; } catch (e) { if (e.status === 409 && typeof e.have === 'number') { if (++bad > 50) throw e; at = e.have; continue; } throw e; }
              onPct(Math.min(99, ((parts.slice(0, i).reduce((n, p) => n + p.size, 0) + at) / total) * 100));
            }
          } finally { fs.closeSync(fd); }
        }
        await this.call('POST', `/drafts/${d.id}/ready`, {}, { signal, timeout: 120000 }); return onPct(100);
      } catch (e) {
        if (e.cancelled) throw e; if (!e.retry && e.status !== 409 && e.status !== 404) throw e; if ((e.status === 409 || e.status === 404) && ++bad > 5) throw e;
        await wait(Math.min(120000, 3000 * 2 ** Math.min(6, tries++)));
      }
    }
  }
}
module.exports = { Hq, decode, shrink };
