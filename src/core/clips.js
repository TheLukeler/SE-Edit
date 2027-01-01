'use strict';
// Videos from the web: full quality, or a small stand-in to edit with that is the same size, rate and length as the real one,
// so swapping it later changes nothing in the edit.
const fs = require('fs'); const path = require('path'); const { spawn } = require('child_process');
const { probe } = require('./media'); const { encoderArgs } = require('./caps'); const cards = require('./cards');
const cancelled = () => Object.assign(new Error('Cancelled'), { cancelled: true });

function exec(bin, args, { signal, env } = {}) {
  return new Promise((ok, no) => {
    if (signal && signal.aborted) return no(cancelled());
    const p = spawn(bin, args, { windowsHide: true, env: env || process.env }); let out = '', err = '';
    const stop = () => p.kill(); if (signal) signal.addEventListener('abort', stop, { once: true });
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err = (err + d).slice(-8000); }); p.on('error', no);
    p.on('close', (code) => { if (signal) signal.removeEventListener('abort', stop); if (signal && signal.aborted) return no(cancelled()); ok({ code, out, err }); });
  });
}
const sort = (res) => (res > 1080 ? `res:${res},fps` : `res:${res},vcodec:h264,fps`);
const RATES = [24000 / 1001, 24, 25, 30000 / 1001, 30, 48, 50, 60000 / 1001, 60];
const rateText = (f) => { const r = RATES.slice().sort((a, b) => Math.abs(a - f) - Math.abs(b - f))[0]; return Number.isInteger(r) ? String(r) : `${Math.round(r) * 1000}/1001`; };

class Clips {
  /** tools: {ytdlp, ffmpeg}; ffprobe; caps */
  constructor({ tools, ffmpeg, ffprobe, caps, signal }) { Object.assign(this, { tools, ffmpeg, ffprobe, caps, signal }); }
  async _yt(args) {
    const t = this.tools, r = await exec(t.ytdlp, ['--no-playlist', '--no-progress', '--no-warnings', '--socket-timeout', '30', '--retries', '10', ...args], { signal: this.signal, env: { ...process.env, PATH: `${path.dirname(t.ytdlp)}${path.delimiter}${process.env.PATH || ''}` } });
    if (r.code !== 0) { const why = (r.err.split('\n').filter((l) => /ERROR/.test(l)).pop() || '').replace(/^ERROR:\s*/, '').slice(0, 180); throw Object.assign(new Error(`The video couldn’t be downloaded. ${why}`.trim()), { network: /timed out|resolve|connection|network|unreachable|reset|incomplete|getaddrinfo|HTTP Error 5\d\d|ffmpeg exited/i.test(r.err) }); }
    return r.out.trim();
  }
  /** What the full-quality version would be, without downloading it. */
  async facts(url, res) {
    const [w, h, f, ch, ti, d] = (await this._yt(['--simulate', '-f', 'bv*+ba/b', '-S', sort(res), '--print', '%(width)s|||%(height)s|||%(fps)s|||%(channel)s|||%(title)s|||%(duration)s', url])).split('\n').pop().split('|||');
    const n = (x, dflt) => (Number(x) > 0 ? Number(x) : dflt), even = (x) => 2 * Math.round(x / 2);
    return { width: even(n(w, 1920)), height: even(n(h, 1080)), fps: n(f, 30), channel: ch === 'NA' ? '' : ch, title: ti === 'NA' ? '' : ti, length: n(d, 0) };
  }
  /** Downloads the first `secs` seconds and makes them exactly `want` {width,height,fps}. stand = small stand-in, marked as one. */
  async get(url, to, { res, secs, want, stand = false }) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    const raw = `${to.replace(/\.mp4$/i, '')}.raw`, clear = () => { for (const n of fs.readdirSync(path.dirname(raw))) if (n.startsWith(path.basename(raw))) fs.rmSync(path.join(path.dirname(raw), n), { force: true }); };
    clear();
    try {
      await this._yt(['-f', 'bv*+ba/b', '-S', sort(res), '--download-sections', `*0-${secs}`, '--force-keyframes-at-cuts', '--no-write-subs', '--merge-output-format', 'mkv', '--ffmpeg-location', path.dirname(this.tools.ffmpeg), '-o', `${raw}.%(ext)s`, url]);
      const got = fs.readdirSync(path.dirname(raw)).find((n) => n.startsWith(`${path.basename(raw)}.`) && !/\.(part|ytdl)$/.test(n)); if (!got) throw new Error('The video couldn’t be downloaded.');
      await this.fit(path.join(path.dirname(raw), got), to, want, stand);
    } finally { clear(); }
    const info = await probe(this.ffprobe, to); return { ...info, file: to, name: path.basename(to), video: true, from: 0 };
  }
  async fit(from, to, want, stand) {
    const part = `${to}.part`, { width: w, height: h } = want;
    const enc = this.caps && this.caps.encoder ? encoderArgs(this.caps.encoder, stand ? 'standard' : 'high', this.caps.full) : encoderArgs('libx264', stand ? 'standard' : 'high');
    const big = stand ? enc : enc.map((x) => ({ '16M': '70M', '32M': '140M', '14M': '50M' }[x] || x));
    const mark = stand ? cards.standIn({ W: w, H: h, out: path.join(path.dirname(to), `mark ${w}x${h}.png`) }).file : null;
    const size = `scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=bicubic,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1`;
    const r = await exec(this.ffmpeg, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-i', from, ...(mark ? ['-i', mark] : []), '-filter_complex', mark ? `[0:v]${size}[v];[v][1:v]overlay=0:0,format=yuv420p[o]` : `[0:v]${size},format=yuv420p[o]`, '-map', '[o]', '-map', '0:a:0?', '-fps_mode', 'cfr', '-r', rateText(want.fps), ...big, '-c:a', 'aac', '-b:a', '256k', '-ar', '48000', '-ac', '2', '-movflags', '+faststart', '-f', 'mp4', part], { signal: this.signal });
    if (r.code !== 0) { fs.rmSync(part, { force: true }); throw new Error(`Couldn’t prepare the video: ${r.err.trim().split('\n').pop()}`); }
    fs.renameSync(part, to);
  }
}

/** Connection speed in Mbps from a few seconds of download, or null with no connection. */
async function speed(f = fetch, ms = 5000) {
  // the app's own release on GitHub first (updates come from there anyway), then a public speed-test file
  for (const url of ['https://github.com/TheLukeler/SE-Edit/releases/latest/download/SE-EDIT-Mac.zip', 'https://speed.cloudflare.com/__down?bytes=12000000']) { const v = await pace(f, url, ms); if (v != null) return v; }
  return null;
}
async function pace(f, url, ms) {
  const c = new AbortController(); let got = 0, first = 0; const t = setTimeout(() => c.abort(), ms + 5000);
  try {
    const r = await f(url, { signal: c.signal, cache: 'no-store' }); if (!r.ok) return null;
    for await (const d of r.body) { if (!first) { first = Date.now(); continue; } got += d.length; if (Date.now() - first > ms || got > 12e6) break; }
  } catch (_) { /* judged on what arrived */ } finally { clearTimeout(t); c.abort(); }
  if (got < 2e4) return null;
  return Math.round(got * 8 / 1e6 / Math.max(0.05, (Date.now() - first) / 1000) * 10) / 10;
}
const SLOW = 25;
module.exports = { Clips, speed, SLOW, rateText };
