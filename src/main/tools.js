'use strict';
// Things too big or too quick to go stale to ship inside the app: the speech model, and the YouTube downloader.
const fs = require('fs'); const path = require('path'); const { Readable } = require('stream'); const { execFile, execFileSync } = require('child_process');
const WIN = process.platform === 'win32', EXE = WIN ? '.exe' : '';
const MODEL = { name: 'ggml-large-v3-turbo-q5_0.bin', url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin', min: 500e6 };

async function download(url, to, onPct = () => {}, signal) {
  fs.mkdirSync(path.dirname(to), { recursive: true }); const part = `${to}.part`; let have = 0; try { have = fs.statSync(part).size; } catch (_) {}
  let res; try { res = await fetch(url, { signal, headers: have ? { Range: `bytes=${have}-` } : {} }); } catch (e) { if (signal && signal.aborted) throw Object.assign(new Error('Cancelled'), { cancelled: true }); throw new Error(`Couldn’t download ${path.basename(to)}. Check the internet connection.`); }
  if (res.status === 416) { fs.rmSync(part, { force: true }); return download(url, to, onPct, signal); }
  if (!res.ok) throw new Error(`Couldn’t download ${path.basename(to)} (the server said ${res.status}).`);
  if (res.status !== 206) have = 0; const total = have + (Number(res.headers.get('content-length')) || 0); let got = have;
  await new Promise((ok, no) => { const w = fs.createWriteStream(part, { flags: have ? 'a' : 'w' }), r = Readable.fromWeb(res.body); r.on('data', (d) => { got += d.length; if (total) onPct((got / total) * 100); }); r.on('error', no); w.on('error', no); w.on('finish', ok); r.pipe(w); }).catch((e) => { if (signal && signal.aborted) throw Object.assign(new Error('Cancelled'), { cancelled: true }); throw new Error(`The download of ${path.basename(to)} stopped (${e.message}). It carries on from there next time.`); });
  if (total && got !== total) throw new Error(`The download of ${path.basename(to)} was cut short. It carries on from there next time.`);
  fs.renameSync(part, to); return to;
}

class Tools {
  constructor(dir) { this.dir = dir; }
  modelPath() { return path.join(this.dir, 'models', MODEL.name); }
  hasModel() { try { return fs.statSync(this.modelPath()).size > MODEL.min; } catch (_) { return false; } }
  model(onPct, signal) { if (this.hasModel()) return Promise.resolve(this.modelPath()); if (!this._m) this._m = download(MODEL.url, this.modelPath(), onPct, signal).finally(() => { this._m = null; }); return this._m; }
  async ytdlp(ffmpeg) {
    const yt = path.join(this.dir, 'bin', `yt-dlp${EXE}`), deno = path.join(this.dir, 'bin', `deno${EXE}`), rel = 'https://github.com/';
    if (!fs.existsSync(yt)) { await download(`${rel}yt-dlp/yt-dlp/releases/latest/download/${WIN ? 'yt-dlp.exe' : 'yt-dlp_macos'}`, yt); if (!WIN) fs.chmodSync(yt, 0o755); } else await new Promise((r) => execFile(yt, ['-U'], { timeout: 60000, windowsHide: true }, () => r()));
    if (!fs.existsSync(deno)) {
      const zip = path.join(this.dir, 'bin', 'deno.zip'); await download(`${rel}denoland/deno/releases/latest/download/deno-${WIN ? 'x86_64-pc-windows-msvc' : 'aarch64-apple-darwin'}.zip`, zip);
      if (WIN) execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${path.dirname(zip).replace(/'/g, "''")}' -Force`], { windowsHide: true }); else { execFileSync('/usr/bin/ditto', ['-x', '-k', zip, path.dirname(zip)]); fs.chmodSync(deno, 0o755); }
      fs.rmSync(zip, { force: true });
    }
    return { ytdlp: yt, ffmpeg };
  }
}
module.exports = { Tools, MODEL, download };
