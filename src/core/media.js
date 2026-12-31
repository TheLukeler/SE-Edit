'use strict';
// ffprobe a video file into the few facts the renderer needs.

const fs = require('fs');
const path = require('path');
const { run } = require('./proc');

function frac(s) {
  const m = /^(\d+(?:\.\d+)?)[/:](\d+(?:\.\d+)?)$/.exec(String(s || ''));
  if (!m) { const n = parseFloat(s); return Number.isFinite(n) ? n : 0; }
  const d = parseFloat(m[2]);
  return d ? parseFloat(m[1]) / d : 0;
}

/** Make, model, time and gamma from the file's own tags, plus Sony's sidecar XML when it sits beside the clip. */
function cameraFacts(j, file) {
  const tags = {};
  for (const o of [j.format, ...(j.streams || [])]) for (const [k, v] of Object.entries((o && o.tags) || {})) if (!(k.toLowerCase() in tags)) tags[k.toLowerCase()] = String(v);
  let make = tags['com.apple.quicktime.make'] || tags.make || tags['com.android.manufacturer'] || '';
  let model = tags['com.apple.quicktime.model'] || tags.model || tags['com.android.model'] || '';
  let gamma = '';
  const base = file.replace(/\.[^.]+$/, '');
  for (const side of [`${base}M01.XML`, `${base}M01.xml`]) {
    try {
      const x = fs.readFileSync(side, 'utf8');
      const m = /<Device[^>]*manufacturer="([^"]*)"[^>]*modelName="([^"]*)"/.exec(x);
      if (m) { make = m[1]; model = m[2]; }
      const g = /CaptureGammaEquation"\s+value="([^"]*)"/.exec(x);
      if (g) gamma = g[1];
      break;
    } catch (_) { /* no sidecar */ }
  }
  const name = path.basename(file).toUpperCase();
  const all = Object.values(tags).join(' ');
  if (!make && !model) {
    if (/GOPRO/i.test(all) || /^G[HXLP]\d{6}/.test(name)) make = 'GoPro';
    else if (/^DJI_/.test(name) || /\bDJI\b/.test(all)) make = 'DJI';
    else if (/^VID_\d{8}_\d{6}_\d{2}_\d{3}/.test(name) || /insta360/i.test(all)) make = 'Insta360';
    else if (/XAVC/i.test(tags.major_brand || '') || /^C\d{4}/.test(name)) make = 'Sony';
    else if (/^IMG_\d+/.test(name)) make = 'iPhone';
    else if (/^PXL_/.test(name)) { make = 'Google'; model = 'Pixel'; }
    else if (/^\d{8}_\d{6}/.test(name)) make = 'Samsung';
  }
  return { make, model, gamma, created: tags['com.apple.quicktime.creationdate'] || tags.creation_time || '', timecode: tags.timecode || '' };
}

async function probe(ffprobe, file) {
  const r = await run(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { timeoutMs: 60000 });
  if (r.code !== 0) throw new Error('Could not read this video: ' + ((r.stderr || '').trim().split('\n').pop() || 'ffprobe failed'));
  let j;
  try { j = JSON.parse(r.stdout); } catch (_) { throw new Error('Could not read this video (unexpected ffprobe output).'); }
  const v = (j.streams || []).find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  if (!v) throw new Error('No video track found in this file.');
  const a = (j.streams || []).find((s) => s.codec_type === 'audio');
  let w = v.width, h = v.height;
  let rot = 0;
  const sd = (v.side_data_list || []).find((x) => x.rotation != null);
  if (sd) rot = Number(sd.rotation) || 0;
  else if (v.tags && v.tags.rotate) rot = Number(v.tags.rotate) || 0;
  if (Math.abs(rot) % 180 === 90) [w, h] = [h, w];
  const sar = v.sample_aspect_ratio && v.sample_aspect_ratio !== 'N/A' && v.sample_aspect_ratio !== '0:1' ? frac(v.sample_aspect_ratio) || 1 : 1;
  const duration = parseFloat((j.format && j.format.duration) || v.duration) || 0;
  const fps = frac(v.avg_frame_rate) || frac(v.r_frame_rate) || 30;
  const rFps = frac(v.r_frame_rate);
  const vfr = !!(frac(v.avg_frame_rate) && rFps && Math.abs(frac(v.avg_frame_rate) - rFps) / rFps > 0.004);
  const hdr = /smpte2084|arib-std-b67/i.test(v.color_transfer || '');
  return {
    width: w, height: h, sar, rotation: rot, duration, fps: Math.min(120, Math.max(1, fps)),
    codec: v.codec_name, hasAudio: !!a, audioChannels: a ? a.channels : 0, hdr,
    vfr, ...cameraFacts(j, file),
    size: parseInt(j.format && j.format.size, 10) || 0,
  };
}

/** Sound files have no picture, so they get their own small probe. */
async function probeAudio(ffprobe, file) {
  const r = await run(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { timeoutMs: 60000 });
  let j; try { j = JSON.parse(r.stdout); } catch (_) { throw new Error('Could not read this sound file.'); }
  const a = (j.streams || []).find((s) => s.codec_type === 'audio');
  if (!a) throw new Error('No sound in this file.');
  return { duration: parseFloat((j.format && j.format.duration) || a.duration) || 0, audioChannels: a.channels || 2, sampleRate: Number(a.sample_rate) || 48000 };
}

module.exports = { probe, probeAudio, frac };
