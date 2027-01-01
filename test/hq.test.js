'use strict';
// Drafts to the phone: against a small stand-in for HQ that drops connections, loses its place and turns people away.
const test = require('node:test'); const assert = require('node:assert'); const http = require('http'); const fs = require('fs'); const os = require('os'); const path = require('path'); const crypto = require('crypto');
const { Hq, decode } = require('../src/core/hq'); const { Phone } = require('../src/main/phone'); const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'se-hq-'));
const until = async (f) => { for (let i = 0; i < 200; i++) { const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 25)); } throw new Error(`waited: ${f}`); };
async function fakeHq() {
  const s = { got: Buffer.alloc(0), asks: [], answers: [], work: [], mode: '', puts: 0, ready: 0 };
  const srv = http.createServer(async (q, r) => {
    const b = []; for await (const d of q) b.push(d); const body = Buffer.concat(b), u = new URL(q.url, 'http://x'), p = u.pathname.replace('/se-edit/v1', ''), say = (c, o) => { r.writeHead(c, { 'content-type': 'application/json' }); r.end(JSON.stringify(o)); };
    s.head = q.headers; if (s.mode === 'cloudflare') { r.writeHead(302, { location: 'https://x.cloudflareaccess.com' }); return r.end('<html>'); } if (s.mode === 'oldkey') return say(401, { error: 'Make a new one in HQ.' });
    if (p === '/hello') return say(200, { ok: true }); if (p === '/drafts') { s.draft = JSON.parse(body); return say(200, { id: 'sed_1', have: [s.got.length] }); }
    if (q.method === 'PUT') { s.puts++; if (s.puts === 2) return q.socket.destroy(); const from = Number(u.searchParams.get('from')); if (s.puts === 4) s.got = Buffer.alloc(0); if (from !== s.got.length) return say(409, { error: 'place', have: s.got.length }); s.got = Buffer.concat([s.got, body]); return say(200, { have: s.got.length }); }
    if (p.endsWith('/ready')) { s.ready++; return say(200, { ok: true }); } if (p === '/asks') { s.fresh = (s.fresh || '') + (u.searchParams.get('fresh') || '0'); return say(200, { asks: s.asks.filter((a) => a.status === 'waiting') }); } if (p === '/work') { s.work.push(JSON.parse(body)); return say(200, {}); }
    const a = s.asks.find((x) => p === `/asks/${x.id}`); if (a) { const j = JSON.parse(body); if (j.status === 'working' && a.status !== 'waiting') return say(409, { error: 'gone' }); a.status = j.status; s.answers.push(j); return say(200, {}); } say(404, { error: 'no' });
  }); await new Promise((ok) => srv.listen(0, '127.0.0.1', ok)); s.code = `SE-EDIT1.${Buffer.from(JSON.stringify({ u: `http://127.0.0.1:${srv.address().port}`, k: `sed_${'a'.repeat(43)}`, ci: 'id.access', cs: 'sec' })).toString('base64url')}`; s.close = () => { srv.closeAllConnections(); srv.close(); }; return s;
}
test('a preview arrives whole over a bad connection', async () => {
  const s = await fakeHq(), f = path.join(tmp, 'a.mp4'), data = crypto.randomBytes(3.5 * 1024 * 1024); fs.writeFileSync(f, data); const q = new Hq(decode(s.code), { machine: 'laptop01' }); let waits = 0, last = 0;
  await q.send({ project: 'proj01', title: 'x', version: 1 }, [{ file: f, name: 'x', seconds: 5 }], { wait: async () => { waits++; }, onPct: (x) => { last = x; } });
  assert.ok(s.got.equals(data)); assert.equal(s.ready, 1); assert.equal(waits, 1); assert.equal(last, 100); assert.equal(s.head['cf-access-client-id'], 'id.access'); assert.equal(s.draft.parts[0].sha256, crypto.createHash('sha256').update(data).digest('hex')); s.close();
  assert.equal(decode('SE-RPK1.abc'), null); assert.equal(decode(''), null);
});
test('the phone’s requests are done once, a turned-away preview is kept, and closing mid-way carries on', async () => {
  const s = await fakeHq(), dir = path.join(tmp, 'p'), acts = []; let job = null; const mk = () => new Phone({ dir, code: () => s.code, machine: 'laptop01', log() {}, push() {}, every: 40, job: () => job, act: async (a) => { acts.push(a.id); if (a.id === 'ask_bad') throw new Error('No key'); } }); let p = mk();
  s.mode = 'oldkey'; const f = p.file(); fs.writeFileSync(f, crypto.randomBytes(5000)); p.queue({ project: 'proj01', title: 'x', version: 1 }, [{ file: f, name: 'x', seconds: 1 }]); p.start(); await until(() => /new one in HQ/.test(p.note)); assert.equal(p.pending().length, 1, 'kept until there’s a good code'); p.stop();
  s.mode = ''; s.puts = 10; p = mk(); p.start(); await until(() => s.ready === 1 && !p.pending().length); assert.ok(!fs.existsSync(f)); assert.equal(p.state('proj01').sent, 1); assert.equal(s.fresh[0], '1');
  job = { project: 'proj01', text: 'Editing', pct: 30 }; s.asks.push({ id: 'ask_bad', status: 'waiting' }); await until(() => s.work.length > 1); assert.equal(acts.length, 0, 'waits while the laptop is busy'); job = null; await until(() => s.answers.some((a) => a.status === 'failed' && a.message === 'No key')); assert.equal(s.work.at(-1).text, '');
  s.asks.push({ id: 'ask_ok', status: 'waiting' }, { id: 'ask_two', status: 'waiting' }); await until(() => acts.includes('ask_ok')); await new Promise((r) => setTimeout(r, 200)); assert.deepEqual(acts, ['ask_bad', 'ask_ok'], 'one at a time'); await p.answered('done', 'ok'); await until(() => acts.includes('ask_two')); p.stop();
  s.mode = 'cloudflare'; await assert.rejects(p.hq().hello(), /Cloudflare turned/); s.close();
});
