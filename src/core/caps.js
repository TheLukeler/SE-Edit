'use strict';
// What can this computer + ffmpeg do? Picks the video encoder: NVIDIA NVENC, Apple's media engine, or the CPU.

const os = require('os');
const { run } = require('./proc');

// Number of hardware H.264 encoders per NVIDIA GPU / Apple chip. A single encode uses one, so
// several videos can be converted side by side to keep the rest busy.
const NVENC_COUNTS = [
  [/RTX\s*PRO\s*6000/i, 4], [/RTX\s*5090/i, 3], [/RTX\s*5080|RTX\s*5070\s*Ti/i, 2],
  [/RTX\s*4090|RTX\s*4080|RTX\s*4070\s*Ti/i, 2], [/RTX\s*6000\s*Ada|RTX\s*5000\s*Ada|RTX\s*4500\s*Ada/i, 3],
];
const nvencCountFor = (name) => { for (const [re, n] of NVENC_COUNTS) if (re.test(name || '')) return n; return 1; };
const vtCountFor = (chip) => (/Ultra/i.test(chip || '') ? 4 : /Max/i.test(chip || '') ? 2 : 1);

async function gpuName(platform) {
  if (platform === 'darwin') {
    const r = await run('sysctl', ['-n', 'machdep.cpu.brand_string'], { timeoutMs: 5000 });
    return (r.stdout || '').trim() || 'Apple Silicon';
  }
  const smi = await run('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'], { timeoutMs: 8000 });
  if (smi.code === 0 && smi.stdout.trim()) return smi.stdout.trim().split('\n')[0].trim();
  if (platform === 'win32') {
    const ps = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      '(Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name) -join "|"'], { timeoutMs: 10000 });
    const names = (ps.stdout || '').trim().split('|').filter(Boolean);
    return names.find((n) => /nvidia/i.test(n)) || names[0] || '';
  }
  return '';
}

/** Encoder flags. `quality`: high (default) | standard. `full` = NVENC's extra quality options. */
function encoderArgs(encoder, quality = 'high', full = true) {
  const hi = quality !== 'standard';
  if (encoder === 'h264_nvenc') {
    const a = ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', hi ? '19' : '23', '-b:v', '0',
      '-maxrate', hi ? '16M' : '10M', '-bufsize', hi ? '32M' : '20M', '-profile:v', 'high'];
    return full ? [...a, '-tune', 'hq', '-spatial-aq', '1'] : a;
  }
  if (encoder === 'h264_videotoolbox') return ['-c:v', 'h264_videotoolbox', '-b:v', hi ? '14M' : '9M', '-profile:v', 'high'];
  return ['-c:v', 'libx264', '-preset', 'medium', '-crf', hi ? '19' : '23', '-maxrate', hi ? '16M' : '10M', '-bufsize', hi ? '32M' : '20M', '-profile:v', 'high'];
}

async function tryEncode(ffmpeg, args) {
  const r = await run(ffmpeg, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1080x1350:r=30:d=0.5',
    '-pix_fmt', 'yuv420p', ...args, '-f', 'null', '-'], { timeoutMs: 30000 });
  return { ok: r.code === 0 && !r.timedOut, err: (r.stderr || '').trim().split('\n').slice(-2).join(' ') };
}

/**
 * @param pref 'auto' | 'h264_nvenc' | 'h264_videotoolbox' | 'libx264'
 * @returns {{ffmpegOk, ffmpegVersion, gpu, encoder, full, label, hwEncoders, notes}}
 */
async function detect(ffmpeg, { platform = process.platform, pref = 'auto', quality = 'high' } = {}) {
  const caps = { ffmpegOk: false, ffmpegVersion: '', gpu: '', encoder: null, full: true, label: 'none', hwEncoders: 1, cpuThreads: os.cpus().length, notes: [] };
  const ver = await run(ffmpeg, ['-hide_banner', '-version'], { timeoutMs: 10000 });
  if (ver.code !== 0) { caps.notes.push('ffmpeg could not be started. Set its location in Settings.'); return caps; }
  caps.ffmpegOk = true;
  caps.ffmpegVersion = ((ver.stdout.split('\n')[0] || '').replace(/^ffmpeg version\s*/, '').split(' ')[0]) || '';
  const encs = (await run(ffmpeg, ['-hide_banner', '-encoders'], { timeoutMs: 10000 })).stdout || '';
  const has = (n) => new RegExp(`\\s${n}\\s`).test(encs);
  caps.gpu = await gpuName(platform);

  const order = pref !== 'auto' ? [pref, 'libx264'] : platform === 'darwin' ? ['h264_videotoolbox', 'libx264'] : ['h264_nvenc', 'libx264'];
  for (const enc of order) {
    if (!has(enc)) continue;
    let t = await tryEncode(ffmpeg, encoderArgs(enc, quality, true));
    let full = true;
    if (!t.ok && enc === 'h264_nvenc') { t = await tryEncode(ffmpeg, encoderArgs(enc, quality, false)); full = false; }
    if (t.ok) { caps.encoder = enc; caps.full = full; break; }
    if (enc !== 'libx264') caps.notes.push(`${enc === 'h264_nvenc' ? 'NVIDIA' : 'Apple'} encoder did not start (${t.err}). Using the CPU instead.`);
  }
  caps.label = { h264_nvenc: 'NVIDIA NVENC', h264_videotoolbox: 'Apple Media Engine', libx264: 'CPU (x264)' }[caps.encoder] || 'none';
  if (caps.encoder === 'h264_nvenc') caps.hwEncoders = nvencCountFor(caps.gpu);
  else if (caps.encoder === 'h264_videotoolbox') caps.hwEncoders = vtCountFor(caps.gpu);
  if (!caps.encoder) caps.notes.push('No H.264 encoder was found in this ffmpeg.');
  return caps;
}

module.exports = { detect, encoderArgs, nvencCountFor, vtCountFor };
