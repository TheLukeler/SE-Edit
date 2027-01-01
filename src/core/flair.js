'use strict';
// How much is added on top of the cut. Five separate sliders, 1 (off) to 5. All at 1 is clean cuts and nothing else.
// Claude is told the levels, and the limits below hold whatever it answers. Things Luke asks for by name are always allowed.

const LEVELS = ['Off', 'Light', 'Balanced', 'Lively', 'Maximum'];
const SLIDERS = {
  zooms: { label: 'Zooms', hint: ['No zooms.', 'A few small ones on the lines that matter.', 'Regular, on punchlines and reactions.', 'Often.', 'Constant movement.'] },
  effects: { label: 'Visual effects', hint: ['No shakes or flashes.', 'Rare: one every few minutes at most.', 'On the biggest moments.', 'On most big moments.', 'As many as fit.'] },
  sounds: { label: 'Sound effects', hint: ['None.', 'Rare and soft.', 'A couple a minute.', 'Several a minute.', 'Nearly every beat.'] },
  broll: { label: 'B-roll over talking', hint: ['You on screen the whole time.', 'Only where it shows what you’re talking about.', 'Regularly.', 'Most of the talking.', 'Nearly all of it.'] },
  music: { label: 'Background music', hint: ['No music.', 'Quiet, in a few places.', 'Under about half.', 'Under most of it.', 'Throughout, and louder.'] },
};
// Luke, Jan 1 2027: vlogs start light; no music anywhere unless he opts in.
const DEFAULTS = {
  vlog: { zooms: 2, effects: 1, sounds: 1, broll: 2, music: 1 },
  short: { zooms: 3, effects: 1, sounds: 2, broll: 2, music: 1 },
  long: { zooms: 2, effects: 1, sounds: 1, broll: 3, music: 1 },
};
const clean = (v, d) => { const n = Math.round(Number(v)); return n >= 1 && n <= 5 ? n : d; };
function levelsFor(type, own, saved = {}) { const base = { ...(DEFAULTS[type] || DEFAULTS.vlog), ...(saved[type] || {}) }; return Object.fromEntries(Object.keys(SLIDERS).map((k) => [k, clean((own || {})[k], clean(base[k], 1))])); }

/** For Claude. */
function describe(l) {
  return `# How much to add (Luke's sliders; these win over the style sheet)\n${Object.entries(SLIDERS).map(([k, s]) => `- ${s.label}: ${l[k]} of 5, ${LEVELS[l[k] - 1].toLowerCase()}. ${s.hint[l[k] - 1]}`).join('\n')}
An over-edited video is worse than a plain one. At 1, add none of that kind. The exception is something Luke asks for in a spoken note, the brief or a change request: do it whatever the slider says, and put "asked": true on that item ("zoomAsked": true for a zoom). Never mark anything asked that he didn't ask for.`;
}

const ZOOM_SHARE = [0, 0.15, 0.35, 0.6, 1], FX_GAP = [Infinity, 150, 60, 25, 6], SFX_GAP = [Infinity, 60, 25, 12, 4], COVER = [0, 0.2, 0.45, 0.7, 0.95], MUSIC = [0, 0.3, 0.6, 0.9, 1];
const ZOOM_SIZE = [0, 0.55, 0.8, 1, 1.25];

/** Trims a checked plan to the levels. Returns how much was taken out of each. */
function limit(plan, l, clips) {
  const len = new Map(); for (const c of clips) for (const p of c.phrases || []) len.set(p.id, p.b - p.a);
  const cut = { zooms: 0, effects: 0, sounds: 0, broll: 0, music: 0 };
  for (const q of plan.sequences) {
    const secs = q.items.map((i) => (i.type === 'say' ? i.ids.reduce((n, x) => n + (len.get(x) || 0), 0) : i.type === 'show' ? i.out - i.in : i.seconds)), total = secs.reduce((a, b) => a + b, 0) || 1;
    let t = 0, lastFx = -1e9, lastSfx = -1e9, zoomed = 0, covered = 0, talked = 0, music = 0;
    q.items.forEach((it, k) => {
      const when = (id) => { let x = t; for (const p of it.ids || []) { if (p === id) break; x += len.get(p) || 0; } return x; };
      if (it.type === 'say') talked += secs[k];
      if (it.zoom && it.zoom !== 'none' && !it.zoomAsked) { if (l.zooms === 1 || zoomed + secs[k] > ZOOM_SHARE[l.zooms - 1] * Math.max(t + secs[k], Math.min(total, 40))) { it.zoom = 'none'; cut.zooms++; } else zoomed += secs[k]; }
      if (it.fx) it.fx = it.fx.filter((x) => { if (x.asked) return true; const w = when(x.at); if (w - lastFx < FX_GAP[l.effects - 1]) { cut.effects++; return false; } lastFx = w; return true; });
      if (it.sfx) it.sfx = it.sfx.filter((x) => { if (x.asked) return true; const w = when(x.at); if (w - lastSfx < SFX_GAP[l.sounds - 1]) { cut.sounds++; return false; } lastSfx = w; return true; });
      if (it.cover) it.cover = it.cover.filter((x) => { if (x.asked) return true; const d = x.out - x.in; if (l.broll === 1 || covered + d > COVER[l.broll - 1] * Math.max(talked, Math.min(total, 30))) { cut.broll++; return false; } covered += d; return true; });
      t += secs[k];
    });
    q.music = q.music.filter((m) => { if (m.asked) return true; const d = secs.slice(m.from, m.to + 1).reduce((a, b) => a + b, 0); if (l.music === 1 || (music > 0 && (music + d) / total > MUSIC[l.music - 1] + 0.1)) { cut.music++; return false; } music += d; return true; });
  }
  return cut;
}
/** The style sheet's zoom sizes and music level, scaled by the sliders. */
function tune(style, l) {
  const z = l.zooms === 1 ? 0.55 : ZOOM_SIZE[l.zooms - 1], m = l.music === 1 ? 0 : [0, -4, 0, 2, 5][l.music - 1];
  return { ...style, punch: Math.round(100 + (style.punch - 100) * z), push: Math.round(100 + (style.push - 100) * z), music: style.music + m, musicOpen: style.musicOpen + m };
}
module.exports = { LEVELS, SLIDERS, DEFAULTS, levelsFor, describe, limit, tune };
