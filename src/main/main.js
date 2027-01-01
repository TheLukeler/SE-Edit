'use strict';
// SE EDIT: the app. Checks for an update, then opens the window; runs one video at a time.
const { app, BrowserWindow, ipcMain, dialog, shell, session, safeStorage, Notification, powerSaveBlocker, powerMonitor, Menu } = require('electron');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { Project, TYPES, importMedia, setRole } = require('../core/project');
const { runVideo, STAGES } = require('../core/runner');
const { Claude } = require('../core/claude'); const { Kit } = require('../core/kit'); const { STYLES, NUMS, styleFor } = require('../core/styles');
const Flair = require('../core/flair'); const { Clips, speed, SLOW } = require('../core/clips'); const { finish, standIns, STAGES: FINISH } = require('../core/finish');
const { FaceDetector } = require('../core/faces'); const { detect } = require('../core/caps');
const { ArticleBrowser } = require('./browser'); const { Tools } = require('./tools'); const { Updater } = require('./updater'); const { Bridge } = require('./bridge'); const premiere = require('./premiere'); const { Phone } = require('./phone'); const { decode, shrink } = require('../core/hq'); const { probe } = require('../core/media'); const crypto = require('crypto');

const MAC = process.platform === 'darwin', EXE = process.platform === 'win32' ? '.exe' : '', DEV = !app.isPackaged, TEST = process.argv.includes('--self-test');
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
const unpacked = (p) => p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
const res = (...p) => (DEV ? path.join(__dirname, '..', '..', 'vendor', ...p) : path.join(process.resourcesPath, ...p));

let win = null, phone = null, bridge, tools, kit, browser, updater, quitting = false, project = null, updateNote = '';
let job = null;            // { kind:'run'|'import', dir, stage, label, pct, detail, abort }
let speedAt = null, lastError = null, premiereMsg = '', manual = false, caps = null, model = null;

// ---------------------------------------------------------------- settings
const file = () => path.join(app.getPath('userData'), 'settings.json');
const DEF = { projectsDir: '', kitDir: '', recent: [], roles: {}, styles: {}, model: 'claude-sonnet-5-6', openPremiere: true, preset: '', levels: {}, machine: '', hqDirs: {}, secrets: {} };
let settings = { ...DEF };
const load = () => { try { settings = { ...DEF, ...JSON.parse(fs.readFileSync(file(), 'utf8')) }; } catch (_) {} };
const save = (p) => { Object.assign(settings, p || {}); fs.mkdirSync(path.dirname(file()), { recursive: true }); fs.writeFileSync(`${file()}.tmp`, JSON.stringify(settings, null, 1)); fs.renameSync(`${file()}.tmp`, file()); };
const secret = (k) => { const v = settings.secrets[k]; if (!v) return ''; try { return safeStorage.decryptString(Buffer.from(v, 'base64')); } catch (_) { return ''; } };
const setSecret = (k, v) => { const s = { ...settings.secrets }; if (v) { if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer can’t store keys safely.'); s[k] = safeStorage.encryptString(v).toString('base64'); } else delete s[k]; save({ secrets: s }); };
const projectsDir = () => settings.projectsDir || path.join(app.getPath('videos'), 'SE EDIT'), kitDir = () => settings.kitDir || path.join(app.getPath('documents'), 'SE EDIT Kit');
const ff = (n) => { const b = process.env.SE_FFMPEG_DIR || (DEV ? res('ffmpeg', MAC ? 'mac' : 'win') : res('ffmpeg')), p = path.join(b, n + EXE); return fs.existsSync(p) ? p : n; };
const whisperBin = () => process.env.SE_WHISPER || (DEV ? res('whisper', MAC ? 'mac' : 'win', `whisper-cli${EXE}`) : res('whisper', `whisper-cli${EXE}`));
const log = (m) => { try { fs.appendFileSync(path.join(app.getPath('userData'), 'log.txt'), `${new Date().toISOString()} ${m}\n`); } catch (_) {} };

// ---------------------------------------------------------------- what the window and the panel see
function needsOf(p) { const done = new Set(p.data.done || []), rec = p.data.version ? p.cacheRead(path.join('plans', `v${p.data.version}.json`)) : null; return (p.data.needs || []).map((n) => ({ ...n, done: done.has(n.id), sequence: rec && rec.sequences[n.seq] ? rec.sequences[n.seq].name : '' })); }
let noteCache = { k: '', v: null };
function view(p) {
  const k = `${p.dir}|${p.data.version}`; if (noteCache.k !== k) noteCache = { k, v: p.data.version ? p.cacheRead(path.join('plans', `v${p.data.version}.json`)) : null };
  const r = noteCache.v;
  return { dir: p.dir, folder: path.basename(p.dir), name: p.data.name, type: p.data.type, typeLabel: TYPES[p.data.type], version: p.data.version, brief: p.brief(), cameras: p.data.cameras, imports: (p.data.imports || []).length, needs: needsOf(p), summary: p.data.summary || '', notes: r ? r.notes : [], sequences: r ? r.sequences.map((s) => ({ name: s.name, seconds: s.seconds })) : [], history: p.data.history, levels: Flair.levelsFor(p.data.type, p.data.levels, settings.levels), draftLevels: r ? r.levels : null, slow: !!p.data.slow, standIns: p.data.version ? standIns(p).length : 0, exports: p.data.exports || [], built: fs.existsSync(p.path('project', `${p.data.name}.prproj`)), cost: p.data.cost || 0, phone: phone ? phone.state(p.data.hqId) : { on: false } };
}
function state() {
  return { project: project ? view(project) : null, job: job && { kind: job.kind, dir: job.dir, stage: job.stage, label: job.label, pct: job.pct, detail: job.detail }, error: lastError, premiere: { connected: bridge && bridge.connected(), message: premiereMsg, manual }, recent: settings.recent.filter((d) => fs.existsSync(d)).map((d) => ({ dir: d, name: path.basename(d) })), model: tools.hasModel() ? 'ready' : model ? model : 'missing', hasKey: !!settings.secrets.claude, updateNote };
}
let pushT = null; const push = () => { if (!pushT) pushT = setTimeout(() => { pushT = null; if (win && !win.isDestroyed()) win.webContents.send('state', state()); }, 80); };

function openProject(dir) { if (!Project.is(dir)) throw new Error('That folder isn’t an SE EDIT video.'); project = new Project(dir); lastError = null; manual = false; premiereMsg = ''; save({ recent: [dir, ...settings.recent.filter((d) => d !== dir)].slice(0, 30) }); push(); }
function notify(title, body) { try { if (Notification.isSupported()) { const n = new Notification({ title, body }); n.on('click', () => { if (win) { win.show(); win.focus(); } }); n.show(); } } catch (_) {} const hook = secret('discord'); if (hook) fetch(hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: `**${title}**\n${body}`, allowed_mentions: { parse: [] } }) }).catch((e) => log(`discord: ${e.message}`)); }

// ---------------------------------------------------------------- jobs
async function withJob(kind, fn) {
  if (job) throw new Error('SE EDIT is already working on something.');
  const abort = new AbortController(), p = project; job = { kind, dir: p.dir, stage: '', label: '', pct: 0, detail: '', abort }; lastError = null; push();
  const awake = powerSaveBlocker.start('prevent-app-suspension');
  try { return await fn(p, abort.signal); } catch (e) { if (!e.cancelled) { log(`${kind}: ${e.stack || e.message}`); lastError = { kind, message: e.message }; if (kind === 'run') notify('SE EDIT stopped', `${p.data.name}: ${e.message}`); } return null; } finally { powerSaveBlocker.stop(awake); job = null; push(); }
}
const makeClaude = () => { const key = secret('claude'); return key ? new Claude({ key, model: settings.model, log }) : null; };

function startRun({ request = '', where = null, plain = false } = {}) {
  return withJob('run', async (p, signal) => {
    premiereMsg = ''; manual = false; if (!caps) caps = await detect(ff('ffmpeg'));
    if (!kit.items.length) await kit.scan({ ffprobe: ff('ffprobe'), ffmpeg: ff('ffmpeg') });
    const rec = await runVideo(p, {
      ffmpeg: ff('ffmpeg'), ffprobe: ff('ffprobe'), caps, claude: plain ? null : makeClaude(), signal, log,
      whisper: { bin: whisperBin(), model: () => tools.model((x) => { job.detail = `Getting the speech model, once: ${Math.round(x)}%`; push(); }, signal) },
      faces: () => FaceDetector.create({ modelPath: unpacked(path.join(__dirname, '..', '..', 'assets', 'models', 'face_detection_yunet_2023mar.onnx')) }),
      kit: kit.usable(), styles: settings.styles, levels: settings.levels, page: browser, ytdlp: () => tools.ytdlp(ff('ffmpeg')),
      onStage: (s, pct, detail) => { if (!job) return; job.stage = s; job.label = STAGES.find((x) => x[0] === s)[1]; job.pct = Math.round(pct); job.detail = detail || ''; push(); },
    }, { request, where, plain });
    browser.close();
    if (project && project.dir === p.dir) project = new Project(p.dir);
    const open = rec.needs.length, mins = Math.round(rec.sequences.reduce((a, s) => a + s.seconds, 0) / 6) / 10;
    notify('Draft ready', `${p.data.name}, version ${rec.v}: ${mins} min, ${open} thing${open === 1 ? '' : 's'} to look at.`);
    if ((settings.openPremiere || phone.on()) && !TEST) toPremiere(p, rec);
    return rec;
  });
}

/** The video's own id for HQ, and where it lives on this computer. */
function hqId(p) { if (!p.data.hqId) p.save({ hqId: crypto.randomBytes(9).toString('base64url').replace(/^[-_]/, 'a') }); if (settings.hqDirs[p.data.hqId] !== p.dir) save({ hqDirs: { ...settings.hqDirs, [p.data.hqId]: p.dir } }); return p.data.hqId; }
/** Premiere exports what's in the timeline, it's made small, and it goes to HQ in the background. Never counts as the draft failing. */
function startPreview() {
  if (!phone.on() || job || !project || !project.data.version) return null;
  return withJob('preview', async (p, signal) => {
    const say = (pct, detail) => { if (job) { job.label = 'Making the phone preview'; job.pct = Math.round(pct); job.detail = detail || ''; push(); } }, made = []; say(0, 'Premiere is busy until it’s done.');
    try {
      const rec = p.cacheRead(path.join('plans', `v${p.data.version}.json`)), preset = premiere.previewPreset(settings.preset), prproj = p.path('project', `${p.data.name}.prproj`), id = hqId(p); if (!preset) throw new Error('No H.264 export preset was found for the phone preview. Pick one in Settings.');
      for (const [i, s] of rec.sequences.entries()) {
        const big = path.join(phone.dir, 'export.mp4'), to = phone.file(); fs.rmSync(big, { force: true });
        try { const r = await bridge.ask({ type: 'export', prproj, sequence: s.name, out: big, preset }, { signal }); if (!r.ok) throw new Error(r.error || 'Premiere couldn’t export the preview.'); say(((i + 0.7) / rec.sequences.length) * 100, 'Making it small'); await shrink(ff('ffmpeg'), big, to, { signal }); } finally { fs.rmSync(big, { force: true }); }
        made.push({ file: to, name: s.name, seconds: (await probe(ff('ffprobe'), to)).duration }); say(((i + 1) / rec.sequences.length) * 100);
      }
      const open = needsOf(p).filter((n) => !n.done); phone.queue({ project: id, title: p.data.name, kind: TYPES[p.data.type], version: p.data.version, summary: p.data.summary || '', open: open.length, missing: open.filter((n) => n.kind === 'missing').length }, made);
    } catch (e) { for (const m of made) fs.rmSync(m.file, { force: true }); phone.note = e.cancelled ? '' : e.message; if (!e.cancelled) log(`preview: ${e.message}`); phone.answered('done', `The new draft is on the laptop, but there’s no preview: ${e.cancelled ? 'it was stopped' : e.message}`); }
  });
}
/** Something Luke asked for on his phone. */
async function fromPhone(a) {
  const dir = settings.hqDirs[a.project]; if (!dir || !Project.is(dir)) return phone.answered('failed', 'That video’s folder isn’t on the laptop any more.');
  if (!project || path.resolve(project.dir) !== path.resolve(dir)) openProject(dir);
  if (project.data.version !== a.version) return phone.answered('failed', `There’s a newer draft on the laptop (version ${project.data.version}). Send it to your phone from SE EDIT.`);
  if (a.kind === 'approve') { const r = await startFinish(); if (!r) return phone.answered('failed', lastError ? lastError.message : 'It was stopped on the laptop.'); const warn = r.made.filter((m) => m.warn).map((m) => m.warn).join('. '); return phone.answered('done', `Exported to 6 Exports: ${r.made.map((m) => path.basename(m.file)).join(', ')}.${warn ? ` Check it: ${warn}.` : ''}`); }
  if (!settings.secrets.claude) return phone.answered('failed', 'Changes need a Claude key in SE EDIT’s Settings.');
  const r = await startRun({ request: a.text, where: a.seconds != null && a.name ? { seq: a.name, seconds: a.seconds } : null }); if (!r) phone.answered('failed', lastError ? lastError.message : 'It was stopped on the laptop.');
}
let awake = null;
/** While a draft waits for Luke, a plugged-in laptop stays awake so the phone can reach it (12 hours at most). */
function stayAwake() { const want = phone.on() && phone.sentAt && Date.now() - phone.sentAt < 12 * 3600000 && !powerMonitor.isOnBatteryPower(); if (want && awake == null) awake = powerSaveBlocker.start('prevent-app-suspension'); else if (!want && awake != null) { powerSaveBlocker.stop(awake); awake = null; } }

/** Approve: full quality for what's in the timeline, swap, check, export. Needs Premiere, so it's opened if it isn't. */
function startFinish(sequence) {
  return withJob('finish', async (p, signal) => {
    premiereMsg = ''; manual = false; const key = { full: FINISH[0][1], swap: FINISH[1][1], export: FINISH[2][1] };
    if (!bridge.connected()) { const apps = premiere.find(); if (!apps.length) throw new Error('Premiere wasn’t found on this computer.'); premiere.open(apps[0]); job.label = 'Opening Premiere'; push(); }
    const r = await finish(p, {
      ask: (j) => bridge.ask(j, { signal }), signal, ffprobe: ff('ffprobe'), preset: () => premiere.pickPreset(settings.preset), wait: (ms) => new Promise((ok) => { const t = setTimeout(ok, ms); signal.addEventListener('abort', () => { clearTimeout(t); ok(); }, { once: true }); }),
      clips: async () => { if (!caps) caps = await detect(ff('ffmpeg')); return new Clips({ tools: await tools.ytdlp(ff('ffmpeg')), ffmpeg: ff('ffmpeg'), ffprobe: ff('ffprobe'), caps, signal }); },
      onStage: (s, pct, detail) => { if (!job) return; job.stage = s; job.label = key[s]; job.pct = Math.round(pct); job.detail = detail || ''; push(); },
    }, { sequence });
    if (project && project.dir === p.dir) project = new Project(p.dir);
    const warn = r.made.filter((m) => m.warn).map((m) => m.warn).join('. '); premiereMsg = warn ? `Exported, but ${warn}.` : ''; notify('Final video exported', `${p.data.name}: ${r.made.map((m) => path.basename(m.file)).join(', ')}${warn ? `. Check it: ${warn}` : ''}`); return r;
  });
}
function approve({ sequence, sure }) {
  if (job) return { error: 'SE EDIT is still working.' }; if (!project || !project.data.version) return { error: 'There’s no draft yet.' };
  const open = needsOf(project).filter((n) => !n.done && (!sequence || n.sequence === sequence)), gone = open.filter((n) => n.kind === 'missing').length;
  if (open.length && !sure) return { confirm: `${open.length} thing${open.length === 1 ? ' is' : 's are'} still unticked${gone ? `, and ${gone} placeholder${gone === 1 ? '' : 's'} may still be showing` : ''}. Press again to export anyway.` };
  startFinish(sequence); return { ok: true };
}

let waitT = null;
function toPremiere(p, rec) {
  rec = rec || p.cacheRead(path.join('plans', `v${p.data.version}.json`)); if (!rec) return;
  bridge.give({ type: 'build', xml: path.join(p.dir, rec.xml), prproj: p.path('project', `${p.data.name}.prproj`), sequences: rec.sequences.map((s) => s.name), fixes: rec.fixes || [] });
  manual = false; const apps = premiere.find();
  if (!bridge.connected()) { if (!apps.length) { premiereMsg = 'Premiere wasn’t found on this computer.'; manual = true; push(); return; } premiereMsg = `Opening ${apps[0].name}…`; premiere.open(apps[0]); } else premiereMsg = 'Building the project in Premiere…';
  clearTimeout(waitT); waitT = setTimeout(() => { if (bridge.job) { manual = true; premiereMsg = bridge.job.taken ? 'Premiere is still building. If nothing appears, bring it in by hand.' : 'The SE EDIT panel hasn’t answered yet.'; if (!bridge.job.taken) phone.answered('failed', 'The new draft is ready on the laptop, but Premiere isn’t answering, so there’s no preview.'); push(); } }, 100000); push();
}

const bridgeOn = {
  state: () => { const p = project; if (!p) return { name: '', version: 0, needs: [], open: 0 }; const n = needsOf(p); return { name: p.data.name, version: p.data.version, needs: n, standIns: project.data.version ? standIns(project).length : 0, open: n.filter((x) => !x.done).length, running: !!job, stage: job ? job.label || 'Working' : '', pct: job ? job.pct : 0, detail: job ? job.detail : '', error: !job && lastError ? lastError.message : '' }; },
  result: (b) => { clearTimeout(waitT); if (b.ok) { premiereMsg = 'The project is open in Premiere.'; manual = false; notify('Ready in Premiere', project ? project.data.name : ''); if (b.ok) setTimeout(startPreview, 1500); } else { premiereMsg = b.error || 'Premiere couldn’t build the project.'; manual = true; log(`premiere: ${b.error}`); phone.answered('failed', `The new draft is ready on the laptop, but Premiere couldn’t open it: ${premiereMsg}`); } push(); },
  approve: async (b) => { if (b.path) { const dir = path.dirname(path.dirname(b.path)); if (Project.is(dir) && !job && (!project || path.resolve(dir) !== path.resolve(project.dir))) openProject(dir); } if (!b.seq) return { error: 'Click the timeline you want to export first.' }; return approve({ sequence: b.seq, sure: b.sure }); },
  done: (id, on) => { if (!project) return {}; const s = new Set(project.data.done || []); if (on) s.add(id); else s.delete(id); project.save({ done: [...s] }); push(); return { ok: true }; },
  change: async (b) => {
    if (job) return { error: 'SE EDIT is still working.' }; const text = String(b.text || '').trim().slice(0, 4000); if (!text) return { error: 'Say what should change.' };
    if (b.path) { const dir = path.dirname(path.dirname(b.path)); if (Project.is(dir) && (!project || path.resolve(dir) !== path.resolve(project.dir))) openProject(dir); }
    if (!project || !project.data.version) return { error: 'Open the video in the SE EDIT app first.' }; if (!settings.secrets.claude) return { error: 'Changes need a Claude key. Add it in the app’s Settings.' };
    if (b.always) learn(project.data.type, text);
    startRun({ request: text, where: b.where && b.where.seconds != null ? b.where : null }); return { ok: true };
  },
};
function learn(type, text) { const own = settings.styles[type] || {}; save({ styles: { ...settings.styles, [type]: { ...own, learned: [...(own.learned || []), text].slice(-40) } } }); }

// ---------------------------------------------------------------- the window's requests
const handlers = {
  init: () => ({ ...state(), version: app.getVersion(), platform: process.platform, types: TYPES, settings: pub(), styles: Object.fromEntries(Object.keys(STYLES).map((k) => [k, styleFor(k, settings.styles)])), nums: NUMS, sliders: Flair.SLIDERS, levelNames: Flair.LEVELS, levelDefaults: Object.fromEntries(Object.keys(TYPES).map((k) => [k, Flair.levelsFor(k, null, settings.levels)])), stages: STAGES, premiereApps: premiere.find().map((a) => a.name), panel: premiere.versionIn(premiere.target()) }),
  'project:create': ({ name, type, levels, slow }) => { if (!String(name || '').trim()) throw new Error('Give the video a name.'); if (job) throw new Error('Wait for the current job to finish.'); fs.mkdirSync(projectsDir(), { recursive: true }); openProject(Project.create(projectsDir(), { name, type }).dir); project.save({ levels: Flair.levelsFor(type, levels, settings.levels), slow: !!slow }); push(); return state(); },
  'project:open': async (dir) => { if (job) throw new Error('Wait for the current job to finish.'); if (!dir) { const r = await dialog.showOpenDialog(win, { title: 'Open a video’s folder', defaultPath: projectsDir(), properties: ['openDirectory'] }); if (r.canceled) return state(); dir = r.filePaths[0]; } openProject(dir); return state(); },
  'project:type': (t) => { if (project && TYPES[t] && !job) project.save({ type: t, levels: Flair.levelsFor(t, null, settings.levels) }); push(); },
  'project:reveal': (k) => shell.openPath(k ? project.path(k) : project.dir),
  levels: (l) => { if (project && !job) { project.save({ levels: Flair.levelsFor(project.data.type, l, settings.levels) }); push(); } },
  'levels:default': ({ type, levels }) => { if (TYPES[type]) save({ levels: { ...settings.levels, [type]: Flair.levelsFor(type, levels) } }); return Flair.levelsFor(type, null, settings.levels); },
  slow: (on) => { if (project && !job) { project.save({ slow: !!on }); push(); } },
  speed: async () => { if (!speedAt || Date.now() - speedAt.at > 600000) speedAt = { at: Date.now(), mbps: await speed() }; return { mbps: speedAt.mbps, slow: speedAt.mbps != null && speedAt.mbps < SLOW }; },
  approve: ({ sure }) => approve({ sure }),
  preview: () => { if (job) throw new Error('SE EDIT is still working.'); if (!bridge.connected()) throw new Error('Open Premiere first, so it can export the preview.'); startPreview(); },
  'hq:check': async () => { const q = phone.hq(); if (!q) throw new Error('No HQ code saved.'); await q.hello(); phone.note = ''; phone.upload(); push(); return true; },
  presets: () => ({ list: premiere.presets().map(({ name, path: p, own }) => ({ name, path: p, own })), using: premiere.pickPreset(settings.preset) }),
  'export:reveal': (f) => { const p = path.join(project.dir, f); if (fs.existsSync(p)) shell.showItemInFolder(p); },
  brief: (t) => { if (project) project.setBrief(t); },
  import: async (paths) => { if (!project) throw new Error('Start a video first.'); if (!paths || !paths.length) { const r = await dialog.showOpenDialog(win, { title: 'Choose a camera card or folder', properties: ['openDirectory', 'multiSelections'] }); if (r.canceled) return null; paths = r.filePaths; }
    return withJob('import', async (p, signal) => { job.label = 'Copying'; const r = await importMedia(p, paths, { ffprobe: ff('ffprobe'), roles: settings.roles, signal, onProgress: ({ pct, name }) => { job.pct = Math.round(pct); job.detail = name; push(); } }); return { copied: r.copied, skipped: r.skipped, failed: r.failed }; }); },
  role: ({ key, role }) => { if (!project || job) return; const cams = project.data.cameras; setRole(project, cams, project.data.imports || [], key, role); project.save({ cameras: cams }); save({ roles: { ...settings.roles, [key]: role } }); push(); },
  run: (o) => { if (!project) throw new Error('Start a video first.'); if (o && o.request && o.always) learn(project.data.type, o.request); if (!(o && o.plain) && !settings.secrets.claude) throw new Error('Add your Claude key in Settings first, or make a plain cut.'); startRun(o || {}); return true; },
  cancel: () => { if (job) job.abort.abort(); },
  'need:done': ({ id, done }) => bridgeOn.done(id, done),
  premiere: () => { if (project && project.data.version) toPremiere(project); }, 'premiere:manual': () => { const r = project.cacheRead(path.join('plans', `v${project.data.version}.json`)); shell.showItemInFolder(path.join(project.dir, r.xml)); },
  'panel:repair': async () => { const r = await dialog.showMessageBox(win, { type: 'question', buttons: ['Cancel', 'Allow'], defaultId: 1, cancelId: 0, message: 'Let Premiere load panels it can’t verify?', detail: 'Use this only if Window > Extensions in Premiere has no SE EDIT, or the panel is blank. It turns on Adobe’s developer setting for your user account, which also lets other unverified Adobe panels load.' }); if (r.response !== 1) return false; premiere.allowUnverified(); return true; },
  settings: (p) => { for (const k of ['projectsDir', 'kitDir', 'model', 'openPremiere', 'preset']) if (p && k in p) settings[k] = p[k]; if (p && 'kitDir' in p) kit = new Kit(kitDir(), unpacked(path.join(__dirname, '..', '..', 'assets', 'sounds'))); save(); push(); return pub(); },
  secret: ({ name, value }) => { if (!['claude', 'discord', 'github', 'hq'].includes(name)) return pub(); value = String(value || '').trim(); if (name === 'discord' && value && !/^https:\/\/(\w+\.)?discord(app)?\.com\/api\/webhooks\//.test(value)) throw new Error('That isn’t a Discord webhook link.'); if (name === 'hq' && value && !decode(value)) throw new Error('That isn’t an SE EDIT code from HQ. It starts with SE-EDIT1.'); setSecret(name, value); push(); return pub(); },
  'key:check': async () => { const c = makeClaude(); if (!c) throw new Error('No key saved.'); await c.ask({ content: 'Reply with the word ok.', maxTokens: 1000, effort: 'low' }); return true; },
  style: ({ type, patch }) => { if (!STYLES[type]) return; const own = patch ? { ...(settings.styles[type] || {}), ...patch } : {}; save({ styles: { ...settings.styles, [type]: own } }); return styleFor(type, settings.styles); },
  kit: async () => { await kit.scan({ ffprobe: ff('ffprobe'), ffmpeg: ff('ffmpeg') }); return { dir: kitDir(), items: kit.items.map(({ rel, name, type, tags, cleared, duration, from }) => ({ rel, name, type, tags, cleared, duration, from })) }; },
  'kit:add': async () => { const r = await dialog.showOpenDialog(win, { title: 'Choose folders of music, sounds or graphics', properties: ['openDirectory', 'multiSelections'] }); if (r.canceled) return 0; return kit.add(r.filePaths, os.userInfo().username); },
  'kit:set': ({ rel, patch }) => kit.set(rel, patch),
  pick: async (title) => { const r = await dialog.showOpenDialog(win, { title, properties: ['openDirectory', 'createDirectory'] }); return r.canceled ? '' : r.filePaths[0]; },
  link: (u) => { if (/^https:\/\//.test(u)) shell.openExternal(u); },
  model: async () => { model = 0; push(); try { await tools.model((x) => { if (Math.round(x) !== model) { model = Math.round(x); push(); } }); } finally { model = null; push(); } return true; },
  'update:check': async () => { const n = await updater.newest(); return n ? n.version : ''; },
};
const pub = () => ({ projectsDir: projectsDir(), kitDir: kitDir(), model: settings.model, openPremiere: settings.openPremiere, preset: settings.preset, has: { claude: !!settings.secrets.claude, discord: !!settings.secrets.discord, github: !!settings.secrets.github, hq: !!settings.secrets.hq } });

// ---------------------------------------------------------------- update first, then the window
async function updateFirst() {
  if (DEV || process.env.SE_NO_UPDATE) return false; let s = null;
  try {
    const info = await updater.newest(); if (!info) return false;
    s = new BrowserWindow({ width: 420, height: 190, frame: false, resizable: false, backgroundColor: '#0b0c0f', webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true } });
    await s.loadFile(path.join(__dirname, '..', 'renderer', 'splash.html')); const skip = new AbortController(); ipcMain.once('splash:skip', () => skip.abort()); s.on('closed', () => skip.abort());
    const say = (o) => { if (!s.isDestroyed()) s.webContents.send('splash', o); }; say({ version: info.version, pct: 0 });
    const f = await updater.download(info, (pct) => say({ version: info.version, pct }), skip.signal); say({ version: info.version, pct: 100, installing: true });
    await updater.install(f, info.version); return true;
  } catch (e) { log(`update: ${e.message}`); if (e.message !== 'Skipped' && !/fetch failed|timeout|aborted/i.test(e.message)) updateNote = e.message; if (s && !s.isDestroyed()) setTimeout(() => s.destroy(), 1500); return false; }
}
function createWindow() {
  win = new BrowserWindow({ width: 1180, height: 820, minWidth: 900, minHeight: 620, backgroundColor: '#0b0c0f', title: 'SE EDIT', titleBarStyle: MAC ? 'hiddenInset' : 'default', autoHideMenuBar: true, show: false, webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html')); win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', (e) => { if (job && !quitting) { const r = dialog.showMessageBoxSync(win, { type: 'question', buttons: ['Keep working', 'Stop and quit'], defaultId: 0, cancelId: 0, message: 'SE EDIT is still working.', detail: 'It keeps what it has finished, so it carries on from there next time.' }); if (r === 0) { e.preventDefault(); return; } job.abort.abort(); } });
  win.on('closed', () => { win = null; app.quit(); });
}
app.on('window-all-closed', () => {});
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('before-quit', () => { quitting = true; if (bridge) bridge.stop(); if (phone) phone.stop(); });

app.whenReady().then(async () => {
  if (!DEV || !MAC) Menu.setApplicationMenu(MAC ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null);
  if (MAC === false) app.setAppUserModelId('com.stephensentertainment.seedit');
  load(); tools = new Tools(app.getPath('userData'));
  updater = new Updater({ dir: path.join(app.getPath('userData'), 'updates'), version: app.getVersion(), platform: process.platform, execPath: process.execPath, pid: process.pid, token: () => secret('github'), quit: () => { quitting = true; app.exit(0); } });
  if (!TEST && await updateFirst()) return;
  kit = new Kit(kitDir(), unpacked(path.join(__dirname, '..', '..', 'assets', 'sounds')));
  browser = new ArticleBrowser({ BrowserWindow, session, log }); bridge = new Bridge(bridgeOn, process.env.SE_BRIDGE_DIR ? { dir: process.env.SE_BRIDGE_DIR } : {}); await bridge.start();
  if (!settings.machine) save({ machine: crypto.randomBytes(9).toString('hex') });
  phone = new Phone({ dir: path.join(app.getPath('userData'), 'previews'), code: () => secret('hq'), machine: settings.machine, log, push, act: fromPhone, job: () => (job ? { project: (() => { try { return job.hq || (job.hq = new Project(job.dir).data.hqId); } catch (_) { return null; } })(), text: [job.label || 'Working', job.detail].filter(Boolean).join(': '), pct: job.pct } : null) });
  for (const [k, fn] of Object.entries(handlers)) ipcMain.handle(k, async (_e, a) => { try { return { ok: true, value: await fn(a) }; } catch (e) { log(`${k}: ${e.message}`); return { ok: false, error: e.message }; } });
  if (!TEST) { try { const r = premiere.installPanel(DEV ? res('panel') : res('panel')); if (r.error) { premiereMsg = r.error; log(`panel: ${r.error}`); } } catch (e) { log(`panel: ${e.message}`); } }
  if (TEST) return require('./selftest')({ app, browser, bridge, tools, kit, settings, save, createWindow, getWin: () => win, handlers, startRun, setProject: (d) => openProject(d) });
  if (settings.recent[0] && Project.is(settings.recent[0])) { try { project = new Project(settings.recent[0]); } catch (_) {} }
  createWindow(); setInterval(push, 4000); phone.start(); setInterval(stayAwake, 30000);
});

