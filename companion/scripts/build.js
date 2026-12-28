// Builds dist/ForeverAICompanion.exe (NSIS one-click Windows installer) and
// dist/win-unpacked/ForeverAICompanion.exe using electron-builder.
//
//   npm run build        (on a Mac it builds the Mac app instead: build-mac.js)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT } from '../src/config.js';

if (process.platform === 'darwin') {
  await import('./build-mac.js');
  process.exit(0);
}

const DIST = path.join(ROOT, 'dist');
const EXE = path.join(DIST, 'ForeverAICompanion.exe');
const builderBin = path.join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder');

console.log('Building Forever AI Companion for Windows with electron-builder…');
execFileSync(builderBin, ['--win', '--x64', '--publish', 'never'], {
  cwd: ROOT,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});

if (!fs.existsSync(EXE)) throw new Error(`Expected installer not found at ${EXE}`);
const mb = (fs.statSync(EXE).size / 1024 / 1024).toFixed(1);
console.log(`Done: ${EXE} (${mb} MB)`);
