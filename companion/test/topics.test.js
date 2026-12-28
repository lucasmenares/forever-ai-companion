import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  TOPICS_FILE, currentGuide, normalizeText, parseTopics, rankTopicSections, selectTopics, startGuideUpdates, topicsUrl,
} from '../src/guide.js';
import { buildSystem } from '../src/prompt.js';

const TOPICS_TOML = [
  'date = "2026-11-15"',
  'gameVersion = "1.60.1"',
  '',
  '[[sections]]',
  'id = "riding"',
  'title = "Riding and mounts"',
  'keywords = ["mount", "riding", "montura", "equitacion", "apprentice riding"]',
  "body = '''",
  '- Level 40: 100 gold.',
  "'''",
  '',
  '[[sections]]',
  'id = "drowned-city"',
  'title = "The Drowned City"',
  'keywords = ["drowned city", "ciudad anegada", "i\'lalai", "stranglethorn", "tuercespina"]',
  "body = '''",
  '- Levels 35-42, entrance west of Stranglethorn Vale.',
  "'''",
  '',
  '[[sections]]',
  'id = "hall-of-thanes"',
  'title = "Hall of Thanes"',
  'keywords = ["hall of thanes", "ironforge", "forjaz"]',
  "body = '''",
  '- Levels 13-18.',
  "'''",
  '',
  '[[sections]]',
  'id = "calendar"',
  'title = "Calendar"',
  'keywords = ["patch notes", "roadmap"]',
  'always = true',
  "body = '''",
  '- Raids open December 9, 2026.',
  "'''",
].join('\n');
const topics = parseTopics(TOPICS_TOML);

test('topic sections and their keywords', () => {
  assert.ok(topics, 'the fixture parses');
  assert.deepEqual(topics.sections.map((x) => x.title), ['Riding and mounts', 'The Drowned City', 'Hall of Thanes', 'Calendar']);
  assert.ok(topics.sections[1].keywords.includes(' ciudad anegada '));
  assert.equal(topics.sections.find((s) => s.id === 'calendar').always, true);
  assert.equal(topics.sections[0].always, false);
  assert.equal(normalizeText('¿Dónde está La Ciudad Anegada?'), ' donde esta la ciudad anegada ');
  assert.equal(topicsUrl('https://x.test/companion/knowledge-builtin/wow-forever.md'), 'https://x.test/companion/knowledge-builtin/wow-forever-topics.toml');
});

test('the word "always" in a question cannot rank a section: it is a flag, never a keyword', () => {
  const calendar = topics.sections.find((s) => s.id === 'calendar');
  assert.ok(!calendar.keywords.some((k) => k.includes('always')), 'the flag never lands in the keyword list');
  const ranked = rankTopicSections(topics.sections, 'Do buffs always expire at logout?');
  assert.ok(!ranked.some((x) => x.s.id === 'calendar'), 'an unrelated question does not bonus the always-section');
});

test('a topics file that is not exactly right is rejected whole', () => {
  assert.equal(parseTopics('nope = 1'), null, 'not TOML with our fields');
  assert.equal(parseTopics('date = "2026-11-15"'), null, 'no sections');
  assert.equal(parseTopics(TOPICS_TOML.replace('id = "calendar"', 'id = "riding"')), null, 'duplicate ids');
  assert.equal(parseTopics(TOPICS_TOML.replace('title = "Calendar"', '')), null, 'a section without a title');
  assert.equal(parseTopics(TOPICS_TOML.replace('keywords = ["hall of thanes", "ironforge", "forjaz"]', 'keywords = "ironforge"')), null, 'keywords must be a list');
});

test('a question gets its sections (Spanish or English), plus the "always" ones', () => {
  const es = selectTopics(topics, { question: '¿Dónde está la entrada de La Ciudad Anegada?' });
  assert.match(es, /### The Drowned City/);
  assert.match(es, /### Calendar/);
  assert.doesNotMatch(es, /Riding|Hall of Thanes/);

  const en = selectTopics(topics, { question: 'how much is the mount?' });
  assert.match(en, /### Riding and mounts/);
  assert.doesNotMatch(en, /Drowned/);
});

test('an item or NPC named in the question finds the section that mentions it', () => {
  const dalaran = [
    '',
    '[[sections]]',
    'id = "city-of-dalaran"',
    'title = "City of Dalaran"',
    'keywords = ["dalaran"]',
    "body = '''",
    '- Fel Ancient: Blightleaf Rope, Felbough Arm, Garb of Fallen Felbark.',
    "'''",
  ].join('\n');
  const withLoot = parseTopics(TOPICS_TOML + dalaran);
  const picked = selectTopics(withLoot, { question: '¿Dónde consigo el Felbough Arm?' });
  assert.match(picked, /### City of Dalaran/);
  assert.doesNotMatch(selectTopics(withLoot, { question: '¿Dónde consigo un arma?' }), /City of Dalaran/, 'single common words are not names');
});

test('the player\'s zone helps, the budget is respected', () => {
  const ctx = { position: { zone: 'Stranglethorn Vale' } };
  assert.match(selectTopics(topics, { question: 'what dungeon is near?', context: ctx }), /Drowned City/);
  const tiny = selectTopics(topics, { question: 'mount and drowned city', budget: 120 });
  assert.ok(tiny.length <= 120);
});

test('the prompt includes only the picked topic sections', () => {
  const system = buildSystem('', 'fizzi', { topics, question: 'Where is the Hall of Thanes?' });
  assert.match(system, /## WoW Forever details for this question \(reviewed 2026-11-15/);
  assert.match(system, /Levels 13-18/);
  assert.doesNotMatch(system, /Levels 35-42/);
  const none = buildSystem('', 'fizzi', { topics: null, question: 'Where is the Hall of Thanes?' });
  assert.doesNotMatch(none, /details for this question/);
});

test('the topics file is downloaded and kept like the base guide, with its larger size limit', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wwcp-topics-'));
  const big = [
    'date = "2099-01-01"',
    'gameVersion = "1.61.0"',
    'build = 71500',
    '',
    '[[sections]]',
    'id = "facts"',
    'title = "Facts"',
    'keywords = ["fact"]',
    "body = '''",
    'Forever facts. '.repeat(20000),
    "'''",
    '',
    '[[sections]]',
    'id = "more-facts"',
    'title = "More facts"',
    "body = '''",
    '- More Forever facts.',
    "'''",
  ].join('\n');
  assert.ok(Buffer.byteLength(big) > 200 * 1024, 'bigger than the base guide may be');
  const fetchImpl = async () => new Response(big, { status: 200 });
  const u = startGuideUpdates({ url: 'https://example.test/wow-forever-topics.toml', dir, file: TOPICS_FILE, fetchImpl, intervalMs: 1e9 });
  assert.equal(await u.check('manual'), true);
  u.stop();
  assert.equal(currentGuide(dir, TOPICS_FILE).meta.date, '2099-01-01');
  assert.equal(currentGuide(dir, TOPICS_FILE).sections.length, 2);
  assert.notEqual(currentGuide(dir).meta.date, '2099-01-01', 'the base guide is untouched');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the AI searches Forever guides with its own tools, and never says where a fact came from', () => {
  const withSearch = buildSystem('', 'fizzi', { canSearch: true });
  assert.match(withSearch, /wowhead\.com\/forever\/guide/);
  assert.match(withSearch, /warcrafttavern\.com\/forever/);
  assert.doesNotMatch(withSearch, /wow_lookup|game database/i, 'no app-side lookups');
  // Examples match the player's client language without cross-language leakage.
  assert.match(buildSystem('', 'fizzi', { canSearch: false, lang: 'en' }), /according to the data/);
  assert.doesNotMatch(buildSystem('', 'fizzi', { canSearch: false, lang: 'en' }), /según los datos|Leotardos de cuero/);
  assert.match(buildSystem('', 'fizzi', { canSearch: false, lang: 'es' }), /según los datos/);
  assert.match(buildSystem('', 'fizzi', { canSearch: false, lang: 'de' }), /laut den Daten/);
});

test('contextTools mode avoids around-only topic flooding and German stop words are filtered', () => {
  const ctx = { position: { zone: 'Ironforge' }, character: { class: 'Hunter' } };
  // With contextTools on, unrelated questions do not pull Ironforge/Hall of Thanes just from location.
  const quiet = selectTopics(topics, { question: 'What should I sell from my bags?', context: ctx, contextTools: true });
  assert.doesNotMatch(quiet, /Hall of Thanes/);
  assert.match(quiet, /Calendar/, 'always sections still appear');
  // Direct query matches still come through with contextTools on.
  const direct = selectTopics(topics, { question: 'Where is Hall of Thanes?', context: ctx, contextTools: true });
  assert.match(direct, /Hall of Thanes/);
});
