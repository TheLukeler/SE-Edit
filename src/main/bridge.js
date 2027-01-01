'use strict';
// The line between SE EDIT and its panel in Premiere: a small server only this computer can reach, with a key in Luke's own folder.
const http = require('http'); const fs = require('fs'); const os = require('os'); const path = require('path'); const crypto = require('crypto');

class Bridge {
  /** on: { state(), change(body), done(id, on), result(body), snapshot(body) } */
  constructor(on, { dir = path.join(os.homedir(), '.se-edit') } = {}) { this.on = on; this.dir = dir; this.key = crypto.randomBytes(24).toString('hex'); this.job = null; this.seen = 0; this.waiting = new Map(); }
  async start() {
    this.srv = http.createServer((q, r) => this._handle(q, r).catch((e) => this._send(r, 500, { error: e.message })));
    await new Promise((ok, no) => { this.srv.once('error', no); this.srv.listen(0, '127.0.0.1', ok); }); this.port = this.srv.address().port;
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 }); fs.writeFileSync(path.join(this.dir, 'bridge.json'), JSON.stringify({ port: this.port, key: this.key }), { mode: 0o600 });
  }
  stop() { try { this.srv.close(); fs.rmSync(path.join(this.dir, 'bridge.json'), { force: true }); } catch (_) {} }
  /** Something for Premiere to do. The panel (or its hidden helper) picks it up within a couple of seconds. */
  give(job) { this.job = { ...job, id: crypto.randomBytes(6).toString('hex'), at: Date.now(), taken: 0 }; return this.job.id; }
  /** Gives Premiere a job and waits for its answer. It can take as long as it likes while the panel says it's still busy. */
  ask(job, { signal, silent = 150000 } = {}) {
    return new Promise((ok, no) => {
      const id = this.give(job), end = (f, v) => { clearInterval(t); this.waiting.delete(id); if (this.job && this.job.id === id) this.job = null; f(v); };
      const t = setInterval(() => { if (signal && signal.aborted) return end(no, Object.assign(new Error('Cancelled'), { cancelled: true })); const j = this.job; if (!j || j.id !== id) return end(no, new Error('Premiere was given something else to do.')); if (Date.now() - Math.max(j.at, j.taken) > silent) end(no, new Error(j.taken ? 'Premiere stopped answering. Check it for an open message, then try again.' : 'Premiere isn’t answering. Open it, open Window > Extensions > SE EDIT, then try again.')); }, 500);
      this.waiting.set(id, (v) => end(ok, v));
    });
  }
  connected() { return Date.now() - this.seen < 7000; }
  _send(r, code, body) { r.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type,x-se-key' }); r.end(JSON.stringify(body)); }
  async _handle(q, r) {
    if (q.method === 'OPTIONS') return this._send(r, 204, {});
    if (q.headers['x-se-key'] !== this.key) return this._send(r, 401, { error: 'key' });
    this.seen = Date.now(); let body = {};
    if (q.method === 'POST') { let s = ''; for await (const d of q) { s += d; if (s.length > 5e6) return this._send(r, 413, {}); } body = s ? JSON.parse(s) : {}; }
    const [u, qs] = q.url.split('?'); const busy = new URLSearchParams(qs || '').get('busy'); if (busy && this.job && this.job.id === busy) this.job.taken = Date.now();
    if (u === '/state') { let job = null; if (this.job && Date.now() - this.job.taken > 60000) { this.job.taken = Date.now(); job = this.job; } return this._send(r, 200, { ...this.on.state(), job }); }
    if (u === '/result') { const w = this.waiting.get(body.id); if (w) { w({ ...(body.detail || {}), ok: !!body.ok, error: body.error }); return this._send(r, 200, { ok: true }); } if (this.job && this.job.id === body.id) this.job = null; this.on.result(body); return this._send(r, 200, { ok: true }); }
    if (u === '/change') return this._send(r, 200, await this.on.change(body));
    if (u === '/approve') return this._send(r, 200, await this.on.approve(body));
    if (u === '/done') return this._send(r, 200, this.on.done(body.id, !!body.done));
    return this._send(r, 404, {});
  }
}
module.exports = { Bridge };
