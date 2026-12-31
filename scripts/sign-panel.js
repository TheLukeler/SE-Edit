'use strict';
// Release step (Windows or Mac): puts the version into the panel and signs it, so Premiere loads it without developer mode.
const fs = require('fs'); const os = require('os'); const path = require('path'); const { execFileSync } = require('child_process');
const root = path.join(__dirname, '..'), out = path.join(root, 'vendor', 'panel'), v = require('../package.json').version;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'se-panel-')), src = path.join(tmp, 'panel'); fs.cpSync(path.join(root, 'panel'), src, { recursive: true });
const m = path.join(src, 'CSXS', 'manifest.xml'); fs.writeFileSync(m, fs.readFileSync(m, 'utf8').replace(/__VERSION__/g, v));
fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(path.dirname(out), { recursive: true });
if (process.argv.includes('--unsigned')) { fs.cpSync(src, out, { recursive: true }); console.log('panel copied, unsigned'); process.exit(0); }
const win = process.platform === 'win32', bin = path.join(root, 'node_modules', 'zxp-provider', 'bin', '4.1.1', win ? 'win64' : 'osx', win ? 'ZXPSignCmd.exe' : 'ZXPSignCmd'); if (!win) fs.chmodSync(bin, 0o755);
const run = (a) => console.log(execFileSync(bin, a, { encoding: 'utf8' }).trim()), cert = path.join(tmp, 'c.p12'), zxp = path.join(tmp, 'p.zxp'), pw = require('crypto').randomBytes(12).toString('hex');
run(['-selfSignedCert', 'US', 'CO', 'Stephens Entertainment LLC', 'SE EDIT', pw, cert, '-validityDays', '9000']);
let ok = false; for (const tsa of ['http://timestamp.digicert.com', 'http://timestamp.sectigo.com', '']) { try { fs.rmSync(zxp, { force: true }); run(['-sign', src, zxp, cert, pw, ...(tsa ? ['-tsa', tsa] : [])]); ok = true; break; } catch (e) { console.log(`timestamp ${tsa || 'none'} failed: ${e.message.split('\n')[0]}`); } }
if (!ok) throw new Error('The panel couldn’t be signed.');
run(['-verify', zxp, '-certInfo']);
fs.mkdirSync(out, { recursive: true });
if (win) { fs.copyFileSync(zxp, `${zxp}.zip`); execFileSync('powershell.exe', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zxp}.zip' -DestinationPath '${out}' -Force`]); } else execFileSync('unzip', ['-q', zxp, '-d', out]);
if (!fs.existsSync(path.join(out, 'META-INF', 'signatures.xml'))) throw new Error('The signed panel has no signature in it.');
console.log('panel signed', v);
