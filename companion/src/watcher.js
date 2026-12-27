// Receives Forever AI Companion requests from the game, asks the AI, and delivers the
// answer back to the addon.
//
// Requests arrive as a strip of cells drawn by the addon. They are read
//  - straight from the screen (screen-reader.js), the normal way; or
//  - from screenshots in WoW's Screenshots folder (older addon versions).
import fs from 'node:fs';
import path from 'node:path';
import { PROACTIVE_KINDS, env, wowPaths } from './config.js';
import { decodeImage } from './image.js';
import { GridUnreadableError, decodeGrid } from './grid.js';
import { publishInbox, resetSignals, ringSignal } from './inbox.js';
import { buildMessages, buildSystem, cleanAnswer, loadKnowledge, plainAnswer, playerLang } from './prompt.js';
import { guideFreshness } from './guide.js';
import { ask, askWithRetries, canSearch, supportsContextTools, supportsLookupTools, usesClientWebSearch } from './providers.js';
import { contextServer, lookupToolsServer } from './context-tools.js';
import { loadPrices, rememberNames } from './ah-store.js';
import { openGameDb, startGameDbRefresh } from './game-db.js';
import { hydrateContext } from './hydrate.js';
import { loadSession, rememberTurn } from './session.js';
import { loadState, saveState } from './state.js';
import { loadContextCache, resolveContext, saveContextCache } from './context-cache.js';
import { startScreenReader } from './screen-reader.js';
import { probeReport, startProbeMonitor } from './probe.js';
import { startVoiceInbox } from './voice-inbox.js';
import { runInLang, t } from './i18n.js';

const SCREENSHOT_RE = /^WoWScrnShot_.*\.(png|tga|jpe?g)$/i;

export function parseRequest(payload) {
  const req = JSON.parse(payload.toString('utf8'));
  if (!req || typeof req.id !== 'string' || typeof req.question !== 'string') {
    throw new Error('Request without id or question');
  }
  return req;
}

// Reads one screenshot. Returns the parsed request or null if it is a normal screenshot.
export function readRequest(file) {
  if (/\.jpe?g$/i.test(file)) return null;
  const payload = decodeGrid(decodeImage(fs.readFileSync(file), file));
  return payload ? parseRequest(payload) : null;
}

export async function handleRequest(req, {
  cfg, paths, state, system, save = saveState, log = () => {}, onEvent = () => {},
  contextCache = {}, saveCache = () => {}, probeMonitor = null, topics = null,
}) {
  if (state.processed.includes(req.id)) return null;
  state.processed.push(req.id);

  if (req.resetSignals) {
    resetSignals(paths, cfg);
    state.nextSig = 1;
  }
  state.nextSig = Math.max(state.nextSig, Number(req.sig) || 1);

  // Fill in the sections the addon skipped because they did not change.
  const sentNow = Object.keys(req.context || {});
  const missing = resolveContext(req, contextCache);
  saveCache(contextCache);
  const extra = {};
  if (missing.length) {
    log(`Missing from the cache: ${missing.join(', ')}. Asking the addon to resend everything.`);
    extra.resync = Math.floor(Date.now() / 1000);
  }

  // Which moments are on is decided in the game (Options → AddOns). The app
  // only refuses a kind it does not know. The game removes a skipped tip.
  if (req.proactive !== undefined && !PROACTIVE_KINDS.includes(req.proactive?.kind)) {
    log(`Proactive tip dropped (${req.proactive?.kind ?? '?'} is not a known moment).`);
    state.answers.push({ id: req.id, ok: false, answer: '', skipped: true });
    publishInbox(paths, cfg, state.answers, extra);
    if (state.nextSig <= cfg.signals) {
      ringSignal(paths, state.nextSig);
      state.nextSig++;
    }
    save(state);
    return null;
  }

  // Why the addon could not read some sections: for the log, not for the AI.
  // Dropped before the context snapshot is built so the tools never serve it.
  const diagnostics = req.context?.diagnostics;
  if (diagnostics !== undefined) delete req.context.diagnostics;

  // Open the local SQLite game database (CASC DB2 + QuestieDB) read-only for
  // this question, hydrate compact Wire v3 tuples, and advertise the indexed
  // build (or 0 when unavailable) so the addon stays in sync.
  const gameDb = openGameDb(env.dataDir);
  if (gameDb) {
    const dbMeta = gameDb.meta();
    extra.dbBuild = dbMeta.build ? (Number(dbMeta.build) || dbMeta.build) : 0;
  } else {
    extra.dbBuild = 0;
  }
  if (req.context) {
    req.context = hydrateContext(req.context, gameDb);
  }

  // Providers with the character data tools on pull the heavy sections (and
  // local DB / price lookups) with tools, including proactive tips so they can
  // inspect completed quests and recipes accurately. Built after resolveContext
  // + hydrateContext, so the snapshot holds the complete context.
  const gated = !req.probeStart && !req.probe && supportsContextTools(cfg);
  const clientWebSearch = !req.probeStart && !req.probe && usesClientWebSearch(cfg);
  const lookupOnly = !req.probeStart && !req.probe && !gated && supportsLookupTools(cfg);
  // The price database the player's other addon keeps knows items by number only.
  // Every question carries names, so each one teaches the app a few more, whatever
  // provider it is answered by.
  if (req.context) rememberNames(req.context, { dataDir: env.dataDir });
  const prices = gated ? loadPrices({ wowDir: paths.wowDir, dataDir: env.dataDir, log }) : null;
  const dataPlane = gated
    ? contextServer(req, { topics, prices, priceDataDir: env.dataDir, gameDb, gameDbPath: gameDb?.file ?? null, webSearch: clientWebSearch })
    : lookupOnly
    ? lookupToolsServer(req, { webSearch: clientWebSearch })
    : null;
  if (dataPlane) {
    const serve = dataPlane.call.bind(dataPlane);
    dataPlane.call = (name, args) => {
      onEvent({ type: 'tool', id: req.id, tool: name });
      return serve(name, args);
    };
  }
  // Session replay rides the same gate for player chats (proactive tips stand alone).
  if (gated && !req.proactive) req.session = loadSession(state, req);
  if (!req.probeStart && !req.probe) {
    log(gated
      ? `Context tools on (plus Warcraft Wiki, glossary${clientWebSearch ? ', web search' : ''}): the question carries only the core; the rest is one tool call away.`
      : lookupOnly
      ? `Reference lookup tools on (Warcraft Wiki, glossary${clientWebSearch ? ', web search' : ''}): character data stays inline.`
      : `Context tools off (${cfg.contextTools === true ? `the "${cfg.provider}" provider cannot serve tools` : 'switch is off in the app window'}): the question carries the full character data.`);
  }

  const ch = req.context?.character || {};
  const who = `${ch.name ?? '?'} (${ch.class ?? '?'} ${ch.level ?? '?'})` +
    (req.chat?.title ? ` · chat «${req.chat.title}»` : '');
  log(`Question from ${who}${req.assistant ? ` for ${req.assistant}` : ''}: ${req.question}`);
  if (req.context && typeof req.context === 'object') {
    log(`Secciones enviadas: ${sentNow.filter((k) => k !== 'diagnostics').join(', ') || '(ninguna)'}` +
      ` · sin cambios: ${Object.keys(req.same || {}).join(', ') || '(ninguna)'}`);
    if (diagnostics) {
      log(`Sections with errors in the game: ${JSON.stringify(diagnostics)}`);
    }
  }
  onEvent({ type: 'question', id: req.id, who, chat: req.chat?.title || null, question: req.question });
  const onThink = (seconds) => onEvent({ type: 'think', id: req.id, seconds });
  const started = Date.now();
  let answer;
  try {
    // Channel probe: answered by the app itself, not by the AI. The addon
    // first asks the app to start watching the game's files (probeStart).
    const { text, model, usage } = req.probeStart && probeMonitor
      ? (probeMonitor.activate(), {
        text: runInLang(playerLang({ lang: req.lang, client: req.context?.client }), () => t('probeRecording')), model: 'prueba de canales',
      })
      : req.probe && probeMonitor
      ? { ...(await probeReport(req.probe, probeMonitor)), model: 'prueba de canales' }
      : await runInLang(playerLang({ lang: req.lang, client: req.context?.client }), () =>
        askWithRetries(
          () => ask(
            cfg,
            typeof system === 'function' ? system(req, { dataPlane }) : system,
            buildMessages(req, { contextTools: gated, manifest: dataPlane?.manifest?.() ?? null }),
            req,
            dataPlane,
            {
              onThink,
              fallbackSystem: dataPlane && typeof system === 'function' ? () => system(req, { dataPlane: null, forceNoSearch: true }) : undefined,
              onToolsFallback: (msg) => log(`Provider rejected tools (${msg.slice(0, 120)}); retrying with inline context.`),
            },
          ),
          {
            retries: cfg.providerRetries,
            onRetry: (e, attempt, delay) => log(`Provider failed (attempt ${attempt}): ${e.message} — retrying in ${Math.round(delay / 1000)} s`),
          },
        ));
    answer = { id: req.id, ok: true, answer: cleanAnswer(text) || t('emptyAnswer'), model };
    // Tokens the answer used, shown in the game under the answer.
    if (usage) answer.tokens = { i: usage.input, c: usage.cached, o: usage.output };
    const spent = usage ? `, ${usage.input + usage.output} tokens (${usage.input} read, ${usage.cached} cached, ${usage.output} written)` : '';
    log(`Respuesta (${model}, ${((Date.now() - started) / 1000).toFixed(1)} s${spent}):\n${answer.answer}`);
  } catch (e) {
    answer = { id: req.id, ok: false, answer: `Error: ${e.message}` };
    log(`Error: ${e.message}`);
  } finally {
    gameDb?.close();
  }
  if (dataPlane) {
    const used = dataPlane.stats();
    if (used.calls) log(`Context tools: ${used.calls} call(s), ${(used.bytes / 1024).toFixed(1)} KB served.`);
  }
  if (gated && !req.proactive && answer.ok && answer.answer) {
    rememberTurn(state, req, req.question, answer.answer);
  }
  onEvent({ type: 'answer', id: req.id, who, question: req.question, ok: answer.ok,
    answer: plainAnswer(answer.answer, playerLang({ lang: req.lang, client: req.context?.client })), tokens: answer.tokens || null });

  state.answers.push(answer);
  publishInbox(paths, cfg, state.answers, extra);
  if (state.nextSig <= cfg.signals) {
    ringSignal(paths, state.nextSig);
    state.nextSig++;
  }
  save(state);
  return answer;
}

// Starts listening. Returns { stop() }.
// guides: { current() -> newest Forever guide, onPatch() -> look for a newer one }.
// state: the app hands its one state object through a restart. An answer the
// previous watcher is still processing then appends to it, instead of saving
// an outdated copy over the new watcher's newer one.
export function startWatcher({ cfg, wowDir, log = () => {}, onEvent = () => {}, onDbReady = () => {}, screenReader = true, guides = null, state: shared = null }) {
  const paths = wowPaths(wowDir);
  fs.mkdirSync(paths.screenshots, { recursive: true });
  const state = shared ?? loadState();
  // The personality depends on the assistant the player picked (req.assistant).
  const knowledge = loadKnowledge();
  const system = (req, { dataPlane = null, forceNoSearch = false } = {}) => {
    const client = req.context?.client || null;
    const guide = guides?.current();
    // The game was patched after the guide: fetch a newer guide for next time
    // (this answer already tells the AI to double-check).
    if (guide && guideFreshness(guide, { client }).gameNewer) guides.onPatch();
    const topics = guides?.topics?.();
    const useTools = Boolean(dataPlane && !dataPlane.lookupOnly) || (!req.probeStart && !req.probe && supportsContextTools(cfg) && dataPlane === undefined);
    const hasWikiTools = !forceNoSearch && Boolean(dataPlane?.hasWikiTools);
    return buildSystem(knowledge, req.assistant, {
      canSearch: forceNoSearch ? false : canSearch(cfg), hasWikiTools, client, lang: req.lang,
      question: req.question, context: req.context, proactive: req.proactive, ...(guide ? { guide } : {}), ...(topics ? { topics } : {}),
      // Same gate handleRequest applies: with the tools on, the question's JSON
      // carries only the core sections, and the tools section sits with the
      // static instructions before the guides so it caches cleanly.
      contextTools: useTools,
      toolsSection: dataPlane ? dataPlane.systemSection() : null,
    });
  };
  const contextCache = loadContextCache();
  // Idle until the addon starts a channel test (see probe.js).
  const probeMonitor = startProbeMonitor({ wowDir, log });

  // One request at a time, whatever the source.
  let queue = Promise.resolve();
  // A counter, not a flag: with two requests queued, the first one's end would clear a
  // boolean while the second is still being answered, and the index refresh below would
  // start its walk mid-question.
  let pending = 0;
  const enqueue = (req) => {
    pending++;
    queue = queue
      .then(() => handleRequest(req, {
        cfg, paths, state, system, log, onEvent, contextCache, saveCache: saveContextCache, probeMonitor,
        topics: guides?.topics?.() ?? null,
      }))
      .catch((e) => log(`Error: ${e.message}`))
      .finally(() => { pending--; });
    return queue;
  };

  // Refresh the unified local game database (CASC DB2s + QuestieDB) in a
  // background child process while idle so questions and the 3-second beacon
  // heartbeat never stall on a multi-second archive walk.
  const gameDbRefresher = startGameDbRefresh({
    wowDir: paths.wowDir,
    dataDir: env.dataDir,
    log,
    isBusy: () => pending > 0,
    onDone: onDbReady,
  });

  // A request we saw but could not read: tell the addon so the question
  // shows an error instead of "thinking..." forever.
  const reportFailure = (message) => {
    state.failure = { at: Math.floor(Date.now() / 1000), message };
    publishInbox(paths, cfg, state.answers, { failedAt: state.failure.at, failMessage: message });
    if (state.nextSig <= cfg.signals) {
      ringSignal(paths, state.nextSig);
      state.nextSig++;
    }
    saveState(state);
    onEvent({ type: 'problem', message });
  };

  // Strip read from the screen.
  const doneSeqs = new Set();
  let readerUp = null; // null until the first READY or the third failure
  let readerReason = null;
  let lastChannel = null;
  const reader = screenReader
    ? startScreenReader({
      log,
      onStatus: (s) => { readerUp = s.up; readerReason = s.reason || null; },
      onFrame: (img) => {
        if (doneSeqs.has(img.seq)) return;
        let payload;
        try {
          payload = decodeGrid(img);
        } catch (e) {
          if (e instanceof GridUnreadableError && img.attempt >= 3) {
            doneSeqs.add(img.seq);
            log(`Franja ilegible: ${e.message}`);
            reportFailure(t('unreadableScreen'));
          }
          return;
        }
        if (!payload) return;
        doneSeqs.add(img.seq);
        lastChannel = 'strip';
        try {
          enqueue(parseRequest(payload));
        } catch (e) {
          log(`Invalid request: ${e.message}`);
        }
      },
    })
    : null;

  // Invisible channel: the silent Windows voice.
  const voice = startVoiceInbox({
    log,
    onPayload: (payload) => {
      try {
        lastChannel = 'voice';
        enqueue(parseRequest(payload));
      } catch (e) {
        log(`Invalid voice request: ${e.message}`);
      }
    },
  });

  // Screenshots (older addon versions).
  const seen = new Set();
  const sizes = new Map();
  let polling = false;
  const poll = async () => {
    if (polling) return;
    polling = true;
    try {
      for (const name of fs.readdirSync(paths.screenshots)) {
        if (!SCREENSHOT_RE.test(name) || seen.has(name)) continue;
        const file = path.join(paths.screenshots, name);
        let size;
        try { size = fs.statSync(file).size; } catch { continue; }
        if (size === 0 || sizes.get(name) !== size) { sizes.set(name, size); continue; }
        sizes.delete(name);
        let req;
        try {
          req = readRequest(file);
        } catch (e) {
          log(`Captura ${name}: ${e.message}`);
          seen.add(name);
          if (e instanceof GridUnreadableError) {
            fs.rmSync(file, { force: true });
            reportFailure(e.message);
          }
          continue;
        }
        if (!req) { seen.add(name); continue; }
        fs.rmSync(file, { force: true });
        lastChannel = 'screenshot';
        await enqueue(req);
      }
    } catch (e) {
      log(`Error: ${e.message}`);
    } finally {
      polling = false;
    }
  };
  const timer = setInterval(poll, cfg.pollMs);
  poll();

  return {
    readerStatus: () => (reader ? { up: readerUp, reason: readerReason } : null),
    lastChannel: () => lastChannel,
    gameDbRefreshing: () => gameDbRefresher.isRefreshing(),
    refreshGameDb: (opts) => gameDbRefresher.refresh(opts),
    stop: () => {
      clearInterval(timer);
      gameDbRefresher.stop();
      if (reader) reader.stop();
      probeMonitor.stop();
      voice.stop();
    },
  };
}
