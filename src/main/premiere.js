'use strict';
// Finds and opens Premiere, and keeps SE EDIT's panel installed and at the app's own version.
const fs = require('fs'); const os = require('os'); const path = require('path'); const { spawn, execFileSync } = require('child_process');
const WIN = process.platform === 'win32', ID = 'com.stephensentertainment.seedit';

function find() {
  const out = [];
  const roots = WIN ? [process.env.ProgramFiles || 'C:\\Program Files', 'D:\\Program Files'].map((r) => path.join(r, 'Adobe')) : ['/Applications'];
  for (const r of roots) { let l = []; try { l = fs.readdirSync(r); } catch (_) { continue; }
    for (const n of l) { if (!/^Adobe Premiere/i.test(n) || /elements|rush/i.test(n)) continue; const d = path.join(r, n); let in_ = []; try { in_ = fs.readdirSync(d); } catch (_) { continue; }
      const e = WIN ? in_.find((x) => /^Adobe Premiere.*\.exe$/i.test(x) && !/headless|crash|helper/i.test(x)) : n.endsWith('.app') ? '' : in_.find((x) => /^Adobe Premiere.*\.app$/i.test(x));
      if (e != null) out.push({ name: n.replace(/\.app$/, ''), path: e ? path.join(d, e) : d, beta: /beta/i.test(n), year: Number((/20\d\d/.exec(n) || [0])[0]) }); } }
  return out.sort((a, b) => a.beta - b.beta || b.year - a.year);
}
function open(app) { const p = WIN ? spawn(app.path, [], { detached: true, stdio: 'ignore', cwd: path.dirname(app.path) }) : spawn('/usr/bin/open', ['-a', app.path], { detached: true, stdio: 'ignore' }); p.on('error', () => {}); p.unref(); }

const target = () => (WIN ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Adobe', 'CEP', 'extensions', ID) : path.join(os.homedir(), 'Library', 'Application Support', 'Adobe', 'CEP', 'extensions', ID));
const versionIn = (d) => { try { return /ExtensionBundleVersion="([^"]+)"/.exec(fs.readFileSync(path.join(d, 'CSXS', 'manifest.xml'), 'utf8'))[1]; } catch (_) { return ''; } };

/** Copies the signed panel into Adobe's own folder for this person. Needs no administrator and no Adobe account. */
function installPanel(from, to = target()) {
  const want = versionIn(from), have = versionIn(to); if (!want) return { ok: false, error: 'The panel isn’t in this copy of the app.' };
  if (want === have) return { ok: true, version: have, changed: false };
  const fresh = `${to}.new`; fs.rmSync(fresh, { recursive: true, force: true }); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.cpSync(from, fresh, { recursive: true });
  try { fs.rmSync(to, { recursive: true, force: true }); fs.renameSync(fresh, to); } catch (e) { fs.rmSync(fresh, { recursive: true, force: true }); return { ok: !!have, version: have, changed: false, error: 'Close Premiere so the panel can update, then reopen SE EDIT.' }; }
  return { ok: true, version: want, changed: true };
}
/** Only when Luke presses "Panel doesn't show": lets Premiere load panels it can't verify. Adobe's own developer setting, for this user only. */
function allowUnverified() {
  for (const v of [11, 12, 13]) { if (WIN) execFileSync('reg', ['add', `HKCU\\Software\\Adobe\\CSXS.${v}`, '/v', 'PlayerDebugMode', '/t', 'REG_SZ', '/d', '1', '/f'], { windowsHide: true }); else execFileSync('/usr/bin/defaults', ['write', `com.adobe.CSXS.${v}`, 'PlayerDebugMode', '1']); }
}
/** H.264 export presets on this computer: [{name, path, own}], best first. */
function presets(apps = find()) {
  const out = new Map(), add = (d, own, depth = 5) => { let l = []; try { l = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; } for (const e of l) { const f = path.join(d, e.name); if (e.isDirectory()) { if (depth > 0) add(f, own, depth - 1); } else if (/\.epr$/i.test(e.name) && (own || /h\.?264|48323634/i.test(f))) { const name = e.name.replace(/\.epr$/i, ''); if (!out.has(name)) out.set(name, { name, path: f, own }); } } };
  const docs = path.join(os.homedir(), 'Documents', 'Adobe'), cloud = process.env.OneDrive && path.join(process.env.OneDrive, 'Documents', 'Adobe');
  for (const d of [docs, cloud].filter(Boolean)) { add(path.join(d, 'Adobe Media Encoder'), true, 3); add(path.join(d, 'Common', 'Assets'), true, 3); }
  for (const a of apps) { const root = WIN ? path.dirname(a.path) : path.join(a.path, 'Contents'); add(path.join(root, 'Settings', 'IngestPresets', 'Transcode'), false, 1); add(path.join(root, 'MediaIO', 'systempresets'), false, 3); }
  const rank = (p) => (/match source.*h\.?264.*high/i.test(p.name) ? 0 : /match source.*high/i.test(p.name) ? 1 : /match source/i.test(p.name) ? 2 : 3);
  return [...out.values()].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}
/** The chosen preset, or the best "match source" one. Never guesses a fixed-size preset. */
function pickPreset(chosen, list = presets()) { if (chosen && fs.existsSync(chosen)) return chosen; const p = list.find((x) => /match source/i.test(x.name) && !/low|medium/i.test(x.name)); return p ? p.path : ''; }
/** For the phone preview: the lightest "match source" preset, since it's made small afterwards. */
function previewPreset(chosen, list = presets()) { const p = list.find((x) => /match source/i.test(x.name) && /low/i.test(x.name)) || list.find((x) => /match source/i.test(x.name) && /medium/i.test(x.name)); return p ? p.path : pickPreset(chosen, list); }
module.exports = { previewPreset, presets, pickPreset, find, open, installPanel, allowUnverified, target, versionIn };
