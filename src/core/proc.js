'use strict';
// Small helpers for running ffmpeg / ffprobe / OS tools as child processes.

const { spawn } = require('child_process');

/**
 * Run a command and collect its output.
 * Resolves (never rejects) with { code, stdout, stderr, timedOut }.
 */
function run(bin, args, { timeoutMs = 60000, cwd, env, input } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let child;
    try {
      child = spawn(bin, args, { cwd, env: env || process.env, windowsHide: true });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err && err.message || err), timedOut: false });
      return;
    }
    const timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; try { child.kill(); } catch (_) {} }, timeoutMs) : null;
    child.stdout.on('data', (d) => { stdout += d; if (stdout.length > 8e6) stdout = stdout.slice(-4e6); });
    child.stderr.on('data', (d) => { stderr += d; if (stderr.length > 2e6) stderr = stderr.slice(-1e6); });
    child.on('error', (err) => { stderr += String(err && err.message || err); });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code == null ? -1 : code, stdout, stderr, timedOut });
    });
    if (input != null) { child.stdin.end(input); } else { try { child.stdin.end(); } catch (_) {} }
  });
}

/**
 * Parse ffmpeg `-progress pipe:1` output. Calls onBlock(obj) for each finished block.
 * Returns a function to feed chunks into.
 */
function progressParser(onBlock) {
  let buf = '';
  let cur = {};
  return (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const eq = line.indexOf('=');
      if (eq < 0) continue;
      const key = line.slice(0, eq).trim();
      const val = line.slice(eq + 1).trim();
      cur[key] = val;
      if (key === 'progress') {
        onBlock(normalizeProgress(cur));
        cur = {};
      }
    }
  };
}

function normalizeProgress(raw) {
  const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
  let outTimeSec = null;
  if (raw.out_time_us && raw.out_time_us !== 'N/A') outTimeSec = num(raw.out_time_us) / 1e6;
  else if (raw.out_time_ms && raw.out_time_ms !== 'N/A') outTimeSec = num(raw.out_time_ms) / 1e6; // ffmpeg reports µs here too
  return {
    frame: num(raw.frame) || 0,
    fps: num(raw.fps) || 0,
    outTimeSec: outTimeSec != null && outTimeSec >= 0 ? outTimeSec : null,
    speed: raw.speed && raw.speed !== 'N/A' ? num(raw.speed.replace('x', '')) : null,
    totalSize: num(raw.total_size) || 0,
    end: raw.progress === 'end',
    at: Date.now(),
  };
}

/** Keep the last N lines of a stream for error messages. */
function tailKeeper(maxLines = 40) {
  let lines = [];
  let partial = '';
  return {
    push(chunk) {
      const text = partial + chunk;
      const parts = text.split(/\r?\n|\r/);
      partial = parts.pop();
      for (const p of parts) { if (p.trim()) lines.push(p); }
      if (lines.length > maxLines) lines = lines.slice(-maxLines);
    },
    text() { return lines.concat(partial ? [partial] : []).join('\n'); },
  };
}

module.exports = { run, progressParser, normalizeProgress, tailKeeper };
