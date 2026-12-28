// Plumbing shared by the three CLI providers (claude-code.js, codex.js,
// antigravity.js): finding a CLI on this PC, running it without breaking on
// Windows shells, quoting, visible console windows, and reading their output.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { t } from './i18n.js';

const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';

// --- Running a CLI -----------------------------------------------------------

// .cmd/.bat need a shell on Windows; real executables must not use one
// (paths with spaces would break).
export function spawnArgs(bin) {
  const needsShell = isWin && /\.(cmd|bat)$/i.test(bin);
  return needsShell ? { file: `"${bin}"`, shell: true } : { file: bin, shell: false };
}

// POSIX shell single-quoted literal.
export const shQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// cmd.exe (for .cmd shims) splits on spaces: quote what needs it.
export function shellQuote(args) {
  return args.map((a) => (/[\s&|<>^()]/.test(a) ? `"${a}"` : a));
}

// Runs a CLI and resolves { code, stdout, stderr }. Never rejects: a CLI that
// cannot start or hit the timeout arrives as a non-zero code.
export function runCli(bin, args, { timeout = 20000, env = undefined } = {}) {
  return new Promise((resolve) => {
    const { file, shell } = spawnArgs(bin);
    execFile(file, shell ? shellQuote(args) : args, { shell, windowsHide: true, timeout, encoding: 'utf8', ...(env ? { env } : {}) },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
        resolve({ code, stdout, stderr });
      });
  });
}

// Calls fn(parsedEvent) for each NDJSON line of `stdout`; non-JSON lines are
// skipped (CLIs mix logs into the stream). A raw \r is illegal inside JSON
// strings (RFC 8259), so every \r ends a line: spinner output like
// "Fetching...\r{...}" still yields the event.
export function forEachJsonLine(stdout, fn) {
  for (const line of String(stdout || '').split(/[\r\n]+/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    let ev;
    try { ev = JSON.parse(trimmed); } catch { continue; }
    fn(ev);
  }
}

// First matching [regex, key] arm wins; otherwise the fallback key with a
// trimmed error excerpt.
export function classify(message, arms, fallbackKey) {
  const m = String(message || '');
  for (const [re, key] of arms) {
    if (re.test(m)) return { key };
  }
  return { key: fallbackKey, vars: { error: m.slice(0, 300) } };
}

// --- Finding a CLI -----------------------------------------------------------

// Windows only gives a running program the PATH it had when it started, so the
// current PATH is also read from the registry: a CLI installed after the app
// was opened is found without restarting it.
function registryPath() {
  if (!isWin) return [];
  const read = (key) => {
    try {
      const out = execFileSync('reg.exe', ['query', key, '/v', 'Path'], { encoding: 'utf8', windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
      const m = /\sPath\s+REG_(?:EXPAND_)?SZ\s+(.*)$/mi.exec(out);
      return m ? m[1].trim() : '';
    } catch {
      return '';
    }
  };
  const expand = (s) => s.replace(/%([^%]+)%/g, (all, name) => process.env[name] ?? all);
  return [read('HKCU\\Environment'), read('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment')]
    .flatMap((v) => expand(v).split(';'));
}

let pathCache = { at: 0, dirs: [] };
export function pathDirs() {
  if (Date.now() - pathCache.at > 15000) {
    const dirs = [...String(process.env.PATH || '').split(path.delimiter), ...registryPath()]
      .map((d) => d.trim().replace(/^"|"$/g, ''))
      .filter(Boolean);
    pathCache = { at: Date.now(), dirs: [...new Set(dirs.map((d) => d.toLowerCase()))].map((l) => dirs.find((d) => d.toLowerCase() === l)) };
  }
  return pathCache.dirs;
}

// First existing [path, source] candidate -> { path, source }, or null.
export function firstExisting(candidates) {
  const hit = candidates.find(([p]) => p && fs.existsSync(p));
  return hit ? { path: hit[0], source: hit[1] } : null;
}

// --- Visible console windows ---------------------------------------------------

// macOS: a Terminal window running `script` (bash), so the player sees the
// progress and can answer prompts. A .command file opened with Terminal needs
// no extra permission (unlike scripting Terminal).
function macTerminal(title, script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faic-'));
  const file = path.join(dir, `${title.replace(/[^\w .-]+/g, '').trim() || 'Forever AI Companion'}.command`);
  fs.writeFileSync(file, [
    '#!/bin/bash',
    `printf '\\033]0;%s\\007' ${shQuote(title)}`,
    'clear',
    script,
    'echo',
    `echo ${shQuote(t('consoleDone'))}`,
    `rm -rf ${shQuote(dir)}`,
    '',
  ].join('\n'), { mode: 0o700 });
  const child = spawn('/usr/bin/open', ['-a', 'Terminal', file], { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}

// Opens a visible console window running `command` so the player sees progress
// (the sign-in also opens the browser).
function visibleConsole(title, commandLine) {
  if (!isWin) throw new Error('Windows only.');
  const child = spawn('cmd.exe', [`/d /c start "${title}" ${commandLine}`], {
    detached: true, stdio: 'ignore', windowsVerbatimArguments: true,
  });
  child.on('error', () => {});
  child.unref();
}

// Opens a visible console running `<bin> <args>` (a sign-in, or the bundled
// copy's own installer), so the player sees the progress and can answer prompts.
export function openCliConsole(title, bin, args) {
  if (isMac) {
    macTerminal(title, `${shQuote(bin)} ${args}`);
    return;
  }
  visibleConsole(title, `cmd /k ""${bin}" ${args} && echo. && echo ${t('consoleDone')}"`);
}

// Opens a visible console running the vendor's official installer script:
// curl <base>/install.sh | bash on macOS, irm <base>/install.ps1 | iex on Windows.
export function openInstallerConsole(title, base) {
  if (isMac) {
    macTerminal(title, `curl -fsSL ${base}/install.sh | bash`);
    return;
  }
  visibleConsole(title,
    `powershell -NoProfile -ExecutionPolicy Bypass -NoExit -Command "irm ${base}/install.ps1 | iex; Write-Host; Write-Host '${t('consoleDone')}'"`);
}
