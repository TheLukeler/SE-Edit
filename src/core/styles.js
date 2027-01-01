'use strict';
// Style sheets: how each kind of video should feel. Plain words for Claude, numbers for the cutter.
// Luke and the editors can change both in the app (Style sheets).

const STYLES = {
  vlog: {
    label: 'Travel vlog',
    rules: [
      'Open on the most interesting ten seconds of the day, then go back to the start. No "hey guys" throat-clearing.',
      'Tell it in the order it happened unless the brief says otherwise.',
      'Keep Luke’s personality: jokes, reactions and asides stay when they land. Cut repeats, false starts, wandering and logistics nobody needs.',
      'Cover jump cuts and explanations with b-roll of what he is talking about. Let good places breathe: a few seconds of b-roll with its own sound between talking sections.',
      'Pace it like an MKBHD video: calm and deliberate, one thought at a time. About seven cuts a minute across the video, quicker in the first 30 seconds, never frantic.',
      'Talk and b-roll take turns. Go to b-roll when it shows the thing being talked about, stay on it for a few shots, then come back to Luke for the opinion.',
      'Slow down for the verdict or the most honest moment near the end: one unbroken shot of Luke, no b-roll, no zoom, no effects.',
      'Zoom only on a punchline, a reaction or an important line. Each zoom is a quick, smooth glide in that then holds. Most talking has no zoom.',
      'Sound effects are seasoning: a soft whoosh on a change of place, a hit on a big reveal. Never more than about one every 20 seconds.',
      'If there is music, change it when the place or mood changes, and take it out completely for a serious or funny beat.',
    ].join('\n'),
    gap: 0.45, padIn: 0.1, padOut: 0.2, punch: 114, push: 108, glide: 1, voice: -14, music: -34, musicOpen: -24, fillers: true,
  },
  short: {
    label: 'Short-form',
    rules: [
      'Vertical, 20 to 58 seconds, one idea each. The first line has to stop a scroll: start on the claim, the reaction or the question, never on set-up.',
      'Each short must make sense to someone who has seen nothing else.',
      'Tight: no pauses. Punch in on alternate lines to hide cuts and keep energy up.',
      'End on the strongest line, not on a trail-off.',
      'No captions.',
    ].join('\n'),
    gap: 0.12, padIn: 0.05, padOut: 0.09, punch: 116, push: 110, glide: 0, voice: -14, music: -36, musicOpen: -28, fillers: true,
  },
  long: {
    label: 'Main channel long-form',
    rules: [
      'This is a rough cut for the editors. When unsure, keep it and add a "check" need rather than cutting.',
      'Use the last good take of anything said more than once.',
      'Put gameplay, trailers, articles and quote cards over the talk where they prove or show the point.',
      'Pace it like an MKBHD video: calm and deliberate, one thought at a time. About seven cuts a minute across the video, quicker in the first 30 seconds, never frantic.',
      'Talk and b-roll take turns. Go to b-roll when it shows the thing being talked about, stay on it for a few shots, then come back to Luke for the opinion.',
      'Slow down for the verdict or the most honest moment near the end: one unbroken shot of Luke, no b-roll, no zoom, no effects.',
      'Zoom only on the key argument of a section: a smooth glide in that then holds. No jokey sound effects on serious points.',
      'Sponsor reads are never cut, shortened or covered. Add a "sponsor" need so a person checks them against the brief.',
      'Name the sections after what they argue.',
    ].join('\n'),
    gap: 0.5, padIn: 0.12, padOut: 0.22, punch: 110, push: 106, glide: 1, voice: -14, music: -36, musicOpen: -26, fillers: true,
  },
};

const NUMS = { gap: [0.05, 1.5], padIn: [0, 0.5], padOut: [0, 0.6], punch: [100, 150], push: [100, 140], glide: [0, 3], voice: [-20, -10], music: [-50, -20], musicOpen: [-45, -14] };

/** The built-in sheet with the team's changes on top. */
function styleFor(type, saved = {}) {
  const base = STYLES[type] || STYLES.vlog, own = saved[type] || {};
  const out = { ...base };
  if (typeof own.rules === 'string' && own.rules.trim()) out.rules = own.rules;
  if (typeof own.fillers === 'boolean') out.fillers = own.fillers;
  for (const [k, [lo, hi]] of Object.entries(NUMS)) if (Number.isFinite(own[k])) out[k] = Math.max(lo, Math.min(hi, own[k]));
  if (Array.isArray(own.learned) && own.learned.length) out.learned = own.learned.slice(-40);
  return out;
}

module.exports = { STYLES, NUMS, styleFor };
