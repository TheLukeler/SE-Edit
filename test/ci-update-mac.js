'use strict';
// CI (Mac): the real swap, on the zip this build just made.
const fs = require('fs'); const os = require('os'); const path = require('path'); const crypto = require('crypto'); const { spawn, spawnSync, execFileSync } = require('child_process'); const { Updater } = require('../src/main/updater');
const zip = path.resolve(process.argv[2]), NAME = 'SE EDIT', fail = (m) => { console.error(`::error::${m}`); process.exit(1); }, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const root = fs.mkdtempSync(path.join(os.homedir(), 'se-upd-')), apps = path.join(root, 'Applications'); fs.mkdirSync(apps); execFileSync('/usr/bin/ditto', ['-x', '-k', zip, path.join(root, 'un')]);
  const bundle = path.join(apps, `${NAME}.app`); execFileSync('/usr/bin/ditto', [path.join(root, 'un', `${NAME}.app`), bundle]); fs.writeFileSync(path.join(bundle, 'Contents', 'old-copy'), '1');
  const data = fs.readFileSync(zip), asset = { name: 'SE-EDIT-Mac.zip', sha256: crypto.createHash('sha256').update(data).digest('hex'), size: data.length }, fake = spawn('/bin/sleep', ['600'], { stdio: 'ignore' });
  const u = new Updater({ dir: path.join(root, 'updates'), version: '0.0.1', platform: 'darwin', pid: fake.pid, execPath: path.join(bundle, 'Contents', 'MacOS', NAME), token: () => '', quit: () => fake.kill(), fetch: async (url) => (/manifest/.test(url) ? new Response(JSON.stringify({ version: '99.0.0', assets: { mac: asset } })) : new Response(data)) });
  const i = await u.newest(); await u.install(await u.download(i), i.version); const log = path.join(root, 'updates', 'update.log'), read = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '');
  for (let k = 0; k < 120 && !/done|failed|couldn't/.test(read()); k++) await sleep(500); await sleep(800); console.log(read());
  if (fs.existsSync(path.join(bundle, 'Contents', 'old-copy'))) fail('the old app is still there'); if (fs.readdirSync(apps).length !== 1) fail('something was left behind');
  const v = spawnSync('codesign', ['--verify', '--deep', '--strict', bundle], { encoding: 'utf8' }); if (v.status) fail(v.stderr);
  let up = false; for (let k = 0; k < 40 && !up; k++) { up = spawnSync('pgrep', ['-f', path.join(bundle, 'Contents', 'MacOS')]).status === 0; if (!up) await sleep(500); } await sleep(6000);
  const panel = path.join(os.homedir(), 'Library/Application Support/Adobe/CEP/extensions/com.stephensentertainment.seedit/META-INF/signatures.xml'); spawnSync('pkill', ['-f', path.join(bundle, 'Contents', 'MacOS')]);
  if (!up) fail('the new app wasn’t opened'); if (!fs.existsSync(panel)) fail('the Premiere panel wasn’t installed'); fs.rmSync(root, { recursive: true, force: true }); console.log('Mac: updated in place, reopened, panel installed.');
})().catch((e) => fail(e.stack));
