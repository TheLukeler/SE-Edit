'use strict';
/* global document, window */
const $ = (s, r = document) => r.querySelector(s);
let S = null, page = 'video', briefT = null;
function h(tag, a = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(a)) { if (v == null || v === false) continue; if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'class') e.className = v; else if (k in e && k !== 'list' && k !== 'style') e[k] = v; else e.setAttribute(k, v); }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : String(c)); return e;
}
let tt; const toast = (m) => { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => t.classList.remove('on'), 6000); };
async function call(ch, arg) { const r = await window.se.call(ch, arg); if (!r.ok) { toast(r.error); throw new Error(r.error); } return r.value; }
const quiet = (p) => p.catch(() => {});
const clock = (s) => (s == null ? '' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`);
const b = (t, f, c = '') => h('button', { class: `btn ${c}`, onclick: f }, t);

const pages = {
  video() {
    const P = S.project, J = S.job, w = h('div', { class: 'wrap' });
    if (S.updateNote) w.append(h('p', { class: 'warn sm' }, `Couldn’t update: ${S.updateNote}`));
    if (!P) return w.append(start(), recent()), w;
    w.append(h('div', { class: 'row' }, h('div', { style: 'flex:1;min-width:300px' }, h('h1', {}, P.name), h('p', { class: 'mut sm' }, `${P.folder}  ·  ${P.imports} clips imported${P.cost ? `  ·  about $${P.cost.toFixed(2)} of Claude so far` : ''}`)), h('button', { class: 'lk', onclick: () => quiet(call('project:reveal')) }, 'Open folder'), h('button', { class: 'lk', onclick: () => { page = 'new'; draw(); } }, 'New or other video')));
    if (J) w.append(working(J)); else if (S.error) w.append(h('div', { class: 'sec' }, h('p', { class: 'err' }, S.error.message), S.error.kind === 'finish' && h('div', { class: 'row' }, b('Try again', () => quiet(call('approve', { sure: true })), 'go'), h('span', { class: 'mut sm' }, 'Clips already downloaded are kept.')), S.error.kind === 'run' && h('div', { class: 'row' }, b('Try again', () => quiet(call('run', {})), 'go'), h('span', { class: 'mut sm' }, 'It carries on from the last finished step.'))));
    if (P.version) w.append(draft(P, J));
    w.append(setup(P, J));
    return w;
  },
  new() { const w = h('div', { class: 'wrap' }); w.append(start(), recent()); return w; },
  kit() {
    const w = h('div', { class: 'wrap' }, h('h1', {}, 'Kit'), h('p', { class: 'mut' }, 'Music, sounds and graphics SE EDIT can use. Music is only used once it’s marked cleared for YouTube.')), body = h('div', {}, h('p', { class: 'mut' }, 'Reading the kit…')); w.append(body);
    const load = async () => { const k = await call('kit'); body.textContent = ''; const show = k.items.filter((i) => ['music', 'sfx', 'graphic', 'vfx'].includes(i.type)), types = { music: 'Music', sfx: 'Sound effect', graphic: 'Graphic', vfx: 'Effect' };
      body.append(h('div', { class: 'row', style: 'margin:14px 0' }, b('Add folders', async () => { const n = await call('kit:add'); if (n) { toast(`${n} files added.`); load(); } }, 'go'), h('span', { class: 'mut sm' }, k.dir)));
      body.append(h('table', {}, h('tr', {}, ['Name', 'Kind', 'Tags: mood, use', 'Cleared'].map((x) => h('th', {}, x))), show.map((i) => h('tr', {}, h('td', {}, i.name, i.duration ? h('span', { class: 'mut sm' }, `  ${clock(i.duration)}`) : ''), h('td', {}, h('select', { onchange: (e) => call('kit:set', { rel: i.rel, patch: { type: e.target.value } }) }, Object.entries(types).map(([v, t]) => h('option', { value: v, selected: v === i.type }, t)))), h('td', {}, h('input', { type: 'text', value: i.tags || '', onchange: (e) => call('kit:set', { rel: i.rel, patch: { tags: e.target.value } }) })), h('td', {}, i.type === 'music' ? h('input', { type: 'checkbox', checked: i.cleared, 'aria-label': `${i.name} cleared for YouTube`, onchange: (e) => call('kit:set', { rel: i.rel, patch: { cleared: e.target.checked } }) }) : '')))));
      const other = k.items.length - show.length; if (other) body.append(h('p', { class: 'mut sm', style: 'margin-top:14px' }, `${other} motion templates, presets or LUTs are also in the kit. SE EDIT can’t place those itself yet.`)); };
    quiet(load()); return w;
  },
  style() {
    const w = h('div', { class: 'wrap' }, h('h1', {}, 'Style sheets'), h('p', { class: 'mut' }, 'How each kind of video should feel. Write it the way you’d brief a new editor.'));
    const names = { gap: ['Longest pause kept', 'seconds'], padIn: ['Room before a line', 'seconds'], padOut: ['Room after a line', 'seconds'], punch: ['Punch-in size', '%'], push: ['Slow push size', '%'], glide: ['Zoom glide, 0 for hard cuts', 'seconds'], music: ['Music under talking', 'LUFS'], musicOpen: ['Music on its own', 'LUFS'], voice: ['Voice level', 'LUFS'] };
    for (const [k, s] of Object.entries(S.styles)) {
      const set = async (patch) => { S.styles[k] = await call('style', { type: k, patch }); };
      w.append(h('div', { class: 'sec' }, h('h2', {}, s.label), h('textarea', { value: s.rules, rows: 8, onchange: (e) => quiet(set({ rules: e.target.value })) }),
        h('div', { class: 'nums', style: 'margin:14px 0' }, Object.entries(names).filter(([n]) => n !== 'voice').map(([n, [t, u]]) => h('label', {}, `${t} (${u})`, h('input', { type: 'number', step: n.startsWith('p') && u === 'seconds' || n === 'gap' ? 0.01 : n === 'glide' ? 0.1 : 1, min: S.nums[n][0], max: S.nums[n][1], value: s[n], onchange: (e) => quiet(set({ [n]: Number(e.target.value) })) })))),
        s.learned && h('div', {}, h('p', { class: 'mut sm' }, 'From your change requests:'), s.learned.map((l, i) => h('div', { class: 'row sm' }, h('span', { style: 'flex:1' }, l), h('button', { class: 'lk', onclick: async () => { await set({ learned: s.learned.filter((_, x) => x !== i) }); draw(); } }, 'Remove')))),
        h('button', { class: 'lk sm', onclick: async () => { S.styles[k] = await call('style', { type: k, patch: null }); draw(); } }, 'Reset this sheet')));
    } return w;
  },
  settings() {
    const s = S.settings, w = h('div', { class: 'wrap' }, h('h1', {}, 'Settings'));
    const key = (name, title, hint, ph) => { const i = h('input', { type: 'password', placeholder: s.has[name] ? 'Saved. Paste a new one to replace it.' : ph, 'aria-label': title }); return h('div', { class: 'f' }, h('b', {}, title), h('div', {}, h('div', { class: 'row', style: 'flex-wrap:nowrap' }, i, b('Save', async () => { S.settings = await call('secret', { name, value: i.value }); if (name === 'hq' && i.value) { toast('Checking with HQ…'); await call('hq:check'); toast('Connected. Every draft goes to your phone.'); } if (name === 'claude' && i.value) { toast('Checking the key…'); await call('key:check'); toast('The key works.'); } draw(); }), s.has[name] && b('Remove', async () => { S.settings = await call('secret', { name, value: '' }); draw(); })), h('p', { class: 'mut sm', style: 'margin:6px 0 0' }, hint))); };
    const folder = (k, title, hint) => h('div', { class: 'f' }, h('b', {}, title), h('div', {}, h('div', { class: 'row' }, h('span', { style: 'flex:1;overflow-wrap:anywhere' }, s[k]), b('Change', async () => { const d = await call('pick', title); if (d) { S.settings = await call('settings', { [k]: d }); draw(); } })), h('p', { class: 'mut sm', style: 'margin:4px 0 0' }, hint)));
    w.append(h('div', { class: 'sec' }, key('claude', 'Claude key', 'From platform.claude.com. Stored encrypted on this computer only.', 'sk-ant-…'),
      h('div', { class: 'f' }, h('b', {}, 'Claude model'), h('select', { onchange: async (e) => { S.settings = await call('settings', { model: e.target.value }); } }, [['claude-sonnet-5-6', 'Sonnet 5.6 (default)'], ['claude-opus-5-6', 'Opus 5.6 (costs more)']].map(([v, t]) => h('option', { value: v, selected: v === s.model }, t)))),
      h('div', { class: 'f' }, h('b', {}, 'Speech model'), h('div', {}, S.model === 'ready' ? 'Ready on this computer.' : typeof S.model === 'number' ? `Downloading: ${S.model}%` : b('Download now (about 570 MB)', () => quiet(call('model'))), h('p', { class: 'mut sm', style: 'margin:4px 0 0' }, 'Downloads once, by itself on the first video if you don’t do it here. Do it before a trip.')))),
    h('div', { class: 'sec' }, folder('projectsDir', 'Videos folder', 'Every new video gets its own folder here.'), folder('kitDir', 'Kit folder', 'Point every computer at the same synced folder to share one kit.')),
    h('div', { class: 'sec' }, h('div', { class: 'f' }, h('b', {}, 'Premiere'), h('div', {}, h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: s.openPremiere, onchange: async (e) => { S.settings = await call('settings', { openPremiere: e.target.checked }); } }), 'Open Premiere and build the project when a draft is ready'), h('p', { class: 'mut sm', style: 'margin:6px 0' }, S.premiereApps.length ? `Found: ${S.premiereApps.join(', ')}. In Premiere, open the panel once from Window > Extensions > SE EDIT.` : 'Premiere wasn’t found on this computer.'), h('button', { class: 'lk sm', onclick: async () => { if (await call('panel:repair')) toast('Restart Premiere, then look in Window > Extensions.'); } }, 'The panel doesn’t show, or it’s blank'))),
      h('div', { class: 'f' }, h('b', {}, 'Export preset'), presetPick(s)),
      key('hq', 'HQ', 'Watch drafts on your phone, ask for changes and approve them in HQ. Make the code in HQ: Streams > SE EDIT drafts > Connect SE EDIT.', 'SE-EDIT1.…'),
      key('discord', 'Discord alert', 'Optional. A webhook link: SE EDIT posts there when a draft is ready.', 'https://discord.com/api/webhooks/…')),
    h('div', { class: 'sec' }, h('div', { class: 'f' }, h('b', {}, 'Updates'), h('div', {}, `Version ${S.version}. SE EDIT checks every time it opens. `, h('button', { class: 'lk', onclick: async () => { const v = await call('update:check'); toast(v ? `Version ${v} is out. Close and reopen SE EDIT to get it.` : 'This is the newest version.'); } }, 'Check now'))), key('github', 'Update key', 'Only needed if the SE-Edit repository on GitHub is private: a fine-grained key that can read its contents.', 'github_pat_…')));
    return w;
  },
};
function sliders(get, set, off) {
  return h('div', { class: 'sliders' }, Object.entries(S.sliders).map(([k, s]) => {
    const name = h('b', {}), hint = h('span', { class: 'mut sm' }), r = h('input', { type: 'range', min: 1, max: 5, step: 1, disabled: !!off, id: `sl-${k}`, 'aria-label': s.label }); r.value = get()[k];
    const show = () => { const v = Number(r.value); name.textContent = S.levelNames[v - 1]; hint.textContent = s.hint[v - 1]; r.setAttribute('aria-valuetext', S.levelNames[v - 1]); }; show();
    r.addEventListener('input', show); r.addEventListener('change', () => set({ ...get(), [k]: Number(r.value) })); return h('div', { class: 'sl' }, h('span', {}, s.label), r, name, hint);
  }));
}
function slowBox(on, set, off) { return h('label', { class: 'row', style: 'align-items:flex-start;flex-wrap:nowrap' }, h('input', { type: 'checkbox', checked: on, disabled: !!off, id: 'slow', style: 'margin-top:4px', onchange: (e) => set(e.target.checked) }), h('span', {}, 'Slow WiFi: edit with small stand-ins', h('br'), h('span', { class: 'mut sm' }, 'Trailers and clips from the web come in at 360p. Full quality downloads after you approve, and only for what’s in the final cut.'))); }
function start() {
  const n = h('input', { type: 'text', placeholder: 'Cancun day 3', 'aria-label': 'Name', autofocus: true }), t = h('select', { 'aria-label': 'Kind of video' }, Object.entries(S.types).map(([v, l]) => h('option', { value: v }, l)));
  let levels = { ...S.levelDefaults[t.value] }, slow = false, touched = false; const box = h('div', {}), net = h('p', { class: 'mut sm', style: 'margin:6px 0 0 26px' }, 'Checking the connection…');
  const fill = () => { box.textContent = ''; box.append(sliders(() => levels, (l) => { levels = l; })); }; fill(); t.addEventListener('change', () => { levels = { ...S.levelDefaults[t.value] }; fill(); });
  const sb = slowBox(false, (v) => { slow = v; touched = true; });
  window.se.call('speed').then((r) => { const v = r.ok && r.value; if (!v || v.mbps == null) { net.textContent = 'The speed couldn’t be checked.'; return; } net.textContent = `About ${v.mbps >= 90 ? '90+' : v.mbps} Mbps right now${v.slow ? ', so this was ticked for you.' : ': fast enough for full quality.'}`; if (v.slow && !touched) { slow = true; sb.querySelector('input').checked = true; } });
  const go = async () => { Object.assign(S, await call('project:create', { name: n.value, type: t.value, levels, slow })); page = 'video'; draw(); }; n.addEventListener('keydown', (e) => { if (e.key === 'Enter') quiet(go()); });
  return h('div', { class: 'sec' }, h('h1', {}, 'New video'), h('p', { class: 'mut' }, 'SE EDIT makes the folder, sorts the cards into it and builds the edit in Premiere.'), h('div', { class: 'row', style: 'flex-wrap:nowrap' }, n, h('div', { style: 'width:260px;flex:none' }, t), b('Start', () => quiet(go()), 'go')), h('h2', { style: 'margin-top:24px' }, 'How much to add'), h('p', { class: 'mut sm' }, 'All off is clean cuts and nothing else. Anything you ask for by name is added either way.'), box, h('div', { style: 'margin-top:20px' }, sb, net), !S.hasKey && h('p', { class: 'warn sm', style: 'margin-top:12px' }, 'Add your Claude key in ', h('button', { class: 'lk', onclick: () => { page = 'settings'; draw(); } }, 'Settings'), ' first.'));
}
function recent() { return h('div', { class: 'sec' }, h('h2', {}, 'Recent'), h('div', { class: 'recent' }, S.recent.map((r) => h('button', { class: 'lk', onclick: () => quiet(call('project:open', r.dir).then((s) => { Object.assign(S, s); page = 'video'; draw(); })) }, r.name)), h('button', { class: 'lk mut', onclick: () => quiet(call('project:open').then((s) => { Object.assign(S, s); if (s.project) page = 'video'; draw(); })) }, 'Open another folder'))); }
function working(J) {
  const at = S.stages.findIndex((x) => x[0] === J.stage);
  return h('div', { class: 'sec', id: 'work' }, h('div', { class: 'row' }, h('h2', { style: 'margin:0' }, J.kind === 'import' ? 'Copying the footage' : J.label || 'Starting'), h('span', { class: 'mut sm', style: 'flex:1' }, J.detail), b('Stop', () => call('cancel'))), h('div', { class: 'bar' }, h('i', { style: `width:${J.pct}%` })), J.kind === 'run' && h('div', { class: 'stages' }, S.stages.map(([, t], i) => h('span', { class: i < at ? 'done' : i === at ? 'on' : '' }, t))), J.kind === 'run' && h('p', { class: 'mut sm', style: 'margin-top:12px' }, 'You can walk away. Keep the computer on and plugged in.'), J.kind === 'preview' && h('p', { class: 'mut sm', style: 'margin-top:12px' }, 'Premiere can’t be used while it exports. Press Stop to skip the phone preview.'), J.kind === 'finish' && h('p', { class: 'mut sm', style: 'margin-top:12px' }, 'You can walk away. Leave Premiere open. If the WiFi drops, it waits and tries again.'));
}
function draft(P, J) {
  const open = P.needs.filter((n) => !n.done).length, X = S.premiere, q = h('textarea', { id: 'change', rows: 3, style: 'min-height:74px', placeholder: 'Cut the airport part. Fewer zooms. Different song on the beach.', 'aria-label': 'Change to make' }), al = h('input', { type: 'checkbox' });
  return h('div', { class: 'sec' }, h('div', { class: 'row' }, h('div', { style: 'flex:1' }, h('h2', { style: 'margin:0' }, `Draft ${P.version} is ready`), h('p', { class: 'mut sm', style: 'margin:2px 0 0' }, P.sequences.map((s) => clock(s.seconds)).join(', '), '  ·  ', P.summary)), b('Open in Premiere', () => quiet(call('premiere')), P.built ? '' : 'go'), P.built && approveBtn(P, J)),
    P.standIns > 0 && h('p', { class: 'sm mut', style: 'margin-top:10px' }, `${P.standIns} web clip${P.standIns === 1 ? ' is' : 's are'} at 360p for now. Approving downloads full quality for the ones in the final cut.`),
    P.phone.on && h('p', { class: 'sm mut', style: 'margin-top:10px' }, P.phone.pct != null ? `Sending to your phone: ${P.phone.pct}%. ` : P.phone.sent === P.version ? 'On your phone, in HQ. ' : '', P.phone.note && h('span', { class: 'warn' }, `${P.phone.note} `), P.built && !J && h('button', { class: 'lk sm', onclick: () => quiet(call('preview')) }, P.phone.sent === P.version ? 'Send it again' : 'Send it to my phone')),
    P.exports.length > 0 && h('p', { class: 'sm', style: 'margin-top:10px' }, 'Exported: ', P.exports.slice(-5).map((x) => h('button', { class: 'lk', style: 'margin-right:12px', onclick: () => call('export:reveal', x.file) }, x.file.split(/[\\/]/).pop()))),
    X.message && h('p', { class: `sm ${X.manual ? 'warn' : 'mut'}`, style: 'margin-top:10px' }, X.message), X.manual && h('div', { class: 'sm', style: 'margin:6px 0 12px' }, h('p', {}, 'By hand: in Premiere, make a new project in this video’s 5 Project folder, choose File > Import, and pick the timeline file. It’s the same edit.'), h('button', { class: 'lk', onclick: () => quiet(call('premiere:manual')) }, 'Show the timeline file')),
    h('div', { class: 'two', style: 'margin-top:20px' }, h('div', {}, h('h2', {}, open ? `${open} to look at` : 'Nothing needs you'), P.needs.map((n) => h('div', { class: `need ${n.done ? 'done' : ''}` }, h('input', { type: 'checkbox', checked: n.done, 'aria-label': 'Done', onchange: (e) => call('need:done', { id: n.id, done: e.target.checked }) }), h('time', {}, clock(n.seconds)), h('span', {}, n.text), n.link ? h('button', { class: 'lk sm', onclick: () => call('link', n.link) }, 'Open') : ''))),
      h('div', {}, h('h2', {}, 'Ask for a change'), q, h('label', { class: 'row sm mut', style: 'margin:8px 0' }, al, `Do this on every ${P.typeLabel.toLowerCase()}`), b('Make the change', async () => { if (!q.value.trim()) return; await call('run', { request: q.value.trim(), always: al.checked }); q.value = ''; }, J ? 'off' : ''), h('p', { class: 'mut sm', style: 'margin-top:8px' }, 'Each change is a new version of the timeline, built from SE EDIT’s last draft. Edits you made by hand stay in their own version, so ask for changes first and polish by hand after.'),
        P.notes.length > 0 && h('div', { style: 'margin-top:18px' }, h('h2', {}, 'Your spoken notes'), P.notes.map((n) => h('p', { class: 'sm' }, h('span', { class: n.open ? 'warn' : 'mut' }, `“${n.text}”`), h('br'), n.did))))));
}
function presetPick(s) { const d = h('div', {}, h('p', { class: 'mut sm' }, 'Looking for presets…')); call('presets').then((r) => { const auto = r.list.find((x) => x.path === r.using); d.textContent = ''; d.append(h('select', { 'aria-label': 'Export preset', onchange: async (e) => { S.settings = await call('settings', { preset: e.target.value }); } }, h('option', { value: '' }, auto && !s.preset ? `Automatic: ${auto.name}` : 'Automatic: match the timeline'), r.list.map((x) => h('option', { value: x.path, selected: x.path === s.preset }, `${x.name}${x.own ? ' (yours)' : ''}`))), h('p', { class: 'mut sm', style: 'margin:4px 0 0' }, r.using ? 'Used when you approve a video. Save your own in Premiere or Media Encoder and it appears here.' : 'No H.264 preset was found. Save one in Premiere’s export screen and it appears here.')); }, () => {}); return d; }
let sure = false;
function approveBtn(P, J) { const x = b(sure ? 'Yes, export it' : 'Approve and export', async () => { const r = await call('approve', { sure }); if (r.error) return toast(r.error); if (r.confirm) { sure = true; toast(r.confirm); x.textContent = 'Yes, export it'; setTimeout(() => { sure = false; if (x.isConnected) x.textContent = 'Approve and export'; }, 12000); } else sure = false; }, 'go'); x.disabled = !!J; return x; }
function setup(P, J) {
  const d = h('div', { class: 'drop', tabindex: 0 }, h('p', { style: 'color:var(--text)' }, 'Drop camera cards or folders here'), h('p', { class: 'sm' }, 'Everything is copied. The cards are never changed.'), b('Choose cards or folders', () => quiet(imp())));
  async function imp(paths) { const r = await call('import', paths || []); if (r) toast(`${r.copied} copied${r.skipped ? `, ${r.skipped} already here` : ''}${r.failed.length ? `. Couldn’t use: ${r.failed.join('; ')}` : ''}`); }
  d.addEventListener('dragover', (e) => { e.preventDefault(); d.classList.add('over'); }); d.addEventListener('dragleave', () => d.classList.remove('over')); d.addEventListener('drop', (e) => { e.preventDefault(); d.classList.remove('over'); const l = [...e.dataTransfer.files].map((f) => window.se.file(f)).filter(Boolean); if (l.length) quiet(imp(l)); });
  const cams = Object.entries(P.cameras), roles = { main: 'Main cam', hero: 'Hero cam', other: 'Other clips', gameplay: 'Gameplay' };
  return h('div', { class: 'sec' }, h('div', { class: 'two' }, h('div', {}, h('h2', {}, 'Footage'), d, cams.length > 0 && h('div', { style: 'margin-top:14px' }, cams.map(([k, c]) => h('div', { class: 'cam' }, h('span', {}, c.label, h('span', { class: 'mut sm' }, `  ${c.clips} clips`)), h('select', { disabled: !!J, 'aria-label': `${c.label} is the`, onchange: (e) => call('role', { key: k, role: e.target.value }) }, Object.entries(roles).map(([v, t]) => h('option', { value: v, selected: v === c.role }, t))))), h('p', { class: 'mut sm' }, 'It remembers each camera’s job for next time.'))),
    h('div', {}, h('div', { class: 'row' }, h('h2', { style: 'flex:1;margin:0 0 10px' }, 'Brief'), h('select', { style: 'width:auto', disabled: !!J, 'aria-label': 'Kind of video', onchange: (e) => call('project:type', e.target.value) }, Object.entries(S.types).map(([v, l]) => h('option', { value: v, selected: v === P.type }, l)))), h('textarea', { id: 'brief', rows: 9, value: P.brief, 'aria-label': 'Brief', oninput: (e) => { clearTimeout(briefT); const v = e.target.value; briefT = setTimeout(() => call('brief', v), 400); } }), h('p', { class: 'mut sm', style: 'margin-top:8px' }, 'Optional. Paste links with a few words on where they go. On camera, say “edit note” and then what you want.'))),
  h('div', { style: 'margin-top:26px;max-width:760px' }, h('h2', {}, 'How much to add'), sliders(() => P.levels, (l) => { P.levels = l; quiet(call('levels', l)); }, J), h('div', { class: 'row', style: 'margin:10px 0 18px' }, !J && P.draftLevels && JSON.stringify(P.draftLevels) !== JSON.stringify(P.levels) && b('Apply to this draft', () => quiet(call('run', { request: 'The sliders for how much to add have changed. Bring the zooms, effects, sound effects, b-roll and music to the new levels. Keep the cut, the order and everything he asked for the same.' })), 'go'), h('button', { class: 'lk sm mut', onclick: async () => { S.levelDefaults[P.type] = await call('levels:default', { type: P.type, levels: P.levels }); toast(`Every new ${P.typeLabel.toLowerCase()} starts like this.`); } }, `Start every ${P.typeLabel.toLowerCase()} like this`)), slowBox(P.slow, (v) => quiet(call('slow', v)), J)),
  !J && h('div', { class: 'row', style: 'margin-top:22px' }, b(P.version ? 'Start the edit over' : 'Make the edit', () => quiet(call('run', {})), P.version ? '' : 'go big'), h('button', { class: 'lk sm mut', onclick: () => quiet(call('run', { plain: true })) }, 'Just take out the dead air (no Claude)')));
}

function draw() {
  const keep = document.activeElement && document.activeElement.id, val = keep && ['brief', 'change'].includes(keep) ? { v: document.activeElement.value, a: document.activeElement.selectionStart } : null, ch = $('#change') ? $('#change').value : '';
  const m = $('#page'), top = m.scrollTop; m.textContent = ''; m.append(pages[page]()); m.scrollTop = top;
  if ($('#change') && ch) $('#change').value = ch;
  if (val && $(`#${keep}`)) { const e = $(`#${keep}`); e.value = val.v; e.focus(); e.setSelectionRange(val.a, val.a); }
  if (keep && /^(sl-|slow)/.test(keep) && $(`#${keep}`)) $(`#${keep}`).focus();
  document.querySelectorAll('nav button').forEach((x) => x.classList.toggle('on', x.dataset.p === page || (page === 'new' && x.dataset.p === 'video'))); chip();
}
function chip() { const c = $('#prem'); c.textContent = S.premiere.connected ? 'Premiere connected' : ''; c.className = `chip ${S.premiere.connected ? 'ok' : ''}`; }
document.querySelectorAll('nav button').forEach((x) => { x.onclick = () => { page = x.dataset.p; draw(); }; });
let last = '';
window.se.on((s) => {
  Object.assign(S, s); chip(); if (page !== 'video' && page !== 'settings') return;
  // while it works, only the progress moves: redrawing everything would fight whoever is typing
  const k = JSON.stringify([{ ...s.project, brief: 0 }, s.error, s.premiere.message, s.premiere.manual, !!s.job, s.model, s.hasKey]);
  if (k !== last) { last = k; if (page === 'video' || typeof s.model !== 'undefined') { if (page === 'settings' && document.activeElement && document.activeElement.tagName === 'INPUT') return; draw(); } } else if (s.job && $('#work')) $('#work').replaceWith(working(s.job));
});
quiet((async () => { S = await call('init'); document.body.classList.toggle('mac', S.platform === 'darwin'); if (!S.project) page = 'new'; draw(); })());
