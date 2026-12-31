'use strict';
// SE EDIT's own starter sounds, made from maths, so there's nothing to license. node scripts/make-sounds.js
const fs = require('fs'); const path = require('path');
const R = 48000, OUT = path.join(__dirname, '..', 'assets', 'sounds'); fs.mkdirSync(OUT, { recursive: true });
let s = 7; const noise = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2147483648 - 1; };
function wav(name, secs, f) {
  const n = Math.round(R * secs), x = new Float64Array(n * 2); let pk = 0;
  for (let i = 0; i < n; i++) { const [l, r] = f(i / R, i / n); x[i * 2] = l; x[i * 2 + 1] = r; pk = Math.max(pk, Math.abs(l), Math.abs(r)); }
  const b = Buffer.alloc(44 + n * 4); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 4, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(R, 24); b.writeUInt32LE(R * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n * 2; i++) b.writeInt16LE(Math.round(x[i] / pk * 0.7 * 32767), 44 + i * 2);
  fs.writeFileSync(path.join(OUT, name), b);
}
/** Band of noise that can sweep. */
const band = () => { let lo = 0, bp = 0; return (f, q) => { const k = 2 * Math.sin(Math.PI * Math.min(f, 11000) / R); lo += k * bp; const hp = noise() - lo - bp / q; bp += k * hp; return bp; }; };
const hump = (u, p) => (u < p ? (u / p) ** 2 : ((1 - u) / (1 - p)) ** 2);
{ const a = band(); wav('Whoosh soft.wav', 0.6, (t, u) => { const v = a(400 + 2200 * hump(u, 0.35), 1.5) * hump(u, 0.35); return [v * (1 - u * 0.6), v * (0.4 + u * 0.6)]; }); }
{ const a = band(); wav('Whoosh fast.wav', 0.32, (t, u) => { const v = a(900 + 5200 * hump(u, 0.45), 1.8) * hump(u, 0.45); return [v * (1 - u * 0.7), v * (0.3 + u * 0.7)]; }); }
wav('Hit deep.wav', 1.4, (t) => { const v = Math.sin(2 * Math.PI * (48 * t + 5.5 * (1 - Math.exp(-t * 26)))) * Math.exp(-t * 3.4) + noise() * Math.exp(-t * 60) * 0.35; return [v, v]; });
wav('Boom long.wav', 2.6, (t) => { const v = Math.tanh(1.8 * Math.sin(2 * Math.PI * (36 * t + 4 * (1 - Math.exp(-t * 18))))) * Math.exp(-t * 1.6); return [v, v * 0.96]; });
{ const a = band(); wav('Riser short.wav', 1.8, (t, u) => { const v = a(300 + 5200 * u * u, 3) * u ** 2.2 * (u > 0.985 ? (1 - u) / 0.015 : 1); return [v, v * 0.9]; }); }
wav('Pop.wav', 0.12, (t) => { const v = Math.sin(2 * Math.PI * (420 * t + 900 * t * t * 10)) * Math.exp(-t * 55); return [v, v]; });
wav('Click.wav', 0.05, (t) => { const v = noise() * Math.exp(-t * 420) + Math.sin(2 * Math.PI * 2400 * t) * Math.exp(-t * 260) * 0.5; return [v, v]; });
wav('Ding.wav', 1.6, (t) => { const v = [1, 2.76, 5.4].reduce((x, m, i) => x + Math.sin(2 * Math.PI * 1318 * m * t) * Math.exp(-t * (3 + i * 4)) / (1 + i * 1.6), 0); return [v, v * 0.97]; });
{ let h = 0, k = 0; wav('Glitch.wav', 0.42, (t, u) => { if (k-- <= 0) { h = noise(); k = 60 + Math.abs(noise()) * 900; } const v = (Math.sign(Math.sin(2 * Math.PI * (200 + 1800 * Math.abs(h)) * t)) * 0.4 + noise() * 0.3) * (Math.abs(h) > 0.3 ? 1 : 0) * (1 - u); return [v, v * (h > 0 ? 1 : 0.4)]; }); }
console.log(fs.readdirSync(OUT).join(', '));
