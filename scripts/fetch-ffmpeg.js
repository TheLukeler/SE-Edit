'use strict';
// Downloads a Windows ffmpeg build with NVENC, libplacebo (Vulkan) and zscale into vendor/ffmpeg/win,
// so the installer ships with it. Runs as part of `npm run dist:win`. Skips if already present.
//
// Source: BtbN/FFmpeg-Builds (GPL static). Tries the stable release branch first, then master.

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const OUT = path.join(__dirname, '..', 'vendor', 'ffmpeg', 'win');
const BASE = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/';
const CANDIDATES = [
  'ffmpeg-n9.0-latest-win64-gpl-shared-9.0.zip',
  'ffmpeg-n8.1-latest-win64-gpl-shared-8.1.zip',
  'ffmpeg-master-latest-win64-gpl-shared.zip',
];

async function main() {
  if (process.platform !== 'win32') {
    console.log('fetch-ffmpeg: not on Windows, skipping (the Mac version uses Homebrew ffmpeg).');
    return;
  }
  const ffmpeg = path.join(OUT, 'ffmpeg.exe');
  const ffprobe = path.join(OUT, 'ffprobe.exe');
  if (fs.existsSync(ffmpeg) && fs.existsSync(ffprobe) && !process.argv.includes('--force')) {
    console.log('fetch-ffmpeg: already present in vendor/ffmpeg/win');
    return;
  }
  fs.mkdirSync(OUT, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'se-edit-ffmpeg-'));
  const zip = path.join(tmp, 'ffmpeg.zip');
  let ok = false;
  for (const name of CANDIDATES) {
    try {
      console.log(`fetch-ffmpeg: downloading ${name} …`);
      const res = await fetch(BASE + name, { redirect: 'follow' });
      if (!res.ok) { console.log(`  ${res.status}, trying the next build`); continue; }
      fs.writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
      ok = true;
      break;
    } catch (err) {
      console.log(`  ${err.message}, trying the next build`);
    }
  }
  if (!ok) throw new Error('Could not download ffmpeg. Download a "win64-gpl" build from https://github.com/BtbN/FFmpeg-Builds/releases and put ffmpeg.exe and ffprobe.exe in vendor\\ffmpeg\\win.');
  console.log('fetch-ffmpeg: extracting …');
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `Expand-Archive -LiteralPath '${zip}' -DestinationPath '${tmp}' -Force`], { stdio: 'inherit' });
  const find = (dir, file) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { const r = find(p, file); if (r) return r; } else if (e.name.toLowerCase() === file) return p;
    }
    return null;
  };
  for (const f of ['ffmpeg.exe', 'ffprobe.exe']) {
    const src = find(tmp, f);
    if (!src) throw new Error(`${f} not found in the download`);
    fs.copyFileSync(src, path.join(OUT, f));
  }
  // the shared build: both programs use the same libraries, which halves the download
  const bin = path.dirname(find(tmp, 'ffmpeg.exe'));
  for (const n of fs.readdirSync(bin)) if (n.toLowerCase().endsWith('.dll')) fs.copyFileSync(path.join(bin, n), path.join(OUT, n));
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('fetch-ffmpeg: done →', OUT);
}

main().catch((e) => { console.error('fetch-ffmpeg failed:', e.message); process.exit(1); });
