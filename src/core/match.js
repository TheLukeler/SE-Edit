'use strict';
// Does this page really say what Luke remembered? Compares his words with the article's, loosely.
const STOP = new Set('a an the of to in on at for and or but is are was were be been it its that this with as by from he she they his her their we you i not'.split(' '));
const NUM = { zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10', twenty: '20', thirty: '30', forty: '40', fifty: '50', hundred: '100', million: 'm', billion: 'b' };
function stem(w) { w = w.toLowerCase().replace(/[’']s$/, '').replace(/[^a-z0-9]/g, ''); w = NUM[w] || w; return w.length > 5 ? w.replace(/(ing|ed|es|ly|s)$/, '') : w.length > 3 ? w.replace(/s$/, '') : w; }
const key = (t) => String(t).split(/\s+/).map(stem).filter(Boolean);

/** Best-matching sentence (or two together) in the page's paragraphs. score 0..1 */
function bestPassage(paras, quote) {
  const q = key(quote).filter((w) => !STOP.has(w)); if (!q.length) return null;
  const want = new Set(q); let best = null;
  const df = new Map(); let count = 0;
  const all = [];
  paras.forEach((p, pi) => { const ss = String(p).match(/[^.!?]+(?:[.!?]+["”’)]*|$)/g) || [p]; ss.forEach((s, si) => { const k = new Set(key(s)); count++; for (const w of want) if (k.has(w)) df.set(w, (df.get(w) || 0) + 1); all.push({ pi, si, s: s.trim(), k }); }); });
  const weight = (w) => Math.log(1 + count / (1 + (df.get(w) || 0))) + 0.3;
  const total = [...want].reduce((a, w) => a + weight(w), 0);
  const score = (k) => [...want].reduce((a, w) => a + (k.has(w) ? weight(w) : 0), 0) / total;
  all.forEach((x, i) => {
    const one = score(x.k); if (!best || one > best.score + 1e-9) best = { score: one, para: x.pi, text: x.s };
    const y = all[i + 1];
    if (y && y.pi === x.pi) { const two = score(new Set([...x.k, ...y.k])) - 0.08; if (two > best.score + 0.05) best = { score: two, para: x.pi, text: `${x.s} ${y.s}` }; }
  });
  if (best) best.score = Math.round(best.score * 100) / 100;
  return best;
}

/** Same numbers and same yes/no? If not, the two may mean different things. */
function differs(quote, passage) {
  const n = (t) => new Set((String(t).match(/\d[\d,.]*/g) || []).map((x) => x.replace(/[,.]+$/, '').replace(/,/g, '')));
  const a = n(quote), b = n(passage); for (const x of a) if (!b.has(x)) return true;
  const neg = (t) => /\b(not|never|no|won['’]t|isn['’]t|doesn['’]t|didn['’]t|can['’]t|cannot|without|denied|denies)\b/i.test(t);
  return neg(quote) !== neg(passage);
}

function sameOutlet(outlet, url, site = '') {
  const o = String(outlet || '').toLowerCase().replace(/^the /, '').replace(/[^a-z0-9]/g, ''); if (!o) return true;
  let host = ''; try { host = new URL(url).hostname.toLowerCase().replace(/^www\./, '').replace(/[^a-z0-9.]/g, ''); } catch (_) {}
  const flat = host.replace(/\./g, ''), s = String(site).toLowerCase().replace(/[^a-z0-9]/g, '');
  const short = { nyt: 'nytimes', newyorktimes: 'nytimes', wallstreetjournal: 'wsj', washingtonpost: 'washingtonpost', eurogamer: 'eurogamer', vgc: 'videogameschronicle' }[o];
  return flat.includes(o) || (s && (s.includes(o) || o.includes(s))) || (short ? flat.includes(short) : false);
}

/** 'same' | 'near' | 'far' | 'unknown' */
function dateMatch(said, published, now = new Date()) {
  const p = Date.parse(published || ''); if (!said || !Number.isFinite(p)) return 'unknown';
  let t = String(said).replace(/(\d)(st|nd|rd|th)\b/gi, '$1');
  if (!/\b(19|20)\d\d\b/.test(t)) t += ` ${new Date(p).getUTCFullYear()}`;
  const s = Date.parse(`${t} UTC`); if (!Number.isFinite(s)) return 'unknown';
  const d = Math.abs(s - p) / 864e5; return d <= 1.6 ? 'same' : d <= 7 ? 'near' : 'far';
}

module.exports = { bestPassage, differs, sameOutlet, dateMatch };
