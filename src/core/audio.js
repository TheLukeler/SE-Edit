'use strict';
// Listening without words: where speech is, how loud it is, and whether two cameras heard the same thing.
const fs = require('fs');
const { spawn } = require('child_process');
const { run } = require('./proc');

const HOP = 0.01;      // envelope step, seconds
const RATE = 16000;

/** Writes a 16 kHz mono WAV for the transcriber and returns its loudness envelope (dB per 10 ms). */
function extract(ffmpeg, file, wav, { signal, onTime = () => {} } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-i', file, '-map', '0:a:0', '-vn', '-ac', '1', '-ar', String(RATE), '-f', 's16le', 'pipe:1'], { windowsHide: true });
    const out = fs.createWriteStream(wav);
    out.write(Buffer.alloc(44));
    const env = []; const N = RATE * HOP;
    let acc = 0, cnt = 0, bytes = 0, carry = null, err = '';
    const abort = () => { try { p.kill(); } catch (_) {} };
    if (signal) signal.addEventListener('abort', abort, { once: true });
    p.stdout.on('data', (d) => {
      if (!out.write(d)) { p.stdout.pause(); out.once('drain', () => p.stdout.resume()); }
      bytes += d.length;
      if (carry) { d = Buffer.concat([carry, d]); carry = null; }
      if (d.length % 2) { carry = d.subarray(d.length - 1); d = d.subarray(0, d.length - 1); }
      for (let i = 0; i < d.length; i += 2) {
        const s = d.readInt16LE(i) / 32768; acc += s * s;
        if (++cnt === N) { env.push(Math.max(-90, 10 * Math.log10(acc / N + 1e-10))); acc = 0; cnt = 0; }
      }
      onTime(bytes / 2 / RATE);
    });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => {
      if (signal) signal.removeEventListener('abort', abort);
      out.end(() => {
        if (signal && signal.aborted) { const e = new Error('Cancelled'); e.cancelled = true; return reject(e); }
        if (code !== 0 && !env.length) return reject(new Error(err.trim().split('\n').pop() || 'Could not read the sound.'));
        const h = Buffer.alloc(44);
        h.write('RIFF', 0); h.writeUInt32LE(36 + bytes, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
        h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(bytes, 40);
        const fd = fs.openSync(wav, 'r+'); fs.writeSync(fd, h, 0, 44, 0); fs.closeSync(fd);
        resolve(env);
      });
    });
  });
}

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)))];

/** The level that separates talking from the room, and how far apart they are. */
function levels(env) {
  if (!env.length) return { floor: -90, speech: -90, threshold: -40, range: 0 };
  const s = Float32Array.from(env).sort();
  const floor = pct(s, 0.12), speech = pct(s, 0.93), range = speech - floor;
  return { floor, speech, range, threshold: floor + Math.max(5, Math.min(range * 0.42, 18)) };
}

const at = (env, t) => env[Math.max(0, Math.min(env.length - 1, Math.round(t / HOP)))];

/** Loud enough anywhere between two times? */
function hasSound(env, a, b, threshold) {
  for (let i = Math.max(0, Math.floor(a / HOP)); i <= Math.min(env.length - 1, Math.ceil(b / HOP)); i++) if (env[i] > threshold) return true;
  return false;
}

/** The quietest moment between two times: the best place to cut. */
function quietest(env, a, b) {
  let best = (a + b) / 2, low = Infinity;
  for (let i = Math.max(0, Math.ceil(a / HOP)); i <= Math.min(env.length - 1, Math.floor(b / HOP)); i++) {
    const v = (env[i - 1] ?? env[i]) + env[i] + (env[i + 1] ?? env[i]);
    if (v < low) { low = v; best = i * HOP; }
  }
  return best;
}

/** Moves a phrase's edges to where its sound really starts and stops (speech-to-text times are approximate). */
function snap(env, thr, start, end, prevEnd, nextStart) {
  const max = env.length * HOP;
  let s = start, e = end;
  const lo = Math.max(prevEnd, start - 0.35), hi = Math.min(nextStart, end + 0.5, max);
  if (at(env, s) > thr) { while (s - HOP > lo && at(env, s - HOP) > thr) s -= HOP; } else { while (s + HOP < Math.min(end, start + 0.4) && at(env, s) <= thr) s += HOP; }
  if (at(env, e) > thr) { while (e + HOP < hi && at(env, e + HOP) > thr) e += HOP; } else { while (e - HOP > Math.max(start, end - 0.6) && at(env, e) <= thr) e -= HOP; }
  return e - s > 0.08 ? [s, e] : [start, end];
}

/** Integrated loudness and true peak (EBU R128). */
async function loudness(ffmpeg, file) {
  const r = await run(ffmpeg, ['-hide_banner', '-nostdin', '-nostats', '-i', file, '-map', '0:a:0', '-vn', '-af', 'ebur128=peak=true:framelog=quiet', '-f', 'null', '-'], { timeoutMs: 0 });
  const t = r.stderr.slice(r.stderr.lastIndexOf('Summary:'));
  const i = /I:\s+(-?[\d.]+) LUFS/.exec(t), p = /Peak:\s+(-?[\d.]+) dBFS/.exec(t);
  return { lufs: i ? Number(i[1]) : null, peak: p ? Number(p[1]) : null };
}

/** dB to bring a clip to a target without pushing its peak past the ceiling. */
function gainTo(l, target, { max = 12, min = -24, ceiling = -1 } = {}) {
  if (!l || l.lufs == null || l.lufs < -65) return 0;
  let g = target - l.lufs;
  if (l.peak != null) g = Math.min(g, ceiling - l.peak);
  return Math.round(Math.max(min, Math.min(max, g)) * 10) / 10;
}

// ---- lining up a second camera by sound
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

/** Changes in level, which two microphones share even when their loudness differs. */
function shape(env) {
  const n = env.length, out = new Float64Array(n);
  for (let i = 2; i < n; i++) out[i] = Math.max(0, Math.max(-60, env[i]) - Math.max(-60, env[i - 2]));
  let m = 0; for (const v of out) m += v; m /= n || 1;
  let e = 0; for (let i = 0; i < n; i++) { out[i] -= m; e += out[i] * out[i]; }
  return { x: out, energy: Math.sqrt(e) };
}

/**
 * Where clip b starts on clip a's clock, in seconds, or null when they don't match clearly.
 * (time in a) = (time in b) + offset
 */
function syncOffset(envA, envB, { minOverlap = 6 } = {}) {
  if (envA.length < minOverlap / HOP || envB.length < minOverlap / HOP) return null;
  const A = shape(envA), B = shape(envB);
  let n = 1; while (n < envA.length + envB.length) n <<= 1;
  const ar = new Float64Array(n), ai = new Float64Array(n), br = new Float64Array(n), bi = new Float64Array(n);
  ar.set(A.x); br.set(B.x);
  fft(ar, ai); fft(br, bi);
  for (let i = 0; i < n; i++) { const r = ar[i] * br[i] + ai[i] * bi[i], m = ai[i] * br[i] - ar[i] * bi[i]; ar[i] = r; ai[i] = -m; }
  fft(ar, ai);
  let best = -Infinity, k = 0, sum = 0, sq = 0;
  for (let i = 0; i < n; i++) { const v = ar[i] / n; sum += v; sq += v * v; if (v > best) { best = v; k = i; } }
  const sd = Math.sqrt(Math.max(1e-12, sq / n - (sum / n) ** 2));
  const lag = k > n / 2 ? k - n : k;
  const overlap = Math.min(envA.length, lag + envB.length) - Math.max(0, lag);
  let second = -Infinity;
  for (let i = 0; i < n; i++) { const d = Math.min(Math.abs(i - k), n - Math.abs(i - k)); if (d > 30 && ar[i] / n > second) second = ar[i] / n; }
  if (overlap * HOP < minOverlap || best / sd < 9 || best < second * 1.45) return null;
  return Math.round(lag * HOP * 1000) / 1000;
}

module.exports = { HOP, extract, levels, hasSound, quietest, snap, loudness, gainTo, syncOffset };
