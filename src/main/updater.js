'use strict';
/**
 * SE EDIT updates itself every time it opens, before its window appears.
 *
 * It reads manifest.json from the newest GitHub release (written by the release workflow). If that
 * version is newer it downloads it, checks its size and SHA-256, swaps itself and reopens. With no
 * connection it just opens. A public repository needs nothing; a private one needs a read-only GitHub
 * key in Settings. A version that fails to install twice is left alone until the next one.
 */
const fs = require('fs'); const path = require('path'); const crypto = require('crypto'); const { spawn, execFile } = require('child_process'); const { Readable } = require('stream');
const REPO = 'TheLukeler/SE-Edit';

function cmpVersion(a, b) { const p = (v) => String(v).split('.').map((n) => parseInt(n, 10) || 0), x = p(a), y = p(b); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0) ? -1 : 1; return 0; }
function macBundle(execPath) { const m = /^(.*?\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath); return m ? m[1] : null; }
function macBlocker(bundle, access = fs.accessSync) {
  if (!bundle) return 'SE EDIT isn’t running from an app.';
  if (bundle.includes('/AppTranslocation/') || bundle.startsWith('/Volumes/') || /\/Downloads\//.test(bundle)) return 'Move SE EDIT into your Applications folder, then open it again. It can’t update itself from Downloads.';
  try { access(path.dirname(bundle), fs.constants.W_OK); access(bundle, fs.constants.W_OK); } catch (_) { return `SE EDIT can’t replace itself in ${path.dirname(bundle)} (no permission).`; }
  return '';
}
function macSwapScript({ pid, bundle, fresh, log }) {
  const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  return `#!/bin/bash
LOG=${q(log)}
for i in $(seq 1 600); do kill -0 ${pid} 2>/dev/null || break; sleep 0.2; done
OLD=${q(bundle)}
NEW=${q(fresh)}
BAK="$OLD.old-$$"
{
  echo "$(date): updating $OLD"
  if mv "$OLD" "$BAK"; then
    if mv "$NEW" "$OLD"; then rm -rf "$BAK"; xattr -dr com.apple.quarantine "$OLD" 2>/dev/null; echo "$(date): done"
    else echo "$(date): swap failed, putting the old one back"; mv "$BAK" "$OLD"; fi
  else echo "$(date): couldn't move the old app"; fi
} >> "$LOG" 2>&1
open "$OLD"
`;
}

class Updater {
  /** opts: dir, version, platform, execPath, pid, token(), fetch, spawn, unzip, access, quit() */
  constructor(o) { this.o = o; this.fetch = o.fetch || fetch; this.platform = o.platform === 'darwin' ? 'mac' : o.platform === 'win32' ? 'windows' : null; fs.mkdirSync(o.dir, { recursive: true }); }
  tries() { try { return JSON.parse(fs.readFileSync(path.join(this.o.dir, 'tries.json'), 'utf8')); } catch (_) { return {}; } }

  /** { version, asset:{name,sha256,size}, url, headers } of the newest release, or null when this is it. */
  async newest(timeoutMs = 8000) {
    if (!this.platform) return null;
    const token = this.o.token ? this.o.token() : '', sig = AbortSignal.timeout(timeoutMs); let man, url, headers = {};
    if (token) {
      const h = { Authorization: `Bearer ${token}`, 'User-Agent': 'SE-EDIT', Accept: 'application/vnd.github+json' };
      const r = await this.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: h, signal: sig });
      if (r.status === 401 || r.status === 403 || r.status === 404) throw new Error('GitHub turned the update check away. Check the update key in Settings.'); if (!r.ok) throw new Error(`GitHub answered ${r.status}.`);
      const rel = await r.json(), as = (n) => (rel.assets || []).find((a) => a.name === n); if (!as('manifest.json')) throw new Error('The newest release has no manifest.');
      headers = { ...h, Accept: 'application/octet-stream' };
      man = await (await this.fetch(as('manifest.json').url, { headers, signal: sig })).json(); const a = man.assets[this.platform]; url = a && as(a.name) && as(a.name).url;
    } else {
      const r = await this.fetch(`https://github.com/${REPO}/releases/latest/download/manifest.json`, { headers: { 'User-Agent': 'SE-EDIT', 'Cache-Control': 'no-cache' }, signal: sig });
      if (r.status === 404) throw new Error('The update page can’t be read. If the repository is private, add an update key in Settings.'); if (!r.ok) throw new Error(`GitHub answered ${r.status}.`);
      man = await r.json(); const a = man.assets && man.assets[this.platform]; url = a && `https://github.com/${REPO}/releases/download/v${man.version}/${a.name}`;
    }
    if (!/^\d+\.\d+\.\d+$/.test(man.version || '')) throw new Error('The update’s version couldn’t be read.');
    if (cmpVersion(man.version, this.o.version) <= 0) { this.clean(''); return null; }
    const asset = man.assets[this.platform]; if (!url || !/^[0-9a-f]{64}$/.test(asset.sha256 || '')) throw new Error('The update is missing a file or its checksum.');
    return { version: man.version, asset, url, headers };
  }

  clean(keep) { try { for (const n of fs.readdirSync(this.o.dir)) if (n !== keep && !['update.log', 'tries.json'].includes(n)) fs.rmSync(path.join(this.o.dir, n), { recursive: true, force: true }); } catch (_) {} }

  async download(info, onPct = () => {}, signal) {
    const file = path.join(this.o.dir, `SE-EDIT-${info.version}${this.platform === 'mac' ? '.zip' : '-Setup.exe'}`); this.clean(path.basename(file));
    if (fs.existsSync(file) && await sha(file) === info.asset.sha256) return file;
    const ctrl = new AbortController(); let t; const poke = () => { clearTimeout(t); t = setTimeout(() => ctrl.abort(), 45000); }; poke(); if (signal) signal.addEventListener('abort', () => ctrl.abort(), { once: true });
    const part = `${file}.part`;
    try {
      const r = await this.fetch(info.url, { headers: info.headers, signal: ctrl.signal }); if (!r.ok || !r.body) throw new Error(`GitHub answered ${r.status} for the update.`);
      const h = crypto.createHash('sha256'); let got = 0;
      await new Promise((ok, no) => { const w = fs.createWriteStream(part), s = Readable.fromWeb(r.body); s.on('data', (d) => { poke(); h.update(d); got += d.length; onPct(Math.floor((got / info.asset.size) * 100)); }); s.on('error', no); w.on('error', no); w.on('finish', ok); s.pipe(w); });
      if (got !== info.asset.size || h.digest('hex') !== info.asset.sha256) throw new Error('The update didn’t download correctly.');
      fs.renameSync(part, file); return file;
    } catch (e) { fs.rmSync(part, { force: true }); throw e.name === 'AbortError' ? new Error(signal && signal.aborted ? 'Skipped' : 'The update download stalled.') : e; } finally { clearTimeout(t); }
  }

  async install(file, version) {
    const tr = this.tries(); if ((tr[version] || 0) >= 2) throw new Error(`Version ${version} didn’t install after two tries.`);
    const run = this.o.spawn || spawn;
    if (this.platform === 'windows') { this._mark(version); await started(run(file, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore', windowsHide: true })); setTimeout(() => this.o.quit(), 300); return; }
    const bundle = macBundle(this.o.execPath), why = macBlocker(bundle, this.o.access); if (why) throw new Error(why);
    this._mark(version);
    const dir = path.join(this.o.dir, `mac-${version}`); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
    await (this.o.unzip || ditto)(['-x', '-k', file, dir]); const app = fs.readdirSync(dir).find((n) => n.endsWith('.app')); if (!app) throw new Error('The update has no app in it.');
    const fresh = path.join(path.dirname(bundle), `.${path.basename(bundle)}.new-${version}`); fs.rmSync(fresh, { recursive: true, force: true });
    try { fs.renameSync(path.join(dir, app), fresh); } catch (e) { if (e.code !== 'EXDEV') throw e; await ditto([path.join(dir, app), fresh]); }
    const script = path.join(this.o.dir, 'swap.sh'); fs.writeFileSync(script, macSwapScript({ pid: this.o.pid, bundle, fresh, log: path.join(this.o.dir, 'update.log') }), { mode: 0o755 });
    await started(run('/bin/bash', [script], { detached: true, stdio: 'ignore' })); setTimeout(() => this.o.quit(), 300);
  }
  _mark(v) { fs.writeFileSync(path.join(this.o.dir, 'tries.json'), JSON.stringify({ [v]: (this.tries()[v] || 0) + 1 })); }
}
async function started(p) { if (p && p.once) await new Promise((ok, no) => { p.once('spawn', ok); p.once('error', (e) => no(new Error(`The update couldn’t start (${e.code || e.message}).`))); }); if (p && p.unref) p.unref(); }
function sha(f) { return new Promise((ok, no) => { const h = crypto.createHash('sha256'); fs.createReadStream(f).on('data', (d) => h.update(d)).on('error', no).on('end', () => ok(h.digest('hex'))); }); }
function ditto(args) { return new Promise((ok, no) => execFile('/usr/bin/ditto', args, (e) => (e ? no(new Error(`Couldn’t unpack the update: ${e.message}`)) : ok()))); }
module.exports = { Updater, cmpVersion, macBundle, macBlocker, macSwapScript, REPO };
