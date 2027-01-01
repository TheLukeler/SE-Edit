'use strict';
// Slow WiFi mode end to end: a stand-in yt-dlp that makes real video, and a stand-in Premiere.
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const os = require('os'); const path = require('path'); const { execFileSync } = require('child_process');
const { Clips, speed, rateText } = require('../src/core/clips'); const { finish, standIns } = require('../src/core/finish'); const { Project } = require('../src/core/project'); const { gather } = require('../src/core/gather'); const { probe } = require('../src/core/media'); const { Bridge } = require('../src/main/bridge');
const FF = process.env.SE_FFMPEG || 'ffmpeg', FP = process.env.SE_FFPROBE || 'ffprobe', tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'se-fin-'));
function fakeYt() {
  const js = path.join(tmp, 'yt.js'), calls = path.join(tmp, 'calls.txt'); fs.writeFileSync(calls, '');
  fs.writeFileSync(js, `const fs=require('fs'),cp=require('child_process');const a=process.argv.slice(2),v=k=>a[a.indexOf(k)+1];const res=Number(/res:(\\d+)/.exec(v('-S'))[1]);fs.appendFileSync(${JSON.stringify(calls)},(a.includes('--simulate')?'facts ':'get ')+res+'\\n');
if(a.includes('--simulate')){console.log('1920|||1080|||59.94|||Studio|||Big Trailer|||95');process.exit(0)}
if(fs.existsSync(${JSON.stringify(path.join(tmp, 'offline'))})){fs.rmSync(${JSON.stringify(path.join(tmp, 'offline'))});console.error('ERROR: connection timed out');process.exit(1)}
const s=Number(/\\*0-(\\d+)/.exec(v('--download-sections'))[1]);const h=Math.min(1080,res),w=h===360?640:1920;cp.execFileSync(${JSON.stringify(FF)},['-loglevel','error','-y','-f','lavfi','-i','testsrc2=s='+w+'x'+h+':r='+(h===360?'30000/1001':'60000/1001')+':d='+s,'-f','lavfi','-i','sine=d='+s,'-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac',v('-o').replace('%(ext)s','mkv')]);`);
  const sh = path.join(tmp, 'yt-dlp'); fs.writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 }); return { bin: sh, calls: () => fs.readFileSync(calls, 'utf8').trim().split('\n') };
}
test('edit with a 360p stand-in, approve, get full quality only for what is used, swap, export', { skip: process.platform === 'win32', timeout: 240000 }, async () => {
  const yt = fakeYt(), clips = () => new Clips({ tools: { ytdlp: yt.bin, ffmpeg: FF }, ffmpeg: FF, ffprobe: FP }), p = Project.create(tmp, { name: 'Slow', type: 'vlog' });
  const assets = ['a1', 'a2'].map((id) => ({ id, kind: 'trailer', url: `https://www.youtube.com/watch?v=${id}`, seconds: 4, search: `Trailer ${id}` }));
  await gather({ project: p, assets, frame: { w: 1920, h: 1080 }, clips: [], kit: [], stills: [], slow: true, webClips: async () => clips(), ffmpeg: FF, ffprobe: FP });
  const f = assets[0].files[0]; assert.equal(assets[0].state, 'check', assets[0].why); assert.ok(f.standIn && /stand-ins/.test(f.file)); const a = await probe(FP, f.file); assert.deepEqual([a.width, a.height, rateText(a.fps)], [1920, 1080, '60000/1001'], 'the stand-in has the real one’s size and rate'); assert.ok(a.size < 9e6); assert.deepEqual(yt.calls(), ['facts 1080', 'get 360', 'facts 1080', 'get 360']);
  p.cacheWrite(path.join('plans', 'v1.json'), { assets, sequences: [{ name: 'Slow v1' }] }); p.save({ version: 1 }); assert.equal(standIns(p).length, 2);
  const cam = path.join(tmp, 'cam.mp4'), inUse = [cam, f.file], jobs = []; let preset = '/x.epr';
  const ask = async (j) => { jobs.push(j.type); if (j.type === 'used') return { ok: true, files: [...inUse] }; if (j.type === 'swap') { for (const q of j.pairs) { assert.ok(fs.existsSync(q.to)); inUse[inUse.indexOf(q.from)] = q.to; } return { ok: true }; } execFileSync(FF, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=30:d=3', '-c:v', 'libx264', '-preset', 'ultrafast', j.out]); return { ok: true, width: 1920, height: 1080, seconds: 3 }; };
  const deps = { ask, clips: async () => clips(), ffprobe: FP, preset: () => preset, onStage() {}, wait: async () => { deps.waited = (deps.waited || 0) + 1; } };
  await assert.rejects(finish(p, deps), /Open the draft in Premiere/); fs.writeFileSync(p.path('project', 'Slow.prproj'), 'x'); fs.writeFileSync(path.join(tmp, 'offline'), '');
  const r = await finish(p, deps, { sequence: 'Slow v1' }); assert.equal(deps.waited, 1, 'a dropped connection is waited out'); assert.deepEqual([r.swapped, r.skipped], [1, 1], 'the clip that was cut is never downloaded'); assert.equal(yt.calls().filter((x) => x === 'get 1080').length, 2);
  assert.deepEqual(jobs, ['used', 'swap', 'used', 'export']); assert.equal(r.made[0].warn, ''); assert.ok(fs.existsSync(path.join(p.dir, r.made[0].file)));
  const after = p.cacheRead(path.join('plans', 'v1.json')).assets[0].files[0]; assert.ok(!after.standIn && /2 Assets/.test(after.file), 'later versions use the full one'); assert.equal(standIns(p).length, 1);
  preset = ''; await assert.rejects(finish(p, deps), /export by hand/); const stuck = { ...deps, preset: () => '/x', ask: async (j) => (j.type === 'used' ? { ok: true, files: [assets[1].files[0].file] } : { ok: true }) }; await assert.rejects(finish(p, stuck), /nothing was exported/, 'a stand-in can never reach the final video');
});
test('speed check', async () => {
  const body = (n, ms) => new ReadableStream({ async start(c) { for (let i = 0; i < n; i++) { c.enqueue(new Uint8Array(50000)); await new Promise((r) => setTimeout(r, ms)); } c.close(); } });
  const v = await speed(async () => new Response(body(12, 40))); assert.ok(v > 4 && v < 11, `${v}`); assert.equal(await speed(async () => { throw new Error('offline'); }), null);
});
test('a long job in Premiere stays alive while the panel says it is busy, and is never handed out twice', async () => {
  const b = new Bridge({ state: () => ({}), result() {} }, { dir: path.join(tmp, 'br') }); await b.start(); const get = (u, o) => fetch(`http://127.0.0.1:${b.port}${u}`, { ...o, headers: { 'x-se-key': b.key } }).then((r) => r.json());
  const w = b.ask({ type: 'export' }, { silent: 1500 }), j = (await get('/state')).job; assert.equal(j.type, 'export'); for (let i = 0; i < 5; i++) { await new Promise((r) => setTimeout(r, 500)); assert.equal((await get(`/state?busy=${j.id}`)).job, null); }
  await get('/result', { method: 'POST', body: JSON.stringify({ id: j.id, ok: true, detail: { width: 5 } }) }); assert.equal((await w).width, 5); await assert.rejects(b.ask({ type: 'used' }, { silent: 700 }), /isn’t answering/); b.srv.closeAllConnections(); b.stop();
});
