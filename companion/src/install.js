// Installs the addon into WoW Forever and creates the slot addons and signal
// files. WoW must be fully restarted afterwards: it only discovers files that
// exist when it starts.
import fs from 'node:fs';
import path from 'node:path';
import { ADDON_NAME, wowPaths } from './config.js';
import { addonFiles } from './assets.js';
import { inboxSource, silentWav, writeAtomic } from './inbox.js';
import { createStatusFiles } from './beacon.js';
import { saveState, loadState } from './state.js';

export const TOC_NAME = `${ADDON_NAME}.toc`;

export function addonVersion(tocText) {
  return (String(tocText || '').match(/^## Version:\s*(.+)$/m) || [])[1]?.trim() || null;
}

// Version of the bundled addon files.
export const bundledAddonVersion = (files = addonFiles()) => addonVersion(files[TOC_NAME]);

// Version of the installed addon, or null when not installed.
export function installedAddonVersion(wowDir) {
  const toc = path.join(wowPaths(wowDir).addonDir, TOC_NAME);
  return fs.existsSync(toc) ? addonVersion(fs.readFileSync(toc, 'utf8')) : null;
}

export function isAddonInstalled(wowDir, cfg) {
  const p = wowPaths(wowDir);
  return fs.existsSync(path.join(p.addonDir, TOC_NAME)) &&
    fs.existsSync(path.join(p.slotDir(cfg.slots), 'Inbox.lua')) &&
    fs.existsSync(p.signal(cfg.signals));
}

// Copies only the addon's own files (Lua/toc). Used to update an existing install.
export function writeAddonFiles(wowDir, files = addonFiles()) {
  const p = wowPaths(wowDir);
  fs.mkdirSync(p.addonDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(p.addonDir, name), content);
  }
}

export function install(cfg, { wowDir = cfg.wowDir, files = addonFiles(), log = console.log, resetState = true } = {}) {
  const p = wowPaths(wowDir);
  fs.mkdirSync(p.addons, { recursive: true });
  fs.mkdirSync(p.screenshots, { recursive: true });

  const iface = (files[TOC_NAME].match(/^## Interface:\s*(.+)$/m) || [])[1]?.trim() || '16001';

  writeAddonFiles(wowDir, files);
  fs.mkdirSync(p.sigDir, { recursive: true });
  writeAtomic(p.okSignal, silentWav());
  for (let i = 1; i <= cfg.signals; i++) writeAtomic(p.signal(i), Buffer.alloc(0));
  createStatusFiles(p);

  for (let i = 1; i <= cfg.slots; i++) {
    const dir = p.slotDir(i);
    fs.mkdirSync(dir, { recursive: true });
    const num = String(i).padStart(2, '0');
    fs.writeFileSync(path.join(dir, `${p.slotName(i)}.toc`), [
      `## Interface: ${iface}`,
      `## Title: |cff888888Forever AI Companion · inbox ${num}|r`,
      `## Title-esES: |cff888888Forever AI Companion · buzón ${num}|r`,
      `## Title-esMX: |cff888888Forever AI Companion · buzón ${num}|r`,
      `## Title-deDE: |cff888888Forever AI Companion · Postfach ${num}|r`,
      '## Notes: Internal file of Forever AI Companion. Do not disable it.',
      '## Notes-esES: Archivo interno de Forever AI Companion. No lo desactives.',
      '## Notes-esMX: Archivo interno de Forever AI Companion. No lo desactives.',
      '## Notes-deDE: Interne Datei von Forever AI Companion. Nicht deaktivieren.',
      '## LoadOnDemand: 1',
      `## Dependencies: ${ADDON_NAME}`,
      `## Group: ${ADDON_NAME}`,
      '',
      'Inbox.lua',
      '',
    ].join('\n'));
    writeAtomic(path.join(dir, 'Inbox.lua'), inboxSource([], {}, p.inboxGlobal));
  }

  if (resetState) {
    // All signal files are empty again, so numbering restarts.
    const state = loadState();
    state.nextSig = 1;
    saveState(state);
  }

  log(`Addon installed in: ${p.addonDir}`);
  return p;
}

// Updates an installed addon's files when this app bundles another version.
// Returns true when the addon is ready.
export function ensureAddon(cfg, { wowDir = cfg.wowDir, files = addonFiles(), log = () => {} } = {}) {
  if (!isAddonInstalled(wowDir, cfg)) return false;
  const bundled = bundledAddonVersion(files);
  if (installedAddonVersion(wowDir) !== bundled) {
    writeAddonFiles(wowDir, files);
    log(`Addon updated to ${bundled}`);
  }
  createStatusFiles(wowPaths(wowDir));
  return true;
}

export function uninstall(cfg, wowDir = cfg.wowDir) {
  const p = wowPaths(wowDir);
  fs.rmSync(p.addonDir, { recursive: true, force: true });
  for (let i = 1; i <= cfg.slots; i++) fs.rmSync(p.slotDir(i), { recursive: true, force: true });
}
