'use strict';
// The edit plan becomes a timeline: every clip on a track, in whole frames. No media is touched here.
//
//   V1 main picture   V2 second angle and b-roll   V3 trailers and gameplay   V4 articles and pictures
//   V5 quote cards and graphics   V6 effects        A1 voice   A2 sound under b-roll   A3 trailer sound   A4 effects   A5 music
const A = require('./audio');
const { faceBetween } = require('./look');
const crypto = require('crypto');

const TICKS = 254016000000;
const FILLER = /^(um+|uh+|uhm+|erm+|er|hmm+|mm+)$/i;

/** 29.97 -> { timebase: 30, ntsc: true, rate: 29.97002997 } */
function rateOf(fps) {
  const tb = Math.max(1, Math.round(fps));
  const ntsc = Math.abs(fps - tb * 1000 / 1001) < Math.abs(fps - tb) && tb % 25 !== 0;
  return { timebase: tb, ntsc, rate: ntsc ? tb * 1000 / 1001 : tb };
}

/** Frame size and rate: whatever the main camera mostly shot, vertical for shorts. */
function frameFor(type, clips, items) {
  const used = new Set(items.map((i) => i.clip).filter(Boolean));
  const pool = clips.filter((c) => used.has(c.id));
  const main = pool.filter((c) => c.kind === 'main'); const from = main.length ? main : pool.length ? pool : clips;
  const most = (f) => { const n = new Map(); for (const c of from) n.set(f(c), (n.get(f(c)) || 0) + (c.duration || 1)); return [...n].sort((a, b) => b[1] - a[1])[0]?.[0]; };
  const fps = Number(most((c) => { const r = rateOf(c.fps); return r.rate.toFixed(5); }) || 29.97003);
  const snap = [24000 / 1001, 24, 25, 30000 / 1001, 30, 48, 50, 60000 / 1001, 60].sort((a, b) => Math.abs(a - fps) - Math.abs(b - fps))[0];
  if (type === 'short') return { w: 1080, h: 1920, ...rateOf(snap) };
  const big = Number(most((c) => (Math.max(c.width, c.height) >= 3800 ? 1 : 0)) || 0);
  return { w: big ? 3840 : 1920, h: big ? 2160 : 1080, ...rateOf(snap) };
}

/** Size and position of a picture in the frame. z = extra zoom (1 = none). Offsets are parts of the frame's width and height. */
function placeIn(src, frame, z = 1, face = null) {
  const sa = src.w / src.h, fa = frame.w / frame.h;
  const fill = Math.max(frame.w / src.w, frame.h / src.h), fit = Math.min(frame.w / src.w, frame.h / src.h);
  const upright = fa > 1 && sa < 1;                                // a tall phone clip in a wide video keeps its whole height
  const s = (upright ? fit : fill) * z;
  const dw = src.w * s / frame.w, dh = src.h * s / frame.h;       // shown size, in frames
  let x = 0, y = 0;
  if (face && !upright) {
    const narrow = dw / z > 1.02;                                  // cropping the sides: bring the face to the middle
    x = narrow ? (0.5 - face.x) * dw : (face.x - 0.5) * (1 - z);
    y = dh / z > 1.02 ? (0.45 - face.y) * dh : (face.y - 0.5) * (1 - z);
  }
  const mx = Math.max(0, (dw - 1) / 2), my = Math.max(0, (dh - 1) / 2);
  return { scale: Math.round(s * 1e5) / 1e3, x: r4(Math.max(-mx, Math.min(mx, x))), y: r4(Math.max(-my, Math.min(my, y))) };
}
const r4 = (n) => Math.round(n * 1e4) / 1e4 || 0;

/** The parts of a run worth keeping: pauses longer than the style allows are closed, and lone "um"s go. */
function pieces(clip, ids, style) {
  const set = new Set(ids);
  const raw = [];
  for (const p of clip.phrases) {
    if (!set.has(p.id)) { raw.push(null); continue; }
    let a = p.a, hard = false; const spans = [];      // hard: this edge is where an "um" was, so it gets no breathing room
    if (style.fillers && clip.env) {
      p.words.forEach((w, i) => {
        if (!FILLER.test(w.w.replace(/[^a-z]/gi, ''))) return;
        const prev = p.words[i - 1], next = p.words[i + 1];
        const L = prev ? A.quietest(clip.env, Math.max(prev.b - 0.05, w.a - 0.12), w.a + 0.04) : p.a;
        const R = next ? A.quietest(clip.env, w.b - 0.04, Math.min(next.a + 0.05, w.b + 0.15)) : p.b;
        const quiet = (t) => clip.env[Math.round(t / A.HOP)] < clip.level.threshold;
        // only when there is real quiet on both sides, so no neighbouring word is clipped
        if ((prev && !quiet(L)) || (next && !quiet(R)) || R - L < 0.12) return;
        if (L - a > 0.15) spans.push([a, L, p.id, hard, true]);
        a = R; hard = true;
      });
    }
    if (p.b - a > 0.08) spans.push([a, p.b, p.id, hard, false]);
    raw.push(...spans);
  }
  const out = [];
  let cut = true;
  for (const s of raw) {
    if (!s) { cut = true; continue; }
    const last = out[out.length - 1];
    if (last && !cut && !s[3] && !last.hardEnd && s[0] - last.b <= style.gap) { last.b = s[1]; last.hardEnd = s[4]; last.marks.push([s[2], s[0]]); } else out.push({ a: s[0], b: s[1], hardStart: s[3], hardEnd: s[4], marks: [[s[2], s[0]]] });
    cut = false;
  }
  // breathing room, never into the next thing said (kept or not)
  const edges = clip.phrases.map((p) => [p.a, p.b]);
  for (const o of out) {
    const before = Math.max(0, ...edges.filter((e) => e[1] <= o.a + 0.001).map((e) => e[1]));
    const after = Math.min(clip.duration, ...edges.filter((e) => e[0] >= o.b - 0.001).map((e) => e[0]));
    if (!o.hardEnd) o.b = Math.min(after, o.b + style.padOut); if (!o.hardStart) o.a = Math.max(before, o.a - style.padIn);
  }
  for (let i = 1; i < out.length; i++) if (out[i].a < out[i - 1].b && out[i].a >= out[i - 1].a) { const m = (out[i].a + out[i - 1].b) / 2; out[i].a = m; out[i - 1].b = m; }
  return out;
}

function buildSequence({ plan, seq, index, name, type, style, clips, assets, sync = [], kit = [], white, extras = {} }) {
  const byId = new Map(clips.map((c) => [c.id, c]));
  const F = frameFor(type, clips, seq.items);
  const fr = (s) => Math.round(s * F.rate);
  const V = [[], [], [], [], [], []], S = [[], [], [], [], []];
  const at = new Map();                    // phrase id -> first frame it's heard
  const spans = [];                        // what's where, for change requests
  const itemAt = [];
  const talk = [];                         // [start, end] of anything the music should duck under
  let pos = 0;

  const free = (track, c) => {             // keeps a track free of overlaps: earlier clips win
    for (const o of track) { if (c.start < o.end && c.end > o.start) { if (c.start >= o.start) { const d = o.end - c.start; c.start += d; if (!c.still) c.in += d; } else c.end = o.start; } }
    if (c.end - c.start < Math.max(2, fr(0.35)) && !c.brief) return null;
    track.push(c); track.sort((a, b) => a.start - b.start); return c;
  };
  const pic = (c, inF, start, len, extra = {}) => {
    const max = Math.floor(c.duration * F.rate + 0.01);
    inF = Math.max(0, Math.min(inF, max - 1)); len = Math.min(len, max - inF);
    return { file: c.file, media: c, name: c.name, in: inF, start, end: start + len, ...extra };
  };
  // Styles with a glide: every zoom eases in over about a second, then holds. It eases back out when the next
  // line carries on from the same camera, so the picture never jumps; otherwise the cut ends it.
  const zoomed = (it) => style.glide > 0 && it && it.zoom && it.zoom !== 'none' && (it.type === 'say' || it.type === 'show');
  const same = (a, b) => a && b && a.type === 'say' && b.type === 'say' && a.clip === b.clip && (a.angle || '') === (b.angle || '');
  const glide = (k, total) => {
    const it = seq.items[k], prev = seq.items[k - 1], next = seq.items[k + 1];
    const stay = same(prev, it) && held === k - 1, wide = same(it, next) && !zoomed(next), out = wide && !(stay && total < fr(1.2));
    const moves = (stay ? 0 : 1) + (out ? 1 : 0), n = Math.min(fr(style.glide), Math.floor((total - 1) * (moves > 1 ? 0.35 : 0.6)));
    if (moves && n < fr(0.4)) return null;                     // too short to move gently: leave it alone
    held = k;
    return { top: style.punch / 100, n, in: !stay, out, total };
  };
  const ease = (x) => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t); };
  const glideAt = (g, f) => 1 + (g.top - 1) * Math.min(g.in ? ease(f / g.n) : 1, g.out ? ease((g.total - 1 - f) / g.n) : 1);
  /** The part of a glide that falls on one cut. Premiere reads XML keyframes as straight lines, so the curve is written as short steps. */
  const gliding = (v, clip, g, gone) => {
    const len = v.end - v.start, face = faceBetween(clip.faces, v.in / F.rate, (v.in + len) / F.rate), src = { w: clip.width, h: clip.height };
    const step = Math.max(1, Math.round(F.rate / 15)), at = new Set([0, len - 1]);
    const span = (a, b) => { for (let f = a; f <= b; f += step) at.add(f - gone); at.add(b - gone); };
    if (g.in) span(0, g.n); if (g.out) span(g.total - 1 - g.n, g.total - 1);
    const keys = [...at].filter((f) => f >= 0 && f < len).sort((a, b) => a - b).map((f) => { const p = placeIn(src, F, glideAt(g, gone + f), face); return [f, p.scale, p.x, p.y]; });
    const [, scale, x, y] = keys[0];
    v.motion = keys.every((q) => q[1] === scale) ? { scale, x, y } : { scale, x, y, keys };
  };
  let held = -9;
  const motion = (c, clip, inF, len, zoom) => {
    const face = faceBetween(clip.faces, inF / F.rate, (inF + len) / F.rate), src = { w: clip.width, h: clip.height };
    const base = placeIn(src, F, 1, face);
    if (zoom === 'punch') c.motion = placeIn(src, F, style.punch / 100, face);
    else if (zoom === 'push' && len > fr(0.8)) c.motion = { from: base, to: placeIn(src, F, style.push / 100, face) };
    else c.motion = base;
  };

  seq.items.forEach((it, k) => {
    itemAt[k] = pos;
    const from = pos;
    if (it.type === 'say') {
      const c = byId.get(it.clip), ps = pieces(c, it.ids, style);
      const other = it.angle && sync.find((s) => (s.a === c.id && s.b === it.angle) || (s.b === c.id && s.a === it.angle));
      const total = ps.reduce((n, p) => n + fr(p.b) - fr(p.a), 0), g = zoomed(it) ? glide(k, total) : null; let gone = 0;
      for (const p of ps) {
        const inF = fr(p.a), v = pic(c, inF, pos, Math.max(1, fr(p.b) - inF));
        const len = v.end - v.start; if (len < 1) continue;
        motion(v, c, v.in, len, it.zoom === 'push' || style.glide > 0 ? 'none' : it.zoom);
        if (g) gliding(v, c, g, gone);
        else if (it.zoom === 'push' && !style.glide) {          // one slow move across all of the item's cuts
          const face = faceBetween(c.faces, p.a, p.b), src = { w: c.width, h: c.height }, z = (f) => 1 + (style.push / 100 - 1) * f;
          v.motion = { from: placeIn(src, F, z(gone / total), face), to: placeIn(src, F, z((gone + len) / total), face) };
        }
        gone += len;
        v.pair = `p${k}-${pos}`;
        V[0].push(v);
        if (c.hasAudio) { S[0].push({ file: c.file, media: c, name: c.name, in: v.in, start: v.start, end: v.end, db: c.gain || 0, pair: v.pair }); talk.push([v.start, v.end]); }
        for (const [id, t] of p.marks) if (!at.has(id)) at.set(id, Math.min(v.end - 1, v.start + Math.max(0, fr(t) - v.in)));
        if (other) {
          const o = byId.get(it.angle), t = other.a === c.id ? p.a - other.offset : p.a + other.offset;
          if (t >= 0 && t + (p.b - p.a) <= o.duration) { const w = pic(o, fr(t), v.start, len, {}); motion(w, o, w.in, len, 'none'); free(V[1], w); }
        }
        spans.push({ start: v.start, end: v.end, item: k, clip: c.id, in: v.in / F.rate, ids: p.marks.map((m) => m[0]) });
        pos = v.end;
      }
      for (const b of it.cover) {
        const o = byId.get(b.clip), s = at.get(b.from); if (s == null) continue;
        const len = Math.min(fr(b.out - b.in), pos - s); if (len < fr(0.5)) continue;
        const v = pic(o, fr(b.in), s, len, { pair: `b${k}-${s}-${b.clip}` }); motion(v, o, v.in, v.end - v.start, 'none');
        const put = free(V[1], v);
        if (put && o.hasAudio) free(S[1], { file: o.file, media: o, name: o.name, in: put.in, start: put.start, end: put.end, db: (o.gain || 0) - 22, pair: v.pair });
      }
      for (const x of it.fx) {
        const f = at.get(x.at); if (f == null) continue;
        if (x.type === 'flash' && white) free(V[5], { file: white.file, media: white, name: 'Flash', still: true, brief: true, in: 0, start: f, end: f + 6, motion: { scale: 100, x: 0, y: 0 }, opacity: [[0, 75], [5, 0]] });
        if (x.type === 'shake') {
          const v = V[0].find((c2) => f >= c2.start && f < c2.end); if (!v || v.motion.from || v.motion.keys) continue;
          const b = v.motion, n = Math.min(12, v.end - f), rnd = seeded(`${it.clip}${f}`);
          const keys = [[Math.max(0, f - v.start - 1), b.x, b.y]];
          for (let i = 0; i < n - 1; i += 2) { const fall = 1 - i / n; keys.push([f - v.start + i, r4(b.x + (rnd() - 0.5) * 0.028 * fall), r4(b.y + (rnd() - 0.5) * 0.028 * fall)]); }
          keys.push([f - v.start + n - 1, b.x, b.y]);
          v.motion = { scale: Math.round(b.scale * 1.035 * 1000) / 1000, x: b.x, y: b.y, moves: keys.filter((q, i, a) => !i || q[0] > a[i - 1][0]) };
        }
      }
    } else if (it.type === 'show') {
      const c = byId.get(it.clip), v = pic(c, fr(it.in), pos, fr(it.out - it.in));
      v.pair = `s${k}`; motion(v, c, v.in, v.end - v.start, style.glide > 0 ? 'none' : it.zoom);
      const g = zoomed(it) ? glide(k, v.end - v.start) : null; if (g) gliding(v, c, g, 0);
      V[0].push(v);
      if (c.hasAudio && it.sound !== 'mute') S[1].push({ file: c.file, media: c, name: c.name, in: v.in, start: v.start, end: v.end, db: Math.min(6, c.gain || 0) - (it.sound === 'low' ? 16 : 5), pair: v.pair });
      spans.push({ start: v.start, end: v.end, item: k, clip: c.id, in: v.in / F.rate, ids: [] });
      pos = v.end;
    } else {
      const a = assets.find((x) => x.id === it.asset), len = fr(it.seconds);
      const got = a && a.files && a.files.find((f) => f.video);
      if (got) {
        const v = pic(got, fr(got.from || 0), pos, len, { pair: `t${k}` }); v.motion = placeIn({ w: got.width, h: got.height }, F, 1);
        V[2].push(v);
        if (got.hasAudio) { S[2].push({ file: got.file, media: got, name: got.name, in: v.in, start: v.start, end: v.end, db: got.gain || 0, pair: v.pair }); talk.push([v.start, v.end]); }
        pos = v.end; a.frame = v.start;
      } else {
        const stills = (a && a.files) || (a && a.placeholder ? [a.placeholder] : []);
        if (stills[0]) V[2].push({ file: stills[0].file, media: stills[0], name: stills[0].name, still: true, in: 0, start: pos, end: pos + len, motion: { scale: 100, x: 0, y: 0 } });
        if (a) a.frame = pos;
        pos += len;
      }
      spans.push({ start: from, end: pos, item: k, asset: it.asset, ids: [] });
    }
    for (const s of it.sfx || []) {
      const kitItem = pick(kit, 'sfx', s.use); if (!kitItem) continue;
      const f = s.at != null && at.get(s.at) != null ? at.get(s.at) : from;
      const lead = /whoosh|riser|swish/i.test(kitItem.name) ? Math.min(f, fr(/riser/i.test(kitItem.name) ? kitItem.duration : 0.18)) : 0;
      free(S[3], { file: kitItem.file, media: kitItem, name: kitItem.name, brief: true, in: 0, start: f - lead, end: f - lead + Math.max(1, Math.floor(Math.min(kitItem.duration, 6) * F.rate + 0.01)), db: kitItem.gain ?? -10 });
    }
  });

  // assets over the talking
  for (const a of assets) {
    if (!a.at || seq.items.some((i) => i.asset === a.id)) continue;
    const s = at.get(a.at) ?? near(a.at, at, clips); if (s == null || s >= pos) continue;
    a.frame = a.frame ?? s;
    const files = a.files && a.files.length ? a.files : a.placeholder ? [a.placeholder] : [];
    const len = Math.min(fr(a.seconds), pos - s); let f0 = s;
    files.forEach((f, i) => {
      const share = i === files.length - 1 ? s + len - f0 : Math.round(len * (f.share || 1 / files.length));
      if (share < 3) return;
      const ti = f.video ? 2 : a.kind === 'quote' || a.kind === 'graphic' ? 4 : 3;
      if (f.video) { const v = pic(f, fr(f.from || 0), f0, share); v.motion = placeIn({ w: f.width, h: f.height }, F, 1); free(V[ti], v); }
      else {
        const full = f.width === F.w && f.height === F.h;
        const m = full ? { scale: 100, x: 0, y: 0 } : fitCard(f, F);
        const fade = Math.min(6, Math.floor(share / 4));
        free(V[ti], { file: f.file, media: f, name: f.name, still: true, in: 0, start: f0, end: f0 + share, motion: a.placeholder && f === a.placeholder ? m : { from: m, to: { ...m, scale: Math.round(m.scale * 1.035 * 1000) / 1000 } }, opacity: i === 0 ? [[0, 0], [fade, 100]] : undefined });
      }
      f0 += share;
    });
  }

  // music, ducked under anything said
  const joined = []; for (const t of talk.sort((x, y) => x[0] - y[0])) { const l = joined[joined.length - 1]; if (l && t[0] - l[1] < fr(1.1)) l[1] = Math.max(l[1], t[1]); else joined.push([...t]); }
  for (const m of seq.music) {
    const tr = pick(kit, 'music', m.use); if (!tr) continue;
    const s = itemAt[m.from], e = m.to + 1 < itemAt.length ? itemAt[m.to + 1] : pos; if (!(e - s > fr(2))) continue;
    const under = style.music - (m.quiet ? 5 : 0) - (tr.lufs ?? -14), open = style.musicOpen - (m.quiet ? 5 : 0) - (tr.lufs ?? -14);
    let f = s; const whole = Math.max(fr(3), Math.floor(tr.duration * F.rate) - 1);
    while (f < e - fr(1)) {
      const end = Math.min(e, f + whole), len = end - f, up = fr(0.4);
      const lvl = (x) => (joined.some((t) => x >= t[0] - up && x < t[1] + up / 2) ? under : open);
      const keys = [[0, -60], [Math.min(fr(0.6), Math.floor(len / 4)), lvl(f + fr(0.6))]];
      for (const t of joined) {
        for (const [p, q, a1, b1] of [[t[0] - up, t[0], open, under], [t[1], t[1] + up, under, open]]) if (p > f + fr(0.7) && q < end - fr(1.6)) keys.push([p - f, a1], [q - f, b1]);
      }
      keys.push([Math.max(keys[keys.length - 1][0] + 1, len - fr(1.5)), keys[keys.length - 1][1]], [len - 1, -60]);
      S[4].push({ file: tr.file, media: tr, name: tr.name, in: 0, start: f, end, keys: keys.sort((a, b) => a[0] - b[0]).filter((q, i, a) => !i || q[0] > a[i - 1][0]).map(([a, b]) => [a, Math.round(Math.max(-60, Math.min(12, b)) * 10) / 10]) });
      f = end;
    }
  }

  // things a person should look at
  const needs = [];
  const need = (frame, kind, text, more = {}) => { frame = frame == null ? null : Math.max(0, Math.min(pos - 1, frame)); needs.push({ id: crypto.createHash('sha1').update(`${index}|${kind}|${text}`).digest('hex').slice(0, 10), seq: index, frame, seconds: frame == null ? null : Math.round(frame / F.rate * 100) / 100, kind, text, ...more }); };
  for (const a of assets) {
    if (a.frame == null) continue;
    if (a.state === 'missing') need(a.frame, 'missing', `Missing ${a.kind}: ${a.label}. ${a.why || ''}`.trim(), { asset: a.id, link: a.link || '' });
    else if (a.state === 'check') need(a.frame, 'found', `Found, please check: ${a.label}${a.why ? `. ${a.why}` : ''}`, { asset: a.id, link: a.link || '' });
  }
  for (const n of plan.needs) { const f = n.at ? at.get(n.at) ?? near(n.at, at, clips) : null; if (n.at && f == null && plan.sequences.length > 1) continue; need(f, n.kind, n.text); }
  for (const n of plan.notes) if (n.open) need(n.ids[0] ? near(n.ids[0], at, clips) : null, 'note', `Your edit note wasn’t followed: “${n.ids.map((x) => phraseText(clips, x)).join(' ')}”. ${n.did}`);
  for (const c of clips) for (const p of (c.look && c.look.private) || []) {
    const hit = [...V[0], ...V[1], ...V[2]].find((v) => v.media === c && Number(p.t) >= v.in / F.rate - 2 && Number(p.t) <= (v.in + v.end - v.start) / F.rate + 2);
    if (hit) need(hit.start + Math.max(0, Math.min(hit.end - hit.start - 1, fr(p.t) - hit.in)), 'private', `Private detail may be on screen: ${p.what}`);
  }
  const used = new Set([...V[0], ...V[1]].map((v) => v.media));
  const log = [...used].filter((c) => /log/i.test(c.gamma || '')); if (log.length) need(null, 'colour', `${log.length} clip${log.length > 1 ? 's were' : ' was'} shot in ${log[0].gamma}. Add your LUT before export.`);
  if ([...used].some((c) => c.hdr)) need(null, 'colour', 'Some clips are HDR. Check their brightness next to the others.');
  for (const t of extras.general || []) need(null, 'check', t);
  needs.sort((a, b) => (a.frame ?? 1e12) - (b.frame ?? 1e12));

  const markers = [];
  seq.items.forEach((it, k) => { if (it.section && (k === 0 || seq.items.slice(0, k).reverse().find((x) => x.section)?.section !== it.section)) markers.push({ frame: itemAt[k], name: it.section, comment: '' }); });
  for (const n of needs) if (n.frame != null) markers.push({ frame: n.frame, name: 'NEEDS YOU', comment: n.text, need: true });
  return { name, frame: F, length: pos, video: V, audio: S, markers, needs, spans, seconds: pos / F.rate };
}

function fitCard(f, F) { const s = Math.min(F.w * 0.86 / f.width, F.h * 0.86 / f.height); return { scale: Math.round(s * 1e5) / 1e3, x: 0, y: 0 }; }
const phraseText = (clips, id) => { for (const c of clips) for (const p of c.phrases || []) if (p.id === id) return p.text; return ''; };

/** Where a phrase that was cut would have been: the next thing kept from its clip, or else the last one before it. */
function near(id, at, clips) {
  for (const c of clips) {
    const i = (c.phrases || []).findIndex((p) => p.id === id); if (i < 0) continue;
    for (let k = i; k < c.phrases.length; k++) if (at.has(c.phrases[k].id)) return at.get(c.phrases[k].id);
    for (let k = i; k >= 0; k--) if (at.has(c.phrases[k].id)) return at.get(c.phrases[k].id);
  }
  return null;
}

/** A kit item by name, or by how well its name and tags match the words asked for. */
function pick(kit, type, use) {
  const list = kit.filter((k) => k.type === type), want = String(use || '').toLowerCase().trim();
  if (!list.length || !want) return null;
  const exact = list.find((k) => k.name.toLowerCase() === want || k.name.toLowerCase().replace(/\.[^.]+$/, '') === want); if (exact) return exact;
  const words = want.split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  let best = null, top = 0;
  for (const k of list) { const hay = `${k.name} ${k.tags || ''}`.toLowerCase(); const n = words.filter((w) => hay.includes(w)).length + (hay.includes(want) ? 1 : 0); if (n > top) { top = n; best = k; } }
  return best || (type === 'music' ? list[parseInt(crypto.createHash('sha1').update(want).digest('hex').slice(0, 6), 16) % list.length] : null);
}

function seeded(s) { let h = parseInt(crypto.createHash('sha1').update(s).digest('hex').slice(0, 8), 16); return () => { h = (h * 1664525 + 1013904223) >>> 0; return h / 4294967296; }; }

module.exports = { buildSequence, pieces, placeIn, rateOf, frameFor, pick, near, TICKS };
