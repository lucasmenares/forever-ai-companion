import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { revealSecrets, sealSecrets, secretsProtected } from './secrets.js';

// Folder of the companion source (dev mode). In the packaged app this is unused.
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Internal id: data and install folders, the in-game addon, the silent voice.
export const APP_ID = 'ForeverAICompanion';
export const ADDON_NAME = APP_ID;
export const ADDON_SRC = path.resolve(ROOT, '..', 'addon', ADDON_NAME);
// The project's previous name, still found on PCs that had version 1.5.0 or
// older (addon folders, saved variables, data and install folders). Only used
// to migrate those installs.
export const LEGACY_NAME = 'AzerothIA';

// Where config.json, state.json, knowledge/, the guide and logs live.
// Dev: companion/.data. Packaged app: %APPDATA%\ForeverAICompanion on Windows,
// ~/Library/Application Support/ForeverAICompanion on macOS (see app/main.js).
export const DEV_DATA_DIR = path.join(ROOT, '.data');
export const env = { dataDir: DEV_DATA_DIR };

// %APPDATA% (Windows) or ~/Library/Application Support (macOS): the packaged
// app's data folder and the silent voice's inbox live there.
export const roamingDir = () => (process.platform === 'darwin'
  ? path.join(os.homedir(), 'Library', 'Application Support')
  : process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'));

// Settings from environment variables (FAIC_*). The AZIA_* spelling from
// before the rename still works.
export const envVar = (name) => process.env[`FAIC_${name}`] || process.env[`AZIA_${name}`] || '';

// Published guide: the same file as knowledge-builtin/wow-forever.md, read from
// the project's public repository. Editing it there updates every player.
export const GUIDE_URL = 'https://raw.githubusercontent.com/lucasmenares/forever-ai-companion/main/companion/knowledge-builtin/wow-forever.md';

export const DEFAULTS = {
  // WoW Forever folder (the one that contains Interface/ and Screenshots/).
  // null = detect it. The FAIC_WOW_DIR variable also works.
  wowDir: null,

  // "anthropic" | "openai" | "claude-code" | "codex" | "antigravity" | "echo"
  provider: 'echo',

  anthropic: {
    model: 'claude-opus-5-5',
    effort: 'low',
    maxTokens: 2000,
    apiKey: null, // null = use ANTHROPIC_API_KEY
    fallbacks: true,
  },
  // Any OpenAI-compatible API: OpenAI, Gemini, Grok, local servers, OpenRouter...
  openai: {
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-5-mini',
    apiKey: null, // null = use the apiKeyEnv variable
    apiKeyEnv: 'OPENAI_API_KEY',
  },
  // model: "sonnet" | "opus" | "haiku" | "default" (the plan's default) or a full model id.
  claudeCode: { bin: 'claude', model: 'sonnet', effort: 'low', extraArgs: [] },
  // Codex CLI with a ChatGPT Plus / Pro plan. model: "default" (the plan's) or a slug.
  codex: { bin: 'codex', model: 'default', effort: 'low', extraArgs: [] },
  // Antigravity CLI (`agy`) with a Google account or Google AI Pro / Ultra plan.
  antigravity: { bin: 'agy', model: 'default', effort: 'low', extraArgs: [] },

  // Set by the app window: "claude" | "chatgpt" | "gemini" | "grok" | "openai" (any
  // OpenAI-compatible server: Ollama, LM Studio, MLX, llama.cpp...) | "claude-code" | "codex" | "antigravity" | "echo".
  // When set, it overrides provider/anthropic/openai above (see PRESETS).
  preset: null,
  keys: {},
  models: {},
  bases: {},  // Server address per preset, for the OpenAI-compatible one (see PRESETS).
  efforts: {}, // reasoning per preset: "low" | "medium" | "high"

  // Wire-protocol constants; Live.lua hardcodes the same numbers. Not
  // user-configurable (loadConfig forces them back); overriding one side
  // alone silently breaks the inbox/signal protocol.
  slots: 50,
  signals: 500,
  pollMs: 1000,
  keepAnswers: 30,
  timeoutMs: 180000,

  // Let the AI search the web when it needs to (server-side for Claude/Codex/Antigravity,
  // built-in Warcraft Wiki + DuckDuckGo search tools for OpenAI-compatible providers).
  webSearch: true,

  // Whether tool calls are exposed/enabled for the model to use. false - include all data inline in the prompt
  contextTools: false,

  // Where the up-to-date WoW Forever guide is published (see src/guide.js).
  // The app downloads it every few hours; null = only the guide inside the app.
  guideUrl: GUIDE_URL,

  // Language of the app and its messages: "auto" (the system's language), "en", "es" or "de".
  language: 'auto',

  // Closing the app window: "ask" | "tray" (keep running next to the clock /
  // in the menu bar) | "quit".
  closeAction: 'ask',

  // "strip" (a strip of pixels at the top of the window, read off the screen;
  // tips on their own, which need the TTS voice, stop) or "voice" (the fake
  // TTS voice, falling back to the strip when it is missing or not working).
  channel: 'strip',

  // macOS: false when the player turned invisible sending off (the silent
  // voice ships inside the app and is on by default; see mac-voice.js).
  macVoice: true,
};

// The moments a proactive tip can come from (see addon/.../Proactive.lua).
// Which ones are on is decided in the game (Options → AddOns); the app only
// refuses a kind it does not know (see watcher.js).
export const PROACTIVE_KINDS = ['level', 'zone', 'dungeon', 'profession', 'talents'];

// Deep-merges user settings over the defaults: objects merge key by key,
// everything else is replaced. Exported for the tests.
export function merge(base, over) {
  if (!over || typeof over !== 'object' || Array.isArray(over)) return over ?? base;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) {
    out[k] = base && typeof base[k] === 'object' && !Array.isArray(base[k]) && base[k] !== null
      ? merge(base[k], v)
      : v;
  }
  return out;
}

export const configFile = () => path.join(env.dataDir, 'config.json');

export function readUserConfig(file = configFile()) {
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`config.json is not valid JSON: ${e.message}`);
  }
}

// Simple choices shown in the app window. Each maps onto a provider config.
// The user's keys and models are stored per preset in `keys` / `models`.
export const PRESETS = {
  claude: { provider: 'anthropic', model: 'claude-opus-5-5', needsKey: true, effort: 'low' },
  chatgpt: { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5-mini', needsKey: true, effort: 'low' },
  // gemini-2.5-flash is closed to new users and shuts down on 2026-12-01.
  // With the app's full prompt (free tier, 2026-11, low effort) 4 Hydrogen
  // took 5-28 s, 3.8 Flash 32-73 s.
  gemini: { provider: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-4-hydrogen', needsKey: true, effort: 'low' },
  grok: { provider: 'openai', baseUrl: 'https://api.x.ai/v1', model: 'grok-4.3', needsKey: true, effort: 'low' },
  // Any OpenAI-compatible server, local or remote
  openai: { provider: 'openai', baseUrl: 'http://localhost:11434/v1', model: 'llama3.2', needsKey: false },
  'claude-code': { provider: 'claude-code', model: 'sonnet', needsKey: false, effort: 'low' },
  codex: { provider: 'codex', model: 'default', needsKey: false, effort: 'low' },
  antigravity: { provider: 'antigravity', model: 'default', needsKey: false, effort: 'low' },
  echo: { provider: 'echo', needsKey: false },
};

// How much the AI thinks before answering, chosen in the app window: Claude's
// effort (API and Claude Code), Codex's model_reasoning_effort and the
// reasoning_effort of ChatGPT, Gemini and Grok. Their own default is often
// high, which is slow for a question in the game (a short Gemini answer: 9 s
// at low, 54 s by default). Every model offered accepts these three.
export const EFFORTS = ['low', 'medium', 'high'];

export function presetEffort(cfg, preset = cfg.preset) {
  const p = PRESETS[preset];
  if (!p?.effort) return null;
  const chosen = cfg.efforts?.[preset];
  return EFFORTS.includes(chosen) ? chosen : p.effort;
}

// "localhost:1234/v1" -> "http://localhost:1234/v1"; trims and drops trailing
// slashes. Empty stays empty (reset to the preset's default address).
export function normalizeBaseUrl(url) {
  let u = String(url || '').trim().replace(/\/+$/, '');
  if (u && !/^https?:\/\//i.test(u)) u = `http://${u}`;
  return u;
}

export function applyPreset(cfg) {
  const p = PRESETS[cfg.preset];
  if (!p) return cfg;
  const key = cfg.keys?.[cfg.preset] || null;
  const model = cfg.models?.[cfg.preset] || p.model;
  const base = cfg.bases?.[cfg.preset] || p.baseUrl;
  cfg.provider = p.provider;
  const effort = presetEffort(cfg);
  if (p.provider === 'anthropic') {
    cfg.anthropic = { ...cfg.anthropic, apiKey: key, model, ...(effort ? { effort } : {}) };
  } else if (p.provider === 'openai') {
    cfg.openai = { ...cfg.openai, baseUrl: base, model, apiKey: key, apiKeyEnv: null, params: effort ? { reasoning_effort: effort } : null };
  } else if (p.provider === 'claude-code') {
    cfg.claudeCode = { ...cfg.claudeCode, model, ...(effort ? { effort } : {}) };
  } else if (p.provider === 'codex') {
    cfg.codex = { ...cfg.codex, model, ...(effort ? { effort } : {}) };
  } else if (p.provider === 'antigravity') {
    cfg.antigravity = { ...cfg.antigravity, model, ...(effort ? { effort } : {}) };
  }
  return cfg;
}

function writeConfig(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

// API keys are stored encrypted (Windows DPAPI, see secrets.js) and decrypted here.
export function loadConfig(file = configFile()) {
  const saved = readUserConfig(file);
  const { cfg: user, plainFound } = revealSecrets(saved);
  // Transfer old configs to new `openai` spec on load
  if (user.preset === 'ollama') {
    user.preset = 'openai';
    user.bases = { openai: 'http://localhost:11434/v1', ...user.bases };
    if (user.models?.ollama) user.models = { openai: user.models.ollama, ...user.models };
  }
  // Keys saved as plain text (earlier versions, or typed into config.json): encrypt them now.
  if (plainFound && secretsProtected()) {
    try { writeConfig(file, sealSecrets(saved)); } catch { /* left as is; retried on the next start */ }
  }
  const cfg = applyPreset(merge(DEFAULTS, user));
  cfg.slots = DEFAULTS.slots;
  cfg.signals = DEFAULTS.signals;
  if (envVar('WOW_DIR')) cfg.wowDir = envVar('WOW_DIR');
  if (envVar('PROVIDER')) cfg.provider = envVar('PROVIDER');
  return cfg;
}

// Merges `patch` into the saved user config (only what the user changed is
// stored). New keys are encrypted before they reach the disk; if that fails
// nothing is saved.
export function saveConfig(patch, file = configFile()) {
  const next = merge(readUserConfig(file), patch);
  writeConfig(file, sealSecrets(next));
  return loadConfig(file);
}

function candidateDirs() {
  const out = [];
  if (process.platform === 'win32') {
    for (const drive of ['C', 'D', 'E', 'F']) {
      for (const base of ['Program Files (x86)', 'Program Files', '', 'Games', 'Juegos']) {
        out.push(path.join(`${drive}:\\`, base, 'World of Warcraft', '_forever_'));
      }
    }
  } else if (process.platform === 'darwin') {
    out.push('/Applications/World of Warcraft/_forever_');
    out.push(path.join(os.homedir(), 'Applications', 'World of Warcraft', '_forever_'));
  }
  return out;
}

export function resolveWowDir(cfg) {
  if (cfg.wowDir) {
    if (!fs.existsSync(cfg.wowDir)) throw new Error(`The configured WoW folder does not exist: ${cfg.wowDir}`);
    return cfg.wowDir;
  }
  const found = candidateDirs().find((d) => fs.existsSync(d));
  if (!found) {
    throw new Error(
      'WoW Forever folder not found. Set "wowDir" in config.json ' +
      '(the _forever_ folder that contains Interface and Screenshots).',
    );
  }
  return found;
}

// `name`: the addon's folder name. legacy() gives the same paths for the addon
// under the project's previous name (see install.js / inbox.js).
export function wowPaths(wowDir, name = ADDON_NAME) {
  const addons = path.join(wowDir, 'Interface', 'AddOns');
  const addonDir = path.join(addons, name);
  const pad = (n, w) => String(n).padStart(w, '0');
  return {
    wowDir,
    name,
    addons,
    addonDir,
    inboxGlobal: `${name}_Inbox`,
    screenshots: path.join(wowDir, 'Screenshots'),
    sigDir: path.join(addonDir, 'sig'),
    okSignal: path.join(addonDir, 'sig', 'ok.wav'),
    signal: (i) => path.join(addonDir, 'sig', `${pad(i, 3)}.wav`),
    slotName: (i) => `${name}_S${pad(i, 2)}`,
    slotDir: (i) => path.join(addons, `${name}_S${pad(i, 2)}`),
    legacy: name === ADDON_NAME ? () => wowPaths(wowDir, LEGACY_NAME) : null,
  };
}
