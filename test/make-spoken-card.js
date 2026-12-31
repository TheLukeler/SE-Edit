'use strict';
// CI: a camera card with a real (synthetic) voice, using the computer's own speech. node test/make-spoken-card.js <dir> <ffmpeg>
const fs = require('fs'); const path = require('path'); const { execFileSync } = require('child_process');
const [dir, ff] = [path.resolve(process.argv[2]), process.argv[3]], card = path.join(dir, 'card', 'DCIM'); fs.mkdirSync(card, { recursive: true });
const lines = ['We just got to the hotel and the view from the room is incredible.', 'Edit note, there is an article about the delay and I need it shown here.', 'Tomorrow we are going to the beach and then we fly home.'];
const parts = lines.map((l, i) => {
  const f = path.join(dir, `l${i}.wav`);
  if (process.platform === 'darwin') { execFileSync('say', ['-o', path.join(dir, `l${i}.aiff`), l]); execFileSync(ff, ['-loglevel', 'error', '-y', '-i', path.join(dir, `l${i}.aiff`), '-ar', '48000', f]); }
  else execFileSync('powershell.exe', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SetOutputToWaveFile('${f}'); $s.Speak('${l}'); $s.Dispose()`]);
  return f;
});
const wav = path.join(dir, 'all.wav');
execFileSync(ff, ['-loglevel', 'error', '-y', ...parts.flatMap((p) => ['-i', p]), '-filter_complex', `${parts.map((_, i) => `[${i}:a]aresample=48000,aformat=channel_layouts=stereo,adelay=1300|1300,apad=pad_dur=1[a${i}]`).join(';')};${parts.map((_, i) => `[a${i}]`).join('')}concat=n=${parts.length}:v=0:a=1[o]`, '-map', '[o]', wav]);
execFileSync(ff, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30000/1001', '-i', wav, '-shortest', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(card, 'C0001.MP4')]);
execFileSync(ff, ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'mandelbrot=s=1280x720:r=60000/1001,trim=duration=6', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(card, 'GX010002.MP4')]);
fs.copyFileSync(path.join(__dirname, 'page.html'), path.join(dir, 'page.html')); console.log(fs.readdirSync(card).join(', '));
