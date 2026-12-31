'use strict';
// Watching: small stills from every clip, the faces in them, and contact sheets for Claude to read.
const { spawn } = require('child_process');

/** One frame, as raw RGB, from the nearest point to t. */
function frame(ffmpeg, file, t, w, h) {
  return new Promise((resolve) => {
    const p = spawn(ffmpeg, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-ss', t.toFixed(3), '-i', file, '-frames:v', '1', '-an', '-sn', '-vf', `scale=${w}:${h}:flags=fast_bilinear,format=rgb24`, '-f', 'rawvideo', 'pipe:1'], { windowsHide: true });
    const parts = [];
    p.stdout.on('data', (d) => parts.push(d)); p.stderr.on('data', () => {});
    p.on('error', () => resolve(null));
    p.on('close', () => { const b = Buffer.concat(parts); resolve(b.length >= w * h * 3 ? b.subarray(0, w * h * 3) : null); });
  });
}

/** When to look. Clips with no talking matter most for their picture, so they're looked at more closely. */
function times(clip, talking, budget = 1) {
  const step = (talking ? 8 : clip.duration < 20 ? 1.6 : 3) / budget;
  const n = Math.max(2, Math.min(240, Math.ceil(clip.duration / step)));
  return Array.from({ length: n }, (_, i) => Math.round(((i + 0.5) * clip.duration / n) * 100) / 100);
}

async function pool(items, size, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length || 1) }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
}

const TW = 384, TH = 216;

/** Looks at one clip. Returns the faces over time and JPEG contact sheets (12 stills each, time in the corner). */
async function lookAt({ ffmpeg, file, clip, talking, faces, canvas, budget, signal }) {
  const ar = clip.width / clip.height;
  const w = ar >= 1 ? 640 : 2 * Math.round(180 * ar), h = ar >= 1 ? 2 * Math.round(320 / ar) : 360;
  const ts = times(clip, talking, budget);
  const shots = new Array(ts.length).fill(null), found = [];
  await pool(ts, 4, async (t, i) => {
    if (signal && signal.aborted) return;
    shots[i] = await frame(ffmpeg, file, t, w, h);
  });
  if (signal && signal.aborted) { const e = new Error('Cancelled'); e.cancelled = true; throw e; }
  for (let i = 0; i < ts.length; i++) {
    if (!shots[i] || !faces) continue;
    const f = (await faces.detect(shots[i], w, h)).sort((a, b) => b.w * b.h - a.w * a.h)[0];
    if (f && f.h > h * 0.06) found.push({ t: ts[i], x: (f.x + f.w / 2) / w, y: (f.y + f.h / 2) / h, s: f.h / h });
  }
  const sheets = [];
  const good = ts.map((t, i) => ({ t, px: shots[i] })).filter((s) => s.px);
  for (let k = 0; k < good.length; k += 12) {
    const set = good.slice(k, k + 12), rows = Math.ceil(set.length / 4);
    const cv = canvas.createCanvas(TW * 4, TH * rows), g = cv.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, cv.width, cv.height);
    for (let n = 0; n < set.length; n++) {
      const one = canvas.createCanvas(w, h), og = one.getContext('2d'), im = og.createImageData(w, h);
      for (let a = 0, b = 0; a < set[n].px.length; a += 3, b += 4) { im.data[b] = set[n].px[a]; im.data[b + 1] = set[n].px[a + 1]; im.data[b + 2] = set[n].px[a + 2]; im.data[b + 3] = 255; }
      og.putImageData(im, 0, 0);
      const z = Math.min(TW / w, TH / h), x = (n % 4) * TW, y = Math.floor(n / 4) * TH;
      g.drawImage(one, x + (TW - w * z) / 2, y + (TH - h * z) / 2, w * z, h * z);
      const label = `${clip.id} ${set[n].t.toFixed(1)}s`;
      g.font = '700 17px Label'; const lw = g.measureText(label).width + 12;
      g.fillStyle = 'rgba(0,0,0,.72)'; g.fillRect(x, y, lw, 25); g.fillStyle = '#fff'; g.fillText(label, x + 6, y + 18);
    }
    sheets.push(cv.toBuffer('image/jpeg', 68));
  }
  return { faces: found, sheets, dim: { w, h } };
}

/** The usual face position over a stretch of a clip (middle value, so one bad detection doesn't matter). */
function faceBetween(list, a, b) {
  if (!list || !list.length) return null;
  let f = list.filter((x) => x.t >= a - 4 && x.t <= b + 4);
  if (!f.length) return null;
  const mid = (k) => f.map((x) => x[k]).sort((p, q) => p - q)[Math.floor(f.length / 2)];
  return { x: mid('x'), y: mid('y'), s: mid('s') };
}

module.exports = { lookAt, times, faceBetween, frame, pool };
