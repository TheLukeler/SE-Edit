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
