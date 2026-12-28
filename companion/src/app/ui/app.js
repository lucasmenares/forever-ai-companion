// ---------------------------------------------------------------------------
// Language: English by default, Spanish or German when the app (status.lang) or the
// system (navigator.language) says so. A missing Spanish/German text falls back to English.
// ---------------------------------------------------------------------------
import { I18N, I18N_MAC } from './i18n/index.js';

// Running on a Mac: the app says so (status.platform); until then, the browser.
let isMacUI = /^Mac/.test(navigator.platform || '');
const LANGS = Object.keys(I18N);
// Number and date formatting per language.
const LOCALES = { en: 'en-US', es: 'es-ES', de: 'de-DE' };
const navLang = String(navigator.language || '').toLowerCase();
let lang = navLang.startsWith('es') ? 'es' : navLang.startsWith('de') ? 'de' : 'en';

// t('ai.setup', { name }) -> "Set up: …". Values are inserted as given (escape them first when needed).
function t(key, vars) {
  let s = isMacUI ? (I18N_MAC[lang]?.[key] ?? I18N_MAC.en[key]) : undefined;
  if (s === undefined) s = I18N[lang]?.[key];
  if (s === undefined) s = I18N.en[key];
  if (s === undefined) return key;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s;
}

// ---------------------------------------------------------------------------
// Data (rebuilt when the language changes)
// ---------------------------------------------------------------------------
let PROVIDERS, ADVANCED, ALL, CLI, STEPS;
function buildData() {
  PROVIDERS = {
    'claude-code': {
      name: t('p.claudeCode.name'), rec: true,
      desc: t('p.claudeCode.desc'),
      tags: [['good', t('tag.inPlan')], ['', t('p.claudeCode.tag')]],
      models: [
        ['sonnet', 'Sonnet', t('p.claudeCode.sonnet'), true],
        ['opus', 'Opus', t('model.smartest')],
        ['haiku', 'Haiku', t('model.fastest')],
        ['default', t('model.planDefault'), t('model.planDefault.desc')],
      ],
    },
    codex: {
      name: t('p.codex.name'),
      desc: t('p.codex.desc'),
      tags: [['good', t('tag.inPlan')], ['', t('p.codex.tag')]],
      models: [
        ['default', t('model.planDefault'), t('model.planDefault.descRec'), true],
        ['gpt-6-luna', 'GPT-6 Luna', t('model.fastest')],
        ['gpt-6-astra', 'GPT-6 Astra', t('model.smartest')],
      ],
    },
    antigravity: {
      name: t('p.antigravity.name'),
      desc: t('p.antigravity.desc'),
      tags: [['good', t('tag.inPlan')], ['', t('p.antigravity.tag')]],
      models: [
        ['default', t('model.planDefault'), t('model.planDefault.descRec'), true],
        ['gemini-4-hydrogen', 'Gemini 4 Hydrogen', t('p.antigravity.hydrogen')],
        ['gemini-4-neon', 'Gemini 4 Neon', t('model.smartest')],
        ['gemini-3.8-flash', 'Gemini 3.8 Flash', t('p.antigravity.flash')],
      ],
    },
    claude: {
      name: t('p.claude.name'),
      desc: t('p.claude.desc'),
      tags: [['cost', t('p.claude.tag')], ['', t('tag.needsKey')]],
      key: [t('p.claude.key1'), t('p.claude.key2'), t('p.claude.key3')],
      models: [
        ['claude-opus-5-5', 'Claude Opus 5.5', t('p.claude.opus'), true],
        ['claude-sonnet-5-5', 'Claude Sonnet 5.5', t('p.claude.sonnet')],
        ['claude-haiku-5-5', 'Claude Haiku 5.5', t('p.claude.haiku')],
      ],
    },
    chatgpt: {
      name: t('p.chatgpt.name'),
      desc: t('p.chatgpt.desc'),
      tags: [['cost', t('p.chatgpt.tag')], ['', t('tag.needsKey')]],
      key: [t('p.chatgpt.key1'), t('p.chatgpt.key2'), t('p.chatgpt.key3')],
    },
    gemini: {
      name: t('p.gemini.name'),
      desc: t('p.gemini.desc'),
      tags: [['good', t('p.gemini.tag')], ['', t('tag.needsKey')]],
      key: [t('p.gemini.key1'), t('p.gemini.key2')],
      models: [
        ['gemini-4-hydrogen', 'Gemini 4 Hydrogen', t('p.gemini.hydrogen'), true],
        ['gemini-3.8-flash', 'Gemini 3.8 Flash', t('p.gemini.flash')],
      ],
    },
    grok: {
      name: 'Grok',
      desc: t('p.grok.desc'),
      tags: [['cost', t('p.grok.tag')], ['', t('tag.needsKey')]],
      key: [t('p.grok.key1'), t('p.grok.key2')],
      models: [
        ['grok-4.3', 'Grok 4.3', t('p.grok.fast'), true],
        ['grok-4.7', 'Grok 4.7', t('p.grok.smart')],
      ],
    },
    echo: {
      name: t('p.echo.name'),
      desc: t('p.echo.desc'),
      tags: [['good', t('tag.free')], ['', t('p.echo.tag')]],
    },
  };
  ADVANCED = {
    openai: {
      name: t('p.openai.name'),
      desc: t('p.openai.desc'),
      tags: [['good', t('tag.free')], ['', t('p.openai.tag')]],
      endpoint: true,
      modelText: true,
      localTitle: 'ai.openaiSetup',
      local: [t('p.openai.local1'), t('p.openai.local2')],
      key: [t('p.openai.key1')],
    },
  };
  ALL = { ...PROVIDERS, ...ADVANCED };

  // Options that use a subscription through an official program on this PC.
  CLI = {
    'claude-code': { api: 'claude', app: 'Claude Code', account: 'Claude', about: t('cli.claudeCode.about') },
    codex: { api: 'codex', app: 'Codex', account: 'ChatGPT', about: t('cli.codex.about') },
    antigravity: { api: 'antigravity', app: 'Antigravity CLI', account: 'Google', about: t('cli.antigravity.about'), loginText: t('cli.antigravity.loginText') },
  };

  STEPS = ['welcome', 'game', 'addon', 'ai', 'voice', 'done'].map((id) => ({
    id, title: t(`step.${id}.title`), sub: t(`step.${id}.sub`), ...(id === 'voice' ? { optional: true } : {}),
  }));
}

// Switches the language: rebuilds the data and the fixed texts of the page.
function setLang(next) {
  if (!LANGS.includes(next)) return;
  lang = next;
  document.documentElement.lang = lang;
  buildData();
  document.querySelector('nav.steps').setAttribute('aria-label', t('nav.steps'));
  $('btn-back').textContent = t('btn.back');
  $('btn-next').textContent = t('btn.next');
}

// Options that can search the internet.
const SEARCHES = ['claude-code', 'claude', 'codex', 'antigravity', 'chatgpt', 'gemini', 'grok', 'openai'];

// Options whose AI pulls the character data it needs with tools (contextTools):
// the API presets inside the app's loop; Claude Code and Codex over MCP.
const PULLS = ['claude', 'chatgpt', 'gemini', 'grok', 'openai', 'claude-code', 'codex'];

// Well-known endpoints for the OpenAI-compatible server card. The dropdown
// only prefills the address field: the field is what gets saved, and anything
// that matches no row reads as "custom".
const ENDPOINTS = [
  ['ollama', 'p.endpoint.ollama', 'http://localhost:11434/v1'],
  ['lmstudio', 'p.endpoint.lmstudio', 'http://localhost:1234/v1'],
  ['mlx', 'p.endpoint.mlx', 'http://localhost:8080/v1'],
  ['llamacpp', 'p.endpoint.llamacpp', 'http://localhost:8080/v1'],
  ['vllm', 'p.endpoint.vllm', 'http://localhost:8000/v1'],
  ['custom', 'p.endpoint.custom', ''],
];

const ICON = {
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  alert: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 8v5M12 16.5h.01"/><path d="M10.3 3.8L2.8 17.5a2 2 0 001.7 3h15a2 2 0 001.7-3L13.7 3.8a2 2 0 00-3.4 0z"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M7 7l10 10M17 7L7 17"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>',
  chat: '<svg viewBox="0 0 24 24" fill="none" stroke="#d4a84b" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5A1.5 1.5 0 015.5 4h13A1.5 1.5 0 0120 5.5v9a1.5 1.5 0 01-1.5 1.5H9l-5 4z"/></svg>',
  shield: '<svg viewBox="0 0 24 24" fill="none" stroke="#d4a84b" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 3v5.5c0 4.6-3 7.8-7 9.5-4-1.7-7-4.9-7-9.5V6z"/><path d="M9.5 11.5h5M12 9v5"/></svg>',
  threads: '<svg viewBox="0 0 24 24" fill="none" stroke="#d4a84b" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M13 9h4M13 13h4"/></svg>',
  navStatus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h3.5l2.2-6 4.6 12 2.2-6H20"/></svg>',
  navHistory: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5A1.5 1.5 0 015.5 4h13A1.5 1.5 0 0120 5.5v9a1.5 1.5 0 01-1.5 1.5H9l-5 4z"/><path d="M8.5 8.5h7M8.5 12h4.5"/></svg>',
  navSettings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.8-3.8"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>',
  hide: '<svg viewBox="0 0 24 24" fill="none" stroke="#9aa3b2" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><path d="M4 4l16 16"/></svg>',
};

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
setLang(lang);
let status = null;
let voice = null;          // { supported, active }
const cli = {};            // per CLI option: { installed, loggedIn, method, waiting }
let mode = null;           // 'wizard' | 'dash'
let step = 'welcome';
let returnToDash = false;  // a step opened from the dashboard ("Change")
let addonJustInstalled = null;
let aiChoice = null;       // provider selected in the AI step
let aiModel = null;        // model picked by the player (survives redraws)
let aiBase = null;         // server address typed by the player (survives redraws)
let aiEffort = null;       // reasoning picked by the player (Gemini, Grok)
let aiTest = null;         // { state: 'running'|'ok'|'bad', html }
let voiceChoice = null;    // 'on' | 'off'
let voiceMsg = null;
let busyAction = null;

// Identifies this window to the app (to tell a closed window from a reload).
const PAGE_ID = Math.random().toString(36).slice(2) + Date.now().toString(36);

async function api(path, body) {
  const opts = body === undefined && path === 'status'
    ? {}
    : { method: 'POST', headers: { 'content-type': 'application/json', 'x-forever-ai-companion': '1' }, body: JSON.stringify(body || {}) };
  const res = await fetch(path === 'status' ? `/api/status?page=${PAGE_ID}` : `/api/${path}`, opts);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Error ${res.status}`);
  return json;
}

function toast(kind, html, ms = 5000) {
  const el = document.createElement('div');
  el.className = `toast ${kind || ''}`;
  el.innerHTML = html;
  $('toasts').appendChild(el);
  setTimeout(() => el.remove(), ms);
}

function confirmBox(title, text, okLabel, danger) {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal" role="dialog" aria-modal="true"><h3>${title}</h3><p>${text}</p>
      <div class="acts"><button class="btn ghost" data-a="no">${t('btn.cancel')}</button><button class="btn ${danger ? 'danger' : 'primary'}" data-a="yes">${okLabel}</button></div></div>`;
    const onKey = (e) => { if (e.key === 'Escape') done(false); };
    const done = (v) => { document.removeEventListener('keydown', onKey); back.remove(); resolve(v); };
    document.addEventListener('keydown', onKey);
    back.onclick = (e) => { if (e.target === back) done(false); };
    back.querySelector('[data-a=no]').onclick = () => done(false);
    back.querySelector('[data-a=yes]').onclick = () => done(true);
    document.body.appendChild(back);
    back.querySelector('[data-a=yes]').focus();
  });
}

const callout = (kind, title, text) => {
  const ic = { ok: ICON.check, warn: ICON.alert, bad: ICON.x, info: ICON.info }[kind];
  return `<div class="callout ${kind}"><span class="ic">${ic}</span><div><b>${title}</b>${text ? `<p>${text}</p>` : ''}</div></div>`;
};

// What is already done.
const isDone = {
  welcome: () => true,
  game: () => Boolean(status?.wow.valid),
  addon: () => Boolean(status?.wow.addonInstalled),
  ai: () => Boolean(status?.ai.preset),
  voice: () => Boolean(voice?.active) || voiceChoice === 'off',
  done: () => false,
};
const setupComplete = () => isDone.game() && isDone.addon() && isDone.ai();
const voiceStepNeeded = () => voice?.supported !== false;
const visibleSteps = () => STEPS.filter((s) => s.id !== 'voice' || voiceStepNeeded());

// Runs an action while its button shows a spinner.
async function run(key, fn) {
  if (busyAction) return;
  busyAction = key;
  render();
  try { await fn(); } catch (e) { toast('bad', esc(e.message), 8000); }
  finally { busyAction = null; await refresh(true); }
}
const spinner = (key, label, busyLabel) => (busyAction === key ? `<span class="spin"></span>${busyLabel}` : label);

// ---------------------------------------------------------------------------
// Wizard steps: each returns { html, next: {label, disabled, action}, hint, after }
// ---------------------------------------------------------------------------
const VIEWS = {
  welcome() {
    return {
      html: `<div class="kicker">${t('welcome.kicker')}</div>
        <h1>${t('welcome.title')}</h1>
        <p class="lead">${t('welcome.lead')}</p>
        <div class="features">
          <div class="feature"><span class="ic">${ICON.chat}</span><div><b>${t('welcome.f1.title')}</b><span>${t('welcome.f1.text')}</span></div></div>
          <div class="feature"><span class="ic">${ICON.shield}</span><div><b>${t('welcome.f2.title')}</b><span>${t('welcome.f2.text')}</span></div></div>
          <div class="feature"><span class="ic">${ICON.threads}</span><div><b>${t('welcome.f3.title')}</b><span>${t('welcome.f3.text')}</span></div></div>
        </div>
        <p class="setup-note">${t('welcome.note')}</p>`,
      next: { label: t('welcome.start'), action: () => go('game') },
    };
  },

  game() {
    const ok = isDone.game();
    return {
      html: `<div class="kicker">${t('kicker.step', { n: 2 })}</div><h1>${t('game.title')}</h1>
        <p class="lead">${t('game.lead')}</p>
        ${ok
          ? `${callout('ok', t('game.found'), t('game.foundText'))}
             <div class="card"><h3>${t('game.folder')}</h3><div class="path">${esc(status.wow.dir)}</div>
             <div style="margin-top:12px"><button class="btn small" data-act="pick">${spinner('pick', t('game.pickOther'), t('busy.waitingChoice'))}</button></div></div>`
          : `${callout('warn', t('game.notFound'), t('game.notFoundText'))}
             <div class="links"><button class="btn primary" data-act="pick">${spinner('pick', t('game.pick'), t('busy.waitingChoice'))}</button>
             <button class="btn" data-act="detect">${spinner('detect', t('game.detect'), t('game.detecting'))}</button></div>
             <p class="small faint" style="margin-top:14px">${t('game.example')} <code>C:\\Program Files (x86)\\World of Warcraft</code></p>`}`,
      next: returnToDash && ok ? { label: t('btn.backToDash'), action: openDash } : { label: t('btn.next'), disabled: !ok, action: () => go('addon') },
      hint: ok ? '' : t('game.hint'),
    };
  },

  addon() {
    const ok = isDone.addon();
    const just = addonJustInstalled;
    return {
      html: `<div class="kicker">${t('kicker.step', { n: 3 })}</div><h1>${t('addon.title')}</h1>
        <p class="lead">${t('addon.lead')}</p>
        ${ok
          ? (just?.wowRunning
              ? callout('warn', t('addon.restart'), t('addon.restartText'))
              : callout('ok', just ? t('addon.installed') : t('addon.already'), t('addon.version', { v: esc(status.wow.addonVersion) })))
            + `<button class="btn small" data-act="install">${spinner('install', t('btn.reinstall'), t('busy.installing'))}</button>`
          : `<div class="card"><h3>${t('addon.where')}</h3><div class="path">${esc(status.wow.dir)}${isMacUI ? '/Interface/AddOns' : '\\Interface\\AddOns'}</div>
             <p class="small muted" style="margin:10px 0 0">${t('addon.safe')}</p></div>`}`,
      next: ok
        ? (returnToDash ? { label: t('btn.backToDash'), action: openDash } : { label: t('btn.next'), action: () => go('ai') })
        : { label: spinner('install', t('addon.install'), t('busy.installing')), disabled: busyAction === 'install', action: installAddon },
      hint: ok ? '' : t('addon.hint'),
    };
  },

  // The AI form, shared by the wizard's AI step and Settings ▸ AI: provider
  // choices, per-provider setup (CLI install/login, keys, endpoint, model,
  // reasoning) and the test result.
  aiForm() {
    const active = status.ai.preset;
    const id = aiChoice || active || 'claude-code';
    aiChoice = id;
    const p = ALL[id];
    const choice = (pid, q) => `<label class="choice ${pid === id ? 'sel' : ''}">
        <input type="radio" name="provider" value="${pid}" ${pid === id ? 'checked' : ''}>
        <div><div class="head"><span class="title">${q.name}</span>${q.rec ? `<span class="badge rec">${t('badge.rec')}</span>` : ''}${pid === active ? `<span class="badge using">${t('badge.using')}</span>` : ''}</div>
        <div class="desc">${q.desc}</div><div class="tags">${q.tags.map(([k, label]) => `<span class="tag ${k}">${label}</span>`).join('')}</div></div></label>`;
    const saved = status.ai.keys[id];
    const current = aiModel || status.ai.models[id] || status.ai.defaults[id] || p.models?.find((m) => m[3])?.[0] || p.models?.[0]?.[0];

    // Fields for the chosen option, tagged by kind: the wizard renders them as
    // its numbered checklist, Settings as plain rows (see aiSettingsView).
    const items = [];
    if (CLI[id]) {
      const c = cli[id] || {};
      const m = CLI[id];
      // Codex: the app looks for it by itself first (running programs, then the
      // disks), and installs it itself (with progress); Claude Code in a console window.
      const codex = id === 'codex' && !c.installed;
      const inst = codex ? c.install : null;
      const search = codex ? c.search : null;
      const busyInstall = inst && ['downloading', 'extracting'].includes(inst.status);
      const searching = search?.status === 'searching';
      const installText = c.installed ? t('ai.cliInstalled')
        : inst?.status === 'downloading' ? t('ai.codexDownloading', { n: inst.progress || 0 })
          : inst?.status === 'extracting' ? t('ai.codexExtracting')
            : inst?.status === 'error' ? `<span style="color:var(--bad)">${t('ai.codexError', { error: esc(inst.error) })}</span>`
              : searching ? t('ai.codexSearching', { n: search.dirs || 0 })
                : search?.status === 'notfound' ? t('ai.codexNotFound') : m.about;
      let actions = '';
      if (!c.installed && searching) actions = `<button class="btn small" disabled><span class="spin"></span>${t('ai.codexSearchingBtn')}</button>`;
      else if (!c.installed) {
        actions = `<button class="btn primary small" data-act="cli-install" ${busyInstall ? 'disabled' : ''}>${busyInstall ? `<span class="spin"></span>${t('ai.codexExtracting')}` : t('ai.cliInstall', { app: m.app })}</button>`;
        if (codex && !busyInstall) {
          actions += ` <button class="btn small" data-act="cli-search">${t('ai.codexSearchAgain')}</button>`
            + ` <button class="btn small ghost" data-act="cli-pick">${spinner('cli-pick', t('ai.cliPick'), t('ai.cliPicking'))}</button>`;
        }
      }
      items.push({ kind: 'install', ok: c.installed, title: t('ai.cliInstall', { app: m.app }), d: installText, act: actions });
      let loginDesc = c.loggedIn ? t('ai.cliLoggedIn')
        : c.error ? `<span style="color:var(--warn)">${esc(c.error)}</span>`
          : (m.loginText || t('ai.cliLoginText'));
      let loginAct = c.installed && !c.loggedIn
        ? `<button class="btn primary small" data-act="cli-login" ${busyAction === 'cli-login' ? 'disabled' : ''}>${spinner('cli-login', t('ai.cliLoginBtn'), t('ai.agyStarting'))}</button>`
        : '';
      if (id === 'antigravity' && c.installed && !c.loggedIn) {
        const agyLogin = c.login || {};
        if (agyLogin.phase === 'starting') {
          loginDesc = t('ai.agyStartingText');
          loginAct = `<button class="btn primary small" disabled><span class="spin"></span>${t('ai.agyStarting')}</button>`
            + ` <button class="btn small ghost" data-act="agy-login-cancel">${t('btn.cancel')}</button>`;
        } else if (agyLogin.phase === 'browser') {
          loginDesc = t('ai.agyBrowserWaiting');
          loginAct = `<span class="muted small" style="display:inline-flex;align-items:center;gap:8px"><span class="spin" style="color:var(--accent)"></span>${t('ai.agyWaitingBrowser')}</span>`
            + (agyLogin.authUrl ? ` <a class="btn small" href="${esc(agyLogin.authUrl)}" target="_blank" rel="noopener">${t('ai.agyOpenSignIn')}</a>` : '')
            + ` <button class="btn small" data-act="agy-login-code-mode" ${busyAction ? 'disabled' : ''}>${spinner('agy-login-code-mode', t('ai.agyUseCode'), t('ai.agyStarting'))}</button>`
            + ` <button class="btn small ghost" data-act="agy-login-cancel" ${busyAction ? 'disabled' : ''}>${t('btn.cancel')}</button>`;
        } else if (agyLogin.phase === 'code' || agyLogin.phase === 'submitting') {
          const submitting = agyLogin.phase === 'submitting' || busyAction === 'agy-login-submit';
          loginDesc = t('ai.agyCodeWaiting');
          loginAct = `<input type="text" id="agy-login-code" autocomplete="off" spellcheck="false" placeholder="${esc(t('ai.agyCodePlaceholder'))}" ${submitting ? 'disabled' : ''}>`
            + `<button class="btn primary small" data-act="agy-login-submit" ${submitting || busyAction ? 'disabled' : ''}>${submitting ? `<span class="spin"></span>${t('ai.agySubmitting')}` : t('ai.agySubmitCode')}</button>`
            + (agyLogin.authUrl ? ` <a class="btn small" href="${esc(agyLogin.authUrl)}" target="_blank" rel="noopener">${t('ai.agyOpenSignIn')}</a>` : '')
            + ` <button class="btn small ghost" data-act="agy-login-cancel" ${submitting ? 'disabled' : ''}>${t('btn.cancel')}</button>`;
        } else if (agyLogin.phase === 'failed' && agyLogin.error) {
          loginDesc = `<span style="color:var(--bad)">${esc(agyLogin.error)}</span>`;
        }
      }
      items.push({ kind: 'login', ok: c.loggedIn, title: t('ai.cliLogin', { account: m.account }), d: loginDesc, act: loginAct });
      if (c.waiting && !(c.installed && c.loggedIn) && !(id === 'antigravity' && c.installed)) {
        items.push({ kind: 'waiting', ok: false, title: t('ai.cliWaiting'), d: t('ai.cliWaitingText'), act: '' });
      }
    }
    if (p.key) {
      items.push({ kind: 'howkey', ok: Boolean(saved), title: t('ai.getKey'), d: `<ol>${p.key.map((s) => `<li>${s}</li>`).join('')}</ol>`, act: '' });
      items.push({ kind: 'key', ok: Boolean(saved), title: t('ai.pasteKey'), d: saved ? t('ai.keySaved', { key: esc(saved) }) : t('ai.keyLocal'),
        act: `<input type="password" id="key" autocomplete="off" spellcheck="false" placeholder="${esc(t('ai.keyPlaceholder'))}">` });
    }
    if (p.local) items.push({ kind: 'howlocal', ok: false, title: t(p.localTitle || 'ai.openaiSetup'), d: `<ol>${p.local.map((s) => `<li>${s}</li>`).join('')}</ol>`, act: '' });
    if (p.endpoint) {
      const base = aiBase ?? status.ai.bases?.[id] ?? status.ai.baseDefaults?.[id] ?? '';
      const known = ENDPOINTS.find(([, , url]) => url && url === base);
      items.push({ kind: 'endpoint', ok: true, title: t('ai.endpoint'), d: t('ai.endpointText'),
        act: `<select id="endpoint" class="select">${ENDPOINTS.map(([v, key]) => `<option value="${v}" ${(known ? v === known[0] : v === 'custom') ? 'selected' : ''}>${esc(t(key))}</option>`).join('')}</select>
         <input type="text" id="base-url" spellcheck="false" placeholder="http://localhost:11434/v1" value="${esc(base)}">` });
    }
    if (p.models) {
      items.push({ kind: 'model', ok: true, title: t('ai.model'), d: t('ai.modelText'),
        act: `<div class="models">${p.models.map(([v, title, d, rec]) => `<label class="choice ${v === current ? 'sel' : ''}"><input type="radio" name="model" value="${v}" ${v === current ? 'checked' : ''}>
          <div><div class="head"><span class="title">${title}</span>${rec ? `<span class="badge rec">${t('badge.rec')}</span>` : ''}</div><div class="desc">${d}</div></div></label>`).join('')}</div>` });
    } else if (p.modelText) {
      items.push({ kind: 'modelname', ok: true, title: t('ai.modelName'), d: t(p.modelText === true ? 'ai.modelNameText' : p.modelText),
        act: `<input type="text" id="model-text" spellcheck="false" value="${esc(aiModel || status.ai.models[id] || status.ai.defaults[id] || 'llama3.2')}">` });
    }
    const effortRec = status.ai.effortDefaults?.[id];
    if (effortRec) {
      const effort = aiEffort || status.ai.efforts[id] || effortRec;
      items.push({ kind: 'effort', ok: true, title: t('ai.effort'), d: t('ai.effortText'),
        act: `<div class="models efforts">${['low', 'medium', 'high'].map((v) => `<label class="choice ${v === effort ? 'sel' : ''}"><input type="radio" name="effort" value="${v}" ${v === effort ? 'checked' : ''}>
          <div><div class="head"><span class="title">${t(`effort.${v}`)}</span>${v === effortRec ? `<span class="badge rec">${t('badge.rec')}</span>` : ''}</div><div class="desc">${t(`effort.${v}.desc`)}</div></div></label>`).join('')}</div>` });
    }

    const ready = !CLI[id] || (cli[id]?.installed && cli[id]?.loggedIn);
    const testOk = aiTest?.state === 'ok' && active === id;
    const body = `<div class="choices">${Object.entries(PROVIDERS).map(([pid, q]) => choice(pid, q)).join('')}</div>
        <details class="more" ${ADVANCED[id] ? 'open' : ''}><summary>${t('ai.more')}</summary><div class="choices" style="margin-top:10px">${Object.entries(ADVANCED).map(([pid, q]) => choice(pid, q)).join('')}</div></details>
        ${id === 'antigravity' ? `<div class="callout warn" style="margin-top:18px"><span class="ic">${ICON.alert}</span><div><b>${t('p.antigravity.warnTitle')}</b>
          <p>${t('p.antigravity.warn')}</p></div></div>` : ''}
        ${items.length ? `<div class="card" style="margin-top:18px"><h3>${t('ai.setup', { name: p.name })}</h3>
          <ol class="todo">${items.map((it, i) => `<li><span class="n ${it.ok ? 'ok' : ''}">${it.ok ? '✓' : i + 1}</span>
            <div><b>${it.title}</b>${it.kind === 'howkey' || it.kind === 'howlocal' ? it.d : it.d ? `<p>${it.d}</p>` : ''}${it.act ? `<div class="act">${it.act}</div>` : ''}</div></li>`).join('')}</ol></div>` : ''}
        ${SEARCHES.includes(id) ?`<div class="card"><div class="line"><div class="t"><b>${t('ai.web')}</b><p>${t('ai.webText')}</p></div>
          <label class="switch" title="${esc(t('ai.webTitle'))}"><input type="checkbox" id="web-search" ${status.ai.webSearch ? 'checked' : ''}><i></i></label></div></div>` : ''}
        ${PULLS.includes(id) ?`<div class="card"><div class="line"><div class="t"><b>${t('ai.tools')}</b><p>${t('ai.toolsText')}</p></div>
          <label class="switch" title="${esc(t('ai.toolsTitle'))}"><input type="checkbox" id="context-tools" ${status.ai.contextTools ? 'checked' : ''}><i></i></label></div></div>` : ''}
        <div class="result" id="ai-result">${aiTest ? aiTest.html : ''}</div>`;
    const after = () => {
        document.querySelectorAll('input[name=provider]').forEach((r) => {
          r.onchange = () => {
            if (aiChoice === 'antigravity' && r.value !== 'antigravity' && ['starting', 'browser', 'code'].includes(cli.antigravity?.login?.phase)) {
              api('antigravity-login-cancel').catch(() => {});
            }
            aiChoice = r.value; aiModel = null; aiBase = null; aiEffort = null; aiTest = null; render(); if (CLI[r.value]) checkCli(r.value);
          };
        });
        document.querySelectorAll('input[name=model], input[name=effort]').forEach((r) => {
          r.onchange = () => {
            if (r.name === 'model') aiModel = r.value; else aiEffort = r.value;
            aiTest = null;
            r.closest('.models').querySelectorAll('.choice').forEach((c) => c.classList.toggle('sel', c.contains(r)));
            if (mode === 'wizard') renderWizard(false); else render();
          };
        });
        bindWebSearch();
        bindContextTools();
        const ep = $('endpoint');
        if (ep) ep.onchange = () => {
          const hit = ENDPOINTS.find(([v]) => v === ep.value);
          if (hit && hit[2]) { $('base-url').value = hit[2]; aiBase = hit[2]; }
        };
        const bu = $('base-url');
        if (bu) bu.oninput = () => { aiBase = bu.value; };
        const mt = $('model-text');
        if (mt) mt.oninput = () => { aiModel = mt.value; };
        const agyCode = $('agy-login-code');
        if (agyCode) {
          agyCode.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); ACTIONS['agy-login-submit'](); } };
        }
    };
    return { body, ready, testOk, after, id, p, items };
  },

  ai() {
    const f = VIEWS.aiForm();
    return {
      html: `<div class="kicker">${t('kicker.step', { n: 4 })}</div><h1>${t('ai.title')}</h1>
        <p class="lead">${t('ai.lead')}</p>${f.body}`,
      next: f.testOk
        ? { label: returnToDash ? t('btn.backToDash') : t('btn.next'), action: () => (returnToDash ? openDash() : go(voiceStepNeeded() ? 'voice' : 'done')) }
        : { label: spinner('save', t('ai.save'), t('ai.testing')), disabled: !f.ready || Boolean(busyAction), action: saveAndTest },
      hint: !f.ready ? t('ai.hintSteps') : f.testOk ? '' : t('ai.hintTest'),
      after: f.after,
    };
  },

  voice() {
    const on = voice?.active;
    const choice = voiceChoice || 'on';
    const opt = (v, title, d, rows, rec) => `<label class="choice ${choice === v ? 'sel' : ''}"><input type="radio" name="voice" value="${v}" ${choice === v ? 'checked' : ''}>
      <div><div class="head"><span class="title">${title}</span>${rec ? `<span class="badge rec">${t('badge.rec')}</span>` : ''}${v === 'on' && on ? `<span class="badge using">${t('badge.on')}</span>` : ''}</div><div class="desc">${d}</div>
      <dl class="explain">${rows.map(([k, text]) => `<dt>${k}</dt><dd>${text}</dd>`).join('')}</dl></div></label>`;
    const leave = returnToDash ? { label: t('btn.backToDash'), action: openDash } : { label: t('btn.next'), action: () => go('done') };
    let next = leave;
    if (choice === 'on' && !on) next = { label: spinner('voice', t('voice.activate'), t('voice.activating')), disabled: Boolean(busyAction), action: activateVoice };
    if (choice === 'off' && on) next = { label: spinner('voice', t('voice.deactivate'), t('voice.deactivating')), disabled: Boolean(busyAction), action: deactivateVoice };
    // Set up under the app's previous name: one click (and one permission) updates it.
    const legacy = choice === 'on' && voice?.legacy && !voiceMsg;
    if (legacy) next = { label: spinner('voice', t('voice.update'), t('voice.updating')), disabled: Boolean(busyAction), action: activateVoice };
    return {
      html: `<div class="kicker">${t('kicker.stepOptional', { n: 5 })}</div><h1>${t('voice.title')}</h1>
        <p class="lead">${t('voice.lead')}</p>
        <div class="flow" aria-hidden="true">
          <span>${t('voice.flow1')}</span><i>→</i><span class="hi">${t('voice.flow2')}</span><i>→</i><span>${t('voice.flow3')}</span><i>→</i><span>${t('voice.flow4')}</span><i>→</i><span>${t('voice.flow5')}</span>
        </div>
        <p class="small muted" style="margin:-6px 0 16px">${t('voice.same')}</p>
        ${callout('info', t('voice.recTitle'), t('voice.recText'))}
        <div class="choices">
          ${opt('on', t('voice.on'), t('voice.onDesc'), [
            [t('voice.how'), t('voice.onHow')],
            [t('voice.what'), t('voice.onWhat')],
            [t('voice.why'), t('voice.onWhy')],
            [t('voice.note'), t('voice.onNote')],
          ], true)}
          ${opt('off', t('voice.off'), t('voice.offDesc'), [
            [t('voice.how'), t('voice.offHow')],
            [t('voice.what'), t('voice.offWhat')],
            [t('voice.note'), t('voice.offNote')],
          ])}
        </div>
        <p class="small faint" style="margin-top:14px">${t('voice.fair')}</p>
        ${legacy ? `<div style="margin-top:14px">${callout('warn', t('voice.legacyTitle'), voice.legacyReason === 'protect' ? t('voice.protectText') : t('voice.legacyText'))}</div>` : ''}
        ${voiceMsg ? `<div style="margin-top:14px">${voiceMsg}</div>` : ''}`,
      next,
      hint: (choice === 'on' && !on) || legacy ? t('voice.hint') : '',
      after() {
        document.querySelectorAll('input[name=voice]').forEach((r) => { r.onchange = () => { voiceChoice = r.value; voiceMsg = null; render(); }; });
      },
    };
  },

  done() {
    const auto = status.autostart;
    return {
      html: `<div class="done-head"><span class="done-mark">${ICON.check}</span><h1>${t('done.title')}</h1></div>
        <p class="lead">${t('done.lead')}</p>
        <ol class="howto">
          <li><div><b>${t('done.s1')}</b><span>${t('done.s1Text')}</span></div></li>
          <li><div><b>${t('done.s2')}</b><span>${t('done.s2Text')}</span></div></li>
          <li><div><b>${t('done.s3')}</b><span>${t('done.s3Text')}</span></div></li>
          <li><div><b>${t('done.s4')}</b><span>${t('done.s4Text')}</span></div></li>
        </ol>
        ${auto === null ? '' : `<div class="card" style="margin-top:16px"><div class="line"><div class="t"><b>${t('autostart')}</b><p>${t('done.autostartText')}</p></div>
          <label class="switch" title="${esc(t('autostart'))}"><input type="checkbox" id="autostart" ${auto ? 'checked' : ''}><i></i></label></div></div>`}
        ${status.tray ? `<div class="callout info" style="margin-top:14px"><span class="ic">${ICON.info}</span><div><b>${t('done.closeTitle')}</b><p>${t('done.closeText', { icon: '<img src="/icon.png" alt="" style="width:16px;height:16px;vertical-align:-3px">' })}</p></div></div>` : ''}
        <p class="small faint">${t('done.keyboard')}</p>`,
      next: { label: t('done.toDash'), action: openDash },
      after() { bindAutostart(); },
    };
  },
};

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
let currentView = null;
function renderWizard(full = true) {
  const steps = visibleSteps();
  const idx = steps.findIndex((s) => s.id === step);
  // Steps can be visited up to the first one not done yet.
  const firstOpen = steps.findIndex((s) => s.id !== 'welcome' && s.id !== 'voice' && !isDone[s.id]());
  $('stepper').innerHTML = steps.map((s, i) => {
    const doneStep = isDone[s.id]() && s.id !== 'welcome' && i !== idx;
    const reachable = !returnToDash && (firstOpen === -1 || i <= firstOpen);
    return `<li class="${i === idx ? 'current' : doneStep ? 'done' : ''}"><button data-step="${s.id}" ${reachable && i !== idx ? '' : 'disabled'}>
      <span class="num">${doneStep ? '✓' : i + 1}</span><div><b>${s.title}${s.optional ? `<span class="opt">${t('step.optional')}</span>` : ''}</b><small>${s.sub}</small></div></button></li>`;
  }).join('');
  document.querySelectorAll('#stepper button').forEach((b) => { b.onclick = () => go(b.dataset.step); });

  currentView = VIEWS[step]();
  if (full) {
    swapHtml($('page-inner'), currentView.html);
    document.querySelectorAll('#page [data-act]').forEach((b) => { b.onclick = () => ACTIONS[b.dataset.act](); });
    currentView.after?.();
  }
  const n = currentView.next;
  $('btn-back').classList.toggle('hidden', idx === 0 && !returnToDash);
  $('btn-back').textContent = returnToDash ? t('btn.cancel') : t('btn.back');
  $('btn-next').innerHTML = n.label;
  $('btn-next').disabled = Boolean(n.disabled);
  $('footer-hint').textContent = currentView.hint || t('footer.stepOf', { n: idx + 1, total: steps.length });
}

$('btn-next').onclick = () => currentView?.next.action?.();
$('btn-back').onclick = () => {
  if (returnToDash) return openDash();
  const steps = visibleSteps();
  const idx = steps.findIndex((s) => s.id === step);
  if (idx > 0) go(steps[idx - 1].id);
};

function go(id) {
  if (step === 'ai' && id !== 'ai' && ['starting', 'browser', 'code'].includes(cli.antigravity?.login?.phase)) {
    api('antigravity-login-cancel').catch(() => {});
  }
  step = id;
  const choice = aiChoice || status?.ai.preset || 'claude-code';
  if (id === 'ai' && CLI[choice]) checkCli(choice);
  $('page').scrollTo(0, 0);
  render();
}

function openWizard(id, fromDash = false) {
  mode = 'wizard';
  returnToDash = fromDash;
  aiChoice = null; aiModel = null; aiBase = null; aiEffort = null; aiTest = null;
  voiceChoice = null; voiceMsg = null; addonJustInstalled = null;
  go(id);
}

function openDash() {
  if (step === 'ai' && ['starting', 'browser', 'code'].includes(cli.antigravity?.login?.phase)) {
    api('antigravity-login-cancel').catch(() => {});
  }
  mode = 'dash';
  returnToDash = false;
  render();
}

function render() {
  if (!status) return;
  $('wizard').classList.toggle('hidden', mode !== 'wizard');
  $('app').classList.toggle('hidden', mode !== 'dash');
  const ok = setupComplete() && status.running;
  $('chip').className = `chip ${ok ? 'ok' : 'warn'}${mode === 'dash' ? '' : ' hidden'}`;
  $('chip-text').textContent = ok ? t('chip.ok') : t('chip.warn');
  $('version').textContent = `v${status.version}`;
  if (mode === 'wizard') { renderWizard(); lastWizardKey = wizardKey(); }
  else renderShell();
}

// Dashboard ------------------------------------------------------------------
// 18234 -> "18.2k" ("18,2k" in Spanish and German); 1234567 -> "1.2M".
function fmtTokens(n) {
  const v = Number(n) || 0;
  const loc = LOCALES[lang] || 'en-US';
  if (v < 1000) return String(v);
  if (v < 1e6) return `${(v / 1000).toLocaleString(loc, { maximumFractionDigits: v < 1e5 ? 1 : 0 })}k`;
  return `${(v / 1e6).toLocaleString(loc, { maximumFractionDigits: 1 })}M`;
}
const fmtNum = (n) => (Number(n) || 0).toLocaleString(LOCALES[lang] || 'en-US');
const fmtSeconds = (s) => {
  s = Math.max(0, Math.round(Number(s) || 0));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
};

function ago(iso) {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso)) / 1000));
  if (s < 60) return t('ago.now');
  if (s < 3600) return t('ago.min', { n: Math.round(s / 60) });
  return new Date(iso).toLocaleTimeString(LOCALES[lang] || lang, { hour: '2-digit', minute: '2-digit' });
}
function modelLabel(id) {
  const p = ALL[id];
  const m = status.ai.models[id] || status.ai.defaults[id];
  const name = p?.models?.find(([v]) => v === m)?.[1] || m || '';
  // The reasoning shows in the dashboard only when it isn't the recommended one.
  const effort = status.ai.efforts?.[id];
  return effort && effort !== status.ai.effortDefaults?.[id] ? `${name} · ${t(`effort.${effort}`)}` : name;
}

// "Reviewed on November 13, 2026 · updates itself from the internet"
function guideText(g) {
  const [y, m, d] = g.date.split('-').map(Number);
  const date = new Date(y, m - 1, d).toLocaleDateString(LOCALES[lang] || lang, { day: 'numeric', month: 'long', year: 'numeric' });
  const how = g.autoUpdate ? t('guide.auto') : t('guide.bundled');
  const old = g.stale ? ` · <span style="color:var(--warn)">${t('guide.old', { n: g.age })}</span>` : '';
  return t('guide.text', { date: esc(date), how, old });
}

// Shell state ------------------------------------------------------------------
// The setup wizard (openWizard) sets mode back to 'wizard'; returning from it
// lands on the view the user was on.
let view = 'status';       // 'status' | 'history' | 'settings'
let histSel = null;        // chat key selected in History
let histJump = null;       // event id to scroll to once History is shown
let histQuery = '';        // History search text
let settingsCat = 'ai';    // Settings category: ai | answers | transfer | general | about

// Chat grouping shared by the Status activity list and the History view:
// the most recent chat first, its turns newest first.
const chatKey = (e) => `${e.chat || ''}\u0001${String(e.who || '').split(' (')[0]}`;
const toolName = (x) => String(x).replace(/^get_/, '');

function chatGroups(events) {
  const groups = [];
  const byKey = new Map();
  for (const e of events) {
    const key = chatKey(e);
    if (!byKey.has(key)) { const g = { key, chat: e.chat, who: e.who, turns: [] }; byKey.set(key, g); groups.push(g); }
    byKey.get(key).turns.push(e);
  }
  return groups;
}

function turnHtml(e) {
  const tl = e.timeline || [];
  let traceHtml = '';
  if (tl.length) {
    const thinkSecs = tl.filter((i) => i.kind === 'think').reduce((a, i) => a + (Number(i.seconds) || 0), 0);
    const tools = tl.filter((i) => i.kind === 'tool').map((i) => toolName(i.tool));
    const parts = [];
    if (thinkSecs > 0) parts.push(t('dash.thought', { n: fmtSeconds(thinkSecs) }));
    if (tools.length === 1) parts.push(t('hist.traceOneTool'));
    else if (tools.length > 1) parts.push(t('hist.traceTools', { n: tools.length }));
    const steps = tl.map((item) => item.kind === 'tool'
      ? `<div class="step">${t('dash.toolCall', { tool: esc(toolName(item.tool)) })}</div>`
      : `<div class="step">${t('dash.thought', { n: fmtSeconds(item.seconds) })}</div>`).join('');
    traceHtml = `<details class="trace"><summary>${esc(parts.join(' · ') || `${tl.length} steps`)}</summary><div class="trace-list">${steps}</div></details>`;
  }
  const copyBtn = !e.pending && e.ok !== false && e.answer
    ? `<div class="a-foot"><button class="copy-btn" type="button" data-copy-turn="${esc(String(e.id))}">${ICON.copy}<span>${t('hist.copy')}</span></button></div>`
    : '';
  return `<li id="turn-${esc(e.id)}">
    <div class="t-head">
      <div class="meta">${ago(e.time)}${e.tokens ? ` · <span title="${esc(t('dash.tokensTip', { i: fmtNum(e.tokens.i), c: fmtNum(e.tokens.c), o: fmtNum(e.tokens.o) }))}">${t('dash.tokens', { n: fmtTokens(e.tokens.i + e.tokens.o) })}</span>` : ''}</div>
    </div>
    <div class="q">${esc(e.question)}</div>
    ${traceHtml}
    ${e.pending ? `<div class="a wait"><span class="spin"></span>${t('dash.thinking')}</div>`
      : `<div class="a ${e.ok === false ? 'bad' : ''}">${esc(e.answer)}</div>${copyBtn}`}
  </li>`;
}

// Writes innerHTML only when it changed, so 2 s polling never disturbs focus.
// keep=true restores the AI form's typed values and caret after the rewrite.
const setHtml = (el, html, keep) => {
  if (el._html === html) return false;
  el._html = html;
  if (keep) swapHtml(el, html);
  else el.innerHTML = html;
  return true;
};

const KEEP_INPUTS = ['key', 'base-url', 'model-text', 'agy-login-code'];

function swapHtml(el, html) {
  const focusId = document.activeElement?.id;
  const vals = {};
  for (const id of KEEP_INPUTS) { if ($(id)) vals[id] = $(id).value; }
  const agy = $('agy-login-code');
  const sel = agy && focusId === 'agy-login-code' ? [agy.selectionStart, agy.selectionEnd] : null;
  el.innerHTML = html;
  for (const [id, v] of Object.entries(vals)) { if (v && $(id)) $(id).value = v; }
  if (sel && $('agy-login-code')) $('agy-login-code').setSelectionRange(sel[0], sel[1]);
  if (focusId && $(focusId)) $(focusId).focus();
}

// The question-delivery channel's state, shared by Status and Settings.
function channelInfo() {
  const ch = status.channel || {};
  const stripChosen = ch.chosen === 'strip';
  const readerDown = Boolean(ch.reader && ch.reader.up === false);
  const fallingBack = !stripChosen && Boolean(voice?.active) && ch.last === 'strip';
  // macOS: the TTS voice off and no permission to read the screen: questions can't get out.
  const screenBlocked = isMacUI && voice && !voice.active && voice.screen === 'denied';
  const via = ch.last === 'voice' ? t('dash.chViaVoice') : ch.last === 'strip' ? t('dash.chViaStrip') : ch.last === 'screenshot' ? t('dash.chViaShot') : null;
  const chDesc = stripChosen ? t('dash.chStripSub') : t('dash.chVoiceSub');
  let chMsg = null; // { sev: 'warn' | 'bad', text }
  let chMark;
  if (voice && voice.legacy) { chMsg = { sev: 'warn', text: t('dash.voiceLegacy') }; chMark = 'warn'; }
  else if (stripChosen && screenBlocked) { chMsg = { sev: 'bad', text: t('dash.screenNeeded') }; chMark = 'bad'; }
  else if (stripChosen && readerDown) { chMsg = { sev: 'bad', text: t('dash.chReaderDown') }; chMark = 'bad'; }
  // A question arrived through the voice inbox while the on-screen line is
  // chosen: that game session never got the strip's signal file (the file
  // appeared after the game started), so only a game restart switches it.
  else if (stripChosen && ch.last === 'voice') { chMsg = { sev: 'warn', text: t('dash.chIgnoring') }; chMark = 'warn'; }
  else if (stripChosen) chMark = ch.reader && ch.reader.up ? 'ok' : undefined;
  else if (voice && voice.active && fallingBack) { chMsg = { sev: 'warn', text: t('dash.chFallingBack') }; chMark = 'warn'; }
  else if (voice && voice.active) chMark = 'ok';
  else if (screenBlocked) { chMsg = { sev: 'warn', text: t('dash.screenNeeded') }; chMark = 'warn'; }
  else if (voice) { chMsg = { sev: 'warn', text: t('dash.chVoiceMissing') }; chMark = 'warn'; }
  const hintBits = [];
  if (via) hintBits.push(via);
  if (stripChosen && voice && voice.active) hintBits.push(t('dash.chStripNote'));
  if (readerDown && ch.reader.reason) hintBits.push(ch.reader.reason);
  const chFix = (label, busy) => `<button class="btn primary small" data-act="voiceUpdate" ${busyAction ? 'disabled' : ''}>${spinner('voiceUpdate', label, busy)}</button>`;
  const chAct = chMsg ? [
    screenBlocked ? `<button class="btn primary small" data-act="screen">${spinner('screen', t('dash.screenOpen'), t('dash.screenOpen'))}</button>` : '',
    stripChosen && readerDown ? `<button class="btn primary small" data-act="readerRestart">${spinner('readerRestart', t('dash.chReaderRestart'), t('dash.chReaderChecking'))}</button>` : '',
    voice && !stripChosen && voice.legacy ? chFix(t('dash.voiceUpdate'), t('voice.updating')) : '',
    voice && !stripChosen && !voice.active && !screenBlocked ? chFix(isMacUI ? t('dash.voiceActivate') : t('dash.voiceInstall'), t('voice.activating')) : '',
    voice && !stripChosen && voice.active && fallingBack ? chFix(t('dash.chFix'), t('voice.activating')) : '',
  ].join('') : '';
  const seg = `<div class="seg" role="radiogroup" aria-label="${esc(t('dash.channel'))}">
    <button data-ch="strip" class="${stripChosen ? 'on' : ''}" role="radio" aria-checked="${stripChosen}">${t('dash.chOptStrip')}</button>
    <button data-ch="voice" class="${stripChosen ? '' : 'on'}" role="radio" aria-checked="${!stripChosen}">${t('dash.chOptVoice')}</button>
  </div>`;
  return { stripChosen, readerDown, fallingBack, screenBlocked, via, chMsg, chMark: chMark || 'off', chDesc, chHint: hintBits.join(' · '), chAct, seg };
}

function collectIssues(ci) {
  const s = status;
  const ok = setupComplete() && s.running;
  const p = ALL[s.ai.preset];
  const aiIssue = !p ? null : s.ai.issue === 'need-login' ? t('dash.needLogin') : s.ai.issue === 'need-ai' ? t('dash.needKey') : null;
  const u = s.update;
  const updating = u && ['available', 'downloading', 'ready'].includes(u.status);
  const list = [];
  if (!ok) list.push({ sev: 'warn', msg: esc(s.problem || t('dash.missingText')), act: '' });
  if (aiIssue) list.push({ sev: 'bad', msg: `${esc(p?.name)}: ${esc(aiIssue)}`,
    act: `<button class="btn primary small" data-viewgo="settings" data-cat="ai">${t('st.review')}</button>` });
  if (updating) list.push({ sev: 'info', msg: `<b>${t('upd.title', { v: esc(u.latest) })}</b> — ${t('upd.text')}`,
    act: `<button class="btn primary small" data-act="update" ${busyAction || u.status === 'downloading' ? 'disabled' : ''}>${u.status === 'downloading' || busyAction === 'update' ? `<span class="spin"></span>${t('upd.downloading', { n: u.progress || 0 })}` : t('upd.now')}</button>
     <a class="btn small" href="${esc(u.notesUrl)}" target="_blank" rel="noopener">${t('upd.notes')}</a>` });
  if (voice?.legacy) list.push({ sev: 'warn', msg: voice.legacyReason === 'protect' ? t('voice.protectText') : t('voice.legacyText'),
    act: `<button class="btn primary small" data-act="voiceUpdate" ${busyAction ? 'disabled' : ''}>${spinner('voiceUpdate', t('dash.voiceUpdateNow'), t('dash.voiceUpdating'))}</button>` });
  if (ci.chMsg) list.push({ sev: ci.chMsg.sev, msg: ci.chMsg.text, act: ci.chAct });
  if (ok && s.ai.preset === 'echo') list.push({ sev: 'info', msg: t('dash.testMode'), act: '' });
  return { list, aiIssue, updating };
}

const NAV_ICONS = { status: ICON.navStatus, history: ICON.navHistory, settings: ICON.navSettings };

function renderShell() {
  const ci = channelInfo();
  const { list: issues, updating } = collectIssues(ci);
  const hasBad = issues.some((i) => i.sev === 'bad');
  const hasWarn = issues.some((i) => i.sev === 'warn');
  const thinking = status.events.some((e) => e.pending);
  const groups = chatGroups(status.events);
  document.querySelectorAll('#viewnav .navbtn').forEach((b) => {
    const k = b.dataset.view;
    let extra = '';
    if (k === 'status' && issues.length) extra = `<span class="nav-badge ${hasBad ? 'bad' : hasWarn ? 'warn' : ''}">${issues.length}</span>`;
    else if (k === 'history' && thinking) extra = '<span class="nav-dot" aria-hidden="true"></span>';
    else if (k === 'history' && groups.length) extra = `<span class="nav-badge">${groups.length}</span>`;
    else if (k === 'settings' && updating) extra = '<span class="nav-dot" aria-hidden="true"></span>';
    const nextHtml = `${NAV_ICONS[k]}<span>${t(`nav.${k}`)}</span>${extra}`;
    if (b._html !== nextHtml) { b._html = nextHtml; b.innerHTML = nextHtml; }
    b.classList.toggle('on', k === view);
    if (k === view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  const p = ALL[status.ai.preset];
  const m = p ? modelLabel(status.ai.preset) : '';
  const footHtml = p
    ? `<div class="nf-label">${t('nav.activeAi')}</div><div class="nf-val" title="${esc(p.name)}">${esc(p.name)}</div>${m ? `<div class="nf-sub" title="${esc(m)}">${esc(m)}</div>` : ''}`
    : `<div class="nf-label">${t('nav.activeAi')}</div><div class="nf-val">${t('dash.notChosen')}</div>`;
  setHtml($('nav-foot'), footHtml);
  for (const v of ['status', 'history', 'settings']) $(`view-${v}`).classList.toggle('hidden', v !== view);
  if (view === 'status') renderStatus(ci, issues);
  else if (view === 'history') renderHistory();
  else renderSettings(ci);
  bindShell();
}

document.querySelectorAll('#viewnav .navbtn').forEach((b) => { b.onclick = () => { view = b.dataset.view; render(); }; });

function bindShell() {
  document.querySelectorAll('#app [data-act]').forEach((b) => { b.onclick = () => ACTIONS[b.dataset.act](); });
  document.querySelectorAll('#app [data-viewgo]').forEach((b) => { b.onclick = () => { view = b.dataset.viewgo; if (b.dataset.cat) settingsCat = b.dataset.cat; render(); }; });
  document.querySelectorAll('#app .sett-tab').forEach((b) => { b.onclick = () => { settingsCat = b.dataset.cat; render(); }; });
  document.querySelectorAll('#app [data-hopen]').forEach((b) => { b.onclick = () => { histSel = b.dataset.hopen; histJump = b.dataset.hjump || null; view = 'history'; render(); }; });
  document.querySelectorAll('#app [data-hselect]').forEach((b) => { b.onclick = () => { histSel = b.dataset.hselect; render(); }; });
  document.querySelectorAll('#app [data-copy-turn]').forEach((b) => {
    b.onclick = async () => {
      const ev = status?.events?.find((x) => String(x.id) === b.dataset.copyTurn);
      if (!ev?.answer) return;
      try {
        await navigator.clipboard.writeText(ev.answer);
        const sp = b.querySelector('span');
        if (sp) { sp.textContent = t('hist.copied'); setTimeout(() => { sp.textContent = t('hist.copy'); }, 1500); }
      } catch { /* clipboard unavailable */ }
    };
  });
  const q = $('hist-q');
  if (q) q.oninput = () => { histQuery = q.value; render(); };
  const qc = $('hist-clear');
  if (qc) qc.onclick = () => { histQuery = ''; render(); $('hist-q')?.focus(); };
  const ca = $('close-action');
  if (ca) ca.onchange = async () => {
    try {
      await api('close-action', { action: ca.value });
      toast('ok', { ask: t('toast.closeAsk'), tray: t('toast.closeTray'), quit: t('toast.closeQuit') }[ca.value]);
    } catch (e) { toast('bad', esc(e.message)); }
    await refresh(true);
  };
  document.querySelectorAll('#app [data-ch]').forEach((b) => {
    b.onclick = async () => {
      if (b.classList.contains('on')) return;
      try {
        await api('set-channel', { channel: b.dataset.ch });
        toast('ok', b.dataset.ch === 'strip' ? t('toast.channelStrip') : t('toast.channelVoice'));
      } catch (e) { toast('bad', esc(e.message)); }
      await refresh(true);
    };
  });
  bindAutostart();
  bindWebSearch();
  bindContextTools();
}

const warnText = (text) => `<span style="color:var(--warn)">${text}</span>`;

function renderStatus(ci = channelInfo(), issuesList = null) {
  const s = status;
  const p = ALL[s.ai.preset];
  const { list: issues, aiIssue } = issuesList ? { list: issuesList, aiIssue: !p ? null : s.ai.issue === 'need-login' ? t('dash.needLogin') : s.ai.issue === 'need-ai' ? t('dash.needKey') : null } : collectIssues(ci);
  const groups = chatGroups(s.events);
  const stRow = (name, mark, state, action, tip = '') => `<div class="strow"><b class="n">${name}</b>
    <span class="s"><span class="sdot ${mark}"></span><span class="txt"${tip ? ` title="${esc(tip)}"` : ''}>${state}</span></span>
    ${action ? `<span class="st-act">${action}</span>` : ''}</div>`;
  const subText = issues.length === 0 ? t('st.subReady')
    : issues.length === 1 ? t('st.subIssues', { n: 1 })
    : t('st.subIssuesMany', { n: issues.length });
  const activity = s.events.length ? s.events.slice(0, 5).map((e) => {
    const st = e.pending ? `<span class="spin"></span>${t('dash.thinking')}`
      : e.ok === false ? t('hist.error')
      : t('hist.answered');
    const who = e.chat || String(e.who || '').split(' (')[0];
    return `<button class="arow" data-hopen="${esc(chatKey(e))}" data-hjump="${esc(String(e.id))}">
      <span class="tm">${ago(e.time)}</span>
      ${who ? `<span class="who" title="${esc(e.who || who)}">${esc(who)}</span>` : ''}
      <span class="q">${esc(e.question)}</span>
      <span class="st ${e.ok === false ? 'bad' : e.pending ? '' : 'ok'}">${st}</span>
      <span class="chev">${ICON.chevron}</span></button>`;
  }).join('') : `<div class="empty">${t('dash.empty')}</div>`;
  setHtml($('view-status'), `<div class="view-inner">
    <div class="view-head"><div><h1>${t('nav.status')}</h1><div class="sub">${subText}</div></div></div>
    ${issues.length ? `<div class="section-title">${t('st.issues')}</div><div class="issues-box">${issues.map((it) =>
      `<div class="issue ${it.sev}"><span class="msg">${it.msg}</span>${it.act ? `<span class="acts">${it.act}</span>` : ''}</div>`).join('')}</div>` : ''}
    <div class="stable">
      <div class="sthead"><span class="n">${t('st.colComponent')}</span><span class="s">${t('st.colState')}</span><span>${t('st.colAction')}</span></div>
      ${stRow(t('dash.game'), s.wow.valid ? 'ok' : 'warn',
        s.wow.valid ? `<span class="mono">${esc(s.wow.dir)}</span>` : warnText(t('dash.notFound')),
        `<button class="btn small" data-act="pick">${t('btn.change')}</button>`,
        s.wow.valid ? s.wow.dir : '')}
      ${(() => {
        const db = s.gameDb || {};
        const counts = [];
        if (db.items > 0) counts.push(t('st.gameDataItems', { n: fmtNum(db.items) }));
        if (db.recipes > 0) counts.push(t('st.gameDataRecipes', { n: fmtNum(db.recipes) }));
        if (db.quests > 0) counts.push(t('st.gameDataQuests', { n: fmtNum(db.quests) }));
        const mark = !s.wow.valid ? 'off' : db.refreshing ? 'warn' : db.ready ? 'ok' : 'warn';
        const state = !s.wow.valid
          ? `<span class="muted">${t('st.gameDataNoGame')}</span>`
          : db.refreshing
          ? `<span class="spin"></span>${t('st.gameDataIndexing')}`
          : db.ready
          ? `<span class="pill-tag">Build ${esc(String(db.build || '?'))}</span><span class="num">${esc(counts.join(' · '))}</span>`
          : db.indexed
          ? warnText(t('st.gameDataOutdated', { build: esc(String(db.build || '?')), v: esc(String(db.schemaVersion || 1)) }))
          : warnText(t('st.gameDataEmpty'));
        return stRow(t('st.gameData'), mark, state,
          `<button class="btn small" data-act="gameDbRefresh" ${busyAction || !s.wow.valid || db.refreshing ? 'disabled' : ''}>${spinner('gameDbRefresh', t('btn.refresh'), t('busy.refreshing'))}</button>`);
      })()}
      ${stRow(t('dash.addon'), s.wow.addonInstalled ? 'ok' : 'warn',
        s.wow.addonInstalled ? `<span class="pill-tag">v${esc(s.wow.addonVersion)}</span><span>${t('dash.addonInstalled', { v: esc(s.wow.addonVersion) }).split(' · ')[0]}</span>` : warnText(t('dash.notInstalled')),
        `<button class="btn small" data-act="installNow" ${busyAction ? 'disabled' : ''}>${spinner('installNow', s.wow.addonInstalled ? t('btn.reinstall') : t('btn.install'), t('busy.installing'))}</button>`)}
      ${stRow(t('st.aiProvider'), p && !aiIssue ? 'ok' : 'warn',
        p ? `<span style="color:var(--text)">${esc(p.name)}</span>${modelLabel(s.ai.preset) ? ` · ${esc(modelLabel(s.ai.preset))}` : ''}${aiIssue ? ` · ${warnText(aiIssue)}` : ''}` : warnText(t('dash.notChosen')),
        `<button class="btn small" data-viewgo="settings" data-cat="ai">${t('btn.change')}</button>`)}
      ${voice ? stRow(t('dash.channel'), ci.chMark,
        `<span style="color:var(--text)">${ci.stripChosen ? t('dash.chOptStrip') : t('dash.chOptVoice')}</span>${ci.via ? ` · ${esc(ci.via)}` : ''}`, ci.seg) : ''}
    </div>
    <div class="section-head"><div class="section-title">${t('dash.recent')}</div>
      ${groups.length ? `<button class="btn ghost small" data-viewgo="history">${t('st.viewAll')} →</button>` : ''}</div>
    <div class="stable">${activity}</div>
    <p class="small faint" style="margin:6px 2px 0">${s.tray ? t('dash.footTray') : t('dash.foot')}</p>
  </div>`);
}

// Conversations newest-first; turns inside one conversation oldest-first.
function renderHistory() {
  const el = $('view-history');
  const focusId = document.activeElement?.id;
  const qEl = $('hist-q');
  const sel = qEl && focusId === 'hist-q' ? [qEl.selectionStart, qEl.selectionEnd] : null;
  const word = histQuery.trim().toLowerCase();
  const groups = chatGroups(status.events).filter((g) =>
    !word || g.turns.some((e) => `${e.question} ${e.answer} ${e.chat || ''} ${e.who || ''}`.toLowerCase().includes(word)));
  if (!groups.some((g) => g.key === histSel)) histSel = groups[0]?.key ?? null;
  const selGroup = groups.find((g) => g.key === histSel);
  const threadTokens = selGroup ? selGroup.turns.reduce((acc, e) => acc + (e.tokens ? (Number(e.tokens.i) || 0) + (Number(e.tokens.o) || 0) : 0), 0) : 0;
  if (setHtml(el, `<div class="hwrap">
    <div class="hbar">
      <h1>${t('nav.history')}</h1>
      <div class="searchbox">
        ${ICON.search}
        <input type="text" id="hist-q" placeholder="${esc(t('hist.search'))}" value="${esc(histQuery)}">
        ${histQuery ? `<button class="sclear" id="hist-clear" type="button" title="${esc(t('hist.clear'))}" aria-label="${esc(t('hist.clear'))}">×</button>` : ''}
      </div>
      <span class="hcount">${t('hist.threads', { n: groups.length })}</span>
    </div>
    <div class="hist">
      <div class="hlist">${groups.length ? groups.map((g) => {
        const last = g.turns[0];
        return `<button class="hitem ${g.key === histSel ? 'on' : ''}" data-hselect="${esc(g.key)}">
          <b>${esc(g.chat || g.who)}</b>
          <span class="hpreview">${esc(last.question)}</span>
          <span class="hmeta">${t('dash.turns', { n: g.turns.length })} · ${ago(last.time)}${last.pending ? ` · <i>${t('dash.thinking')}</i>` : ''}</span></button>`;
      }).join('') : `<div class="empty">${word ? t('hist.none') : t('dash.empty')}</div>`}</div>
      <div class="hdetail">${selGroup
        ? `<div class="hthread-head"><b>${esc(selGroup.chat || selGroup.who)}</b><span class="hsub">${selGroup.who && selGroup.chat ? `${esc(selGroup.who)} · ` : ''}${t('dash.turns', { n: selGroup.turns.length })}${threadTokens ? ` · ${t('dash.tokens', { n: fmtTokens(threadTokens) })}` : ''}</span></div>
           <ul class="feed">${selGroup.turns.slice().reverse().map(turnHtml).join('')}</ul>`
        : `<div class="empty">${t('dash.empty')}</div>`}</div>
    </div>
  </div>`)) {
    const nq = $('hist-q');
    if (nq && focusId === 'hist-q') { nq.focus(); if (sel && sel[0] !== null) nq.setSelectionRange(sel[0], sel[1]); }
  }
  if (histJump) {
    const li = document.getElementById(`turn-${histJump}`);
    if (li) { li.scrollIntoView({ behavior: 'smooth', block: 'center' }); li.classList.add('jump'); }
    histJump = null;
  }
}

// Settings ▸ AI from the wizard's own form data (aiForm). Feature switches
// stay rendered with a reason so the page keeps one shape for all providers.
function aiSettingsView() {
  const f = VIEWS.aiForm();
  const s = status;
  const active = s.ai.preset;
  const id = f.id;
  const p = f.p;

  const stateOf = (pid) => {
    if (CLI[pid]) {
      const c = cli[pid] || {};
      return c.installed ? (c.loggedIn ? t('ai.cliLoggedIn') : t('set.ai.signedOut')) : t('set.ai.notInstalled');
    }
    if (ALL[pid].key) return s.ai.keys[pid] ? t('set.ai.keyShort', { key: s.ai.keys[pid] }) : t('set.ai.noKeyShort');
    return '';
  };
  const opt = (pid) => {
    const st = stateOf(pid);
    return `<option value="${pid}" ${pid === id ? 'selected' : ''}>${esc(ALL[pid].name)}${st ? ` — ${esc(st)}` : ''}${pid === active ? ` (${esc(t('badge.using'))})` : ''}</option>`;
  };
  const group = (label, ids) => `<optgroup label="${esc(label)}">${ids.map(opt).join('')}</optgroup>`;

  const rows = [];
  let howto = '';
  let models = '';
  let effort = '';
  for (const it of f.items) {
    if (it.kind === 'model') models = it.act.replace('class="models"', 'class="models grid2"');
    else if (it.kind === 'effort') effort = it.act.replace('class="models efforts"', 'class="models efforts grid3"');
    else if (it.kind === 'howkey' || it.kind === 'howlocal')
      howto += `<details class="more keysteps"><summary>${it.title}</summary>${it.d}</details>`;
    else if (it.kind === 'modelname')
      rows.push(`<div class="rowi"><div class="t"><b>${it.title}</b><span>${it.d}</span></div>${it.act}</div>`);
    else
      rows.push(`<div class="rowi${it.act.includes('<input') ? ' col' : ''}"><div class="t"><b>${it.title}</b><span>${it.d}</span></div>${it.act ? `<div class="acts">${it.act}</div>` : ''}</div>`);
  }

  const capRow = (ok, label, desc, inputId, on, tip) => `<div class="rowi"><div class="t"><b>${label}</b><span>${ok ? desc : t('set.ai.notWith', { name: esc(p.name) })}</span></div>
    <label class="switch" title="${esc(tip)}"><input type="checkbox" id="${inputId}" ${on ? 'checked' : ''} ${ok ? '' : 'disabled'}><i></i></label></div>`;

  const html = `
    <div class="section-title">${t('set.ai.provider')}</div>
    <div class="rows">
      <div class="rowi col">
        <div class="provider-head">
          <b>${esc(p.name)}</b>
          <select id="ai-provider" class="select" title="${esc(t('set.ai.provider'))}">
            ${group(t('set.ai.gPlans'), ['claude-code', 'codex', 'antigravity'])}
            ${group(t('set.ai.gKeys'), ['claude', 'chatgpt', 'gemini', 'grok'])}
            ${group(t('set.ai.gLocal'), ['openai', 'echo'])}
          </select>
        </div>
        <p class="provider-desc">${p.desc}</p>
      </div>
      ${rows.join('')}
      ${howto}
    </div>
    ${id === 'antigravity' ? `<div class="callout warn"><span class="ic">${ICON.alert}</span><div><b>${t('p.antigravity.warnTitle')}</b>
      <p>${t('p.antigravity.warn')}</p></div></div>` : ''}
    ${models ? `<div class="section-title" style="margin-top:20px">${t('set.ai.model')}</div>${models}` : ''}
    ${effort ? `<div class="section-title" style="margin-top:20px">${t('set.ai.effort')}</div>
      <p class="effort-help">${t('ai.effortText')}</p>${effort}` : ''}
    <div class="section-title" style="margin-top:20px">${t('set.ai.capabilities')}</div>
    <div class="rows">
      ${capRow(SEARCHES.includes(id), t('dash.web'), t('set.ai.webDesc'), 'web-search', s.ai.webSearch, t('ai.webTitle'))}
      ${capRow(PULLS.includes(id), t('dash.tools'), t('set.ai.toolsDesc'), 'context-tools', s.ai.contextTools, t('ai.toolsTitle'))}
    </div>
    <div class="ai-foot">
      <button class="btn primary" data-act="saveAi" ${!f.ready || busyAction ? 'disabled' : ''}>${spinner('save', t('ai.save'), t('ai.testing'))}</button>
      <span class="small faint">${!f.ready ? t('set.ai.hintSetup') : t('ai.hintTest')}</span>
    </div>
    <div class="result" id="ai-result">${aiTest ? aiTest.html : ''}</div>`;

  const after = () => {
    f.after();
    const ps = $('ai-provider');
    if (ps) ps.onchange = () => {
      if (aiChoice === 'antigravity' && ps.value !== 'antigravity' && ['starting', 'browser', 'code'].includes(cli.antigravity?.login?.phase)) {
        api('antigravity-login-cancel').catch(() => {});
      }
      aiChoice = ps.value; aiModel = null; aiBase = null; aiEffort = null; aiTest = null;
      render();
      if (CLI[ps.value]) checkCli(ps.value);
    };
  };
  return { html, after };
}

const SET_CATS = ['ai', 'answers', 'transfer', 'general', 'about'];

// Settings: horizontal category tabs + single clean content column.
function renderSettings(ci = channelInfo()) {
  const s = status;
  const u = s.update;
  const updating = u && ['available', 'downloading', 'ready'].includes(u.status);
  let panel = '';
  let aiAfter = null;
  if (settingsCat === 'ai') {
    const f = aiSettingsView();
    aiAfter = f.after;
    panel = f.html;
  } else if (settingsCat === 'answers') {
    panel = `<div class="rows">
      ${s.guide ? `<div class="rowi"><div class="t"><b>${t('dash.guide')}</b><span>${guideText(s.guide)}</span></div>
        ${s.guide.autoUpdate ? `<button class="btn small" data-act="guide">${spinner('guide', t('dash.guideCheck'), t('dash.guideChecking'))}</button>` : ''}</div>` : ''}
      <div class="rowi"><div class="t"><b>${t('dash.notesTitle')}</b><span>${t('dash.notesText')}</span></div>
        <button class="btn small" data-act="knowledge">${t('dash.notesOpen')}</button></div>
    </div>`;
  } else if (settingsCat === 'transfer') {
    panel = voice ? `<div class="rows"><div class="rowi chan">
      <div class="c-top"><div class="t"><b>${t('dash.channel')}</b></div>${ci.seg}</div>
      <div class="c-desc">${ci.chDesc}</div>
      ${ci.chHint ? `<div class="c-meta">${esc(ci.chHint)}</div>` : ''}
      ${ci.chMsg ? `<div class="c-status"><span class="msg ${ci.chMsg.sev}">${ci.chMsg.text}</span><div class="act">${ci.chAct}</div></div>` : ''}
    </div></div>` : '';
  } else if (settingsCat === 'general') {
    panel = `<div class="rows">
      ${u ? `<div class="rowi"><div class="t"><b>${t('upd.row')}</b><span>${u.status === 'checking' ? t('upd.checking') : u.status === 'error' ? t('upd.error') : updating ? t('upd.title', { v: esc(u.latest) }) : u.status === 'latest' ? t('upd.latest', { v: esc(u.current) }) : t('upd.idle')}</span></div>
        ${updating ? (u.status === 'downloading' ? `<button class="btn primary small" disabled><span class="spin"></span>${t('upd.downloading', { n: u.progress || 0 })}</button>` : `<button class="btn primary small" data-act="update" ${busyAction ? 'disabled' : ''}>${t('upd.now')}</button>`) : `<button class="btn small" data-act="updateCheck">${spinner('updateCheck', t('upd.check'), t('upd.checkingBtn'))}</button>`}</div>` : ''}
      ${s.tray ? `<div class="rowi"><div class="t"><b>${t('dash.close')}</b><span>${t('dash.closeText')}</span></div>
        <select id="close-action" class="select" title="${esc(t('dash.close'))}">
          <option value="ask" ${s.closeAction === 'ask' ? 'selected' : ''}>${t('dash.closeAsk')}</option>
          <option value="tray" ${s.closeAction === 'tray' ? 'selected' : ''}>${t('dash.closeTray')}</option>
          <option value="quit" ${s.closeAction === 'quit' ? 'selected' : ''}>${t('dash.closeQuit')}</option>
        </select></div>` : ''}
      ${s.autostart === null ? '' : `<div class="rowi"><div class="t"><b>${t('autostart')}</b><span>${t('dash.autostartText')}</span></div>
        <label class="switch" title="${esc(t('autostart'))}"><input type="checkbox" id="autostart" ${s.autostart ? 'checked' : ''}><i></i></label></div>`}
    </div>`;
  } else {
    const plat = isMacUI ? 'macOS' : 'Windows';
    panel = `<div class="rows">
        <div class="about-card"><img src="/icon.png" alt=""><div><b>Forever AI Companion</b><span>v${esc(s.version)} · ${plat}</span></div></div>
      </div>
      <div class="section-title">${t('sec.more')}</div>
      <div class="rows">
        <div class="rowi"><div class="t"><b>${t('dash.wizard')}</b><span>${t('set.wizardDesc')}</span></div><button class="btn small" data-act="wizard">${t('dash.wizard')}</button></div>
        <div class="rowi"><div class="t"><b>${t('dash.quit')}</b><span>${t('set.quitDesc')}</span></div><button class="btn small" data-act="quit">${t('dash.quit')}</button></div>
      </div>
      <div class="danger-zone">
        <div><b>${t('set.dangerTitle')}</b><span>${t('set.dangerDesc')}</span></div>
        <button class="btn small danger" data-act="uninstall">${t('dash.uninstall')}</button>
      </div>`;
  }
  setHtml($('view-settings'), `<div class="sett">
    <div class="view-head"><h1>${t('nav.settings')}</h1></div>
    <nav class="sett-tabs" role="tablist" aria-label="${esc(t('nav.settings'))}">${SET_CATS.map((c) =>
      `<button class="sett-tab ${settingsCat === c ? 'on' : ''}" role="tab" aria-selected="${settingsCat === c}" data-cat="${c}">${t(`set.cat.${c}`)}</button>`).join('')}</nav>
    <div class="panel">${panel}</div>
  </div>`, settingsCat === 'ai');
  // Handlers bind to fresh nodes each render; cheap to re-apply when unchanged.
  aiAfter?.();
}

function bindWebSearch() {
  const el = $('web-search');
  if (!el) return;
  el.onchange = async () => {
    try {
      await api('web-search', { enabled: el.checked });
      toast('ok', el.checked ? t('toast.webOn') : t('toast.webOff'));
    } catch (e) { toast('bad', esc(e.message)); }
    await refresh(true);
  };
}

function bindContextTools() {
  const el = $('context-tools');
  if (!el) return;
  el.onchange = async () => {
    try {
      await api('context-tools', { enabled: el.checked });
      toast('ok', el.checked ? t('toast.toolsOn') : t('toast.toolsOff'));
    } catch (e) { toast('bad', esc(e.message)); }
    await refresh(true);
  };
}

function bindAutostart() {
  const el = $('autostart');
  if (!el) return;
  el.onchange = async () => {
    try {
      await api('autostart', { enabled: el.checked });
      toast('ok', el.checked ? t('toast.autoOn') : t('toast.autoOff'));
    } catch (e) { toast('bad', esc(e.message)); }
    await refresh(true);
  };
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------
async function installAddon() {
  await run('install', async () => { addonJustInstalled = await api('install-addon'); });
}

async function saveAndTest() {
  await run('save', async () => {
    const p = ALL[aiChoice];
    const model = p.models ? document.querySelector('input[name=model]:checked')?.value
      : p.modelText ? $('model-text')?.value : undefined;
    try {
      const effort = document.querySelector('input[name=effort]:checked')?.value;
      await api('set-ai', { preset: aiChoice, apiKey: $('key')?.value || '', model, effort, baseUrl: $('base-url')?.value });
    } catch (e) {
      aiTest = { state: 'bad', html: callout('bad', t('ai.saveFail'), esc(e.message)) };
      return;
    }
    aiTest = { state: 'running', html: callout('info', t('ai.testing'), t('ai.testingText')) };
    status = await api('status');
    render();
    $('ai-result')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    try {
      const r = await api('test-ai');
      aiTest = { state: 'ok', html: `<div class="callout ok"><span class="ic">${ICON.check}</span><div><b>${t('ai.works')}</b><p>${t('ai.answered', { model: esc(r.model), s: r.seconds })}</p><div class="answer">${esc(r.text)}</div></div></div>` };
    } catch (e) {
      aiTest = { state: 'bad', html: callout('bad', t('ai.testFail'), `${esc(e.message)}<br>${t('ai.testFailText')}`) };
    }
  });
  $('ai-result')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function activateVoice() {
  await run('voice', async () => {
    try {
      const r = await api('voice-install');
      voiceMsg = r.wowRunning
        ? callout('warn', t('voice.onRestart'), t('voice.onRestartText'))
        : callout('ok', t('voice.onOk'), t('voice.onOkText'));
    } catch (e) {
      voiceMsg = callout('bad', t('voice.onFail'), `${esc(e.message)}. ${t('voice.onFailText')}`);
    }
    await checkVoice();
  });
}

async function deactivateVoice() {
  await run('voice', async () => {
    await api('voice-uninstall');
    voiceMsg = callout('ok', t('voice.offOk'), t('voice.offOkText'));
    await checkVoice();
  });
}

const ACTIONS = {
  detect: () => run('detect', async () => {
    const r = await api('detect-wow');
    if (!r.found.length) toast('bad', t('game.detectFail'));
  }),
  pick: () => run('pick', async () => { await api('pick-wow'); }),
  screen: () => run('screen', async () => { await api('screen-settings'); await checkVoice(); }),
  install: installAddon,
  saveAi: () => saveAndTest(),
  installNow: () => run('installNow', async () => {
    const r = await api('install-addon');
    toast(r.wowRunning ? 'warn' : 'ok', `<b>${t(r.wowRunning ? 'addon.restart' : 'addon.installed')}</b><br>${esc(r.wowRunning ? t('addon.restartText') : t('addon.safe'))}`, 8000);
  }),
  'cli-install': async () => {
    const id = aiChoice;
    try {
      const r = await api(`${CLI[id].api}-install`);
      // Codex: installed by the app (progress comes with the status); Claude Code: a console window.
      if (id !== 'codex') cli[id] = { ...(cli[id] || {}), waiting: true };
      if (r.already) toast('ok', t('ai.cliInstalled'));
      await checkCli(id);
    } catch (e) { toast('bad', esc(e.message)); }
  },
  'cli-search': async () => {
    try { await api('codex-search'); await checkCli('codex'); } catch (e) { toast('bad', esc(e.message)); }
  },
  'cli-pick': () => run('cli-pick', async () => {
    const r = await api('codex-pick');
    if (!r.cancelled) await checkCli('codex');
  }),
  'cli-login': async () => {
    const id = aiChoice;
    if (id === 'antigravity') {
      await run('cli-login', async () => {
        const r = await api('antigravity-login', { mode: 'auto' });
        setCliState('antigravity', { loggedIn: Boolean(r.loggedIn), login: r.login });
        if (r.loggedIn) await checkCli('antigravity', true);
      });
      if (cli.antigravity?.login?.phase === 'code') $('agy-login-code')?.focus();
      return;
    }
    try { await api(`${CLI[id].api}-login`); setCliState(id, { waiting: true }); render(); } catch (e) { toast('bad', esc(e.message)); }
  },
  'agy-login-code-mode': async () => {
    await run('agy-login-code-mode', async () => {
      const r = await api('antigravity-login', { mode: 'code' });
      setCliState('antigravity', { loggedIn: Boolean(r.loggedIn), login: r.login });
    });
    if (cli.antigravity?.login?.phase === 'code') $('agy-login-code')?.focus();
  },
  'agy-login-submit': async () => {
    const code = $('agy-login-code')?.value || '';
    let submitted = false;
    await run('agy-login-submit', async () => {
      try {
        const r = await api('antigravity-login-code', { code });
        submitted = true;
        if ($('agy-login-code')) $('agy-login-code').value = '';
        setCliState('antigravity', { loggedIn: Boolean(r.loggedIn), login: r.login });
        await checkCli('antigravity', true);
      } catch (e) {
        await checkCli('antigravity', true);
        throw e;
      }
    });
    if (!submitted) $('agy-login-code')?.focus();
  },
  'agy-login-cancel': () => run('agy-login-cancel', async () => {
    const r = await api('antigravity-login-cancel');
    setCliState('antigravity', { login: r.login });
  }),
  knowledge: () => api('knowledge').catch((e) => toast('bad', esc(e.message))),
  updateCheck: () => run('updateCheck', async () => {
    const r = await api('update-check');
    toast('ok', ['available', 'ready'].includes(r.status) ? t('toast.updAvailable', { v: esc(r.latest) }) : r.status === 'latest' ? t('toast.updLatest') : esc(r.error || t('upd.error')));
  }),
  update: () => run('update', async () => {
    const before = status.version;
    await api('update-install');
    // The new version closes this one and starts again: wait for it, then reload.
    endScreen(t('upd.restartTitle'), t('upd.restartText'));
    const started = Date.now();
    const poll = async () => {
      try {
        const s = await (await fetch('/api/status')).json();
        if (s.version && s.version !== before) return location.reload();
      } catch { /* restarting */ }
      if (Date.now() - started > 90000) document.querySelector('p').textContent = t('upd.slowText');
      setTimeout(poll, 1500);
    };
    setTimeout(poll, 3000);
  }),
  // The dashboard's "Update the TTS voice" notice: one Windows prompt.
  voiceUpdate: () => run('voiceUpdate', async () => {
    try {
      const r = await api('voice-install');
      toast(r.wowRunning ? 'warn' : 'ok', `<b>${t(r.wowRunning ? 'voice.onRestart' : 'voice.onOk')}</b><br>${t(r.wowRunning ? 'voice.onRestartText' : 'voice.onOkText')}`, 10000);
    } catch (e) {
      toast('bad', `<b>${t('voice.onFail')}</b><br>${esc(e.message)}. ${t('dash.voiceUpdateFail')}`, 10000);
    }
    await checkVoice();
  }),
  readerRestart: () => run('readerRestart', async () => {
    await api('reader-restart');
    toast('ok', t('dash.chRestartDone'));
    await refresh(true);
  }),
  guide: () => run('guide', async () => {
    const r = await api('guide-check');
    toast('ok', r.updated ? t('toast.guideUpdated') : t('toast.guideLatest'));
  }),
  gameDbRefresh: () => run('gameDbRefresh', async () => {
    const r = await api('game-db-refresh');
    if (r?.indexed && r.build) toast('ok', t('toast.gameDbUpdated', { build: esc(String(r.build)) }));
    else toast('warn', t('toast.gameDbFailed'));
  }),
  wizard: () => openWizard('welcome'),
  quit: async () => {
    if (!(await confirmBox(t('quit.title'), t('quit.text'), t('dash.quit')))) return;
    await api('quit').catch(() => {});
    endScreen(t('quit.endTitle'), t('quit.endText'));
  },
  uninstall: async () => {
    if (!(await confirmBox(t('uninstall.title'), t('uninstall.text'), t('dash.uninstall'), true))) return;
    await api('uninstall').catch(() => {});
    endScreen(t('uninstall.endTitle'), t('uninstall.endText'));
  },
};

function endScreen(title, text) {
  stopped = true;
  document.body.innerHTML = `<div style="height:100%;display:grid;place-items:center;text-align:center;padding:24px">
    <div><h1 style="font-size:24px;margin-bottom:8px">${title}</h1><p style="color:var(--muted)">${text}</p></div></div>`;
}

// ---------------------------------------------------------------------------
// Data refresh
// ---------------------------------------------------------------------------
let stopped = false;
const cliInFlight = {};
const cliEpoch = {};
function setCliState(id, patch) {
  cliEpoch[id] = (cliEpoch[id] || 0) + 1;
  cli[id] = { ...(cli[id] || {}), ...patch };
}
function checkCli(id, fresh = false) {
  if (cliInFlight[id]) {
    if (!fresh) return cliInFlight[id];
    return cliInFlight[id].then(() => checkCli(id, false));
  }
  const epoch = cliEpoch[id] || 0;
  return (cliInFlight[id] = (async () => {
    const prev = JSON.stringify(cli[id]);
    let next;
    try {
      next = await api(`${CLI[id].api}-status`);
      if (cli[id]?.waiting && !(next.installed && next.loggedIn)) next.waiting = true;
    } catch { next = { installed: false, loggedIn: false }; }
    if ((cliEpoch[id] || 0) !== epoch) return;
    cli[id] = next;
    // Codex not in the usual places: search the PC once, without being asked.
    if (id === 'codex' && !next.installed && next.search?.status === 'idle' && !codexAutoSearched) {
      codexAutoSearched = true;
      api('codex-search').then(() => checkCli('codex')).catch(() => {});
    }
    if (mode === 'wizard' && step === 'ai' && JSON.stringify(next) !== prev) render();
  })().finally(() => { delete cliInFlight[id]; }));
}
let codexAutoSearched = false;
setInterval(() => {
  const onAiPage = (mode === 'wizard' && step === 'ai') || (mode === 'dash' && view === 'settings' && settingsCat === 'ai');
  if (!stopped && onAiPage && CLI[aiChoice] && !(cli[aiChoice]?.installed && cli[aiChoice]?.loggedIn)) checkCli(aiChoice);
}, 3000);

async function checkVoice() {
  try { voice = await api('voice-status'); } catch { voice = { supported: false, active: false }; }
}

// Polls the app every 2 s. The wizard is only redrawn when something it shows
// changed (new questions alone don't redraw it, so typing is never disturbed).
let lastWizardKey = '';
const wizardKey = () => JSON.stringify([{ ...status, events: null }, voice, cli, busyAction, step, aiChoice, aiTest?.state, voiceChoice, lang]);
async function refresh(force = false) {
  if (stopped) return;
  try {
    status = await api('status');
  } catch {
    $('chip').className = 'chip bad';
    $('chip-text').textContent = t('chip.down');
    return;
  }
  // The app says which language to use (when it knows); a change redraws everything.
  if (status.platform && (status.platform === 'darwin') !== isMacUI) {
    isMacUI = status.platform === 'darwin';
    lastWizardKey = '';
    if (LANGS.includes(status.lang)) setLang(status.lang);
  }
  if (LANGS.includes(status.lang) && status.lang !== lang) setLang(status.lang);
  if (!mode) {
    mode = setupComplete() ? 'dash' : 'wizard';
    if (mode === 'wizard') {
      // Start at the first step that is not done (or the welcome on a fresh install).
      const first = visibleSteps().find((s) => !['welcome', 'voice', 'done'].includes(s.id) && !isDone[s.id]());
      step = isDone.game() ? first.id : 'welcome';
      if (step === 'ai') checkCli(CLI[status.ai.preset] ? status.ai.preset : 'claude-code');
    }
  }
  if (mode === 'wizard' && !force && wizardKey() === lastWizardKey) return;
  render();
}

// Closing the window: the app decides (ask / keep running / quit). A reload
// sends this too, but the app waits and sees the page come back.
window.addEventListener('pagehide', () => {
  // Native windows (the Mac app, the Windows WebView2 host) tell the app
  // themselves when they close.
  if (stopped || window.__faicNative) return;
  try { fetch('/api/window-closed', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json', 'x-forever-ai-companion': '1' }, body: JSON.stringify({ page: PAGE_ID }) }); } catch { /* closing */ }
});

(async () => {
  await checkVoice();
  await refresh();
  setInterval(refresh, 2000);
  setInterval(checkVoice, 15000);
})();
