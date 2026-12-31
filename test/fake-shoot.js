'use strict';
// A tiny made-up shoot: two cameras, a phone clip, b-roll. "Speech" is bursts of noise at known times.
const fs = require('fs'); const path = require('path'); const { execFileSync } = require('child_process');
const LINES = {
  'C0001': [[1, 'So we just landed in Cancun and um it is already ninety degrees.'], [5.2, 'We will cut that.'], [7.4, 'Edit note: there is an article on IGN dated December 12 that says the game slipped to 2027 and I need that part presented here.'], [15.6, 'And honestly that changes everything about this trip.'], [19.8, 'Look at this place, it is unreal.']],
  'C0002': [[0.8, 'Alright, final thought before dinner.'], [4, 'This was the best day of the year.']],
};
/** Words spread evenly over each line, with uneven, speech-like timing. */
function wordsFor(name) { const out = []; for (const [t, s] of LINES[name] || []) { let x = t; s.split(' ').forEach((w, i) => { const d = 0.12 + ((w.length * 37 + i * 53) % 17) / 100; out.push({ w, a: x, b: x + d }); x += d + 0.03 + ((w.length * 29 + i * 31) % 9) / 100; }); }; return out; }
function make(dir, ffmpeg) {
  fs.mkdirSync(path.join(dir, 'SONY/M4ROOT/CLIP'), { recursive: true }); fs.mkdirSync(path.join(dir, 'SONY/M4ROOT/SUB'), { recursive: true }); fs.mkdirSync(path.join(dir, 'GOPRO'), { recursive: true }); fs.mkdirSync(path.join(dir, 'PHONE'), { recursive: true });
  const speech = (name, shift = 0) => wordsFor(name).map((w) => `between(t,${(w.a + shift).toFixed(3)},${(w.b + shift).toFixed(3)})`).join('+') || '0';
  const mk = (out, secs, size, fps, src, af, extra = []) => execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', src === 'mandelbrot' ? `mandelbrot=s=${size}:r=${fps},trim=duration=${secs}` : `${src}=s=${size}:r=${fps}:d=${secs}`, '-f', 'lavfi', '-i', `anoisesrc=d=${secs}:c=pink:r=48000:a=0.5:s=3,volume='0.004+0.6*(${af})':eval=frame`, '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', ...extra, out]);
  mk(path.join(dir, 'SONY/M4ROOT/CLIP/C0001.MP4'), 24, '1280x720', '30000/1001', 'testsrc2', speech('C0001'), ['-timecode', '01:02:03:04']);
  fs.writeFileSync(path.join(dir, 'SONY/M4ROOT/CLIP/C0001M01.XML'), '<x><Device manufacturer="Sony" modelName="ILME-FX30"/><Item name="CaptureGammaEquation" value="s-log3-cine"/></x>');
  mk(path.join(dir, 'SONY/M4ROOT/CLIP/C0002.MP4'), 9, '1280x720', '30000/1001', 'testsrc2', speech('C0002'));
  fs.writeFileSync(path.join(dir, 'SONY/M4ROOT/CLIP/C0002M01.XML'), '<x><Device manufacturer="Sony" modelName="ILME-FX30"/></x>');
  mk(path.join(dir, 'SONY/M4ROOT/SUB/C0001S03.MP4'), 1, '320x180', '30', 'testsrc2', '0');
  mk(path.join(dir, 'GOPRO/GX010001.MP4'), 20, '1280x720', '60000/1001', 'smptebars', speech('C0001', -3));     // the same talk, started 3 s later
  mk(path.join(dir, 'GOPRO/GX010002.MP4'), 8, '1280x720', '60000/1001', 'mandelbrot', '0');
  mk(path.join(dir, 'PHONE/IMG_0007.MOV'), 6, '720x1280', '30', 'testsrc', '0');
  return dir;
}
module.exports = { make, wordsFor, LINES };
if (require.main === module) make(process.argv[2], process.argv[3] || 'ffmpeg');
