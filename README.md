# SE EDIT

Stephens Entertainment's in-house editor. Give it raw footage, spoken edit notes and a short brief. It builds the edit as an Adobe Premiere project, packaged with every asset, for a person to polish and export. Windows (NVIDIA) and Mac (Apple Silicon).

## What's new in 0.3.0

- Watch every draft on your phone, in HQ. Ask for changes or approve it there, and this computer does the work.
- Previews are about 480p. Uploads carry on from where they stopped when the WiFi drops.
- To connect: HQ > Streams > SE EDIT drafts, make a code, paste it in Settings > HQ.

## How it works

`src/core` has no Electron in it and is what the tests cover:

| File | Job |
|---|---|
| `project.js`, `kinds.js` | The folder format, copying cards, sorting by camera |
| `audio.js`, `transcribe.js` | Loudness, speech edges, lining up two cameras, whisper.cpp, phrases and "edit note" |
| `look.js`, `faces.js` | Stills, faces, contact sheets |
| `claude.js`, `plan.js`, `styles.js` | What Claude is asked, and checks on its answer |
| `gather.js`, `match.js`, `cards.js` | Articles, quotes, trailers, placeholders |
| `build.js`, `xmeml.js` | The timeline, written as Final Cut Pro 7 XML |
| `flair.js` | The sliders, and the limits that hold Claude to them |
| `clips.js`, `finish.js` | Web clips and their stand-ins; approve, swap, check, export |
| `runner.js` | One video from start to finish; every step is cached in `SE EDIT data` |

`src/main` is the app: `updater.js` (update on open), `browser.js` (article captures), `bridge.js` (the link to Premiere), `premiere.js` (finds Premiere, installs the panel). `panel/` is the Premiere panel (CEP): `jsx/host.jsx` runs inside Premiere and must stay old JavaScript.

**No keys go in this repository.** Claude, Discord and GitHub keys are typed into the app and stored encrypted on that computer.

## Releasing

1. Raise `version` in `package.json` and rewrite "What's new" above.
2. Push to `main`.

`.github/workflows/release.yml` then tests, builds and self-tests both apps, tries the real update on each, and publishes `v<version>` with `SE-EDIT-Windows-Setup.exe`, `SE-EDIT-Mac.zip` and `manifest.json`. Every copy of SE EDIT picks it up the next time it's opened. If any check fails, nothing is published.

To hold one computer back, set the environment variable `SE_NO_UPDATE=1`.
