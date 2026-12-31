window.se.splash((s) => { document.getElementById('t').textContent = s.installing ? `Installing ${s.version}. SE EDIT reopens by itself.` : `Updating to ${s.version}`; document.getElementById('i').style.width = `${s.pct}%`; if (s.installing) document.getElementById('k').style.visibility = 'hidden'; });
document.getElementById('k').onclick = () => window.se.skip();
