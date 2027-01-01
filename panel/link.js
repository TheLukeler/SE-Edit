// Shared by the panel and its hidden helper: talks to the SE EDIT app and to Premiere.
var SE = (function () {
  var cep = window.__adobe_cep__, info = null;
  function dir(k) { var p = decodeURIComponent(cep.getSystemPath(k)); return p.replace(/^file:\/{2,3}(?=[A-Za-z]:)/, '').replace(/^file:\/\//, ''); }
  function home() { return dir('myDocuments').replace(/[\\/](OneDrive[^\\/]*[\\/])?Documents.*$/i, ''); }
  function read() {
    var tries = [home()], u = dir('userData').match(/^(.*?[\\/]Users[\\/][^\\/]+)/i); if (u) tries.unshift(u[1]);
    for (var i = 0; i < tries.length; i++) { var r = window.cep.fs.readFile(tries[i] + '/.se-edit/bridge.json'); if (!r.err && r.data) { try { return JSON.parse(r.data); } catch (e) {} } } return null;
  }
  function host(fn, args) { return new Promise(function (ok) { cep.evalScript(fn + '(' + (args || []).map(function (a) { return JSON.stringify(a); }).join(',') + ')', function (r) { try { ok(JSON.parse(r)); } catch (e) { ok({ ok: false, error: r === 'EvalScript error.' ? 'Premiere could not run that step.' : String(r) }); } }); }); }
  function call(path, body) {
    info = info || read(); if (!info) return Promise.reject(new Error('closed'));
    return fetch('http://127.0.0.1:' + info.port + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-se-key': info.key }, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { if (r.status === 401) { info = null; throw new Error('closed'); } return r.json(); }, function () { info = null; throw new Error('closed'); });
  }
  var busy = '';
  var does = { build: 'seBuild', used: 'seUsed', swap: 'seSwap', export: 'seExport' };
  function work(job) {
    if (!job || busy) return Promise.resolve(); busy = job.id;
    return host(does[job.type] || 'seBuild', [JSON.stringify(job)]).then(function (r) { busy = ''; return call('/result', { id: job.id, ok: !!r.ok, error: r.error || '', detail: r }); }, function () { busy = ''; });
  }
  return { host: host, call: call, work: work, state: function () { return call('/state' + (busy ? '?busy=' + busy : '')); } };
})();
