'use strict';
// The code that runs inside Premiere, against a stand-in Premiere. (Only a real Premiere proves the rest.)
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const path = require('path'); const vm = require('vm');
const src = fs.readFileSync(path.join(__dirname, '..', 'panel', 'jsx', 'host.jsx'), 'utf8');
const T = 254016000000;
function world({ exists = [], open = true } = {}) {
  const calls = [], files = new Set(exists);
  const mkSeq = (name, id) => { const pos = []; const clip = { start: { ticks: String(30 * (T / 30)) }, components: { numItems: 2, 0: { matchName: 'AE.ADBE Opacity' }, 1: { matchName: 'AE.ADBE Motion', properties: [{ setValue: (v) => pos.push(v) }] } } }; const marks = [{ name: 'NEEDS YOU', setColorByIndex(c) { this.c = c; } }, { name: 'Arriving', setColorByIndex() { throw new Error('no'); } }]; return { name, sequenceID: id, timebase: String(T / 30), videoTracks: [{ clips: { numItems: 1, 0: clip } }], markers: { getFirstMarker: () => marks[0], getNextMarker: (m) => marks[marks.indexOf(m) + 1] }, pos, marks, getPlayerPosition: () => ({ ticks: String(2.5 * T) }), setPlayerPosition: (t) => calls.push(['go', t]) }; };
  const seqs = { numSequences: 0 }; const add = (n) => { seqs[seqs.numSequences] = mkSeq(n, `id${seqs.numSequences}`); seqs.numSequences++; };
  const app = { version: '27', project: { path: '/none.prproj', sequences: seqs, rootItem: {}, activeSequence: null, importFiles: (f) => { calls.push(['import', f[0]]); add('Vlog v2'); return true; }, openSequence: (id) => { for (let i = 0; i < seqs.numSequences; i++) if (seqs[i].sequenceID === id) app.project.activeSequence = seqs[i]; calls.push(['open', id]); }, save: () => calls.push(['save']) },
    openFCPXML: (x, p) => { calls.push(['xml', x, p]); if (open) { app.project.path = p; files.add(p); add('Vlog v1'); } return open; }, openDocument: (p) => { calls.push(['doc', p]); app.project.path = p; if (!seqs.numSequences) add('Vlog v1'); } };
  const ctx = { app, File: function File(p) { this.fsName = p; this.exists = files.has(p); }, eval, Math, Number, String }; vm.createContext(ctx); vm.runInContext(src, ctx); return { ctx, calls, seqs, app };
}
const job = (v) => JSON.stringify({ xml: `/v${v}.xml`, prproj: '/p.prproj', sequences: [`Vlog v${v}`], fixes: [{ seq: `Vlog v${v}`, track: 0, start: 30, x: 0.52, y: 0.5 }] });
test('first draft builds a project; the next version joins it', () => {
  const w = world({ exists: ['/v1.xml', '/v2.xml'] }); let r = JSON.parse(w.ctx.seBuild(job(1)));
  assert.deepEqual([r.ok, r.fixed, r.colored], [true, 1, 1]); assert.equal(w.calls[0][0], 'xml'); assert.deepEqual([...w.seqs[0].pos[0]], [0.52, 0.5]); assert.equal(w.seqs[0].marks[0].c, 1);
  r = JSON.parse(w.ctx.seBuild(job(2))); assert.equal(r.ok, true); assert.ok(w.calls.some((c) => c[0] === 'import' && c[1] === '/v2.xml')); assert.equal(w.seqs.numSequences, 2, 'version 1 is still there'); assert.equal(w.app.project.activeSequence.name, 'Vlog v2');
  JSON.parse(w.ctx.seBuild(job(2))); assert.equal(w.calls.filter((c) => c[0] === 'import').length, 1, 'asking twice doesn’t import twice');
  const at = JSON.parse(w.ctx.seWhere()); assert.equal(at.seconds, 2.5); assert.equal(at.seq, 'Vlog v2'); w.ctx.seGo('Vlog v1', 3); assert.deepEqual(w.calls.at(-1), ['go', String(3 * T)]);
});
test('approve: finds what is really used, swaps every copy, exports, and never claims success without a file', () => {
  const files = new Set(['/p.prproj', '/full.mp4', '/preset.epr']), log = []; const item = (n, m) => ({ name: n, m, nodeId: n, isSequence: () => false, getMediaPath() { return this.m; }, changeMediaPath(p) { this.m = p; log.push(['swap', n]); return true; }, refreshMedia() {} });
  const a = item('a', '/stand.mp4'), a2 = item('a2', '/stand.mp4'), cam = item('cam', '/C0001.mp4'), unused = item('u', '/other.mp4'), list = (...x) => Object.assign({ numItems: x.length, numTracks: x.length }, x);
  const inner = { name: 'inner', sequenceID: 's2', projectItem: { nodeId: 'n2' }, videoTracks: list({ clips: list({ projectItem: a }) }), audioTracks: list() }, nest = { nodeId: 'n2', isSequence: () => true };
  const seq = { name: 'V v1', sequenceID: 's1', projectItem: { nodeId: 'n1' }, videoTracks: list({ clips: list({ projectItem: cam }, { projectItem: nest }) }), audioTracks: list(), frameSizeHorizontal: 1920, frameSizeVertical: 1080, end: String(10 * T), exportAsMediaDirect: (o) => { log.push(['export', o]); if (o !== '/bad.mp4') files.add(o); return 'x'; } };
  const app = { project: { path: '/p.prproj', sequences: Object.assign({ numSequences: 2 }, [seq, inner]), rootItem: { children: list(cam, unused, { children: list(a, a2), getMediaPath: () => '' }) }, save() {}, openSequence() {} } };
  const ctx = { app, File: function File(p) { this.fsName = p; this.exists = files.has(p); this.length = 1e6; this.name = p; this.displayName = p.slice(1); }, eval, Math, Number, String }; vm.createContext(ctx); vm.runInContext(src, ctx); const call = (f, o) => JSON.parse(ctx[f](JSON.stringify({ prproj: '/p.prproj', ...o })));
  assert.deepEqual(call('seUsed', { sequences: ['V v1'] }).files.sort(), ['/C0001.mp4', '/stand.mp4'], 'nested timelines count, unused clips don’t');
  assert.equal(call('seSwap', { pairs: [{ from: '/stand.mp4', to: '/full.mp4' }] }).swapped, 2); assert.deepEqual([a.m, a2.m, cam.m, a.name], ['/full.mp4', '/full.mp4', '/C0001.mp4', 'full.mp4']); assert.equal(call('seSwap', { pairs: [{ from: '/x', to: '/gone.mp4' }] }).ok, false);
  assert.deepEqual(call('seExport', { sequence: 'V v1', out: '/out.mp4', preset: '/preset.epr' }), { ok: true, width: 1920, height: 1080, seconds: 10 }); assert.equal(call('seExport', { sequence: 'V v1', out: '/bad.mp4', preset: '/preset.epr' }).ok, false);
});
test('when Premiere refuses, it says so', () => { const w = world({ exists: ['/v1.xml'], open: false }); assert.match(JSON.parse(w.ctx.seBuild(job(1))).error, /did not build/); assert.match(JSON.parse(world().ctx.seBuild(job(1))).error, /missing/); });
test('old JavaScript only: nothing Premiere’s engine can’t read', () => { assert.ok(!/\b(let|const)\s|=>|`|JSON\./.test(src.replace(/\/\/.*$/gm, ''))); });
