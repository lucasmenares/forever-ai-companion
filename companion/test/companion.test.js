// Companion side: install into a fake WoW folder, process a screenshot
// request with the "echo" provider, and check what the addon would load.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, wowPaths, applyPreset, DEFAULTS, merge, normalizeBaseUrl } from '../src/config.js';
import { install } from '../src/install.js';
import { handleRequest, readRequest } from '../src/watcher.js';
import { buildMessages, buildSystem, cleanAnswer, flattenPrompt, LENGTH_REMINDER, MAX_PROMPT_TURNS } from '../src/prompt.js';
import { anthropicWebTools, ask, canSearch, openaiUsage, sweepSandbox } from '../src/providers.js';
import { claudeCodeArgs } from '../src/providers.js';
import { shellQuote } from '../src/codex.js';
import { t } from '../src/i18n.js';
import { luaString as toLuaString } from '../src/inbox.js';
import { encodePNG, renderGrid, runLua } from './helpers.js';

function tempWow() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faic-wow-'));
  fs.mkdirSync(path.join(dir, 'Interface', 'AddOns'), { recursive: true });
  return dir;
}

test('install creates addon, slots and empty signal files', () => {
  const cfg = { ...loadConfig(path.join(os.tmpdir(), 'no-config.json')), wowDir: tempWow(), slots: 3, signals: 5 };
  const p = install(cfg, { log: () => {}, resetState: false });
  assert.ok(fs.existsSync(path.join(p.addonDir, 'ForeverAICompanion.toc')));
  assert.equal(fs.statSync(p.signal(1)).size, 0);
  assert.ok(fs.statSync(p.okSignal).size > 44);
  const toc = fs.readFileSync(path.join(p.slotDir(3), 'ForeverAICompanion_S03.toc'), 'utf8');
  assert.match(toc, /## LoadOnDemand: 1/);
  assert.match(toc, /## Interface: 16001/);
});

test('screenshot request -> answer in every slot + signal rung', async () => {
  const cfg = { ...loadConfig(path.join(os.tmpdir(), 'no-config.json')), wowDir: tempWow(), slots: 3, signals: 5, provider: 'echo' };
  const p = install(cfg, { log: () => {}, resetState: false });

  // The addon builds the request (real Lua) and "takes the screenshot".
  const out = runLua(`
    local json = ns.Json.Encode({ v = 1, id = "abc123", sig = 2, lang = "es", question = "¿Dónde estoy?",
      context = { character = { name = "Thoradin", class = "Paladín", level = 24, race = "Enano" },
                  position = { zone = "Montañas de Alterac", x = 38.2, y = 46.7 } } })
    local W, H, cells = ns.Uplink.BuildGrid(ns.Uplink.Frame(json), 240)
    RESULT = W .. "," .. H .. "," .. table.concat(cells, ",")`);
  const [W, H, ...cells] = out.split(',').map(Number);
  const shot = path.join(p.screenshots, 'WoWScrnShot_111226_211500.png');
  fs.writeFileSync(shot, encodePNG(renderGrid(W, H, cells, { pitch: 6.2, noise: 5 })));

  const req = readRequest(shot);
  assert.equal(req.question, '¿Dónde estoy?');

  const state = { nextSig: 1, answers: [], processed: [] };
  const answer = await handleRequest(req, { cfg, paths: wowPaths(cfg.wowDir), state, system: buildSystem(''), save: () => {} });
  assert.ok(answer.ok);
  // The request came from a Spanish game client: the app answers in Spanish.
  assert.match(answer.answer, /Thoradin, Enano Paladín nivel 24/);
  assert.match(answer.answer, /Prueba de conexión OK/);

  // The addon asked for signal 2, so that one must now be playable.
  assert.equal(fs.statSync(p.signal(1)).size, 0);
  assert.ok(fs.statSync(p.signal(2)).size > 44);
  assert.equal(state.nextSig, 3);

  // Same request again (e.g. duplicate screenshot) is ignored.
  assert.equal(await handleRequest(req, { cfg, paths: wowPaths(cfg.wowDir), state, system: '', save: () => {} }), null);

  // What LoadAddOn would execute: Inbox.lua must be valid Lua with the answer.
  const inbox = fs.readFileSync(path.join(p.slotDir(2), 'Inbox.lua'), 'utf8');
  const result = runLua(`
    local chunk = assert(load(INBOX))
    chunk()
    local a = ForeverAICompanion_Inbox.answers[1]
    RESULT = a.id .. "|" .. tostring(a.ok) .. "|" .. a.answer`, { INBOX: inbox }, []);
  const [id, ok, text] = result.split('|');
  assert.equal(id, 'abc123');
  assert.equal(ok, 'true');
  assert.equal(text, answer.answer);
});

test('inbox escaping survives quotes, backslashes, newlines and accents', () => {
  const tricky = 'Dijo "hola" \\ y luego\nnueva línea ]] [[ --[[ ñandú\ttab';
  const out = runLua(`
    local chunk = assert(load(INBOX))
    chunk()
    RESULT = ForeverAICompanion_Inbox.answers[1].answer`,
  { INBOX: `ForeverAICompanion_Inbox = { answers = { { answer = ${toLuaString(tricky)} } } }` }, []);
  assert.equal(out, tricky);
});

test('cleanAnswer strips markdown and emoji for the WoW font', () => {
  const raw = '## Ruta\n**Minas de la Muerte** 🗡️ es tu mejor opción.\n* Ve a `Páramos de Poniente (42, 72)`\n\n\n\nSuerte';
  assert.equal(cleanAnswer(raw), 'Ruta\nMinas de la Muerte  es tu mejor opción.\n- Ve a Páramos de Poniente (42, 72)\n\nSuerte');
});

test('subscription mode runs Claude Code as a plain chat model', () => {
  const args = claudeCodeArgs({ model: 'sonnet', effort: 'low' }, 'C:\\tmp\\sys.txt', false);
  const at = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(at('--system-prompt-file'), 'C:\\tmp\\sys.txt');
  assert.ok(args.includes('--no-session-persistence'), 'nothing saved in ~/.claude/projects');
  assert.equal(at('--tools'), '', 'no tools');
  assert.equal(at('--setting-sources'), '', 'no user settings or CLAUDE.md');
  assert.ok(args.includes('--strict-mcp-config'));
  assert.equal(at('--model'), 'sonnet');
  assert.equal(at('--effort'), 'low');
  // Through cmd.exe (claude.cmd) the empty values must be quoted to survive.
  const viaShell = claudeCodeArgs({ model: 'default' }, 'x', true);
  assert.equal(viaShell[viaShell.indexOf('--tools') + 1], '""');
  assert.ok(!viaShell.includes('--model'), '"default" leaves the plan default');
  // The prompt sent on stdin no longer repeats the system prompt.
  assert.ok(!flattenPrompt(null, [{ role: 'user', content: 'hola' }]).startsWith('null'));
  // The model picked in the window reaches the provider.
  const cfg = applyPreset({ preset: 'claude-code', models: { 'claude-code': 'haiku' }, claudeCode: { bin: 'claude' } });
  assert.equal(cfg.provider, 'claude-code');
  assert.equal(cfg.claudeCode.model, 'haiku');
});

test('Claude Code file paths with spaces survive the Windows shell', () => {
  const sys = 'C:\\Users\\John Smith\\AppData\\Local\\Temp\\forever-ai-companion-cli\\system-1-2.txt';
  const mcp = 'C:\\Users\\John Smith\\AppData\\Local\\Temp\\forever-ai-companion-cli\\mcp-1-2.json';
  const args = claudeCodeArgs({ model: 'sonnet', extraArgs: ['--tag', 'my tag'] }, sys, true, { mcpConfig: mcp });
  const quoted = shellQuote(args);
  const at = (flag) => quoted[quoted.indexOf(flag) + 1];
  assert.equal(at('--system-prompt-file'), `"${sys}"`);
  assert.equal(at('--mcp-config'), `"${mcp}"`);
  assert.equal(at('--tag'), '"my tag"', 'user extraArgs quoted too');
  assert.equal(at('--tools'), '""', 'the quoted empty value passes through unchanged');
});

test('the startup sweep empties the CLI sandbox, files and folders', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faic-sandbox-'));
  fs.writeFileSync(path.join(dir, 'codex-answer-1-2.txt'), 'private answer');
  fs.mkdirSync(path.join(dir, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'nested', 'context-1-2.json'), '{}');
  sweepSandbox(dir);
  assert.deepEqual(fs.readdirSync(dir), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Grok: xAI with low reasoning effort, its reasoning tokens counted, out of credit told apart', async () => {
  const cfg = applyPreset({ preset: 'grok', keys: { grok: 'xai-test' }, timeoutMs: 5000 });
  assert.equal(cfg.provider, 'openai');
  assert.equal(cfg.openai.baseUrl, 'https://api.x.ai/v1');
  assert.equal(cfg.openai.model, 'grok-4.3');
  assert.equal(applyPreset({ preset: 'grok', models: { grok: 'grok-4.7' } }).openai.model, 'grok-4.7');
  // Each AI keeps its own reasoning; the OpenAI-compatible servers get none.
  assert.deepEqual(applyPreset({ ...cfg, preset: 'chatgpt' }).openai.params, { reasoning_effort: 'low' });
  assert.equal(applyPreset({ ...cfg, preset: 'openai' }).openai.params, null);
  const subs = { efforts: { 'claude-code': 'high', codex: 'medium', claude: 'medium' } };
  assert.equal(applyPreset({ ...subs, preset: 'claude-code', claudeCode: { effort: 'low' } }).claudeCode.effort, 'high');
  assert.equal(applyPreset({ ...subs, preset: 'codex', codex: { effort: 'low' } }).codex.effort, 'medium');
  assert.equal(applyPreset({ ...subs, preset: 'claude', anthropic: { effort: 'low' } }).anthropic.effort, 'medium');
  assert.equal(applyPreset({ preset: 'claude-code', claudeCode: { effort: 'low' } }).claudeCode.effort, 'low', 'recommended by default');
  // The player can choose more thinking; anything unknown falls back to low.
  assert.deepEqual(applyPreset({ preset: 'grok', efforts: { grok: 'high' } }).openai.params, { reasoning_effort: 'high' });
  assert.deepEqual(applyPreset({ preset: 'grok', efforts: { grok: 'xhigh' } }).openai.params, { reasoning_effort: 'low' });
  assert.deepEqual(applyPreset({ preset: 'gemini', efforts: { grok: 'high', gemini: 'medium' } }).openai.params, { reasoning_effort: 'medium' });

  const realFetch = globalThis.fetch;
  const calls = [];
  const reply = (status, body) => { globalThis.fetch = async (url, init) => { calls.push({ url, init }); return new Response(JSON.stringify(body), { status }); }; };
  try {
    // xAI's own example: completion_tokens leaves out the 94 reasoning tokens it bills.
    reply(200, { model: 'grok-4.3', choices: [{ message: { content: 'Hola' } }],
      usage: { prompt_tokens: 32, completion_tokens: 9, total_tokens: 135, prompt_tokens_details: { cached_tokens: 6 }, completion_tokens_details: { reasoning_tokens: 94 } } });
    const out = await ask(cfg, 'system', [{ role: 'user', content: 'hi' }]);
    assert.equal(out.text, 'Hola');
    assert.deepEqual(out.usage, { input: 32, cached: 6, output: 103 });
    assert.equal(calls[0].url, 'https://api.x.ai/v1/chat/completions');
    assert.equal(calls[0].init.headers.authorization, 'Bearer xai-test');
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.reasoning_effort, 'low');
    assert.equal(body.model, 'grok-4.3');

    reply(403, { code: 'forbidden', error: 'Your newly created team doesn\'t have any credits yet.' });
    await assert.rejects(ask(cfg, 's', []), { message: t('apiNoCredit') });
    reply(400, { error: 'Incorrect API key provided: xa***st.' });
    await assert.rejects(ask(cfg, 's', []), { message: t('badKey') });
    reply(429, { error: 'Too many requests' });
    await assert.rejects(ask(cfg, 's', []), { message: t('apiRateLimit') });
  } finally {
    globalThis.fetch = realFetch;
  }
  // Gemini: the current Flash by default, quick thinking; a retired model says so.
  const gem = applyPreset({ preset: 'gemini', keys: { gemini: 'AIza-test' }, timeoutMs: 5000 });
  assert.equal(gem.openai.model, 'gemini-4-hydrogen');
  assert.deepEqual(gem.openai.params, { reasoning_effort: 'low' });
  try {
    reply(404, [{ error: { code: 404, message: 'This model models/gemini-2.5-flash is no longer available to new users.' } }]);
    await assert.rejects(ask({ ...gem, openai: { ...gem.openai, model: 'gemini-2.5-flash' } }, 's', []), { message: t('modelGone', { model: 'gemini-2.5-flash' }) });
    // Overloaded (503): tried again, and answered on the retry.
    let n = 0;
    globalThis.fetch = async () => (++n === 1 ? new Response('{"error":{"code":503,"message":"The model is overloaded."}}', { status: 503 })
      : new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 }));
    assert.equal((await ask({ ...gem, busyRetryMs: [1, 1] }, 's', [])).text, 'ok');
    assert.equal(n, 2);
    // Still overloaded after the retries: says so.
    reply(503, { error: { code: 503, message: 'The model is overloaded.' } });
    await assert.rejects(ask({ ...gem, busyRetryMs: [1, 1] }, 's', []), { message: t('apiBusy') });
  } finally {
    globalThis.fetch = realFetch;
  }
  // OpenAI already counts reasoning inside completion_tokens: unchanged.
  assert.deepEqual(openaiUsage({ prompt_tokens: 10, completion_tokens: 50, total_tokens: 60, completion_tokens_details: { reasoning_tokens: 40 } }), { input: 10, cached: 0, output: 50 });
});
test('a local server that is not running says where it tried instead of "fetch failed"', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError('fetch failed'); };
  try {
    const cfg = applyPreset({ preset: 'openai', bases: { openai: 'http://localhost:9231/v1' }, timeoutMs: 5000 });
    await assert.rejects(
      ask(cfg, 's', []),
      { message: t('apiUnreachable', { url: 'http://localhost:9231/v1/chat/completions' }) },
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});
test('the OpenAI-compatible preset: any server, editable address, ollama configs migrate', () => {
  // "localhost:1234/v1" gains its scheme, trailing slashes go, empty resets.
  assert.equal(normalizeBaseUrl(' localhost:1234/v1/ '), 'http://localhost:1234/v1');
  assert.equal(normalizeBaseUrl('https://openrouter.ai/api/v1'), 'https://openrouter.ai/api/v1');
  assert.equal(normalizeBaseUrl('   '), '');

  // The saved address (bases) wins over the preset default; empty resets to it.
  const cfg = applyPreset(merge(DEFAULTS, { preset: 'openai', bases: { openai: 'http://192.168.1.50:8080/v1' } }));
  assert.equal(cfg.provider, 'openai');
  assert.equal(cfg.openai.baseUrl, 'http://192.168.1.50:8080/v1');
  assert.equal(cfg.openai.model, 'llama3.2', 'the default endpoint is Ollama\'s, with its usual model');
  assert.equal(applyPreset(merge(DEFAULTS, { preset: 'openai' })).openai.baseUrl, 'http://localhost:11434/v1');
  assert.equal(applyPreset(merge(DEFAULTS, { preset: 'openai', bases: { openai: null } })).openai.baseUrl, 'http://localhost:11434/v1');

  // An old config with the Ollama card migrates: same endpoint, same model.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faic-cfg-'));
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ preset: 'ollama', models: { ollama: 'mistral' } }));
  const migrated = loadConfig(file);
  assert.equal(migrated.preset, 'openai');
  assert.equal(migrated.openai.baseUrl, 'http://localhost:11434/v1');
  assert.equal(migrated.openai.model, 'mistral');
  fs.rmSync(dir, { recursive: true, force: true });
});
test('contextTools is a boolean switch in the config', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faic-ct-'));
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ contextTools: true }));
  assert.equal(loadConfig(file).contextTools, true);
  fs.writeFileSync(file, JSON.stringify({ contextTools: false }));
  assert.equal(loadConfig(file).contextTools, false);
  fs.writeFileSync(file, JSON.stringify({}));
  assert.equal(loadConfig(file).contextTools, false, 'the default is off');
  fs.rmSync(dir, { recursive: true, force: true });
});
test('each assistant has its own personality over the same rules', () => {
  const fizzi = buildSystem('', 'fizzi');
  const rizzik = buildSystem('', 'rizzik');
  assert.match(fizzi, /Fizzi Sparkwrench/, 'English names by default');
  assert.match(rizzik, /Rizzik Fastfuse/);
  assert.ok(!rizzik.includes('Fizzi'), 'no mixing of personalities');
  for (const s of [fizzi, rizzik]) assert.match(s, /Answer format/);
  assert.match(buildSystem('', undefined), /Fizzi/, 'old addons without the field get Fizzi');
  assert.match(buildSystem('', '<script>'), /Fizzi/, 'unknown names are ignored');
  assert.match(buildSystem('Server fact', 'rizzik'), /Server knowledge[\s\S]*Server fact/);
  // Spanish players: Spanish names, and the AI is told the client is in Spanish.
  const es = buildSystem('', 'fizzi', { lang: 'es' });
  assert.match(es, /Fizzi Chispatuerca/);
  assert.match(es, /client is in Spanish/);
  assert.match(buildSystem('', 'rizzik', { client: { locale: 'esMX' } }), /Rizzik Bujíaveloz/, 'old addons: from the client locale');
  assert.match(fizzi, /client is in English/);
  // Byte: no character, no device fiction; it is simply told what it is.
  const byte = buildSystem('', 'byte');
  assert.match(byte, /You are Byte, an AI assistant/);
  assert.ok(!byte.includes('Fizzi') && !byte.includes('Rizzik'), 'no character fiction for Byte');
  assert.match(byte, /Answer format/, 'the same shared rules as the other assistants');
  assert.match(buildSystem('', 'byte', { lang: 'de' }), /You are Byte/, 'the same name in every language');
});
test('the data doc follows the character data tools: inline by default, pulled when on', () => {
  const inline = buildSystem('', 'fizzi');
  assert.match(inline, /Every question comes with a JSON of the character's state/);
  assert.ok(!inline.includes('only carries the core sections'), 'no tools: nothing about pulling');
  const pulled = buildSystem('', 'fizzi', { contextTools: true });
  assert.match(pulled, /only carries the core sections/, 'the JSON no longer carries the heavy sections');
  assert.match(pulled, /pull the sections you need/, 'so the doc points at the tools');
});
test('the AI knows WoW Forever and searches only when it can', () => {
  const withSearch = buildSystem('', 'fizzi', { canSearch: true });
  const without = buildSystem('', 'fizzi', { canSearch: false });
  assert.match(withSearch, /November 4, 2026/, 'explains Forever is newer than the model');
  assert.match(withSearch, /The Drowned City/, 'built-in Forever guide is included');
  assert.match(withSearch, /## Searching the internet/);
  assert.match(without, /You cannot search the internet/);
  assert.match(withSearch, /Never include links/);

  // Which providers search, and with what.
  assert.equal(canSearch({ provider: 'claude-code' }), true);
  assert.equal(canSearch({ provider: 'anthropic', webSearch: false }), false);
  assert.equal(canSearch({ provider: 'openai' }), true);
  assert.equal(canSearch({ provider: 'openai', webSearch: false }), false);
  assert.equal(canSearch({ provider: 'echo' }), false);
  assert.deepEqual(anthropicWebTools('claude-opus-5-5').map((t) => t.type), ['web_search_20260209', 'web_fetch_20260209']);
  assert.deepEqual(anthropicWebTools('claude-haiku-5-5').map((t) => t.type), ['web_search_20250305']);

  // Subscription: only web tools, allowed without asking.
  const args = claudeCodeArgs({ model: 'sonnet' }, 'x', false, { webSearch: true });
  assert.equal(args[args.indexOf('--tools') + 1], 'WebSearch,WebFetch');
  assert.equal(args[args.indexOf('--allowedTools') + 1], 'WebSearch,WebFetch');
});

test('answers never carry links or source lists (the game cannot open them)', () => {
  const raw = 'La entrada está en Tuercespina (21, 28), según [Warcraft Tavern](https://www.warcrafttavern.com/forever/guides/x/).\n\nFuentes:\n- [Guía](https://example.com)';
  const out = cleanAnswer(raw);
  assert.equal(out, 'La entrada está en Tuercespina (21, 28), según Warcraft Tavern.');
  assert.equal(cleanAnswer('Mira https://wowhead.com/quest=70 para más.'), 'Mira  para más.'.replace('  ', ' '));
  // Single-asterisk italics and markdown tables are also cleaned for WoW FontString.
  assert.equal(cleanAnswer('Use *Aimed Shot* first.\n| Stat | Value |\n| --- | --- |\n| Agi | 12 |'), 'Use Aimed Shot first.\n- Stat: Value\n- Agi: 12');
  // Unicode arrows & math symbols missing from WoW's FRIZQT__.TTF are mapped to ASCII.
  assert.equal(cleanAnswer('MH → OH (≈+4%, hit ≥ 9%, crit ≤ 30%, −2 sta, A ↔ B, x ≠ y)'), 'MH -> OH (~+4%, hit >= 9%, crit <= 30%, -2 sta, A <-> B, x != y)');
});

test('prompt consistency: no coordinate/tool contradictions, cache-friendly order, and message framing', () => {
  const inlineSys = buildSystem('Custom rule', 'fizzi', { lang: 'en', contextTools: false });
  assert.doesNotMatch(inlineSys, /For locations use "Zone \(x, y\)"/, 'no contradiction with {{way:...}}');
  assert.doesNotMatch(inlineSys, /\bget_spells\b|\bget_macros\b|\binspect_items\b|\bcompare_gear\b/, 'no tool names leaked when tools are off');
  assert.match(inlineSys, /## Source priority/);

  const toolSys = buildSystem('Custom rule', 'fizzi', {
    lang: 'en', contextTools: true, toolsSection: '## Character data tools\n- get_gear: equipped gear.',
    question: 'Where is the Hall of Thanes?',
  });
  assert.doesNotMatch(toolSys, /If a section is missing, the game did not provide it/, 'no misleading missing-section rule when tools are on');
  assert.match(toolSys, /Call compare_gear/);
  // Static prefix (toolsSection, base guide, Server knowledge) comes BEFORE dynamic per-question topics.
  assert.ok(toolSys.indexOf('## Character data tools') < toolSys.indexOf('## WoW Forever base guide'));
  assert.ok(toolSys.indexOf('## Server knowledge') < toolSys.indexOf('## WoW Forever details for this question'));

  // Long chat replay is capped at MAX_PROMPT_TURNS to avoid stale-state bleed.
  const longTurns = Array.from({ length: 20 }, (_, i) => ({ q: `q${i}`, a: `a${i}` }));
  const msgs = buildMessages({ question: 'now?', session: longTurns, context: { character: { name: 'S' } } });
  assert.equal(msgs.length, MAX_PROMPT_TURNS * 2 + 1);
  assert.equal(msgs[0].content, `q${20 - MAX_PROMPT_TURNS}`);

  // Open windows / linkedItems are promoted right after character/position in inline JSON.
  const ordered = buildMessages({
    question: 'buy?',
    context: { character: { name: 'S' }, quests: [{ id: 1 }], gear: [{ slot: 'head' }], screen: { merchant: { npc: 'Bob' } } },
  }).at(-1).content;
  assert.ok(ordered.indexOf('"screen"') < ordered.indexOf('"quests"'));

  // Proactive tips omit LENGTH_REMINDER so it doesn't conflict with 2-5 bullets.
  const tip = buildMessages({ question: 'Level 10', proactive: { kind: 'level' }, context: { character: { name: 'S' } } });
  assert.ok(!tip[0].content.includes(LENGTH_REMINDER));
});