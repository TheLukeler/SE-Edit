'use strict';
// SE EDIT --self-test <folder>: the built app checking itself on a real machine. CI runs it on Windows and Mac before every release.
// The folder holds card/ (footage with a synthetic voice) and page.html. Uses the real transcriber, ffmpeg, face finder and browser; no Claude.
const fs = require('fs'); const path = require('path'); const http = require('http');
module.exports = async ({ app, browser, bridge, tools, kit, settings, save, createWindow, getWin, startRun, setProject }) => {
  const dir = path.resolve(process.argv[process.argv.indexOf('--self-test') + 1]), out = { checks: {} }; const ok = (k, v, d) => { out.checks[k] = !!v; console.log(`${v ? 'ok  ' : 'FAIL'} ${k}${d ? `: ${d}` : ''}`); };
  try {
    const { Project, importMedia } = require('../core/project'); const cp = require('child_process');
    // the article browser, on a page served from here
    const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(fs.readFileSync(path.join(dir, 'page.html'))); }); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const real = browser.open.bind(browser), url = `http://127.0.0.1:${srv.address().port}/a`; ok('browser refuses private addresses', (await real(url)).status === 'error');
    const page = await real(url.replace('127.0.0.1', 'localtest.invalid')); ok('browser reports a dead page', page.status === 'error');
    browser.allowLocal = true; const p = await browser.open(url); ok('article read', p.status === 'ok' && p.site === 'Test Wire' && p.paras.length >= 3, JSON.stringify(p).slice(0, 200));
    const { bestPassage } = require('../core/match'); const hit = bestPassage(p.paras, 'the game was pushed back to fall 2027'); const shots = await browser.capture(hit, path.join(dir, 'shots'));
    ok('article captured', shots.headline && shots.passage && fs.statSync(shots.passage).size > 5000, JSON.stringify(hit)); browser.close(); srv.close();
    const cards = require('../core/cards'); await cards.articleCard({ png: shots.passage, W: 1920, H: 1080, outlet: 'Test Wire', date: 'Dec 12, 2026', out: path.join(dir, 'card.png') }); ok('article card', fs.existsSync(path.join(dir, 'card.png')));
    // the bridge the Premiere panel uses
    const b = JSON.parse(fs.readFileSync(path.join(bridge.dir, 'bridge.json'), 'utf8')), get = (k) => fetch(`http://127.0.0.1:${b.port}/state`, { headers: { 'x-se-key': k } }); ok('panel bridge', (await get(b.key)).status === 200 && (await get('nope')).status === 401);
    console.log('speed check:', await require('../core/clips').speed(), 'Mbps; presets:', require('./premiere').presets().length);
    // the window draws
    createWindow(); await new Promise((r) => setTimeout(r, 3500)); const n = await getWin().webContents.executeJavaScript('document.querySelectorAll("main .sec").length'); ok('window draws', n > 0); ok('sliders on the start screen', await getWin().webContents.executeJavaScript('document.querySelectorAll(".sl input").length === 5')); fs.writeFileSync(path.join(dir, 'window.png'), (await getWin().webContents.capturePage()).toPNG());
    if (fs.existsSync(path.join(dir, 'card'))) {
      if (process.env.SE_MODEL) { tools.modelPath = () => process.env.SE_MODEL; tools.hasModel = () => true; }
      const pr = Project.create(path.join(dir, 'videos'), { name: 'Self test', type: 'vlog' }), im = await importMedia(pr, [path.join(dir, 'card')], { ffprobe: process.env.SE_FFPROBE || path.join(process.resourcesPath, 'ffmpeg', process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe') }); ok('import', im.copied > 0 && !im.failed.length, JSON.stringify(im));
      setProject(pr.dir); const rec = await startRun({ plain: true }); ok('draft built', rec && rec.v === 1);
      if (rec) { const words = fs.readdirSync(path.join(pr.dir, 'SE EDIT data', 'words')).map((f) => JSON.parse(fs.readFileSync(path.join(pr.dir, 'SE EDIT data', 'words', f), 'utf8')).words.map((w) => w.w).join(' ')).join(' | '); fs.cpSync(path.join(pr.dir, 'SE EDIT data', 'words'), path.join(dir, 'words'), { recursive: true }); ok('speech heard', /article/i.test(words) && /hotel/i.test(words), words); ok('spoken edit note caught', rec.needs.some((x) => x.kind === 'note' && /article/i.test(x.text)), JSON.stringify(rec.needs.map((x) => x.text))); ok('timeline has length', rec.sequences[0].seconds > 3, `${rec.sequences[0].seconds.toFixed(1)} s`); }
      await getWin().webContents.executeJavaScript('document.querySelector("nav button").click()'); await new Promise((r) => setTimeout(r, 1200)); fs.writeFileSync(path.join(dir, 'draft.png'), (await getWin().webContents.capturePage()).toPNG()); await getWin().webContents.executeJavaScript('document.querySelector("main").scrollTop = 9999'); await new Promise((r) => setTimeout(r, 500)); fs.writeFileSync(path.join(dir, 'setup.png'), (await getWin().webContents.capturePage()).toPNG());
    }
  } catch (e) { console.log(e.stack); ok('no crash', false, e.message); }
  const bad = Object.values(out.checks).filter((v) => !v).length; fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(out, null, 1)); console.log(bad ? `${bad} failed` : 'all good'); app.exit(bad ? 1 : 0);
};
