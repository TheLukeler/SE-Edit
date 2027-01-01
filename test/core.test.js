'use strict';
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const { Project, importMedia, setRole } = require('../src/core/project');
const { runVideo } = require('../src/core/runner');
const { Claude, parseJson } = require('../src/core/claude');
const { Kit } = require('../src/core/kit');
const M = require('../src/core/match'); const B = require('../src/core/build'); const T = require('../src/core/transcribe'); const A = require('../src/core/audio');
const { fileUrl } = require('../src/core/xmeml'); const { FaceDetector } = require('../src/core/faces'); const cards = require('../src/core/cards');
const { wordsFor, make } = require('./fake-shoot');
const FF = process.env.SE_FFMPEG || 'ffmpeg', FP = process.env.SE_FFPROBE || 'ffprobe';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'se-edit-test-'));

/** Stands in for whisper: a real program that writes the JSON whisper would. */
function fakeWhisper() {
  const f = path.join(tmp, 'whisper-fake.js');
  fs.writeFileSync(f, `const fs=require('fs');const {wordsFor}=require(${JSON.stringify(path.join(__dirname, 'fake-shoot.js'))});const a=process.argv;const o=a[a.indexOf('-of')+1];const m=/(C000\\d|GX01000\\d)/.exec(o);let n=m?m[1]:'';let s=0;if(n==='GX010001'){n='C0001';s=-3}
const tk=wordsFor(n).filter(w=>w.a+s>=0).map(w=>({text:' '+w.w,offsets:{from:Math.round((w.a+s)*1000),to:Math.round((w.b+s)*1000)},p:0.95}));fs.writeFileSync(o+'.json',JSON.stringify({transcription:[{tokens:[{text:'[_BEG_]',offsets:{from:0,to:0},p:1},...tk]}]}));process.stderr.write('progress = 100%');`);
  if (process.platform === 'win32') { const c = path.join(tmp, 'w.exe'); return { bin: process.execPath, pre: f, c }; }
  const sh = path.join(tmp, 'whisper-cli'); fs.writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${f}" "$@"\n`, { mode: 0o755 }); return { bin: sh };
}
const sse = (text) => { const e = (o) => `event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`; const half = Math.floor(text.length / 2); return new Response([e({ type: 'message_start', message: { usage: { input_tokens: 1000 } } }), e({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }), e({ type: 'content_block_stop', index: 0 }), e({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }), e({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: text.slice(0, half) } }), e({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: text.slice(half) } }), e({ type: 'content_block_stop', index: 1 }), e({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 500 } }), e({ type: 'message_stop' })].join('')); };

function claudeFor(planOf) {
  const asked = [];
  const c = new Claude({ key: 'k', fetch: async (_u, o) => {
    const b = JSON.parse(o.body), t = b.messages[0].content.map((x) => x.text || '').join('\n'); asked.push({ t, b });
    assert.ok(!('temperature' in b) && !b.tool_choice, 'nothing the model rejects');
    if (/contact sheets/.test(b.system[0].text)) return sse(JSON.stringify({ clips: [...t.matchAll(/Clip (c\d+), sheet 1/g)].map((m) => ({ id: m[1], what: `clip ${m[1]}`, moments: [{ a: 1, b: 5, what: 'nice', good: 4 }], private: m[1] === 'c1' ? [{ t: 16, what: 'boarding pass' }] : [] })) }));
    if (b.tools) return sse('```json\n{"links":[{"url":"https://www.ign.com/articles/slip","why":"x"},{"url":"https://other.com/a"}]}\n```');
    return sse(JSON.stringify(planOf(t)));
  } });
  c.asked = asked; return c;
}
const png = () => { const cv = cards.lib().createCanvas(800, 300), g = cv.getContext('2d'); g.fillStyle = '#eee'; g.fillRect(0, 0, 800, 300); const f = path.join(tmp, 'shot.png'); fs.writeFileSync(f, cv.toBuffer('image/png')); return f; };
const page = { url: '', async open(u) { this.url = u; return { status: 'ok', url: u, title: 'T', site: 'IGN', date: '2026-12-12T10:00:00Z', headline: 'It slipped', paras: ['Intro words here.', 'The publisher confirmed on Friday that the game has slipped to 2027. More soon.'] }; }, current() { return this.url; }, async capture() { return { headline: png(), passage: png() }; } };

/** Every rule a timeline has to keep for Premiere to read it without complaint. */
function checkXml(xml, dur) {
  const items = [...xml.matchAll(/<clipitem id="(clipitem-\d+)"[^>]*>(.*?)<\/clipitem>/gs)]; const ids = items.map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  for (const l of xml.matchAll(/<linkclipref>(.*?)<\/linkclipref>/g)) assert.ok(ids.includes(l[1]), 'links point at real clips');
  const defs = [...xml.matchAll(/<file id="(file-\d+)">/g)].map((m) => m[1]); assert.equal(new Set(defs).size, defs.length, 'each file is described once');
  for (const r of xml.matchAll(/<file id="(file-\d+)"\/>/g)) assert.ok(defs.includes(r[1]));
  for (const seq of xml.matchAll(/<sequence [\s\S]*?<\/sequence>/g)) for (const tr of seq[0].matchAll(/<track[\s>][\s\S]*?<\/track>/g)) {
    let end = 0;
    for (const c of tr[0].matchAll(/<clipitem [\s\S]*?<\/clipitem>/g)) {
      const n = (k) => Number(new RegExp(`<${k}>(-?\\d+)</${k}>`).exec(c[0])[1]);
      assert.ok(n('start') >= end, 'no overlaps on a track'); assert.equal(n('end') - n('start'), n('out') - n('in')); assert.ok(n('out') <= n('duration'), 'never past the end of the file'); assert.ok(n('in') >= 0); end = n('end');
      assert.ok(end <= dur());
      const ks = [...c[0].matchAll(/<when>(\d+)<\/when>/g)].map((m) => Number(m[1])); for (const k of ks) assert.ok(k >= n('in') && k <= n('out'));
    }
  }
}

test('a whole vlog: import, listen, plan, article, timeline, change', { skip: process.platform === 'win32' && !process.env.SE_FULL, timeout: 300000 }, async () => {
  const card = make(path.join(tmp, 'card'), FF);
  const p = Project.create(path.join(tmp, 'videos'), { name: 'Cancun: day 1?', type: 'vlog', date: '2026-12-30' });
  assert.equal(path.basename(p.dir), '2026-12-30 Cancun day 1');
  const r = await importMedia(p, [card], { ffprobe: FP });
  assert.deepEqual(r.failed, []); assert.equal(r.copied, 5, 'the camera’s small proxy copy is skipped');
  assert.equal(p.data.cameras['sony ilme-fx30'].role, 'main'); assert.equal(p.data.cameras.gopro.role, 'hero'); assert.equal(p.data.cameras.iphone.role, 'other');
  assert.equal((await importMedia(p, [card], { ffprobe: FP })).copied, 0, 'a second import copies nothing twice');
  fs.writeFileSync(path.join(tmp, 'videos', 'x'), '');
  const kit = new Kit(path.join(tmp, 'kit'), path.join(__dirname, '..', 'assets', 'sounds')); kit.ensure();
  require('child_process').execFileSync(FF, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=220:d=30', '-ac', '2', path.join(tmp, 'kit', 'Music', 'Calm beach.wav')]);
  await kit.scan({ ffprobe: FP, ffmpeg: FF }); assert.ok(!kit.usable().some((k) => k.type === 'music'), 'music waits until it’s marked cleared');
  kit.set('Music/Calm beach.wav', { cleared: true });
  const claude = claudeFor((t) => {
    const id = (s) => { const m = t.split('\n').find((l) => l.includes(s)); assert.ok(m, s); return /\[(c\d+\.\d+)\]/.exec(m)[1]; };
    const [a, art, b, end] = [id('just landed'), id('changes everything'), id('best day'), id('unreal')];
    const main = a.split('.')[0], note = /\[(c\d+\.\d+)\][^\n]*\[NOTE\][^\n]*Edit note/.exec(t)[1], bcam = /(c\d+) filmed the same moment as (c\d+)/.exec(t);
    assert.ok(bcam && bcam[2] === main, 'the two cameras were lined up');
    const roll = /## (c\d+) · GX010002/.exec(t)[1], phone = /## (c\d+) · IMG_0007/.exec(t)[1];
    if (/Change requested/.test(t)) assert.match(t, /s in: showing/);
    return { summary: 'ok', sequences: [{ name: 'Main', items: [
      { say: [a, a], zoom: 'punch', section: 'Arriving', angle: bcam[1], sfx: [{ use: 'whoosh' }], fx: [{ type: 'flash', at: a }, { type: 'shake', at: a }] },
      { show: phone, in: 1, out: 4, sound: 'natural' }, { say: [note, end], zoom: 'push', section: 'News', cover: [{ clip: roll, in: 1, out: 3, from: end }] }, { say: ['c99.1', 'c99.2'] }, { say: [b, b] }], music: [{ from: 0, to: 3, use: 'calm' }] }],
    assets: [{ id: 'a1', kind: 'article', at: art, seconds: 4, outlet: 'IGN', date: 'December 12', quote: 'the game slipped to 2027', search: 'IGN game delayed 2027' }, { id: 'a2', kind: 'gameplay', at: b, seconds: 1.5, note: 'boss fight' }],
    notes: [], needs: [{ kind: 'question', at: a, text: 'He said "we will cut that". Cut it?' }] };
  });
  p.save({ levels: { zooms: 5, effects: 5, sounds: 5, broll: 5, music: 5 } });
  const w = fakeWhisper(); const stages = new Set();
  const deps = { ffmpeg: FF, ffprobe: FP, whisper: { bin: w.bin, model: async () => 'm.bin' }, claude, faces: () => FaceDetector.create(), kit: kit.usable(), styles: {}, page, onStage: (s) => stages.add(s), log: () => {} };
  const rec = await runVideo(p, deps);
  assert.deepEqual([...stages], ['scan', 'listen', 'look', 'decide', 'gather', 'build']);
  const xml = fs.readFileSync(path.join(p.dir, rec.xml), 'utf8'); if (process.env.SE_KEEP) fs.copyFileSync(path.join(p.dir, rec.xml), process.env.SE_KEEP);
  checkXml(xml, () => Number(/<sequence [^>]*><duration>(\d+)/.exec(xml)[1]));
  const said = rec.sequences[0].spans.flatMap((s) => s.ids).join(' '); const words = claude.asked.find((x) => /# The video/.test(x.t)).t;
  assert.ok(!said.includes(/\[(c\d+\.\d+)\][^\n]*\[NOTE\]/.exec(words)[1]), 'the edit note is never in the video');
  const kinds = rec.needs.map((n) => n.kind); for (const k of ['found', 'missing', 'question', 'note', 'private', 'colour']) assert.ok(kinds.includes(k), k);
  assert.equal(rec.assets[0].state, 'check'); assert.equal(rec.assets[0].files.length, 2); assert.equal(rec.assets[1].state, 'missing'); assert.ok(fs.existsSync(rec.assets[1].placeholder.file));
  assert.ok(fs.existsSync(p.path('music', 'Calm beach.wav')) && fs.readdirSync(p.path('sfx')).some((n) => n.startsWith('Whoosh')), 'kit items used are in the folder');
  assert.match(fs.readFileSync(path.join(p.dir, 'Sources.txt'), 'utf8'), /ign\.com/);
  assert.ok(rec.dropped.some((d) => /c99/.test(d)));
  const n = claude.asked.length;
  const v2 = await runVideo(p, deps, { request: 'fewer zooms', where: { seq: rec.sequences[0].name, seconds: 1 } });
  assert.equal(v2.v, 2); assert.equal(claude.asked.length, n + 1, 'a change re-uses the listening, watching and articles'); assert.ok(fs.existsSync(path.join(p.dir, rec.xml)), 'version 1 is still there');
  p.save({ levels: null }); const calm = await runVideo(p, deps), cx = fs.readFileSync(path.join(p.dir, calm.xml), 'utf8');
  assert.deepEqual(calm.levels, { zooms: 2, effects: 1, sounds: 1, broll: 2, music: 1 }); assert.ok(!/Calm beach|Whoosh|White\.png/.test(cx), 'light by default: no music, sounds or flashes'); assert.ok(calm.held.music && calm.held.effects && calm.held.sounds);
  assert.match(claude.asked.at(-1).t, /Background music: 1 of 5, off/); assert.match(cx, /IGN/, 'what he asked for stays');
  const plain = await runVideo(p, { ...deps, claude: null }, { plain: true }); assert.ok(plain.sequences[0].seconds > 10);
  const ramp = [...xml.matchAll(/<name>Scale<\/name>.*?<\/parameter>/gs)].map((m) => [...m[0].matchAll(/<when>(\d+)<\/when><value>([\d.]+)/g)].map((q) => [+q[1], +q[2]])).filter((k) => k.length);
  assert.ok(ramp.length, 'zooms move'); for (const k of ramp) for (let i = 1; i < k.length; i++) assert.ok(k[i][0] > k[i - 1][0], 'keyframes in order');
  const r0 = ramp.find((k) => k.length > 8), d = r0.slice(1).map((q, i) => Math.abs(q[1] - r0[i][1]) / (q[0] - r0[i][0])); assert.ok(d[0] < Math.max(...d) / 2, 'starts gently');
  p.save({ type: 'short' }); const s = await runVideo(p, deps); assert.equal(s.sequences[0].frame.h, 1920);
  checkXml(fs.readFileSync(path.join(p.dir, s.xml), 'utf8'), () => 1e9);
  setRole(p, p.data.cameras, p.data.imports, 'iphone', 'gameplay'); assert.ok(fs.existsSync(p.path('gameplay', 'IMG_0007.MOV')));
});

test('phrases: cue splits, pauses split, ums go, notes are flagged', () => {
  const words = wordsFor('C0001'), env = Array.from({ length: 2400 }, (_, i) => (words.some((w) => i / 100 >= w.a && i / 100 < w.b) ? -20 : -60));
  const ph = T.phrases(words.map((w) => ({ ...w, p: 0.9 })), env).map((p, i) => ({ id: `c1.${i + 1}`, ...p }));
  assert.equal(ph.length, 5); assert.equal(ph[2].note, true); assert.ok(!ph[1].note && !ph[3].note);
  const clip = { duration: 24, env, level: A.levels(env), phrases: ph };
  const ps = B.pieces(clip, ['c1.1'], { gap: 0.28, padIn: 0.09, padOut: 0.16, fillers: true });
  const um = words.find((w) => w.w === 'um'); assert.ok(!ps.some((x) => x.a < um.a + 0.05 && x.b > um.b - 0.05), 'the um is gone'); assert.equal(ps.length, 2);
});
test('a word whisper puts in the silence before it moves onto its sound', () => {
  const on = [[1, 3], [5, 5.3], [5.35, 6.5]], env = Array.from({ length: 900 }, (_, i) => (on.some(([a, b]) => i / 100 >= a && i / 100 < b) ? -20 : -60));
  const w = [{ w: 'incredible.', a: 2.4, b: 3.9, p: 1 }, { w: 'Edit', a: 3.9, b: 4.3, p: 1 }, { w: 'note,', a: 4.3, b: 5.7, p: 1 }, { w: 'show', a: 5.7, b: 6, p: 1 }, { w: 'it.', a: 6, b: 6.4, p: 1 }, { w: 'Ghost', a: 8, b: 8.4, p: 1 }];
  const r = T.retime(w, env, -40); assert.deepEqual(r.map((x) => x.w), ['incredible.', 'Edit', 'note,', 'show', 'it.']); assert.ok(Math.abs(r[1].a - 5) < 0.02 && Math.abs(r[0].b - 3) < 0.03);
  const p = T.phrases(w, env); assert.equal(p.length, 2); assert.equal(p[1].note, true); assert.ok(Math.abs(p[1].a - 5) < 0.03);
});
test('two cameras line up, strangers don’t', () => {
  let s = 1; const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const base = []; while (base.length < 6000) { const on = 20 + r() * 60, off = 10 + r() * 80; for (let i = 0; i < on; i++) base.push(-20 + r() * 4); for (let i = 0; i < off; i++) base.push(-55 + r() * 4); }
  const b = base.slice(730, 4000).map((v) => v * 0.9 - 8 + r() * 2); assert.ok(Math.abs(A.syncOffset(base, b) - 7.3) < 0.02);
  const other = []; while (other.length < 4000) { const on = 20 + r() * 60, off = 10 + r() * 80; for (let i = 0; i < on; i++) other.push(-20); for (let i = 0; i < off; i++) other.push(-55); }
  assert.equal(A.syncOffset(base, other), null);
});
test('quotes, outlets and dates', () => {
  const paras = ['Sony said nothing about pricing.', 'In a statement, the studio said the game will not launch this year and has been delayed until fall 2027. Fans were upset.'];
  const h = M.bestPassage(paras, 'the game got delayed to fall 2027'); assert.equal(h.para, 1); assert.match(h.text, /delayed until fall 2027/); assert.ok(h.score > 0.6);
  assert.ok(M.bestPassage(paras, 'Nintendo bought a studio in Kyoto').score < 0.5);
  assert.ok(M.differs('sales were up 20 percent', 'sales were up 12 percent')); assert.ok(M.differs('it will launch', 'it will not launch')); assert.ok(!M.differs('delayed to 2027', 'pushed to 2027'));
  assert.ok(M.sameOutlet('IGN', 'https://www.ign.com/x')); assert.ok(M.sameOutlet('The New York Times', 'https://nytimes.com/x')); assert.ok(!M.sameOutlet('IGN', 'https://kotaku.com/ign'));
  assert.equal(M.dateMatch('December 12th', '2026-12-12T08:00:00Z'), 'same'); assert.equal(M.dateMatch('December 12', '2026-08-01'), 'far'); assert.equal(M.dateMatch('', '2026-08-01'), 'unknown');
});
test('framing stays inside the picture', () => {
  const HD = { w: 1920, h: 1080 };
  assert.deepEqual(B.placeIn({ w: 3840, h: 2160 }, HD), { scale: 50, x: 0, y: 0 });
  const p = B.placeIn({ w: 1920, h: 1080 }, HD, 1.2, { x: 0.95, y: 0.1 }); assert.ok(Math.abs(p.x) <= 0.1 && Math.abs(p.y) <= 0.1);
  const v = B.placeIn({ w: 1920, h: 1080 }, { w: 1080, h: 1920 }, 1, { x: 0.7, y: 0.4 }); assert.ok(v.x < 0 && Math.abs(v.scale - 177.778) < 0.01);
  assert.equal(B.placeIn({ w: 1080, h: 1920 }, HD).scale, 56.25);
  assert.equal(B.rateOf(29.97).ntsc, true); assert.equal(B.rateOf(60).ntsc, false); assert.equal(B.rateOf(25).ntsc, false);
});
test('odds and ends', () => {
  assert.deepEqual(parseJson('Sure:\n```json\n{"a":["}",1,],}\n```'), { a: ['}', 1] }); assert.throws(() => parseJson('{"a":1'));
  assert.equal(fileUrl('C:\\Users\\Luke S\\a (1) #2.mp4', 'win32'), 'file://localhost/C%3a/Users/Luke%20S/a%20%281%29%20%232.mp4');
});
test('real speech (recorded from the real transcriber): edges land on the sound, the note is whole, the um goes', () => {
  const f = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'spoken.json'), 'utf8')), ph = T.phrases(T.wordsFrom(f), f.env).map((p, i) => ({ id: `c1.${i + 1}`, ...p }));
  if (process.env.SE_SHOW) console.log(ph.map((p) => `${p.a.toFixed(2)}-${p.b.toFixed(2)} ${p.note || ''} ${p.text}`).join('\n'));
  const get = (t) => ph.find((p) => p.text.includes(t)); assert.equal(get('Edit note').note, true); assert.equal(get('IGN article').note, 'more'); assert.ok(!get('Honestly').note && !get('Anyway').note);
  for (const [t, a, b] of [['Honestly', 5.86, 7.6], ['IGN article', 10.03, 12.34]]) { assert.ok(Math.abs(get(t).a - a) < 0.12, `${t} starts ${get(t).a}`); assert.ok(Math.abs(get(t).b - b) < 0.2, `${t} ends ${get(t).b}`); }
  const clip = { duration: 23, env: f.env, level: A.levels(f.env), phrases: ph }, ps = B.pieces(clip, ph.filter((p) => !p.note).map((p) => p.id), { gap: 0.28, padIn: 0.09, padOut: 0.16, fillers: true });
  if (process.env.SE_SHOW) console.log(ps.map((p) => `${p.a.toFixed(2)}-${p.b.toFixed(2)}`).join(' ')); assert.ok(!ps.some((p) => p.a < 2.25 && p.b > 2.35), 'the um is cut');
  const kept = ps.reduce((n, p) => n + p.b - p.a, 0); assert.ok(kept > 8 && kept < 14, `${kept}`);
});

const Flair = require('../src/core/flair');
test('sliders: all off is clean cuts, asked-for things stay, more is more', () => {
  const clips = [{ phrases: Array.from({ length: 40 }, (_, i) => ({ id: `p${i}`, a: i * 5, b: i * 5 + 5 })) }];
  const mk = () => ({ sequences: [{ items: Array.from({ length: 40 }, (_, i) => ({ type: 'say', ids: [`p${i}`], zoom: 'punch', fx: [{ type: 'shake', at: `p${i}` }], sfx: [{ use: 'hit', at: `p${i}`, asked: i === 9 }], cover: [{ clip: 'b', in: 0, out: 4, from: `p${i}` }] })), music: [{ from: 0, to: 39, use: 'x' }] }] });
  const count = (n) => { const p = mk(); Flair.limit(p, { zooms: n, effects: n, sounds: n, broll: n, music: n }, clips); const q = p.sequences[0], sum = (f) => q.items.reduce((a, i) => a + f(i), 0); return { z: sum((i) => i.zoom !== 'none'), f: sum((i) => i.fx.length), s: sum((i) => i.sfx.length), c: sum((i) => i.cover.length), m: q.music.length }; };
  const r = [1, 2, 3, 4, 5].map(count); assert.deepEqual(r[0], { z: 0, f: 0, s: 1, c: 0, m: 0 }); assert.ok(r[1].z >= 3 && r[1].z <= 7, `${r[1].z}`); assert.equal(r[4].z, 40);
  for (const k of ['z', 'f', 's', 'c']) for (let i = 1; i < 5; i++) assert.ok(r[i][k] >= r[i - 1][k], `${k} ${i}`);
});

test('zooms glide in, hold, and glide out without a jump', () => {
  const { buildSequence } = require('../src/core/build'), { styleFor } = require('../src/core/styles');
  const phrases = Array.from({ length: 6 }, (_, i) => ({ id: `c1.${i + 1}`, a: 1 + i * 6, b: 6.5 + i * 6, text: 'x', words: [] }));
  const clip = { id: 'c1', file: '/a.mp4', name: 'a', width: 3840, height: 2160, fps: 30, duration: 60, hasAudio: true, audioChannels: 2, phrases, faces: [] };
  const say = (ids, zoom) => ({ type: 'say', clip: 'c1', ids, zoom, cover: [], fx: [], sfx: [] });
  const go = (type, items) => { const seq = { name: 'x', items, music: [] }; return buildSequence({ plan: { sequences: [seq], assets: [], needs: [], notes: [] }, seq, index: 0, name: 'x', type, style: styleFor(type), clips: [clip], assets: [] }).video[0]; };
  const ends = (c) => { const m = c.motion; return m.keys ? [m.keys[0][1], m.keys.at(-1)[1]] : [m.scale, m.scale]; };
  const v = go('vlog', [say(['c1.1'], 'none'), say(['c1.2', 'c1.3'], 'punch'), say(['c1.4'], 'push'), say(['c1.5'], 'none')]);
  for (let i = 1; i < v.length; i++) assert.ok(Math.abs(ends(v[i])[0] - ends(v[i - 1])[1]) < 0.01, `cut ${i} doesn't jump`);
  const all = v.flatMap((c) => (c.motion.keys || []).map((k) => [c.start + k[0], k[1]])), base = v[0].motion.scale, top = Math.max(...all.map((k) => k[1]));
  assert.ok(Math.abs(top / base - 1.14) < 0.001); const first = all.find((k) => k[1] > base)[0], full = all.find((k) => k[1] === top)[0]; assert.ok(full - first > 20 && full - first <= 31, `${full - first} frames`);
  assert.ok(go('short', [say(['c1.1'], 'punch')]).every((c) => !c.motion.keys), 'short-form is as it was');
});
