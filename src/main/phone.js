'use strict';
// Drafts on Luke's phone, through HQ: a queue of previews to upload that survives a restart, and the requests that come back.
const fs = require('fs'); const path = require('path'); const crypto = require('crypto'); const { Hq, decode } = require('../core/hq');

class Phone {
  /** o: { dir, code(), machine, log, push, job() -> {project,text,pct}|null, act(ask) } */
  constructor(o) { Object.assign(this, o); this.list = path.join(o.dir, 'pending.json'); this.pct = null; this.note = ''; this.bad = false; this.sentAt = 0; this.sent = {}; this.every = o.every || 12000; fs.mkdirSync(o.dir, { recursive: true }); }
  hq() { const c = decode(this.code()); if (!c) return null; if (!this._hq || this._hq.conn.key !== c.key || this._hq.conn.url !== c.url || this._hq.conn.cfSecret !== c.cfSecret) this._hq = new Hq(c, { machine: this.machine }); return this._hq; }
  on() { return !!this.hq(); }
  state(project) { return { on: this.on(), pct: this.up && this.up.project === project ? this.pct : null, sent: this.sent[project] || 0, note: this.note }; }
  pending() { try { return JSON.parse(fs.readFileSync(this.list, 'utf8')); } catch (_) { return []; } }
  _save(l) { fs.writeFileSync(`${this.list}.tmp`, JSON.stringify(l)); fs.renameSync(`${this.list}.tmp`, this.list); }
  _drop(d) { this._save(this.pending().filter((x) => x.id !== d.id)); for (const f of d.files) fs.rmSync(f.file, { force: true }); }
  file() { return path.join(this.dir, `${crypto.randomBytes(8).toString('hex')}.mp4`); }

  /** A new draft to send. An older one of the same video that's still going up is dropped. */
  queue(draft, files) { const d = { id: crypto.randomBytes(6).toString('hex'), draft, files }; for (const x of this.pending().filter((q) => q.draft.project === draft.project)) this._drop(x); this._save([...this.pending(), d]); if (this.up && this.up.project === draft.project) this.up.abort.abort(); this.note = ''; this.upload(); }
  async upload() {
    if (this.up || !this.hq()) return; const d = this.pending()[0]; if (!d) return;
    if (d.files.some((f) => !fs.existsSync(f.file))) { this._drop(d); return this.upload(); }
    const abort = new AbortController(); this.up = { project: d.draft.project, abort }; this.pct = 0; this.push(); let again = true;
    try { await this.hq().send(d.draft, d.files, { signal: abort.signal, onPct: (x) => { if (Math.round(x) !== this.pct) { this.pct = Math.round(x); this.push(); } } }); this._drop(d); this.sentAt = Date.now(); this.sent[d.draft.project] = d.draft.version; this.note = ''; if (this.answering && this.answering.project === d.draft.project) this.answering = null; } catch (e) { if (!e.cancelled) { this.log(`phone: ${e.message}`); this.note = e.message; if (e.status === 401 || e.login) again = false; else { this._drop(d); await this.answered('done', `The new draft is on the laptop, but the preview couldn’t be sent: ${e.message}`); } } } finally { this.up = null; this.pct = null; this.push(); }
    if (again) this.upload();
  }
  /** What came of the request being worked on now. */
  async answered(status, message) { const a = this.answering; this.answering = null; if (!a) return; for (let i = 0; i < 30; i++) { try { await this.hq().answer(a.id, status, message); return; } catch (e) { if (!e.retry) return; await new Promise((r) => setTimeout(r, 10000)); } } }

  start() { this.stopped = false; const go = async () => { if (this.stopped) return; try { await this.tick(); } catch (e) { this.log(`phone: ${e.message}`); } if (!this.stopped) this.t = setTimeout(go, this.every); }; go(); this.upload(); }
  stop() { this.stopped = true; clearTimeout(this.t); if (this.up) this.up.abort.abort(); }
  async tick() {
    const hq = this.hq(); if (!hq) return;
    let asks; try { asks = await hq.asks(!this.fresh); this.fresh = true; if (this.bad) { this.bad = false; this.note = ''; this.push(); this.upload(); } } catch (e) { if (!e.retry) { this.bad = true; if (this.note !== e.message) { this.note = e.message; this.push(); } } return; }
    const j = this.job(); if (j && j.project) { await hq.work(j.project, j.text, j.pct).catch(() => {}); this.told = j.project; } else if (this.told) { await hq.work(this.told, '', 0).catch(() => {}); this.told = null; }
    if (j || this.answering || !asks.length) return;
    const a = asks[0]; try { await hq.answer(a.id, 'working'); } catch (_) { return; }
    this.answering = a; Promise.resolve(this.act(a)).catch((e) => this.answered('failed', e.message));
  }
}
module.exports = { Phone };
