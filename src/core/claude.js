'use strict';
// The one place that talks to Claude. Streams (long plans take minutes), retries when busy, returns JSON.

const URL_ = 'https://api.anthropic.com/v1/messages';
const PRICE = { 'claude-sonnet-5-6': [2, 10] };   // $ per million, for the running estimate only; other models show no estimate

class Claude {
  constructor({ key, model = 'claude-sonnet-5-6', fetch: f, url = URL_, log = () => {} }) {
    this.key = key; this.model = model; this.fetch = f || fetch; this.url = url; this.log = log;
    this.cost = 0;
  }

  /** One request. content: string or content blocks. Returns { text, stop }. */
  async ask({ system, content, maxTokens = 32000, effort = 'medium', tools, signal, onText = () => {} }) {
    if (!this.key) throw new Error('No Claude key yet. Add it in Settings.');
    let messages = [{ role: 'user', content: typeof content === 'string' ? [{ type: 'text', text: content }] : content }];
    let text = '';
    for (let turn = 0; turn < 6; turn++) {
      const body = { model: this.model, max_tokens: maxTokens, stream: true, output_config: { effort }, messages };
      if (system) body.system = [{ type: 'text', text: system }];
      if (tools) body.tools = tools;
      const r = await this._send(body, signal, onText);
      // after a search the answer is what follows the last result; earlier text is only thinking aloud
      text = r.text || text;
      if (r.stop === 'pause_turn') { messages = [...messages, { role: 'assistant', content: r.blocks }]; continue; }
      if (r.stop === 'max_tokens') throw new Error('Claude ran out of room for this answer. Try a shorter shoot or split it into two videos.');
      if (r.stop === 'refusal') throw new Error('Claude declined this request.');
      return { text, stop: r.stop };
    }
    return { text, stop: 'pause_turn' };
  }

  async _send(body, signal, onText) {
    let last;
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt) await wait(Math.min(30000, 1500 * 2 ** attempt), signal);
      const idle = new AbortController();
      let timer; const poke = () => { clearTimeout(timer); timer = setTimeout(() => idle.abort(), 180000); };
      const stop = () => idle.abort();
      if (signal) { if (signal.aborted) throw cancelled(); signal.addEventListener('abort', stop, { once: true }); }
      poke();
      try {
        const res = await this.fetch(this.url, { method: 'POST', signal: idle.signal, headers: { 'content-type': 'application/json', 'x-api-key': this.key, 'anthropic-version': '2023-06-01' }, body: JSON.stringify(body) });
        if (!res.ok) {
          let msg = `Claude answered ${res.status}.`;
          try { msg = (await res.json()).error.message || msg; } catch (_) { /* not JSON */ }
          if (res.status === 401) throw final('Claude didn’t accept the key. Check it in Settings.');
          if (/credit balance/i.test(msg)) throw final('The Claude account is out of credit. Add some at platform.claude.com, then press Try again.');
          if (res.status === 429 || res.status >= 500) { last = new Error(msg); continue; }
          throw final(msg);
        }
        return await this._read(res, poke, onText, body.model);
      } catch (e) {
        if (signal && signal.aborted) throw cancelled();
        if (e.final) throw e;
        last = e.name === 'AbortError' ? new Error('Claude stopped answering.') : e.message === 'fetch failed' ? new Error('No internet connection to Claude.') : e;
      } finally { clearTimeout(timer); if (signal) signal.removeEventListener('abort', stop); }
    }
    throw last;
  }

  async _read(res, poke, onText, model) {
    const dec = new TextDecoder(); let buf = '';
    const blocks = []; let stop = null, usage = {};
    for await (const chunk of res.body) {
      poke(); buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const ev = buf.slice(0, i); buf = buf.slice(i + 2);
        const line = ev.split('\n').find((l) => l.startsWith('data:'));
        if (!line) continue;
        const d = JSON.parse(line.slice(5));
        if (d.type === 'message_start') usage = { ...d.message.usage };
        else if (d.type === 'content_block_start') { blocks[d.index] = { ...d.content_block }; if (d.content_block.type === 'server_tool_use') blocks[d.index]._json = ''; }
        else if (d.type === 'content_block_delta') {
          const b = blocks[d.index], x = d.delta;
          if (x.type === 'text_delta') { b.text += x.text; onText(x.text); }
          else if (x.type === 'input_json_delta') b._json = (b._json || '') + x.partial_json;
          else if (x.type === 'thinking_delta') b.thinking = (b.thinking || '') + x.thinking;
          else if (x.type === 'signature_delta') b.signature = (b.signature || '') + x.signature;
          else if (x.type === 'citations_delta') (b.citations = b.citations || []).push(x.citation);
        } else if (d.type === 'content_block_stop') { const b = blocks[d.index]; if (b && b._json != null) { try { if (b._json) b.input = JSON.parse(b._json); } catch (_) {} delete b._json; } }
        else if (d.type === 'message_delta') { stop = d.delta.stop_reason; usage = { ...usage, ...d.usage }; }
        else if (d.type === 'error') { const e = new Error(d.error.message); throw e; }
      }
    }
    if (!stop) throw new Error('Claude’s answer was cut off.');
    const [pi, po] = PRICE[model] || [0, 0];
    const searches = (usage.server_tool_use && usage.server_tool_use.web_search_requests) || 0;
    this.cost += ((usage.input_tokens || 0) * pi + (usage.output_tokens || 0) * po) / 1e6 + searches * 0.01;
    let lastTool = -1; blocks.forEach((b, k) => { if (b && /tool_result|tool_use/.test(b.type)) lastTool = k; });
    const text = blocks.slice(lastTool + 1).filter((b) => b && b.type === 'text').map((b) => b.text).join('');
    return { text, stop, blocks: blocks.filter(Boolean) };
  }

  /** Asks for JSON and gets JSON: a broken answer is sent back once with what's wrong with it. */
  async json(req, check = (x) => x) {
    let r = await this.ask(req);
    try { return check(parseJson(r.text)); } catch (e) {
      this.log(`Claude's answer needed another try: ${e.message}`);
      const base = typeof req.content === 'string' ? [{ type: 'text', text: req.content }] : req.content;
      r = await this.ask({ ...req, content: [...base, { type: 'text', text: `Your last answer couldn't be used: ${e.message}\n\nIt began:\n${r.text.slice(0, 1500)}\n\nAnswer again with only the complete, valid JSON.` }] });
      return check(parseJson(r.text));
    }
  }
}

function parseJson(t) {
  const s = String(t || '').replace(/```(?:json)?/gi, '');
  const a = s.search(/[[{]/);
  if (a < 0) throw new Error('there was no JSON in it');
  const open = s[a], close = open === '{' ? '}' : ']';
  let depth = 0, str = false, esc = false;
  for (let i = a; i < s.length; i++) {
    const c = s[i];
    if (str) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') str = false; continue; }
    if (c === '"') str = true; else if (c === '{' || c === '[') depth++; else if (c === '}' || c === ']') { depth--; if (!depth && c === close) return JSON.parse(s.slice(a, i + 1).replace(/,\s*([}\]])/g, '$1')); }
  }
  throw new Error('the JSON was cut off');
}

const final = (m) => Object.assign(new Error(m), { final: true });
const cancelled = () => Object.assign(new Error('Cancelled'), { cancelled: true });
function wait(ms, signal) { return new Promise((res, rej) => { const t = setTimeout(res, ms); if (signal) signal.addEventListener('abort', () => { clearTimeout(t); rej(cancelled()); }, { once: true }); }); }
const WEB_SEARCH = (max = 6) => [{ type: 'web_search_20250305', name: 'web_search', max_uses: max }];

module.exports = { Claude, parseJson, WEB_SEARCH };
