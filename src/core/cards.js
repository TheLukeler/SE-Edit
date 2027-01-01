'use strict';
// Full-frame pictures SE EDIT draws itself: article cards, quote cards and "missing" placeholders.
const fs = require('fs');
const path = require('path');

let canvas = null;
function lib() {
  if (canvas) return canvas;
  canvas = require('@napi-rs/canvas');
  let font = path.join(__dirname, '..', '..', 'assets', 'fonts', 'Montserrat-Black.ttf').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  canvas.GlobalFonts.registerFromPath(font, 'Label');
  return canvas;
}
const ORANGE = '#ff7a2f';

function backdrop(g, W, H) {
  const b = g.createLinearGradient(0, 0, W, H); b.addColorStop(0, '#15171d'); b.addColorStop(1, '#090a0d');
  g.fillStyle = b; g.fillRect(0, 0, W, H);
  g.fillStyle = 'rgba(255,122,47,.10)'; g.beginPath(); g.moveTo(W * 0.78, 0); g.lineTo(W, 0); g.lineTo(W, H); g.lineTo(W * 0.58, H); g.fill();
}
function lines(g, text, max) {
  const out = []; let cur = '';
  for (const w of String(text).split(/\s+/)) { const t = cur ? `${cur} ${w}` : w; if (g.measureText(t).width > max && cur) { out.push(cur); cur = w; } else cur = t; }
  if (cur) out.push(cur); return out;
}
/** Largest type that fits the box. */
function fitText(g, text, w, h, from, to, lead = 1.22) {
  for (let s = from; s >= to; s -= 2) { g.font = `900 ${s}px Label`; const l = lines(g, text, w); if (l.length * s * lead <= h && l.every((x) => g.measureText(x).width <= w)) return { s, l }; }
  g.font = `900 ${to}px Label`; return { s: to, l: lines(g, text, w).slice(0, Math.floor(h / (to * lead))) };
}
const save = (cv, file) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, cv.toBuffer('image/png')); return { file, name: path.basename(file), width: cv.width, height: cv.height }; };

/** A page capture in a frame, with where it came from underneath. */
async function articleCard({ png, W, H, outlet, date, out }) {
  const c = lib(), im = await c.loadImage(png), cv = c.createCanvas(W, H), g = cv.getContext('2d');
  backdrop(g, W, H);
  const u = Math.min(W, H) / 1080, foot = (outlet || date) ? 74 * u : 0;
  const s = Math.min(W * 0.86 / im.width, (H * 0.84 - foot) / im.height), w = im.width * s, h = im.height * s, x = (W - w) / 2, y = (H - h - foot) / 2;
  g.save(); g.shadowColor = 'rgba(0,0,0,.6)'; g.shadowBlur = 50 * u; g.shadowOffsetY = 16 * u; g.fillStyle = '#fff'; g.beginPath(); g.roundRect(x, y, w, h, 16 * u); g.fill(); g.restore();
  g.save(); g.beginPath(); g.roundRect(x, y, w, h, 16 * u); g.clip(); g.imageSmoothingQuality = 'high'; g.drawImage(im, x, y, w, h); g.restore();
  if (foot) { g.font = `900 ${30 * u}px Label`; const t = [outlet, date].filter(Boolean).join('  ·  '); g.fillStyle = ORANGE; g.fillRect(x, y + h + 36 * u, 6 * u, 32 * u); g.fillStyle = '#fff'; g.fillText(t, x + 20 * u, y + h + 63 * u); }
  return save(cv, out);
}

function quoteCard({ text, who, W, H, out }) {
  const c = lib(), cv = c.createCanvas(W, H), g = cv.getContext('2d'); backdrop(g, W, H);
  const u = Math.min(W, H) / 1080, bw = W * 0.76, x = (W - bw) / 2;
  const { s, l } = fitText(g, `“${String(text).replace(/^["“]|["”]$/g, '')}”`, bw, H * 0.56, 76 * u, 34 * u);
  const th = l.length * s * 1.22, y = (H - th - 80 * u) / 2;
  g.fillStyle = ORANGE; g.fillRect(x - 44 * u, y, 10 * u, th);
  g.fillStyle = '#fff'; l.forEach((t, i) => g.fillText(t, x, y + s * (0.95 + i * 1.22)));
  if (who) { g.font = `900 ${34 * u}px Label`; g.fillStyle = ORANGE; g.fillText(who, x, y + th + 62 * u); }
  return save(cv, out);
}

function placeholder({ title, detail, W, H, out }) {
  const c = lib(), cv = c.createCanvas(W, H), g = cv.getContext('2d'), u = Math.min(W, H) / 1080;
  g.fillStyle = '#1a0d04'; g.fillRect(0, 0, W, H);
  g.strokeStyle = ORANGE; g.lineWidth = 10 * u; g.setLineDash([40 * u, 24 * u]); g.strokeRect(40 * u, 40 * u, W - 80 * u, H - 80 * u);
  g.fillStyle = ORANGE; g.font = `900 ${40 * u}px Label`; g.fillText('NEEDED HERE', 110 * u, 160 * u);
  const { s, l } = fitText(g, title, W - 220 * u, H * 0.4, 84 * u, 36 * u); g.fillStyle = '#fff'; l.forEach((t, i) => g.fillText(t, 110 * u, 260 * u + s * (0.8 + i * 1.22)));
  if (detail) { const y = 260 * u + l.length * s * 1.22 + 70 * u; g.font = `900 ${30 * u}px Label`; g.fillStyle = '#d9b9a4'; lines(g, detail, W - 220 * u).slice(0, 6).forEach((t, i) => g.fillText(t, 110 * u, y + i * 42 * u)); }
  return save(cv, out);
}

/** See-through label for clips that are only standing in, so nobody exports one by accident. */
function standIn({ W, H, out }) { const c = lib(), cv = c.createCanvas(W, H), g = cv.getContext('2d'), u = Math.min(W, H) / 1080; g.font = `900 ${26 * u}px Label`; const t = 'LOW-QUALITY STAND-IN', w = g.measureText(t).width; g.fillStyle = 'rgba(0,0,0,.6)'; g.fillRect(30 * u, 30 * u, w + 32 * u, 48 * u); g.fillStyle = ORANGE; g.fillText(t, 46 * u, 63 * u); return save(cv, out); }
function white({ W, H, out }) { const c = lib(), cv = c.createCanvas(W, H), g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); return save(cv, out); }
async function imageSize(file) { const im = await lib().loadImage(file); return { width: im.width, height: im.height }; }

module.exports = { lib, articleCard, quoteCard, placeholder, standIn, white, imageSize };
