// The WoW Forever base guide the AI reads before answering.
//
// A copy ships inside the app (knowledge-builtin/wow-forever.md), but Forever
// keeps changing, so the app also downloads the published guide every few
// hours and keeps the newest one on disk. Every guide starts with a small
// header:
//   ---
//   date: 2026-11-13           (when it was last reviewed)
//   gameVersion: 1.60.1        (game version it describes)
//   build: 70938               (game build it describes)
//   ---
// (The first guides used Spanish keys "fecha" and "versionJuego": still accepted.)
// The detailed topics ship next to it (knowledge-builtin/wow-forever-topics.toml,
// read by parseTopics, picked per question by selectTopics).
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { foreverGuide } from './assets.js';
import { expandQueryWithGlossary } from './glossary.js';

export const GUIDE_FILE = 'wow-forever.md';
// Detailed topics (dungeons, zones, classes, professions...): too long to send
// whole, so each question gets only its relevant sections (selectTopics).
export const TOPICS_FILE = 'wow-forever-topics.toml';
const MAX_BYTES = 200 * 1024;
export const TOPICS_MAX_BYTES = 600 * 1024;
const MIN_BODY = 1000;
// Older than this, the AI must double-check facts that may have changed.
export const STALE_DAYS = 21;
// Characters of topic sections per question (~6k tokens inline; tighter when
// get_guide_topic is available on demand so weaker models aren't flooded).
export const TOPICS_BUDGET = 24000;
export const TOPICS_BUDGET_TOOLS = 8000;

// The topics file is published next to the base guide.
export const topicsUrl = (guideUrl) => (guideUrl ? guideUrl.replace(/[^/]+$/, TOPICS_FILE) : null);

// { meta: { date, gameVersion, build }, body } or null if it isn't a guide.
export function parseGuide(text) {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(String(text || ''));
  if (!m) return null;
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^\s*([A-Za-z]+)\s*:\s*(.*?)\s*$/.exec(line);
    if (kv) meta[kv[1]] = kv[2];
  }
  meta.date = meta.date || meta.fecha;
  meta.gameVersion = meta.gameVersion || meta.versionJuego;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(meta.date || '')) return null;
  meta.build = meta.build ? Number(meta.build) || null : null;
  return { meta, body: m[2].trim() };
}

// Rejects anything that isn't clearly an updated Forever guide: the text goes
// straight to the AI, so a wrong page or an error page must never replace it.
export function validGuide(text, { maxBytes = MAX_BYTES } = {}) {
  if (Buffer.byteLength(String(text || '')) > maxBytes) return null;
  const g = parseGuide(text);
  if (!g || g.body.length < MIN_BODY || !/World of Warcraft: Forever/.test(g.body)) return null;
  return g;
}

// The detailed topics file (wow-forever-topics.toml): { meta, sections }, with
// one { id, title, keywords, always, text, plain } per [[sections]] entry.
// keywords are the normalized ranking form; text is what the AI is shown.
// One missing, malformed or duplicated field rejects the whole file: it comes
// off the network straight into the prompt.
export function parseTopics(text) {
  let doc;
  try { doc = parseToml(String(text || '')); } catch { return null; }
  const date = typeof doc.date === 'string' ? doc.date : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  if (!Array.isArray(doc.sections) || !doc.sections.length) return null;
  const sections = [];
  const ids = new Set();
  for (const s of doc.sections) {
    const id = typeof s?.id === 'string' ? s.id.trim() : '';
    const title = typeof s?.title === 'string' ? s.title.trim() : '';
    // A Windows checkout carries CRLF inside ''' ''' bodies; the AI should see
    // the same bytes from every platform.
    const body = typeof s?.body === 'string' ? s.body.replace(/\r\n/g, '\n').trim() : '';
    if (!id || !title || !body || ids.has(id)) return null;
    ids.add(id);
    if (s.keywords !== undefined && (!Array.isArray(s.keywords) || s.keywords.some((k) => typeof k !== 'string'))) return null;
    const raw = s.keywords || [];
    const keywords = raw.map(normalizeText).filter((k) => k.trim().length >= 2); // "xp", "bg"
    const sectionText = `### ${title}\n${raw.length ? `keywords: ${raw.join(', ')}\n` : ''}${body}`;
    sections.push({ id, title, keywords, always: s.always === true, text: sectionText, plain: normalizeText(sectionText) });
  }
  return {
    meta: { date, gameVersion: typeof doc.gameVersion === 'string' ? doc.gameVersion : null, build: Number(doc.build) || null },
    sections,
  };
}

// Guards a downloaded topics file the way validGuide guards the base guide.
export function validTopics(text, { maxBytes = TOPICS_MAX_BYTES } = {}) {
  if (Buffer.byteLength(String(text || '')) > maxBytes) return null;
  const t = parseTopics(text);
  if (!t || t.sections.length < 2 || t.sections.reduce((n, s) => n + s.text.length, 0) < MIN_BODY) return null;
  return t;
}

const newer = (a, b) => (!b || a.meta.date > b.meta.date ? a : b);

// The newest of: the downloaded guide, the one inside this app.
export function currentGuide(dir, file = GUIDE_FILE) {
  const isTopics = file === TOPICS_FILE;
  const builtin = isTopics ? parseTopics(foreverGuide(file)) : parseGuide(foreverGuide(file));
  let downloaded = null;
  try {
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    downloaded = isTopics ? validTopics(text) : validGuide(text);
  } catch { /* none yet */ }
  if (downloaded) downloaded.source = 'descargada';
  if (builtin) builtin.source = 'incluida';
  return downloaded ? newer(downloaded, builtin) : builtin;
}

const daysBetween = (a, b) => Math.floor((Date.parse(b) - Date.parse(a)) / 86400000);

// "November 13, 2026"
export function longDate(iso) {
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const [y, mo, d] = iso.split('-').map(Number);
  return `${months[mo - 1]} ${d}, ${y}`;
}

const localIso = (now) => {
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

// How fresh the guide is compared with today and with the player's game.
export function guideFreshness(guide, { now = new Date(), client = null } = {}) {
  const today = localIso(now);
  const age = guide ? daysBetween(guide.meta.date, today) : null;
  const gameBuild = Number(client?.build) || null;
  const gameNewer = Boolean(guide?.meta.build && gameBuild && gameBuild > guide.meta.build);
  return { today, age, gameBuild, gameVersion: client?.version || null, gameNewer, stale: age !== null && age > STALE_DAYS };
}

// Prompt section: today's date, the guide's date and whether the game changed since.
export function freshnessSection(guide, opts = {}) {
  const f = guideFreshness(guide, opts);
  const lines = [`## Date and version\nToday is ${longDate(f.today)}. Use this date for everything that depends on the calendar (raids, events, patches): what the guide announces for a date that has passed has already happened.`];
  if (guide) {
    const ver = guide.meta.gameVersion ? ` for game version ${guide.meta.gameVersion}${guide.meta.build ? ` (build ${guide.meta.build})` : ''}` : '';
    lines.push(`The WoW Forever base guide was last reviewed on ${longDate(guide.meta.date)}${ver}.`);
  }
  if (f.gameVersion) lines.push(`The player has version ${f.gameVersion}${f.gameBuild ? ` (build ${f.gameBuild})` : ''}.`);
  if (f.gameNewer || f.stale) {
    const why = f.gameNewer ? 'Blizzard updated the game after the guide' : `the guide is ${f.age} days old`;
    lines.push(`Warning: ${why}, so there may be changes it doesn't include. For facts that change with patches (levels, loot, rewards, class tuning, dates, events), the most recent information wins: if you can search the internet, check before stating them; if not, say they may have changed.`);
  } else {
    lines.push('If the internet shows something more recent that contradicts the guide, the most recent information wins.');
  }
  return lines.join('\n');
}

// Downloads the published guide now and then. Keeps it only if it is valid and
// newer than what the app already has. Returns { check(reason), stop() }.
export function startGuideUpdates({ url, dir, file = GUIDE_FILE, log = () => {}, intervalMs = 6 * 3600000, fetchImpl = fetch, onUpdate = () => {} }) {
  if (!url) return { check: async () => false, stop() {} };
  const etagFile = path.join(dir, `${file}.etag`);
  let busy = null;
  let lastAt = 0;

  async function download() {
    const headers = {};
    try { headers['if-none-match'] = fs.readFileSync(etagFile, 'utf8'); } catch { /* first time */ }
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(20000) });
    if (res.status === 304) return false;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    const guide = file === TOPICS_FILE ? validTopics(text) : validGuide(text);
    if (!guide) throw new Error('the downloaded file is not a valid guide');
    const have = currentGuide(dir, file);
    if (have && guide.meta.date <= have.meta.date) return false;
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `${file}.tmp`);
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, path.join(dir, file));
    const etag = res.headers.get('etag');
    if (etag) fs.writeFileSync(etagFile, etag);
    log(`WoW Forever ${file === TOPICS_FILE ? 'topics' : 'guide'} updated (${guide.meta.date}).`);
    onUpdate(guide);
    return true;
  }

  // reason "patch": the game is newer than the guide; at most every 30 minutes.
  function check(reason = 'timer') {
    if (busy) return busy;
    if (reason === 'patch' && Date.now() - lastAt < 30 * 60000) return Promise.resolve(false);
    lastAt = Date.now();
    busy = download()
      .catch((e) => { log(`Could not update the WoW Forever ${file === TOPICS_FILE ? 'topics' : 'guide'}: ${e.message}`); return false; })
      .finally(() => { busy = null; });
    return busy;
  }

  const first = setTimeout(() => check('start'), file === GUIDE_FILE ? 5000 : 15000);
  const timer = setInterval(() => check('timer'), intervalMs);
  timer.unref?.();
  first.unref?.();
  return { check, stop() { clearTimeout(first); clearInterval(timer); } };
}

// --- Picking the topic sections for a question --------------------------------

// "¿Dónde está La Ciudad Anegada?" -> " donde esta la ciudad anegada "
export function normalizeText(s) {
  return ` ${String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim()} `;
}

const STOP = new Set([
  'the', 'and', 'for', 'with', 'from', 'what', 'where', 'this', 'that', 'have', 'should', 'would',
  'que', 'como', 'donde', 'para', 'por', 'los', 'las', 'del', 'una', 'uno', 'con', 'este', 'esta',
  'der', 'die', 'das', 'und', 'ich', 'mit', 'fur', 'was', 'wie', 'mein', 'meine', 'eine', 'einen',
  'nicht', 'ist', 'kann', 'soll', 'oder', 'aus', 'von', 'bei', 'den', 'dem', 'des', 'sich', 'auch',
  'noch', 'jetzt', 'hier', 'wohin', 'wofur', 'welche', 'welcher', 'welches',
  'wow', 'forever',
]);

// Score how well `query` (a question or a topic lookup) matches each section:
// its title, keywords and body text. `around` is normalized text like the
// player's zone, race or class, giving weak keyword hints. Returns the
// sections with any match, best first: [{ s, i, score, queryScore }].
export function rankTopicSections(sections, query, around = '', context = null) {
  const expanded = expandQueryWithGlossary(query, context);
  const q = normalizeText(expanded);
  const rawTitleQ = normalizeText(query).trim();
  const titleQ = q.trim();
  const words = titleQ.split(' ').filter(Boolean);
  const qWords = new Set(words.filter((w) => w.length > 3 && !STOP.has(w)));
  // Names in the query (an item, an NPC, a quest: "felbough arm", "hemet
  // nesingwary") found anywhere in a section's text, not just its keywords.
  const names = new Set();
  for (let n = 2; n <= 4; n++) {
    for (let i = 0; i + n <= words.length; i++) {
      const gram = words.slice(i, i + n);
      if (STOP.has(gram[0]) || STOP.has(gram[n - 1]) || gram.some((w) => w.length < 3)) continue;
      if (gram.join(' ').length >= 8) names.add(` ${gram.join(' ')} `);
    }
  }
  return sections
    .map((s, i) => {
      let queryScore = 0;
      let aroundScore = 0;
      const title = normalizeText(s.title).trim();
      if (title && rawTitleQ && (title.includes(rawTitleQ) || rawTitleQ.includes(title))) queryScore += 8;
      else if (title && titleQ && (title.includes(titleQ) || titleQ.includes(title))) queryScore += 8;
      for (const k of s.keywords) {
        const kw = k.trim();
        if (q.includes(k)) queryScore += kw.includes(' ') ? 4 : 3;
        else if (around.includes(k)) aroundScore += 1;
        else if (rawTitleQ.length >= 4 && kw.split(' ').some((w) => w.startsWith(rawTitleQ))) queryScore += 2;
      }
      for (const w of title.split(' ')) if (qWords.has(w)) queryScore += 1;
      if (rawTitleQ.length >= 4 && s.plain.includes(normalizeText(query))) queryScore += 3;
      let named = 0;
      for (const name of names) if (s.plain.includes(name)) named++;
      queryScore += Math.min(named, 3) * 3;
      const score = queryScore + aroundScore;
      return { s, i, score, queryScore };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i);
}

// The sections that match the question best (and the player's zone, race and
// class a little), within `budget` characters. When contextTools is on, only
// direct query matches (+ always sections) are inlined within a tighter budget,
// leaving other topics to `get_guide_topic` so irrelevant sections don't dilute
// weaker models' attention.
export function selectTopics(topics, { question = '', context = null, budget, contextTools = false } = {}) {
  const sections = topics?.sections || [];
  if (!sections.length) return '';
  const maxBudget = budget ?? (contextTools ? TOPICS_BUDGET_TOOLS : TOPICS_BUDGET);
  const ch = context?.character || {};
  const pos = context?.position || {};
  const around = normalizeText([pos.zone, pos.subzone, ch.race, ch.raceToken, ch.class, context?.pet?.family]
    .filter(Boolean).join(' | '));
  const picked = [];
  const pickedSet = new Set();
  let used = 0;
  const take = (s, cap = maxBudget) => {
    if (pickedSet.has(s) || used + s.text.length > cap) return false;
    picked.push(s);
    pickedSet.add(s);
    used += s.text.length;
    return true;
  };
  sections.filter((s) => s.always).forEach((s) => take(s));
  const ranked = rankTopicSections(sections, question, around, context);
  const direct = ranked.filter((x) => x.queryScore > 0);
  direct.forEach((x) => take(x.s));
  // Weak context-only hints (player's zone/class/race): cap tightly so
  // unrelated questions aren't flooded with 20 KB of distractor sections.
  if (!contextTools && direct.length === 0) {
    let aroundAdded = 0;
    for (const x of ranked) {
      if (x.queryScore > 0) continue;
      if (aroundAdded >= 2) break;
      if (take(x.s, Math.min(maxBudget, used + 4000))) aroundAdded++;
    }
  }
  // Keep the guide's order so related sections read together.
  return picked.sort((a, b) => sections.indexOf(a) - sections.indexOf(b)).map((s) => s.text).join('\n\n');
}
