'use strict';
// Writes the timeline as Final Cut Pro 7 XML, which Premiere turns into a normal, fully editable project.
const { pathToFileURL } = require('url');
const { TICKS, rateOf } = require('./build');

const esc = (s) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const el = (n, v) => `<${n}>${v}</${n}>`;
const rateXml = (r) => `<rate>${el('timebase', r.timebase)}${el('ntsc', r.ntsc ? 'TRUE' : 'FALSE')}</rate>`;
const gain = (db) => (db <= -60 ? 0 : Math.min(3.98109, 10 ** (db / 20))).toFixed(5);

/** file://localhost/C%3a/… the way Premiere writes it. */
function fileUrl(p, platform = process.platform) {
  const u = pathToFileURL(p, { windows: platform === 'win32' }).href.replace(/^file:\/\/\//, 'file://localhost/');
  return u.replace(/^(file:\/\/localhost\/[A-Za-z]):/, '$1%3a').replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29');
}

function toXml({ project, sequences, bins, platform }) {
  const files = new Map();
  const reg = (m) => { if (!files.has(m.file)) files.set(m.file, { id: files.size + 1, m, defined: false }); return files.get(m.file); };
  let itemNo = 0;
  const fileXml = (m, seqRate) => {
    const f = reg(m); if (f.defined) return `<file id="file-${f.id}"/>`;
    f.defined = true;
    const still = !m.duration || m.still, r = m.fps ? rateOf(m.fps) : seqRate;
    const v = m.width ? `<video>${still ? '' : el('duration', Math.floor(m.duration * r.rate + 0.01))}<samplecharacteristics>${rateXml(r)}${el('width', m.width)}${el('height', m.height)}<anamorphic>FALSE</anamorphic><pixelaspectratio>square</pixelaspectratio><fielddominance>none</fielddominance></samplecharacteristics></video>` : '';
    const ch = m.audioChannels || (m.hasAudio ? 2 : 0);
    const a = ch ? `<audio><samplecharacteristics><depth>16</depth><samplerate>48000</samplerate></samplecharacteristics>${el('channelcount', ch)}</audio>` : '';
    const tc = /^\d\d:\d\d:\d\d[:;]\d\d$/.test(m.timecode || '') ? m.timecode : '00:00:00:00';
    return `<file id="file-${f.id}">${el('name', esc(m.name))}${el('pathurl', esc(fileUrl(m.file, platform)))}${rateXml(r)}${still ? '' : el('duration', Math.floor(m.duration * r.rate + 0.01))}<timecode>${rateXml(r)}${el('string', tc)}<frame>0</frame>${el('displayformat', tc.includes(';') ? 'DF' : 'NDF')}</timecode><media>${v}${a}</media></file>`;
  };

  // the bins first, so every file is described once, up front
  const base = sequences[0].frame;
  const binXml = bins.filter((b) => b.items.length).map((b) => `<bin>${el('name', esc(b.name))}<children>${b.items.map((m) => {
    const f = reg(m), id = `masterclip-${f.id}`, still = !m.duration || m.still, r = m.fps ? rateOf(m.fps) : base;
    const dur = still ? Math.round(base.rate * 3600) : Math.floor(m.duration * r.rate + 0.01);
    const one = (audio) => `<track><clipitem id="clipitem-${++itemNo}">${el('masterclipid', id)}${el('name', esc(m.name))}${rateXml(r)}${audio ? '' : '<alphatype>none</alphatype>'}${fileXml(m, base)}${audio ? `<sourcetrack><mediatype>audio</mediatype>${el('trackindex', audio)}</sourcetrack>` : ''}</clipitem></track>`;
    const ch = Math.min(2, m.audioChannels || (m.hasAudio ? 2 : 0));
    return `<clip id="${id}" explodedTracks="true">${el('masterclipid', id)}<ismasterclip>TRUE</ismasterclip>${el('duration', dur)}${rateXml(r)}${el('name', esc(m.name))}<media>${m.width ? `<video>${one(0)}</video>` : ''}${ch ? `<audio>${Array.from({ length: ch }, (_, i) => one(i + 1)).join('')}</audio>` : ''}</media></clip>`;
  }).join('')}</children></bin>`).join('\n');

  const seqXml = sequences.map((q) => sequence(q)).join('\n');

  function sequence(q) {
    const F = q.frame, ids = new Map();
    // ids and positions are given out first, because linked clips have to name each other
    const vTracks = q.video.map((t) => t.slice().sort((a, b) => a.start - b.start)), aTracks = q.audio.map((t) => t.slice().sort((a, b) => a.start - b.start));
    const pairs = new Map(); const add = (k, v) => { if (k) { if (!pairs.has(k)) pairs.set(k, []); pairs.get(k).push(v); } };
    vTracks.forEach((t, ti) => t.forEach((c, ci) => { const id = `clipitem-${++itemNo}`; ids.set(c, [id]); add(c.pair, { id, type: 'video', track: ti + 1, clip: ci + 1 }); }));
    const chans = (c) => Math.max(1, Math.min(2, c.media.audioChannels || 2));
    aTracks.forEach((t, ti) => { const n = [0, 0]; t.forEach((c) => { const mine = []; for (let ch = 0; ch < chans(c); ch++) { const id = `clipitem-${++itemNo}`; mine.push(id); add(c.pair, { id, type: 'audio', track: ti * 2 + ch + 1, clip: ++n[ch] }); } ids.set(c, mine); }); });
    const links = (c) => { const p = pairs.get(c.pair); return p && p.length > 1 ? p.map((l) => `<link>${el('linkclipref', l.id)}${el('mediatype', l.type)}${el('trackindex', l.track)}${el('clipindex', l.clip)}${l.type === 'audio' ? '<groupindex>1</groupindex>' : ''}</link>`).join('') : ''; };
    const head = (c, id, attr = '') => {
      const still = c.still || !c.media.duration, total = still ? Math.round(F.rate * 3600) : Math.floor(c.media.duration * F.rate + 0.01);
      const len = c.end - c.start, tick = (f) => Math.round(f * TICKS / F.rate);
      return `<clipitem id="${id}"${attr}>${el('masterclipid', `masterclip-${reg(c.media).id}`)}${el('name', esc(c.name))}<enabled>TRUE</enabled>${el('duration', total)}${rateXml(F)}${el('start', c.start)}${el('end', c.end)}${el('in', c.in)}${el('out', c.in + len)}${el('pproTicksIn', tick(c.in))}${el('pproTicksOut', tick(c.in + len))}`;
    };
    const kf = (c, keys, val) => keys.map(([f, ...v]) => `<keyframe>${el('when', c.in + f)}<value>${val(...v)}</value></keyframe>`).join('');
    const hv = (x, y) => `<horiz>${x}</horiz><vert>${y}</vert>`;
    const motionXml = (c) => {
      const m = c.motion; if (!m) return '';
      const last = c.end - c.start - 1;
      let sc, ce;
      if (m.keys) {
        const moves = m.keys.some((q) => q[2] !== m.x || q[3] !== m.y);
        sc = `${el('value', m.scale)}${kf(c, m.keys.map((q) => [q[0], q[1]]), (v) => v)}`;
        ce = `<value>${hv(m.x, m.y)}</value>${moves ? kf(c, m.keys.map((q) => [q[0], q[2], q[3]]), hv) : ''}`;
      } else if (m.from) {
        sc = `${el('value', m.from.scale)}${kf(c, [[0, m.from.scale], [last, m.to.scale]], (v) => v)}`;
        const moves = m.from.x !== m.to.x || m.from.y !== m.to.y;
        ce = `<value>${hv(m.from.x, m.from.y)}</value>${moves ? kf(c, [[0, m.from.x, m.from.y], [last, m.to.x, m.to.y]], hv) : ''}`;
      } else { sc = el('value', m.scale); ce = `<value>${hv(m.x, m.y)}</value>${m.moves ? kf(c, m.moves, hv) : ''}`; }
      return `<filter><effect><name>Basic Motion</name><effectid>basic</effectid><effectcategory>motion</effectcategory><effecttype>motion</effecttype><mediatype>video</mediatype><pproBypass>false</pproBypass>`
        + `<parameter authoringApp="PremierePro"><parameterid>scale</parameterid><name>Scale</name><valuemin>0</valuemin><valuemax>1000</valuemax>${sc}</parameter>`
        + `<parameter authoringApp="PremierePro"><parameterid>rotation</parameterid><name>Rotation</name><valuemin>-8640</valuemin><valuemax>8640</valuemax><value>0</value></parameter>`
        + `<parameter authoringApp="PremierePro"><parameterid>center</parameterid><name>Center</name>${ce}</parameter>`
        + `<parameter authoringApp="PremierePro"><parameterid>centerOffset</parameterid><name>Anchor Point</name><value>${hv(0, 0)}</value></parameter></effect></filter>`;
    };
    const opacityXml = (c) => (c.opacity ? `<filter><effect><name>Opacity</name><effectid>opacity</effectid><effectcategory>motion</effectcategory><effecttype>motion</effecttype><mediatype>video</mediatype><pproBypass>false</pproBypass><parameter authoringApp="PremierePro"><parameterid>opacity</parameterid><name>opacity</name><valuemin>0</valuemin><valuemax>100</valuemax>${el('value', c.opacity[0][1])}${kf(c, c.opacity, (v) => v)}</parameter></effect></filter>` : '');
    const levelXml = (c) => {
      const keys = c.keys; if (!keys && !c.db) return '';
      return `<filter><effect><name>Audio Levels</name><effectid>audiolevels</effectid><effectcategory>audiolevels</effectcategory><effecttype>audiolevels</effecttype><mediatype>audio</mediatype><pproBypass>false</pproBypass><parameter authoringApp="PremierePro"><parameterid>level</parameterid><name>Level</name><valuemin>0</valuemin><valuemax>3.98109</valuemax>${el('value', gain(keys ? keys[0][1] : c.db))}${keys ? kf(c, keys, gain) : ''}</parameter></effect></filter>`;
    };
    const vx = vTracks.map((t) => `<track>${t.map((c) => `${head(c, ids.get(c)[0])}<alphatype>${c.still ? 'straight' : 'none'}</alphatype><pixelaspectratio>square</pixelaspectratio><anamorphic>FALSE</anamorphic>${fileXml(c.media, F)}${motionXml(c)}${opacityXml(c)}${links(c)}</clipitem>`).join('\n')}<enabled>TRUE</enabled><locked>FALSE</locked></track>`).join('\n');
    const ax = aTracks.map((t) => [0, 1].map((ch) => `<track currentExplodedTrackIndex="${ch}" totalExplodedTrackCount="2" premiereTrackType="Stereo">${t.filter((c) => ch < chans(c)).map((c) => `${head(c, ids.get(c)[ch], ` premiereChannelType="${chans(c) === 1 ? 'mono' : 'stereo'}"`)}${fileXml(c.media, F)}<sourcetrack><mediatype>audio</mediatype>${el('trackindex', ch + 1)}</sourcetrack>${levelXml(c)}${links(c)}</clipitem>`).join('\n')}<enabled>TRUE</enabled><locked>FALSE</locked>${el('outputchannelindex', ch + 1)}</track>`).join('\n')).join('\n');
    const mk = q.markers.map((m) => `<marker>${el('comment', esc(m.comment))}${el('name', esc(m.name))}${el('in', m.frame)}<out>-1</out></marker>`).join('');
    return `<sequence id="sequence-${sequences.indexOf(q) + 1}" explodedTracks="true">${el('duration', q.length)}${rateXml(F)}${el('name', esc(q.name))}<media><video><format><samplecharacteristics>${rateXml(F)}${el('width', F.w)}${el('height', F.h)}<anamorphic>FALSE</anamorphic><pixelaspectratio>square</pixelaspectratio><fielddominance>none</fielddominance><colordepth>24</colordepth></samplecharacteristics></format>\n${vx}</video><audio><numOutputChannels>2</numOutputChannels><format><samplecharacteristics><depth>16</depth><samplerate>48000</samplerate></samplecharacteristics></format><outputs>${[1, 2].map((i) => `<group>${el('index', i)}<numchannels>1</numchannels><downmix>0</downmix><channel>${el('index', i)}</channel></group>`).join('')}</outputs>\n${ax}</audio></media><timecode>${rateXml(F)}<string>00:00:00:00</string><frame>0</frame><displayformat>NDF</displayformat></timecode>${mk}</sequence>`;
  }

  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n<xmeml version="4"><project>${el('name', esc(project))}<children>\n${binXml}\n${seqXml}\n</children></project></xmeml>\n`;
}

module.exports = { toXml, fileUrl };
