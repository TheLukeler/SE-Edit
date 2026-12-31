'use strict';
// Words with times, from whisper.cpp on this computer. Then phrases, with spoken edit notes picked out.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const A = require('./audio');

/** Runs whisper on one WAV. Returns [{w, a, b, p}] (seconds). Falls back to the processor, then to plain timing, if the graphics card won't. */
async function whisper(o) {
  const dtw = /turbo/i.test(o.model) ? 'large.v3.turbo' : (/ggml-([\w.-]+?)(-q\d\w*)?\.bin$/i.exec(o.model) || [])[1] || (/base/i.test(o.model) ? 'base.en' : 'large.v3.turbo');
  const ways = [['-nfa', '-dtw', dtw], ['-nfa', '-dtw', dtw, '-ng'], ['-ng'], []]; let last;
  for (const extra of ways) { try { return await once(o, extra); } catch (e) { if (e.cancelled || e.missing) throw e; last = e; } }
  throw last;
}

function once({ bin, model, wav, prompt = '', language = 'en', threads = 6, signal, onPct = () => {} }, extra) {
  return new Promise((resolve, reject) => {
    const base = wav.replace(/\.wav$/i, '');
    const args = ['-m', model, '-f', wav, '-of', base, '-ojf', '-l', language, '-t', String(threads), '-pp', '-np', '-sns', '-mc', '64', ...extra];
    if (prompt) args.push('--prompt', prompt);
    const p = spawn(bin, args, { cwd: path.dirname(bin), windowsHide: true });
    let err = '';
    const abort = () => { try { p.kill(); } catch (_) {} };
    if (signal) signal.addEventListener('abort', abort, { once: true });
    const hear = (d) => { const s = String(d); err = (err + s).slice(-6000); const m = [...s.matchAll(/progress\s*=\s*(\d+)%/g)].pop(); if (m) onPct(Number(m[1])); };
    p.stdout.on('data', hear); p.stderr.on('data', hear);
    p.on('error', (e) => reject(Object.assign(new Error(`The transcriber couldn't start (${e.code || e.message}).`), { missing: e.code === 'ENOENT' })));
    p.on('close', (code) => {
      if (signal) signal.removeEventListener('abort', abort);
      if (signal && signal.aborted) { const e = new Error('Cancelled'); e.cancelled = true; return reject(e); }
      const f = `${base}.json`;
      if (code !== 0 || !fs.existsSync(f)) return reject(new Error(`The transcriber stopped (code ${code}). ${err.trim().split('\n').pop() || ''}`));
      try { resolve(wordsFrom(JSON.parse(fs.readFileSync(f, 'utf8')))); } catch (e) { reject(e); } finally { fs.rmSync(f, { force: true }); }
    });
  });
}

/**
 * whisper's tokens are pieces of words; a leading space starts a new one. With -dtw each piece also carries a moment
 * inside its own sound (t_dtw), which is far closer than the plain offsets, so those are used when they're there.
 */
function wordsFrom(j) {
  const out = [];
  for (const seg of j.transcription || []) {
    let fresh = true;
    for (const t of seg.tokens || []) {
      const x = t.text || '';
      if (/^\[_.*\]$/.test(x) || /^<\|.*\|>$/.test(x)) continue;
      const a = t.offsets.from / 1000, b = t.offsets.to / 1000, c = t.t_dtw > 0 ? t.t_dtw / 100 : null, letters = /[\p{L}\p{N}]/u.test(x);
      if (fresh || (/^\s/.test(x) && letters)) { const w = x.trim(); if (!w) continue; out.push({ w, a, b, p: t.p, n: 1, c0: c, c1: c }); fresh = false; }
      else if (out.length) { const l = out[out.length - 1]; l.w += x.trim(); l.b = Math.max(l.b, b); l.p = (l.p * l.n + t.p) / (l.n + 1); l.n++; if (c && letters) l.c1 = c; }
    }
  }
  const close = out.length > 0 && out.every((w) => w.c0);
  const words = out.map((w, i) => {
    let { a, b } = w; const prev = out[i - 1], next = out[i + 1];
    if (close) { a = Math.max(prev ? prev.c1 + 0.03 : 0, w.c0 - 0.12); b = Math.min(w.c1 + 0.18, next ? Math.max(w.c1 + 0.03, next.c0 - 0.1) : Infinity); }
    else if (next && next.a < b) b = Math.max(a + 0.02, next.a);
    return { w: w.w, a, b: Math.max(b, a + 0.04), p: w.p };
  });
  return words.filter((w) => !/^[[(♪].*[\])♪]$/.test(w.w));
}

const bare = (w) => w.toLowerCase().replace(/[^a-z0-9']/g, '');
const GHOST = /^(thank you|thanks for watching|thank you for watching|bye|you|subtitles by.*)$/i;

/** "Edit note" at word i? Speech-to-text also writes "editor's note", "edit notes" and "editing note". */
function isCue(words, i) {
  const a = bare(words[i].w), b = words[i + 1] ? bare(words[i + 1].w) : '';
  return /^(edit|edits|editor|editors|editor's|editing)$/.test(a) && /^(note|notes|noted)$/.test(b);
}

/**
 * whisper's times are loose around pauses: a word can be placed in the silence before it. Each word is moved onto
 * its own sound. Only words with no sound anywhere near them are dropped (whisper sometimes invents those).
 */
function retime(words, env, thr) {
  const out = [], loud = (t) => { const v = env[Math.round(t / A.HOP)]; return v != null && v > thr; };
  words.forEach((w, i) => {
    const next = words[i + 1], prevEnd = out.length ? out[out.length - 1].b : 0;
    let a = Math.max(w.a, Math.min(prevEnd, w.b - 0.03)), b = w.b;
    if (!loud(a)) {
      const limit = Math.min(a + 2, Math.max(b, next ? next.b - 0.06 : b + 0.6));
      let t = a; while (t < limit && !loud(t)) t += A.HOP;
      if (t < limit) { if (t > a + 0.05) a = t; b = Math.max(b, a + 0.06); } else if (!A.hasSound(env, a - 0.5, b + 0.5, thr)) return;
    }
    if (b - a > 0.35 && !loud(b)) { let t = b; while (t > a + 0.12 && !loud(t)) t -= A.HOP; if (b - t > 0.15) b = t + A.HOP; }
    out.push({ ...w, a, b });
  });
  return out;
}

/**
 * Words -> phrases. A phrase ends at a pause, a finished sentence with a breath after it, or before an edit note.
 * Each phrase's edges are moved to where its sound really starts and stops.
 */
function phrases(words, env, { pause = 0.45, maxLen = 14 } = {}) {
  const lv = A.levels(env);
  const heard = retime(words, env, lv.threshold);
  const out = [];
  let cur = null;
  const close = () => { if (cur) out.push(cur); cur = null; };
  for (let i = 0; i < heard.length; i++) {
    const w = heard[i], prev = heard[i - 1];
    const gap = prev ? w.a - prev.b : 0;
    const cue = isCue(heard, i);
    const ended = prev && /[.?!]["']?$/.test(prev.w);
    if (cur && (cue || gap >= pause || (ended && gap >= 0.12) || (ended && w.b - cur.words[0].a > 6) || w.b - cur.words[0].a > maxLen)) close();
    if (!cur) cur = { words: [], note: cue };
    cur.words.push(w);
  }
  close();
  // a note runs on through its following phrases until a clear pause
  for (let i = 1; i < out.length; i++) {
    const p = out[i - 1], q = out[i], only = p.note === true && p.words.length <= 3;      // "Edit note." and a think before the instruction
    if (p.note && !q.note && q.words[0].a - p.words[p.words.length - 1].b < (only ? 4 : 0.9) && !/\bend (of )?note\b/i.test(text(p))) q.note = 'more';
  }
  const kept = out.filter((p) => !(GHOST.test(text(p).replace(/[.!]/g, '').trim()) && p.words.reduce((a, w) => a + w.p, 0) / p.words.length < 0.6));
  return kept.map((p, i) => {
    const a = p.words[0].a, b = p.words[p.words.length - 1].b;
    const before = i ? kept[i - 1].words[kept[i - 1].words.length - 1].b : 0;
    const after = kept[i + 1] ? kept[i + 1].words[0].a : env.length * A.HOP;
    const [s, e] = A.snap(env, lv.threshold, a, b, Math.min(before, a), Math.max(after, b));
    return { a: s, b: e, text: text(p), note: p.note || undefined, words: p.words };
  });
}
const text = (p) => p.words.map((w) => w.w).join(' ');

module.exports = { retime, whisper, wordsFrom, phrases, isCue };
