// Builds the macOS Electron app: dist/ForeverAICompanion-mac.zip, including
// the native Swift CLI helper (ScreenCaptureKit / voices) and the silent voice
// Audio Unit extension (ForeverAICompanionVoice.appex).
//
//   npm run build          (on a Mac)
//
// Needs Xcode's command line tools (swiftc, lipo, codesign) and Node 22+.
// Options (environment variables):
//   FAIC_MAC_ARCHS       "arm64,x64" (default: a universal app) or just one
//   FAIC_SIGN_IDENTITY   a "Developer ID Application: …" identity; default "-"
//                        (ad-hoc: players confirm the first opening in System Settings)
//   FAIC_NOTARY_PROFILE  notarytool keychain profile: notarizes and staples the app
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT } from '../src/config.js';

const DIST = path.join(ROOT, 'dist');
const WORK = path.join(DIST, 'mac-native');
const SRC = path.join(ROOT, 'macos');
const VERSION = fs.readFileSync(path.join(ROOT, 'src', 'app', 'controller.js'), 'utf8').match(/VERSION = '([\d.]+)'/)[1];
const ARCHS = (process.env.FAIC_MAC_ARCHS || 'arm64,x64').split(',').map((a) => a.trim()).filter(Boolean);
const IDENTITY = process.env.FAIC_SIGN_IDENTITY || '-';
const NOTARY = process.env.FAIC_NOTARY_PROFILE || '';
const MIN_MACOS = '13.0';

const run = (file, args, opts = {}) => execFileSync(file, args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', ...opts });
const swiftArch = (a) => (a === 'x64' ? 'x86_64' : 'arm64');
const lipo = (inputs, output) => {
  if (inputs.length === 1) fs.copyFileSync(inputs[0], output);
  else run('/usr/bin/lipo', ['-create', ...inputs, '-output', output]);
  fs.chmodSync(output, 0o755);
};

fs.rmSync(WORK, { recursive: true, force: true });
fs.mkdirSync(WORK, { recursive: true });

console.log(`Forever AI Companion ${VERSION} for macOS (${ARCHS.join(' + ')})`);

// 1. Compile the native CLI helper (ScreenCaptureKit + voices) and the silent voice extension.
console.log('1/3 Compiling macOS native helper and silent voice extension (Swift)…');
const helpers = [];
const voices = [];
for (const arch of ARCHS) {
  const target = `${swiftArch(arch)}-apple-macos${MIN_MACOS}`;
  const helper = path.join(WORK, `helper-${arch}`);
  run('swiftc', ['-O', '-target', target, '-o', helper, path.join(SRC, 'App.swift')]);
  helpers.push(helper);
  const voice = path.join(WORK, `voice-${arch}`);
  run('swiftc', ['-O', '-target', target, '-module-name', 'ForeverAICompanionVoice', '-application-extension', '-parse-as-library',
    '-Xlinker', '-e', '-Xlinker', '_NSExtensionMain', '-o', voice, path.join(SRC, 'Voice.swift')]);
  voices.push(voice);
}

const helperBin = path.join(WORK, 'ForeverAICompanionHelper');
lipo(helpers, helperBin);

const appex = path.join(WORK, 'ForeverAICompanionVoice.appex');
fs.mkdirSync(path.join(appex, 'Contents', 'MacOS'), { recursive: true });
lipo(voices, path.join(appex, 'Contents', 'MacOS', 'ForeverAICompanionVoice'));
const [maj, min, fix] = VERSION.split('.').map(Number);
const voicePlist = fs.readFileSync(path.join(SRC, 'VoiceInfo.plist'), 'utf8')
  .replaceAll('__VERSION__', VERSION).replaceAll('__AUVERSION__', String(maj * 65536 + min * 256 + fix));
fs.writeFileSync(path.join(appex, 'Contents', 'Info.plist'), voicePlist);

// Sign the helper and voice extension before bundling.
const signArgs = IDENTITY === '-' ? ['-f', '-s', '-'] : ['-f', '-s', IDENTITY, '--timestamp', '-o', 'runtime'];
run('/usr/bin/codesign', [...signArgs, helperBin]);
run('/usr/bin/codesign', [...signArgs, '--entitlements', path.join(SRC, 'voice.entitlements'), appex]);

// 2. Package the Electron app via electron-builder (embedding helper + voice extension).
console.log('2/3 Packaging Electron app with electron-builder…');
const builder = await import('electron-builder');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const macArch = ARCHS.length > 1 ? 'universal' : ARCHS[0];

await builder.build({
  targets: builder.Platform.MAC.createTarget('zip', builder.archFromString(macArch)),
  publish: 'never',
  config: {
    ...pkg.build,
    mac: {
      ...pkg.build.mac,
      identity: IDENTITY === '-' ? null : IDENTITY,
      hardenedRuntime: IDENTITY !== '-',
      target: [{ target: 'zip', arch: [macArch] }],
    },
    extraResources: [
      ...(pkg.build.extraResources || []),
      { from: helperBin, to: 'ForeverAICompanionHelper' },
    ],
    afterPack: async (ctx) => {
      const appBundle = path.join(ctx.appOutDir, 'Forever AI Companion.app');
      const plugIns = path.join(appBundle, 'Contents', 'PlugIns');
      fs.mkdirSync(plugIns, { recursive: true });
      const dstAppex = path.join(plugIns, 'ForeverAICompanionVoice.appex');
      fs.rmSync(dstAppex, { recursive: true, force: true });
      run('/usr/bin/ditto', [appex, dstAppex]);
      run('/usr/bin/codesign', [...signArgs, '--entitlements', path.join(SRC, 'voice.entitlements'), dstAppex]);
      if (IDENTITY === '-') {
        run('/usr/bin/codesign', ['-f', '-s', '-', '--deep', appBundle]);
      }
    },
  },
});

// 3. Optional notarization.
const zip = path.join(DIST, 'ForeverAICompanion-mac.zip');
if (NOTARY && fs.existsSync(zip)) {
  console.log('3/3 Notarizing…');
  run('/usr/bin/xcrun', ['notarytool', 'submit', zip, '--keychain-profile', NOTARY, '--wait'], { stdio: 'inherit' });
}

fs.rmSync(WORK, { recursive: true, force: true });
const mb = (fs.statSync(zip).size / 1024 / 1024).toFixed(1);
console.log(`Done: ${zip} (${mb} MB)`);
