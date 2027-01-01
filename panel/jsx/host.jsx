// Runs inside Premiere. ExtendScript is an old JavaScript: no JSON, no let, no arrow functions.
var SE_TICKS = 254016000000;
function seStr(s) { return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ') + '"'; }
function seSame(a, b) { try { return new File(a).fsName.toLowerCase() === new File(b).fsName.toLowerCase(); } catch (e) { return false; } }
function seFind(name) { if (!app.project) return null; for (var i = 0; i < app.project.sequences.numSequences; i++) if (app.project.sequences[i].name === name) return app.project.sequences[i]; return null; }

function seBuild(arg) {
  var step = 'reading the job';
  try {
    var o = eval('(' + arg + ')'), made = new File(o.prproj);
    if (!new File(o.xml).exists) return '{"ok":false,"error":"The timeline file is missing."}';
    if (made.exists) {
      step = 'opening the project';
      if (!app.project || !seSame(app.project.path, o.prproj)) app.openDocument(made.fsName, true, true, true);
      if (!app.project || !seSame(app.project.path, o.prproj)) return '{"ok":false,"error":"Premiere did not open the project."}';
      if (!seFind(o.sequences[0])) { step = 'bringing in the new version'; app.project.importFiles([new File(o.xml).fsName], true, app.project.rootItem, false); }
    } else {
      step = 'building the project';
      app.openFCPXML(new File(o.xml).fsName, made.fsName);
      if (!app.project || !seSame(app.project.path, o.prproj)) return '{"ok":false,"error":"Premiere did not build the project."}';
    }
    if (!seFind(o.sequences[0])) return '{"ok":false,"error":"The timeline did not arrive in the project."}';
    step = 'finishing the timeline';
    var fixed = 0, colored = 0, i, j;
    for (i = 0; i < o.fixes.length; i++) {
      var f = o.fixes[i], q = seFind(f.seq); if (!q) continue;
      var clips = q.videoTracks[f.track].clips, tb = Number(q.timebase);
      for (j = 0; j < clips.numItems; j++) {
        if (Math.abs(Number(clips[j].start.ticks) / tb - f.start) > 0.5) continue;
        for (var k = 0; k < clips[j].components.numItems; k++) if (clips[j].components[k].matchName === 'AE.ADBE Motion') { clips[j].components[k].properties[0].setValue([f.x, f.y], true); fixed++; }
        break;
      }
    }
    for (i = 0; i < o.sequences.length; i++) {
      var s = seFind(o.sequences[i]); if (!s || !s.markers) continue;
      for (var m = s.markers.getFirstMarker(); m; m = s.markers.getNextMarker(m)) if (m.name === 'NEEDS YOU') { try { m.setColorByIndex(1); colored++; } catch (e1) {} }
    }
    app.project.openSequence(seFind(o.sequences[0]).sequenceID);
    app.project.save();
    return '{"ok":true,"fixed":' + fixed + ',"colored":' + colored + ',"version":' + seStr(app.version) + '}';
  } catch (e) { return '{"ok":false,"error":' + seStr('While ' + step + ': ' + e.toString()) + '}'; }
}
function seWhere() {
  try { var s = app.project.activeSequence; if (!s) return '{}'; return '{"seq":' + seStr(s.name) + ',"seconds":' + (Number(s.getPlayerPosition().ticks) / SE_TICKS) + ',"path":' + seStr(app.project.path) + '}'; } catch (e) { return '{}'; }
}
function seGo(name, seconds) {
  try { var s = seFind(name); if (!s) return '{"ok":false}'; if (!app.project.activeSequence || app.project.activeSequence.sequenceID !== s.sequenceID) app.project.openSequence(s.sequenceID); app.project.activeSequence.setPlayerPosition(String(Math.round(seconds * SE_TICKS))); return '{"ok":true}'; } catch (e) { return '{"ok":false}'; }
}

function seReady(o) { if (!app.project || !seSame(app.project.path, o.prproj)) app.openDocument(new File(o.prproj).fsName, true, true, true); return app.project && seSame(app.project.path, o.prproj); }
function seList(a) { var s = []; for (var i = 0; i < a.length; i++) s.push(seStr(a[i])); return '[' + s.join(',') + ']'; }
/** Which files are really in these timelines, hand edits included. Looks inside nested timelines too. */
function seUsed(arg) {
  try {
    var o = eval('(' + arg + ')'), out = [], seen = {}, done = {}; if (!seReady(o)) return '{"ok":false,"error":"Premiere did not open the project."}';
    var look = function (q) { if (done[q.sequenceID]) return; done[q.sequenceID] = 1; var kinds = [q.videoTracks, q.audioTracks];
      for (var k = 0; k < 2; k++) for (var t = 0; t < kinds[k].numTracks; t++) for (var c = 0; c < kinds[k][t].clips.numItems; c++) { var p = kinds[k][t].clips[c].projectItem; if (!p) continue;
        if (p.isSequence && p.isSequence()) { for (var z = 0; z < app.project.sequences.numSequences; z++) if (app.project.sequences[z].projectItem && app.project.sequences[z].projectItem.nodeId === p.nodeId) look(app.project.sequences[z]); continue; }
        var m = ''; try { m = p.getMediaPath(); } catch (e1) {} if (m && !seen[m]) { seen[m] = 1; out.push(m); } } };
    for (var i = 0; i < o.sequences.length; i++) { var q = seFind(o.sequences[i]); if (!q) return '{"ok":false,"error":' + seStr('The timeline "' + o.sequences[i] + '" is not in the project.') + '}'; look(q); }
    return '{"ok":true,"files":' + seList(out) + '}';
  } catch (e) { return '{"ok":false,"error":' + seStr('While reading the timeline: ' + e.toString()) + '}'; }
}
/** Points every copy of a stand-in, in every bin, at the full-quality file. */
function seSwap(arg) {
  try {
    var o = eval('(' + arg + ')'), n = 0, bad = []; if (!seReady(o)) return '{"ok":false,"error":"Premiere did not open the project."}';
    for (var i = 0; i < o.pairs.length; i++) if (!new File(o.pairs[i].to).exists) return '{"ok":false,"error":"A full-quality file is missing."}';
    var walk = function (bin) { for (var k = 0; k < bin.children.numItems; k++) { var it = bin.children[k]; if (it.children && it.children.numItems) walk(it); var m = ''; try { m = it.getMediaPath(); } catch (e1) {} if (!m) continue;
      for (var i = 0; i < o.pairs.length; i++) if (seSame(m, o.pairs[i].from)) { var to = new File(o.pairs[i].to); it.changeMediaPath(to.fsName, true); try { it.refreshMedia(); } catch (e2) {} if (seSame(it.getMediaPath(), to.fsName)) { n++; it.name = to.displayName || to.name; } else bad.push(it.name); } } };
    walk(app.project.rootItem); app.project.save();
    return bad.length ? '{"ok":false,"error":' + seStr('Premiere would not swap ' + bad[0]) + '}' : '{"ok":true,"swapped":' + n + '}';
  } catch (e) { return '{"ok":false,"error":' + seStr('While swapping clips: ' + e.toString()) + '}'; }
}
function seExport(arg) {
  try {
    var o = eval('(' + arg + ')'); if (!seReady(o)) return '{"ok":false,"error":"Premiere did not open the project."}';
    var q = seFind(o.sequence); if (!q) return '{"ok":false,"error":"That timeline is not in the project."}';
    app.project.openSequence(q.sequenceID); app.project.save();
    var r = q.exportAsMediaDirect(new File(o.out).fsName, new File(o.preset).fsName, 0), f = new File(o.out);
    if (!f.exists || f.length < 10000) return '{"ok":false,"error":' + seStr('Premiere could not export (' + r + '). Everything is at full quality, so you can export by hand.') + '}';
    return '{"ok":true,"width":' + Number(q.frameSizeHorizontal) + ',"height":' + Number(q.frameSizeVertical) + ',"seconds":' + (Number(q.end) / SE_TICKS) + '}';
  } catch (e) { return '{"ok":false,"error":' + seStr('While exporting: ' + e.toString()) + '}'; }
}
