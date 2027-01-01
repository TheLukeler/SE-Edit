'use strict';
// After Luke approves: bring in full quality for the stand-ins that are really in the timeline, swap them in Premiere, check, export.
const fs = require('fs'); const path = require('path'); const { safeName } = require('./kinds'); const { probe } = require('./media');
const STAGES = [['full', 'Downloading full quality'], ['swap', 'Swapping it in'], ['export', 'Exporting']];
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/** Every stand-in this video has used, in any version: file -> { url, secs, res, want, to }. */
function standIns(project) {
  const out = new Map();
  for (let v = 1; v <= project.data.version; v++) { const r = project.cacheRead(path.join('plans', `v${v}.json`)); for (const a of (r && r.assets) || []) for (const f of a.files || []) if (f.standIn) out.set(f.file, { ...f.standIn, file: f.file, label: a.label }); }
  return [...out.values()];
}
/** From now on every version of this video points at the full-quality file. */
function adopt(project, from, info) {
  for (let v = 1; v <= project.data.version; v++) {
    const key = path.join('plans', `v${v}.json`), r = project.cacheRead(key); let hit = false;
    for (const a of (r && r.assets) || []) a.files = (a.files || []).map((f) => { if (!same(f.file, from)) return f; hit = true; const { standIn, ...rest } = f; return { ...rest, ...info, duration: rest.duration, gain: rest.gain, from: rest.from, share: rest.share }; });
    if (hit) project.cacheWrite(key, r);
  }
}

/**
 * deps: { ask(job) -> Premiere's answer, clips() -> Clips, ffprobe, preset() -> path, signal, onStage, wait(ms) }
 * target: { sequence } for one timeline, or nothing for every timeline of the newest version.
 */
async function finish(project, deps, target = {}) {
  const { ask, signal, onStage } = deps, stop = () => { if (signal && signal.aborted) throw Object.assign(new Error('Cancelled'), { cancelled: true }); };
  const prproj = project.path('project', `${project.data.name}.prproj`); if (!fs.existsSync(prproj)) throw new Error('Open the draft in Premiere first, then approve it.');
  const rec = project.cacheRead(path.join('plans', `v${project.data.version}.json`)), sequences = target.sequence ? [target.sequence] : rec.sequences.map((s) => s.name);
  onStage('full', 0, 'Checking what’s in the timeline');
  const say = async (job) => { const r = await ask({ prproj, ...job }); stop(); if (!r || !r.ok) throw new Error((r && r.error) || 'Premiere didn’t answer.'); return r; };
  const inUse = (await say({ type: 'used', sequences })).files || [];
  const all = standIns(project), need = all.filter((s) => inUse.some((f) => same(f, s.file)));
  for (let i = 0; i < need.length; i++) {
    const s = need[i]; stop(); onStage('full', (i / need.length) * 100, `${i + 1} of ${need.length}: ${s.label}`);
    if (!fs.existsSync(s.to)) {
      const clips = await deps.clips();
      for (let n = 0; ; n++) {
        try { await clips.get(s.url, s.to, s); break; } catch (e) {
          if (e.cancelled || !e.network || n >= 40) throw e;              // the WiFi dropped: keep trying, a little slower each time
          const w = Math.min(300, 10 * 2 ** Math.min(5, n)); onStage('full', (i / need.length) * 100, `The connection dropped. Trying again in ${w < 60 ? `${w} s` : `${Math.round(w / 60)} min`}`); await deps.wait(w * 1000); stop();
        }
      }
    }
  }
  if (need.length) {
    onStage('swap', 20, '');
    const infos = []; for (const s of need) { const i = await probe(deps.ffprobe, s.to), p = await probe(deps.ffprobe, s.file); if (i.width !== p.width || i.height !== p.height || Math.abs(i.fps - p.fps) > 0.02 || i.duration < p.duration - 0.45) { fs.rmSync(s.to, { force: true }); throw new Error(`The full-quality version of ${s.label} doesn’t match its stand-in. Press Approve again to fetch it fresh.`); } infos.push({ width: i.width, height: i.height, fps: i.fps, hasAudio: i.hasAudio, audioChannels: i.audioChannels, file: s.to, name: path.basename(s.to) }); }
    await say({ type: 'swap', pairs: need.map((s) => ({ from: s.file, to: s.to })) });
    need.forEach((s, i) => { adopt(project, s.file, infos[i]); project.source(`Full quality | ${s.label} | ${s.url}`); });
    const left = (await say({ type: 'used', sequences })).files.filter((f) => all.some((s) => same(f, s.file)));
    if (left.length) throw new Error(`Premiere is still using a stand-in for ${path.basename(left[0])}, so nothing was exported.`);
  }
  onStage('swap', 100, '');
  const preset = deps.preset(); if (!preset) throw Object.assign(new Error('Full quality is in place, but no H.264 export preset was found. Pick one in Settings, or export by hand.'), { swapped: true });
  const made = [];
  for (let i = 0; i < sequences.length; i++) {
    stop(); const name = sequences[i]; onStage('export', (i / sequences.length) * 100, `${name}. Premiere is busy until it’s done.`);
    let out = project.path('exports', `${safeName(name)}.mp4`); for (let n = 2; fs.existsSync(out); n++) out = project.path('exports', `${safeName(name)} (${n}).mp4`);
    const r = await say({ type: 'export', sequence: name, out, preset }); let info; try { info = await probe(deps.ffprobe, out); } catch (_) { throw new Error(`Premiere finished but the export of ${name} can’t be played. Export it by hand: everything is at full quality now.`); }
    const warn = []; if (r.width && (info.width !== r.width || info.height !== r.height)) warn.push(`it came out ${info.width}×${info.height}, not ${r.width}×${r.height}: pick another export preset`); if (r.seconds && Math.abs(info.duration - r.seconds) > 1) warn.push(`it’s ${Math.round(info.duration)} s long and the timeline is ${Math.round(r.seconds)} s`);
    made.push({ sequence: name, file: path.relative(project.dir, out), seconds: info.duration, width: info.width, height: info.height, warn: warn.join('; ') });
  }
  onStage('export', 100, ''); project.save({ exports: [...(project.data.exports || []), ...made.map((m) => ({ ...m, at: new Date().toISOString() }))] });
  return { made, swapped: need.length, skipped: all.length - need.length };
}
module.exports = { finish, standIns, STAGES };
