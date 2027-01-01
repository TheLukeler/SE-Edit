'use strict';
// One video from footage to timeline. Every step keeps what it found, so a stopped or failed run carries on where it was.
const fs = require('fs');
const path = require('path');
const { scan } = require('./project');
const { LABEL } = require('./kinds');
const A = require('./audio');
const T = require('./transcribe');
const L = require('./look');
const P = require('./plan');
const { buildSequence, near } = require('./build');
const { toXml } = require('./xmeml');
const { gather } = require('./gather');
const { styleFor } = require('./styles');
const Flair = require('./flair');
const { Clips } = require('./clips');
const { encoderArgs } = require('./caps');
const { run, progressParser } = require('./proc');
const { probe } = require('./media');
const cards = require('./cards');
const { spawn } = require('child_process');

const STAGES = [['scan', 'Reading the clips'], ['listen', 'Listening'], ['look', 'Watching'], ['decide', 'Deciding the edit'], ['gather', 'Gathering assets'], ['build', 'Building the timeline']];
const sig = (c) => `${c.rel}|${c.size}|${Math.round(c.mtime)}`;
const slug = (c) => c.rel.replace(/[^A-Za-z0-9]+/g, '_').slice(-80) + `_${c.size}`;

/**
 * deps: { ffmpeg, ffprobe, caps, whisper:{bin, model()}, claude, faces(), kit, styles, page, ytdlp, onStage(stage, pct, detail), signal, log }
 */
async function analyse(project, deps) {
  const { signal, onStage } = deps, stop = () => { if (signal && signal.aborted) throw Object.assign(new Error('Cancelled'), { cancelled: true }); };
  onStage('scan', 0, '');
  const m = await scan(project, deps);
  const general = m.bad.map((b) => `Couldn’t read ${b}`);
  const footage = m.clips.filter((c) => c.kind !== 'trailers' && c.kind !== 'graphics');
  if (!footage.length) throw new Error('There’s no footage in this video’s folder yet. Import the cards, or drop clips into 1 Footage.');
  for (const c of m.clips) { c.file = path.join(project.dir, c.rel); c.kindLabel = LABEL[c.kind] || c.kind; }
  for (const s of m.stills) s.file = path.join(project.dir, s.rel);

  // phone clips with an uneven frame rate drift out of sync in Premiere, so those get an even copy
  const vfr = m.clips.filter((c) => c.vfr);
  for (let i = 0; i < vfr.length; i++) {
    stop(); const c = vfr[i], to = c.file.replace(/\.[^.]+$/, ' (steady).mp4');
    if (!fs.existsSync(to)) await steady(deps, c, to, (p) => onStage('scan', ((i + p) / vfr.length) * 100, `Evening out ${c.name}`));
    const info = await probe(deps.ffprobe, to);
    Object.assign(c, { file: to, name: path.basename(to), fps: info.fps, duration: info.duration, width: info.width, height: info.height });
  }
  onStage('scan', 100, `${footage.length} clips`);

  // listening
  const heard = footage.filter((c) => c.hasAudio), secs = heard.reduce((a, c) => a + c.duration, 0) || 1; let done = 0;
  const tmp = project.path('data', 'work'); fs.mkdirSync(tmp, { recursive: true });
  for (const c of footage) {
    stop(); if (!c.hasAudio) continue;
    const key = path.join('words', `${slug(c)}.json`); let w = project.cacheRead(key);
    const show = (p, d) => onStage('listen', ((done + c.duration * p) / secs) * 100, d);
    if (!w || w.v !== 3 || w.sig !== sig(c)) {
      show(0, c.name);
      const wav = path.join(tmp, `${slug(c)}.wav`);
      const env = await A.extract(deps.ffmpeg, c.file, wav, { signal, onTime: (t) => show(Math.min(0.15, (t / c.duration) * 0.15), c.name) });
      const lv = A.levels(env), loud = await A.loudness(deps.ffmpeg, c.file); let words = [];
      if (lv.range > 7 && loud.lufs != null && loud.lufs > -62 && c.kind !== 'gameplay') {
        words = await T.whisper({ bin: deps.whisper.bin, model: await deps.whisper.model(), wav, signal, prompt: 'Edit note: Luke Stephens is talking about video games.', onPct: (p) => show(0.2 + p / 125, c.name) });
      }
      fs.rmSync(wav, { force: true });
      w = { v: 3, sig: sig(c), env: env.map((x) => Math.round(x)), words, loud };
      project.cacheWrite(key, w);
    }
    c.env = w.env; c.level = A.levels(w.env); c.loud = w.loud; c.gain = A.gainTo(w.loud, -14);
    c.phrases = T.phrases(w.words, w.env).map((p, i) => ({ id: `${c.id}.${i + 1}`, ...p }));
    done += c.duration;
  }
  // which clips are the same moment from two cameras
  const sync = [];
  for (const a of footage.filter((c) => c.kind === 'main' && c.env)) for (const b of footage.filter((c) => c.kind !== 'main' && c.kind !== 'gameplay' && c.env)) {
    const ta = Date.parse(a.created), tb = Date.parse(b.created);
    if (Number.isFinite(ta) && Number.isFinite(tb) && Math.abs(ta - tb) > 13 * 3600e3) continue;
    const o = A.syncOffset(a.env, b.env); if (o != null) sync.push({ a: a.id, b: b.id, offset: o });
  }
  // the second camera heard the same talk, so it's only listed once
  for (const s of sync) { const a = footage.find((c) => c.id === s.a), b = footage.find((c) => c.id === s.b), n = b.phrases.length; b.phrases = b.phrases.filter((p) => p.b + s.offset < 0 || p.a + s.offset > a.duration); if (b.phrases.length < n) b.sameAs = a.id; }
  onStage('listen', 100, '');

  // watching
  const canvas = cards.lib(); let faces = null; try { faces = await deps.faces(); } catch (e) { deps.log(`No face finder: ${e.message}`); }
  const total = footage.reduce((a, c) => a + c.duration, 0), budget = Math.min(1, 9000 / total), batch = [];
  for (let i = 0; i < footage.length; i++) {
    stop(); const c = footage[i], key = path.join('look', `${slug(c)}.json`); let k = project.cacheRead(key);
    onStage('look', (i / footage.length) * 60, c.name);
    if (!k || k.v !== 1 || k.sig !== sig(c)) {
      const r = await L.lookAt({ ffmpeg: deps.ffmpeg, file: c.file, clip: c, talking: (c.phrases || []).length > 2, faces, canvas, budget, signal });
      k = { v: 1, sig: sig(c), faces: r.faces, look: null };
      fs.mkdirSync(project.path('data', 'look'), { recursive: true });
      r.sheets.forEach((s, n) => fs.writeFileSync(project.path('data', 'look', `${slug(c)}_${n}.jpg`), s)); k.sheets = r.sheets.length;
      project.cacheWrite(key, k);
    }
    c.faces = k.faces; c.look = k.look;
    if (!k.look) batch.push({ c, k, key });
  }
  if (faces) await faces.release();
  if (deps.claude && batch.length) {
    const groups = []; for (const b of batch) { const g = groups[groups.length - 1]; if (g && g.reduce((n, x) => n + x.k.sheets, 0) + b.k.sheets <= 18 && g.length < 14) g.push(b); else groups.push([b]); }
    let n = 0;
    await L.pool(groups, 3, async (g) => {
      stop();
      const content = [];
      for (const b of g) for (let s = 0; s < b.k.sheets; s++) {
        const f = project.path('data', 'look', `${slug(b.c)}_${s}.jpg`);
        // the sheets carry the id the clip had when they were made, so say which clip each one is
        content.push({ type: 'text', text: `Clip ${b.c.id}, sheet ${s + 1}:` }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: fs.readFileSync(f).toString('base64') } });
      }
      content.push({ type: 'text', text: `${P.lookPrompt(g.map((b) => b.c))}\nUse the ids written above each sheet, even if a label inside a picture differs.` });
      const r = await deps.claude.json({ system: P.LOOK_SYSTEM, content, effort: 'low', maxTokens: 16000, signal }, P.checkLook);
      for (const b of g) { const got = r.clips.find((x) => x.id === b.c.id) || { id: b.c.id, moments: [] }; b.k.look = { what: got.what || '', moments: (got.moments || []).filter((x) => Number(x.b) > Number(x.a)), private: got.private || [] }; b.c.look = b.k.look; project.cacheWrite(b.key, b.k); }
      onStage('look', 60 + (++n / groups.length) * 40, '');
    });
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  onStage('look', 100, '');
  if (m.sounds.some((s) => s.kind === 'voice')) general.push('There are voiceover files in 4 Audio/Voiceover. Place them by hand.');
  return { ...m, footage, sync, general };
}

function steady(deps, c, to, onPct) {
  return new Promise((resolve, reject) => {
    const near_ = [24000 / 1001, 24, 25, 30000 / 1001, 30, 50, 60000 / 1001, 60].sort((a, b) => Math.abs(a - c.fps) - Math.abs(b - c.fps))[0];
    const r = Math.abs(near_ - Math.round(near_)) > 0.01 ? `${Math.round(near_) * 1000}/1001` : String(near_), part = `${to}.part`;
    const enc = deps.caps && deps.caps.encoder ? encoderArgs(deps.caps.encoder, 'high', deps.caps.full) : encoderArgs('libx264');
    const big = enc.map((x) => (x === '16M' ? '90M' : x === '32M' ? '180M' : x === '14M' ? '60M' : x));
    const p = spawn(deps.ffmpeg, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-progress', 'pipe:1', '-i', c.file, '-map', '0:v:0', '-map', '0:a:0?', '-fps_mode', 'cfr', '-r', r, '-pix_fmt', 'yuv420p', ...big, '-c:a', 'aac', '-b:a', '256k', '-ar', '48000', '-movflags', '+faststart', '-f', 'mp4', part], { windowsHide: true });
    let err = ''; p.stderr.on('data', (d) => { err += d; });
    const feed = progressParser((b) => { if (b.outTimeSec) onPct(Math.min(1, b.outTimeSec / c.duration)); }); p.stdout.on('data', (d) => feed(String(d)));
    const stop = () => p.kill(); if (deps.signal) deps.signal.addEventListener('abort', stop, { once: true });
    p.on('error', reject);
    p.on('close', (code) => { if (deps.signal) deps.signal.removeEventListener('abort', stop); if (code !== 0) { fs.rmSync(part, { force: true }); return reject(deps.signal && deps.signal.aborted ? Object.assign(new Error('Cancelled'), { cancelled: true }) : new Error(`Couldn’t convert ${c.name}: ${err.trim().split('\n').pop()}`)); } fs.renameSync(part, to); resolve(); });
  });
}

/** The whole run. request: a change to make to the last version; where: { seq, seconds } when he pointed at a spot. */
async function runVideo(project, deps, { request = '', where = null, plain = false } = {}) {
  const { onStage, signal } = deps, type = project.data.type, levels = Flair.levelsFor(type, project.data.levels, deps.levels), style = Flair.tune(styleFor(type, deps.styles), levels);
  const m = await analyse(project, deps);
  const kit = deps.kit || [];
  const ctx = { clips: m.footage, type, levels };
  const text = P.material({ project: project.data.name, type, style, clips: m.footage, stills: m.stills.filter((s) => ['images', 'graphics'].includes(s.kind)), sounds: m.sounds, sync: m.sync, kit, brief: project.brief(), levels: Flair.describe(levels) });
  onStage('decide', 5, '');
  const prev = project.data.version ? project.cacheRead(path.join('plans', `v${project.data.version}.json`)) : null;
  let raw = null, plan;
  if (plain || !deps.claude) plan = P.plainPlan(ctx);
  else {
    let got = 0; const onText = (t) => { got += t.length; onStage('decide', Math.min(95, 10 + got / 160), ''); };
    let prompt;
    if (request && prev && prev.raw) prompt = P.revisePrompt(text, prev.raw, request, spot(prev, where, m.footage));
    else prompt = P.planPrompt(text) + (request ? `\n\nAlso, he asked: """${request}"""` : '');
    plan = await deps.claude.json({ system: P.SYSTEM, content: prompt, effort: 'high', maxTokens: 64000, signal, onText }, (j) => { const c = P.checkPlan(j, ctx); raw = j; return c; });
  }
  onStage('decide', 100, '');
  const v = project.data.version + 1;
  const { frameFor } = require('./build');
  const F = frameFor(type, m.footage, plan.sequences.flatMap((q) => q.items));
  onStage('gather', 0, '');
  const assets = await gather({ project, assets: plan.assets, previous: prev ? prev.assets : [], frame: F, claude: plain ? null : deps.claude, page: deps.page, kit, stills: m.stills, clips: m.clips, slow: !!project.data.slow, webClips: deps.ytdlp && (async () => new Clips({ tools: await deps.ytdlp(), ffmpeg: deps.ffmpeg, ffprobe: deps.ffprobe, caps: deps.caps, signal })), ffprobe: deps.ffprobe, ffmpeg: deps.ffmpeg, signal, onStep: (i, n, l) => onStage('gather', (i / n) * 100, l) });
  onStage('gather', 100, '');

  onStage('build', 10, '');
  // kit items used in this video are copied in, so the folder is the whole package
  const local = kit.map((k) => ({ ...k })), took = new Set();
  const take = (k) => { if (took.has(k.rel)) return; took.add(k.rel); const to = project.path(k.type === 'music' ? 'music' : 'sfx', k.name); if (!fs.existsSync(to)) fs.copyFileSync(k.file, to); k.file = to; };
  const white = plan.sequences.some((q) => q.items.some((i) => (i.fx || []).some((x) => x.type === 'flash'))) ? cards.white({ W: F.w, H: F.h, out: project.path('graphics', 'White.png') }) : null;
  const multi = plan.sequences.length > 1;
  const sequences = plan.sequences.map((q, i) => buildSequence({ plan, seq: q, index: i, name: `${project.data.name}${multi ? ` ${i + 1} ${q.name}` : ''} v${v}`, type, style, clips: m.footage, assets: multi ? assets.map((a) => ({ ...a })) : assets, sync: m.sync, kit: local, white, extras: { general: i ? [] : [...m.general, ...missingKit(plan, local)] } }));
  for (const q of sequences) for (const t of q.audio) for (const c of t) if (c.media.rel && c.media.type && ['music', 'sfx'].includes(c.media.type)) { take(c.media); c.file = c.media.file; }

  const bins = binsFor(m, assets, local.filter((k) => took.has(k.rel)), white);
  const name = `${project.data.name} v${v}`, xmlFile = project.path('project', `${name} (timeline).xml`);
  fs.writeFileSync(xmlFile, toXml({ project: project.data.name, sequences, bins, platform: process.platform }));
  const needs = sequences.flatMap((q) => q.needs);
  // Premiere's own numbers for every moved picture, so the panel can set them exactly
  const fixes = sequences.flatMap((q) => q.video.flatMap((t, ti) => t.filter((c) => c.motion && !c.motion.from && !c.motion.keys && !c.motion.moves && (c.motion.x || c.motion.y)).map((c) => ({ seq: q.name, track: ti, start: c.start, x: 0.5 + c.motion.x, y: 0.5 + c.motion.y }))));
  const record = { v, levels, held: plan.held, at: new Date().toISOString(), request, raw, summary: plan.summary, notes: plan.notes.map((n) => ({ ...n, text: n.ids.map((id) => { for (const c of m.footage) for (const p of c.phrases || []) if (p.id === id) return p.text; return ''; }).join(' ') })), dropped: plan.dropped, assets, needs, sequences: sequences.map((q) => ({ name: q.name, seconds: q.seconds, frame: q.frame, spans: q.spans })), xml: path.relative(project.dir, xmlFile), fixes };
  project.cacheWrite(path.join('plans', `v${v}.json`), record);
  project.save({ version: v, state: 'ready', needs, summary: plan.summary, cost: Math.round(((project.data.cost || 0) + ((deps.claude && deps.claude.cost) || 0)) * 100) / 100, history: [...project.data.history, { v, at: record.at, request, seconds: sequences.reduce((a, q) => a + q.seconds, 0) }] });
  onStage('build', 100, '');
  return record;
}

function missingKit(plan, kit) {
  const out = [];
  if (plan.sequences.some((q) => q.music.length) && !kit.some((k) => k.type === 'music')) out.push('No music was added: the kit has no tracks marked cleared for YouTube.');
  return out;
}

function binsFor(m, assets, kit, white) {
  const by = (k) => m.clips.filter((c) => c.kind === k);
  const seen = new Set(), uniq = (l) => l.filter((x) => x && !seen.has(x.file) && seen.add(x.file));
  const got = (kinds) => assets.filter((a) => kinds.includes(a.kind)).flatMap((a) => a.files || []);
  return [
    { name: '1 Main cam', items: uniq(by('main')) }, { name: '1 Hero cam', items: uniq(by('hero')) }, { name: '1 Other clips', items: uniq(by('other')) }, { name: '1 Gameplay', items: uniq(by('gameplay')) },
    { name: '2 Articles and quotes', items: uniq(got(['article', 'quote'])) }, { name: '2 Trailers', items: uniq([...by('trailers'), ...got(['trailer'])]) }, { name: '2 Images', items: uniq(got(['image', 'gameplay'])) },
    { name: '3 Graphics', items: uniq([...got(['graphic']), white]) }, { name: '4 Music and sounds', items: uniq(kit) }, { name: 'Placeholders', items: uniq(assets.map((a) => a.placeholder)) },
  ];
}

/** "3:12 in the video, item 14, clip c3, phrases c3.4 to c3.6" for a change request made at a spot. */
function spot(rec, where, clips) {
  if (!where || where.seconds == null) return '';
  const q = rec.sequences.find((s) => s.name === where.seq) || rec.sequences[0], f = where.seconds * q.frame.rate;
  const s = q.spans.find((x) => f >= x.start && f < x.end); if (!s) return `${where.seconds.toFixed(1)} s into "${q.name}"`;
  const said = s.ids.map((id) => { for (const c of clips) for (const p of c.phrases || []) if (p.id === id) return `[${id}] ${p.text}`; return ''; }).join(' ');
  const raw = rec.raw && rec.raw.sequences && rec.raw.sequences.length > 1 ? ` of sequence ${rec.sequences.indexOf(q) + 1}` : '';
  return `${where.seconds.toFixed(1)} s in${raw}: showing ${s.clip || s.asset} at ${(s.in || 0).toFixed(1)} s. ${said}`;
}

module.exports = { runVideo, analyse, STAGES, spot, near };
