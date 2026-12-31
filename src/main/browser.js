'use strict';
// SE EDIT's own browser. Opens an article, reads it, and takes a sharp picture of the headline and the passage.
// It doesn't sign in, accept anything or get past a paywall or robot check: those pages come back as "blocked".
const fs = require('fs');
const path = require('path');

const READ = `(() => {
  const meta = (n) => { const e = document.querySelector('meta[property="' + n + '"],meta[name="' + n + '"]'); return e ? e.content : ''; };
  let date = meta('article:published_time') || meta('datePublished') || meta('parsely-pub-date') || meta('date') || '', site = meta('og:site_name');
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) { try { const all = [].concat(JSON.parse(s.textContent)); for (const o of all.flatMap((x) => x['@graph'] || x)) { if (!date && o.datePublished) date = o.datePublished; if (!site && o.publisher && o.publisher.name) site = o.publisher.name; } } catch (e) {} }
  if (!date) { const t = document.querySelector('time[datetime]'); if (t) date = t.getAttribute('datetime'); }
  const seen = new Set(), els = [];
  const root = document.querySelector('article') || document.querySelector('main') || document.body;
  let list = [...root.querySelectorAll('p,li,blockquote,h2,h3')]; if (list.filter((e) => e.innerText.length > 60).length < 3) list = [...document.body.querySelectorAll('p,li,blockquote,h2,h3')];
  for (const e of list) { const t = e.innerText.replace(/\\s+/g, ' ').trim(); if (t.length < 25 || seen.has(t) || e.closest('nav,footer,aside,form')) continue; const r = e.getBoundingClientRect(); if (r.width < 120 || r.height < 8) continue; seen.add(t); els.push(e); }
  window.__se = { els }; const h = [...document.querySelectorAll('h1')].sort((a, b) => b.innerText.length - a.innerText.length)[0];
  return { title: document.title, site, date, headline: h ? h.innerText.replace(/\\s+/g, ' ').trim() : meta('og:title'), paras: els.map((e) => e.innerText.replace(/\\s+/g, ' ').trim()), text: document.body.innerText.slice(0, 3000), len: document.body.innerText.length };
})()`;

// banners and sticky bars are only hidden from the picture; nothing on them is clicked
const TIDY = `(() => { let n = 0; for (const e of document.querySelectorAll('body *')) { const c = getComputedStyle(e); if ((c.position === 'fixed' || c.position === 'sticky') && !e.querySelector('h1') && !(e.matches && e.matches('h1'))) { e.style.setProperty('display', 'none', 'important'); n++; } } for (const f of document.querySelectorAll('iframe,ins,[id*="ad-"],[class*="ad-slot"],[class*="advert"]')) f.style.setProperty('visibility', 'hidden', 'important'); document.documentElement.style.setProperty('overflow', 'auto', 'important'); document.body.style.setProperty('overflow', 'visible', 'important'); return n; })()`;

const headBox = `(() => { const h = [...document.querySelectorAll('h1')].sort((a, b) => b.innerText.length - a.innerText.length)[0]; if (!h) return null; const r = h.getBoundingClientRect(); let bottom = r.bottom; let e = h; for (let i = 0; i < 3 && e; i++) { e = e.nextElementSibling || (e.parentElement && e.parentElement.nextElementSibling); if (!e) break; const q = e.getBoundingClientRect(); if (q.height > 0 && q.top >= bottom - 4 && q.bottom - r.top < 420 && q.height < 200 && e.innerText && e.innerText.trim()) bottom = q.bottom; else break; } return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: bottom - r.top }; })()`;

/** Marks the exact words, then says where the paragraph is. */
const markBox = (para, text) => `(() => {
  const el = window.__se && window.__se.els[${para}]; if (!el) return null;
  const nodes = []; const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n, flat = ''; const map = [];
  while ((n = w.nextNode())) for (let i = 0; i < n.data.length; i++) { const c = n.data[i]; if (/\\s/.test(c)) { if (flat && !flat.endsWith(' ')) { flat += ' '; map.push([n, i]); } } else { flat += c; map.push([n, i]); } }
  const want = ${JSON.stringify(text)}.replace(/\\s+/g, ' ').trim(); let at = flat.indexOf(want), len = want.length;
  if (at < 0) { at = flat.toLowerCase().indexOf(want.toLowerCase().slice(0, 40)); len = Math.min(len, flat.length - at); }
  if (at >= 0 && window.Highlight && CSS.highlights) { const r = new Range(), a = map[at], b = map[Math.min(map.length - 1, at + len - 1)]; r.setStart(a[0], a[1]); r.setEnd(b[0], b[1] + 1); CSS.highlights.set('se', new Highlight(r)); const s = document.createElement('style'); s.textContent = '::highlight(se){background-color:#ffd84d;color:#111}'; document.head.appendChild(s); }
  el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height, marked: at >= 0 };
})()`;

const BLOCK = /verify (that )?you('re| are) (a )?human|are you a robot|checking your browser|access denied|enable javascript and cookies|unusual traffic|press (and|&) hold|captcha|just a moment/i;
const PAY = /subscribe to (continue|read|keep)|to continue reading|already a subscriber|sign in to (continue|read)|create a free account to/i;

class ArticleBrowser {
  constructor({ BrowserWindow, session, log = () => {} }) { this.BW = BrowserWindow; this.session = session; this.log = log; this.win = null; this.url = ''; }
  current() { return this.url; }
  _window() {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const ses = this.session.fromPartition('se-articles');       // memory only: no cookies kept, nothing of Luke's in it
    ses.setPermissionRequestHandler((_w, _p, cb) => cb(false)); ses.on('will-download', (e) => e.preventDefault());
    this.win = new this.BW({ show: false, width: 1000, height: 1200, webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true } });
    this.win.webContents.setAudioMuted(true);
    this.win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const ua = this.win.webContents.getUserAgent().replace(/ (se-edit|SE EDIT|Electron)\/[\w.-]+/gi, ''); this.win.webContents.setUserAgent(ua);
    return this.win;
  }
  js(code) { return this.win.webContents.executeJavaScript(code, true); }

  async open(url, signal) {
    let u; try { u = new URL(url); } catch (_) { return { status: 'error', url }; }
    if (!/^https?:$/.test(u.protocol) || (!this.allowLocal && /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[)/.test(u.hostname))) return { status: 'error', url };
    const w = this._window(); this.url = url; let code = 0;
    const seen = (_e, _u, c) => { code = c; }; w.webContents.once('did-navigate', seen);
    try {
      await Promise.race([w.loadURL(url).catch((e) => { if (!/ERR_ABORTED/.test(e.message)) throw e; }), sleep(25000)]);
      let r = null;
      for (let i = 0; i < 12; i++) {                               // some pages write their text late
        if (signal && signal.aborted) throw Object.assign(new Error('Cancelled'), { cancelled: true });
        await sleep(700); r = await this.js(READ); if (r.paras.length >= 3 && r.headline) break;
      }
      const thin = r.paras.join(' ').length < 900;
      if (code === 401 || code === 403 || code === 429 || (BLOCK.test(`${r.title} ${r.text}`) && thin) || (PAY.test(r.text) && thin)) return { status: 'blocked', url };
      if (code >= 400 || !r.paras.length) return { status: 'error', url };
      return { status: 'ok', url: w.webContents.getURL(), title: r.title, site: r.site, date: r.date, headline: r.headline, paras: r.paras };
    } catch (e) { if (e.cancelled) throw e; this.log(`Couldn't open ${url}: ${e.message}`); return { status: 'error', url }; } finally { w.webContents.removeListener('did-navigate', seen); }
  }

  async capture(hit, dir) {
    fs.mkdirSync(dir, { recursive: true }); const wc = this.win.webContents, out = {};
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
    try {
      await wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: 1000, height: 1200, deviceScaleFactor: 2.5, mobile: false });
      await this.js(TIDY); await sleep(500);
      const shot = async (box, file, tight) => {
        if (!box || box.w < 50 || box.h < 10) return null; const pad = 34, py = tight ? 14 : 34;
        const clip = { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - py), width: Math.min(1000, box.w + pad * 2), height: Math.min(1500, box.h + py * 2), scale: 1 };
        const r = await wc.debugger.sendCommand('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: true }); fs.writeFileSync(file, Buffer.from(r.data, 'base64')); return file;
      };
      out.headline = await shot(await this.js(headBox), path.join(dir, 'headline.png'));
      if (hit) { await this.js(markBox(hit.para, hit.text)); await sleep(400); await this.js(TIDY); out.passage = await shot(await this.js(markBox(hit.para, hit.text)), path.join(dir, "passage.png"), true); }
    } finally { try { await wc.debugger.sendCommand('Emulation.clearDeviceMetricsOverride'); wc.debugger.detach(); } catch (_) {} }
    return out;
  }
  close() { if (this.win && !this.win.isDestroyed()) this.win.destroy(); this.win = null; this.url = ''; }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
module.exports = { ArticleBrowser };
