// System integration for the desktop app: install location, start with
// Windows / open at login, opening the window, native file/folder pickers,
// updates, and uninstall. Runs under Electron on Windows and macOS, with plain
// Node fallbacks for CLI tools and tests.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { APP_ID, LEGACY_NAME, envVar, roamingDir } from '../config.js';
import { err, t } from '../i18n.js';

// Name players see (window, shortcuts, messages, start with Windows).
export const DISPLAY_NAME = 'Forever AI Companion';
export const EXE_NAME = 'ForeverAICompanion.exe';
// Internal id: the data and install folders.
export const APP_NAME = APP_ID;
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const RUN_VALUE = 'ForeverAICompanion';

export const isElectron = () => Boolean(process.versions?.electron);
export const isWindows = process.platform === 'win32';
export const isMac = process.platform === 'darwin';
export const APP_BUNDLE = `${DISPLAY_NAME}.app`;
export const BUNDLE_ID = 'io.github.lucasmenares.ForeverAICompanion';

let electronApi = null;
let electronShell = null;

export function setElectron(api) { electronApi = api; }
export function setShell(s) { electronShell = s; }
export const getShell = () => electronShell;

export const isPackaged = () => Boolean(electronApi?.app?.isPackaged);

const programsDir = () => path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs');
const localBaseDir = () => (isMac
  ? path.join(os.homedir(), 'Library', 'Caches')
  : process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'));
// macOS: the user's own Applications folder (no administrator needed).
const userApplications = () => path.join(os.homedir(), 'Applications');

export const appDataDir = () => path.join(roamingDir(), APP_NAME);
export const localDataDir = () => path.join(localBaseDir(), APP_NAME);
// FAIC_INSTALL_DIR: a test install somewhere else; then nothing machine-wide
// is touched (start with Windows, the previous name's folders).
export const isSandbox = () => Boolean(envVar('INSTALL_DIR'));
export const installDir = () => {
  if (envVar('INSTALL_DIR')) return envVar('INSTALL_DIR');
  if (isMac) return userApplications();
  if (isPackaged() && isWindows) return path.dirname(process.execPath);
  return path.join(programsDir(), APP_NAME);
};
export const installedExe = () => path.join(installDir(), EXE_NAME);

// --- macOS app bundle & native CLI helper -----------------------------------
// The bundle this program runs from (…/Forever AI Companion.app), or null
// (development).
export function bundlePath(exe = process.execPath) {
  const m = /^(.*?\.app)\/Contents\/MacOS\/[^/]+$/.exec(exe);
  return m ? m[1] : null;
}
export const installedBundle = () => path.join(installDir(), APP_BUNDLE);
// Installed: in ~/Applications or /Applications (where players drag apps).
export function isInstalledBundle(bundle = bundlePath()) {
  if (!bundle) return false;
  const parent = path.dirname(bundle);
  return samePath(parent, installDir()) || samePath(parent, '/Applications');
}

// macOS native CLI helper (macos/App.swift): ScreenCaptureKit strip capture
// and AVSpeechSynthesizer voice inspection/refresh.
export function nativeHelper() {
  if (!isMac) return null;
  const candidates = [];
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'ForeverAICompanionHelper'));
  const bundle = bundlePath();
  if (bundle) {
    candidates.push(path.join(bundle, 'Contents', 'Resources', 'ForeverAICompanionHelper'));
    candidates.push(path.join(bundle, 'Contents', 'MacOS', 'ForeverAICompanionHelper'));
  }
  const devRoot = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), '..');
  candidates.push(path.join(devRoot, 'dist', 'mac', 'ForeverAICompanionHelper'));
  candidates.push(path.join(devRoot, 'dist', 'mac', APP_BUNDLE, 'Contents', 'Resources', 'ForeverAICompanionHelper'));
  return candidates.find((p) => fs.existsSync(p)) || null;
}

// Runs the macOS native helper with arguments: its output (trimmed), or throws.
export function runNative(args, { timeout = 30000 } = {}) {
  const exe = nativeHelper();
  if (!exe) return Promise.reject(new Error('the macOS native helper was not found'));
  return new Promise((resolve, reject) => {
    execFile(exe, args, { timeout, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 }, (e, stdout, stderr) => {
      if (e && !stdout) reject(new Error((stderr || e.message).trim()));
      else resolve(String(stdout || '').trim());
    });
  });
}

export const legacyAppDataDir = () => path.join(roamingDir(), LEGACY_NAME);
export const legacyInstallDir = () => path.join(programsDir(), LEGACY_NAME);

export const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

// Runs a command, resolving to { ok, stdout, stderr } (never throws).
export function exec(file, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { encoding: 'utf8', timeout: 60000, ...opts }, (e, stdout, stderr) => {
      resolve({ ok: !e, code: e?.code ?? 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

// Runs a PowerShell script. Values go in through environment variables so
// paths with quotes or accents never need escaping.
export function powershell(script, { vars = {}, sta = false, timeout = 120000 } = {}) {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];
  if (sta) args.push('-STA');
  args.push('-Command', `[Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}`);
  const envVars = { ...process.env };
  for (const [k, v] of Object.entries(vars)) envVars[`FAIC_${k}`] = String(v);
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', args, { env: envVars, windowsHide: true, timeout, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim()));
      else resolve(stdout.trim());
    });
  });
}

function reg(args) {
  return new Promise((resolve) => {
    execFile('reg.exe', args, { windowsHide: true }, (e, stdout) => resolve({ ok: !e, stdout: stdout || '' }));
  });
}

export async function getAutostart() {
  if (!isPackaged() || isSandbox()) return null;
  if (electronApi?.app) {
    try {
      const s = electronApi.app.getLoginItemSettings({ args: ['--background'] });
      if (s.openAtLogin) return true;
    } catch { /* fall through */ }
  }
  if (isWindows) {
    if ((await reg(['query', RUN_KEY, '/v', RUN_VALUE])).ok) return true;
    if ((await reg(['query', RUN_KEY, '/v', LEGACY_NAME])).ok) return true;
  }
  return false;
}

export async function setAutostart(enabled) {
  if (!isPackaged() || isSandbox()) throw err('installedOnly');
  if (isWindows) {
    // Clean up legacy Run entries from pre-Electron / pre-rename versions.
    await reg(['delete', RUN_KEY, '/v', LEGACY_NAME, '/f']);
    await reg(['delete', RUN_KEY, '/v', RUN_VALUE, '/f']);
  }
  if (electronApi?.app) {
    electronApi.app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      args: ['--background'],
      ...(isMac ? { openAsHidden: true } : {}),
    });
  }
  return getAutostart();
}

function detached(cmd, args, opts = {}) {
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: false, ...opts });
  child.on('error', () => {});
  child.unref();
}

export function openWindow(url) {
  if (electronShell) {
    electronShell.openWindow(url);
    return;
  }
  if (isWindows) detached('rundll32.exe', ['url.dll,FileProtocolHandler', url]);
  else detached(isMac ? 'open' : 'xdg-open', [url]);
}

export function closeWindow() {
  electronShell?.closeWindow();
}

// Opens a URL with the system's default browser / handler (System Settings, OAuth...).
export function openUrl(url) {
  if (electronApi?.shell) {
    electronApi.shell.openExternal(url).catch(() => {});
    return;
  }
  if (isWindows) {
    detached('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true });
    return;
  }
  detached(isMac ? '/usr/bin/open' : 'xdg-open', [url]);
}

export function openFolder(dir) {
  fs.mkdirSync(dir, { recursive: true });
  if (electronApi?.shell) {
    electronApi.shell.openPath(dir).catch(() => {});
    return;
  }
  detached(isWindows ? 'explorer.exe' : 'open', [dir]);
}

export async function pickFolder() {
  if (electronShell) return electronShell.pickFolder(t('pickFolder'));
  throw err('typePath');
}

export async function pickFile({ title = '', filter = 'All files (*.*)|*.*' } = {}) {
  if (electronShell) return electronShell.pickFile({ title, filter });
  throw err('typePath');
}

export async function showError(message) {
  if (electronShell) {
    electronShell.showError(message);
    return;
  }
  if (electronApi?.dialog) {
    electronApi.dialog.showErrorBox(DISPLAY_NAME, String(message));
  }
}

// Launches a Windows update installer (NSIS one-click exe) silently and
// restarts the installed app in the background once installation finishes.
export function launchWindowsUpdate(installerExe, { targetDir = installDir(), background = true } = {}) {
  const exe = path.join(targetDir, EXE_NAME);
  const startArgs = background ? '--background' : '';
  // NSIS requires /D= to be the last argument and unquoted even when paths contain spaces.
  const installCmd = `"${installerExe}" /S /D=${targetDir}`;
  const cmd = `/d /s /c "ping -n 3 127.0.0.1 >nul & ${installCmd} & start "" "${exe}" ${startArgs}"`;
  spawn('cmd.exe', [cmd], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true }).unref();
}

// Deletes the install folder (and optional extra dirs) shortly after this
// process exits. On Windows NSIS installs, runs the NSIS uninstaller silently
// first so Start Menu / Desktop shortcuts and Add/Remove Programs entries are
// cleaned up properly.
export function scheduleSelfDelete(dir, { extraDirs = [] } = {}) {
  if (isMac) {
    const bundle = bundlePath();
    const targets = [bundle, ...extraDirs].filter(Boolean);
    if (!targets.length) return;
    afterShellQuits('for p in "$@"; do rm -rf "$p"; done', targets);
    return;
  }
  const nsisUninstaller = path.join(dir, `Uninstall ${DISPLAY_NAME}.exe`);
  const steps = ['ping -n 4 127.0.0.1 >nul'];
  if (fs.existsSync(nsisUninstaller)) {
    steps.push(`"${nsisUninstaller}" /S`);
    steps.push('ping -n 3 127.0.0.1 >nul');
  }
  for (const d of [dir, ...extraDirs]) {
    if (d) steps.push(`rmdir /s /q "${d}" 2>nul`);
  }
  const cmd = `/d /s /c "${steps.join(' & ')}"`;
  spawn('cmd.exe', [cmd], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true }).unref();
}

export function relaunch(exe, args = []) {
  if (isMac) {
    afterShellQuits('/usr/bin/open "$1" --args "${@:2}"', [exe, ...args]);
    return;
  }
  spawn(exe, args, { detached: true, stdio: 'ignore' }).unref();
}

// macOS: runs a shell snippet once this process has exited. Values go in as $1, $2…
export function afterShellQuits(script, args = []) {
  const wait = `pid=${Number(process.pid)}; i=0; while kill -0 "$pid" 2>/dev/null && [ $i -lt 300 ]; do sleep 0.2; i=$((i+1)); done; sleep 0.3; `;
  spawn('/bin/bash', ['-c', wait + script, 'faic', ...args], { detached: true, stdio: 'ignore' }).unref();
}
