// Files the app needs at runtime. Works identically in development and inside
// the packaged Electron app (app.asar + extraResources for the WoW addon).
import fs from 'node:fs';
import path from 'node:path';
import { ADDON_NAME, ADDON_SRC, ROOT } from './config.js';

function addonSourceDir() {
  if (process.resourcesPath) {
    const packaged = path.join(process.resourcesPath, 'addon', ADDON_NAME);
    if (fs.existsSync(packaged)) return packaged;
  }
  return ADDON_SRC;
}

// { "WoWCopilot.toc": "...", "Core.lua": "...", "Icon.tga": <Buffer>, ... }
const TEXT_ADDON_FILE = /\.(lua|toc|xml|txt|md)$/i;
export function addonFiles() {
  const dir = addonSourceDir();
  const out = {};
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    if (!fs.statSync(file).isFile()) continue;
    out[name] = TEXT_ADDON_FILE.test(name)
      ? fs.readFileSync(file, 'utf8')
      : fs.readFileSync(file);
  }
  return out;
}

export function uiHtml() {
  return fs.readFileSync(path.join(ROOT, 'src', 'app', 'ui.html'), 'utf8');
}

// The window's stylesheet and module scripts: exact routes, so a request can
// never name a file.
const UI_ASSETS = {
  '/ui/ui.css': ['ui/ui.css', 'text/css; charset=utf-8'],
  '/ui/app.js': ['ui/app.js', 'text/javascript; charset=utf-8'],
  '/ui/i18n/index.js': ['ui/i18n/index.js', 'text/javascript; charset=utf-8'],
  '/ui/i18n/en.js': ['ui/i18n/en.js', 'text/javascript; charset=utf-8'],
  '/ui/i18n/es.js': ['ui/i18n/es.js', 'text/javascript; charset=utf-8'],
  '/ui/i18n/de.js': ['ui/i18n/de.js', 'text/javascript; charset=utf-8'],
  '/ui/i18n/mac.js': ['ui/i18n/mac.js', 'text/javascript; charset=utf-8'],
};

// { route -> { data, type } }, read once at startup like uiHtml().
export function uiAssets() {
  const out = {};
  for (const [route, [rel, type]] of Object.entries(UI_ASSETS)) {
    out[route] = { type, data: fs.readFileSync(path.join(ROOT, 'src', 'app', rel), 'utf8') };
  }
  return out;
}

export function sampleContext() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'sample', 'sample-context.json'), 'utf8'));
}

// C# source of the silent voice; compiled on the player's PC with the
// compiler that ships with Windows.
export function ttsEngineSource() {
  return fs.readFileSync(path.join(ROOT, 'tts', 'WoWCopilotTts.cs'), 'utf8');
}

export function knowledgeReadme() {
  return fs.readFileSync(path.join(ROOT, 'knowledge', 'README.md'), 'utf8');
}

// Icon shown in the app window (tab / taskbar / menu bar) and its header.
export function appIconPng() {
  return fs.readFileSync(path.join(ROOT, 'assets', 'icon-256.png'));
}

// Windows icon file (.ico) for the Electron window and system tray.
export function appIconIco() {
  return fs.readFileSync(path.join(ROOT, 'assets', 'app.ico'));
}

// Built-in guides about WoW Forever for the AI (knowledge-builtin/): the base
// guide (wow-forever.md) and the detailed topics (wow-forever-topics.toml).
export const GUIDE_FILES = ['wow-forever.md', 'wow-forever-topics.toml'];
export function foreverGuide(file = 'wow-forever.md') {
  try {
    return fs.readFileSync(path.join(ROOT, 'knowledge-builtin', file), 'utf8');
  } catch {
    return '';
  }
}
