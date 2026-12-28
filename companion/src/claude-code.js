// Finds Claude Code on this PC, checks whether it is signed in, and helps the
// player install it or sign in, so "use my Claude subscription" works without
// knowing what a PATH is.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { firstExisting, openInstallerConsole, openLoginConsole, runCli } from './cli-common.js';
import { t } from './i18n.js';

const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';

function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

// The Claude desktop app ships its own copy at
// %LOCALAPPDATA%\Claude-Data\<profile>\claude-code\<version>\<hash>\claude.exe
// (macOS: ~/Library/Application Support/Claude/claude-code/<version>/<hash>/claude.app).
function macDesktopAppCopies() {
  const ccDir = path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude-code');
  const found = [];
  try {
    for (const version of fs.readdirSync(ccDir)) {
      if (!/^\d+(\.\d+)*$/.test(version)) continue;
      for (const hash of fs.readdirSync(path.join(ccDir, version))) {
        const exe = path.join(ccDir, version, hash, 'claude.app', 'Contents', 'MacOS', 'claude');
        if (fs.existsSync(exe)) found.push({ exe, version });
      }
    }
  } catch { /* not installed */ }
  return found.sort((a, b) => compareVersions(b.version, a.version)).map((f) => f.exe);
}

function desktopAppCopies() {
  if (isMac) return macDesktopAppCopies();
  const base = path.join(process.env.LOCALAPPDATA || '', 'Claude-Data');
  const found = [];
  try {
    for (const profile of fs.readdirSync(base)) {
      const ccDir = path.join(base, profile, 'claude-code');
      if (!fs.existsSync(ccDir)) continue;
      for (const version of fs.readdirSync(ccDir)) {
        if (!/^\d+(\.\d+)*$/.test(version)) continue;
        for (const hash of fs.readdirSync(path.join(ccDir, version))) {
          const exe = path.join(ccDir, version, hash, 'claude.exe');
          if (fs.existsSync(exe)) found.push({ exe, version });
        }
      }
    }
  } catch { /* not installed */ }
  return found.sort((a, b) => compareVersions(b.version, a.version)).map((f) => f.exe);
}

function onPath() {
  try {
    const out = execFileSync(isWin ? 'where.exe' : 'which', ['claude'], { encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

// Returns { path, source } or null. "installed" copies are preferred over the
// desktop app's copy, which moves to a new folder on every app update.
export function findClaudeCode(configured) {
  const home = os.homedir();
  const candidates = [];
  if (configured && path.isAbsolute(configured)) candidates.push([configured, 'config']);
  for (const p of onPath()) candidates.push([p, 'path']);
  candidates.push([path.join(home, '.local', 'bin', isWin ? 'claude.exe' : 'claude'), 'native']);
  if (isWin) candidates.push([path.join(process.env.APPDATA || '', 'npm', 'claude.cmd'), 'npm']);
  if (isMac) {
    candidates.push([path.join(home, '.claude', 'local', 'claude'), 'native']);
    candidates.push(['/opt/homebrew/bin/claude', 'homebrew'], ['/usr/local/bin/claude', 'path']);
    candidates.push([path.join(home, '.npm-global', 'bin', 'claude'), 'npm']);
  }
  for (const p of desktopAppCopies()) candidates.push([p, 'desktop']);
  return firstExisting(candidates);
}

export async function authStatus(bin) {
  const { stdout } = await runCli(bin, ['auth', 'status', '--json']);
  try {
    const s = JSON.parse(stdout);
    return { loggedIn: Boolean(s.loggedIn), method: s.authMethod || null };
  } catch {
    return { loggedIn: false, method: null, error: t('claudeStatusFailed') };
  }
}

export function openLogin(bin) {
  openLoginConsole(t('consoleSignInClaude'), bin, 'auth login --claudeai');
}

// Installs the official native build. If the desktop app's copy exists it can
// install itself; otherwise use Anthropic's official installer script.
export function openInstall() {
  const bundled = desktopAppCopies()[0];
  if (bundled) {
    openLoginConsole(t('consoleInstallClaude'), bundled, 'install');
    return;
  }
  openInstallerConsole(t('consoleInstallClaude'), 'https://claude.ai');
}
