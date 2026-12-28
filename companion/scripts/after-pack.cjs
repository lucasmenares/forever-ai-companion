// electron-builder afterPack hook.
//
// Windows: no-op (electron-builder handles packaging directly).
// macOS: compiles the two Swift helpers that Electron cannot replace
//   - macos/App.swift   -> Contents/Resources/ForeverAICompanionHelper (ScreenCaptureKit + voices)
//   - macos/Voice.swift -> Contents/PlugIns/ForeverAICompanionVoice.appex (silent TTS extension)
// and embeds + signs them inside the .app bundle before electron-builder zips it.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const MIN_MACOS = '13.0';
const swiftArch = (a) => (a === 'x64' ? 'x86_64' : 'arm64');
const run = (file, args) => execFileSync(file, args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });

function lipo(inputs, output) {
  if (inputs.length === 1) fs.copyFileSync(inputs[0], output);
  else run('/usr/bin/lipo', ['-create', ...inputs, '-output', output]);
  fs.chmodSync(output, 0o755);
}

// Arch enum values from electron-builder (builder-util): x64=1, arm64=3, universal=4.
function archList(arch) {
  if (arch === 1 || arch === 'x64') return ['x64'];
  if (arch === 3 || arch === 'arm64') return ['arm64'];
  return ['arm64', 'x64'];
}

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  // Universal builds run afterPack on temporary per-arch staging folders first;
  // only embed the universal Swift binaries into the final merged .app bundle.
  if (/[\\/]mac-(?:x64|arm64)-temp$/i.test(context.appOutDir)) return;

  const root = context.packager.projectDir;
  const src = path.join(root, 'macos');
  const work = path.join(root, 'dist', '.mac-native-work');
  const version = context.packager.appInfo.version;
  const archs = (process.env.FAIC_MAC_ARCHS || archList(context.arch).join(','))
    .split(',').map((s) => s.trim()).filter(Boolean);
  const identity = process.env.FAIC_SIGN_IDENTITY || '-';
  const signArgs = identity === '-' ? ['-f', '-s', '-'] : ['-f', '-s', identity, '--timestamp', '-o', 'runtime'];

  const appBundle = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const resourcesDir = path.join(appBundle, 'Contents', 'Resources');
  const plugInsDir = path.join(appBundle, 'Contents', 'PlugIns');
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(resourcesDir, { recursive: true });
  fs.mkdirSync(plugInsDir, { recursive: true });

  try {
    const helpers = [];
    const voices = [];
    for (const arch of archs) {
      const target = `${swiftArch(arch)}-apple-macos${MIN_MACOS}`;
      const helper = path.join(work, `helper-${arch}`);
      run('swiftc', ['-O', '-target', target, '-o', helper, path.join(src, 'App.swift')]);
      helpers.push(helper);

      const voice = path.join(work, `voice-${arch}`);
      run('swiftc', [
        '-O', '-target', target, '-module-name', 'ForeverAICompanionVoice',
        '-application-extension', '-parse-as-library',
        '-Xlinker', '-e', '-Xlinker', '_NSExtensionMain',
        '-o', voice, path.join(src, 'Voice.swift'),
      ]);
      voices.push(voice);
    }

    const helperOut = path.join(resourcesDir, 'ForeverAICompanionHelper');
    lipo(helpers, helperOut);
    run('/usr/bin/codesign', [...signArgs, helperOut]);

    const appex = path.join(plugInsDir, 'ForeverAICompanionVoice.appex');
    fs.rmSync(appex, { recursive: true, force: true });
    fs.mkdirSync(path.join(appex, 'Contents', 'MacOS'), { recursive: true });
    lipo(voices, path.join(appex, 'Contents', 'MacOS', 'ForeverAICompanionVoice'));

    const [maj, min, fix] = version.split('.').map(Number);
    const voicePlist = fs.readFileSync(path.join(src, 'VoiceInfo.plist'), 'utf8')
      .replaceAll('__VERSION__', version)
      .replaceAll('__AUVERSION__', String(maj * 65536 + min * 256 + fix));
    fs.writeFileSync(path.join(appex, 'Contents', 'Info.plist'), voicePlist);

    run('/usr/bin/codesign', [...signArgs, '--entitlements', path.join(src, 'voice.entitlements'), appex]);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
};
