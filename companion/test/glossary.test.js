import test from 'node:test';
import assert from 'node:assert/strict';
import { expandQueryWithGlossary, formatGlossaryNote, matchGlossaryTerms } from '../src/glossary.js';
import { selectTopics, validTopics } from '../src/guide.js';
import { foreverGuide } from '../src/assets.js';
import { buildMessages } from '../src/prompt.js';

test('glossary matches WoW dungeons, zones, raids and gameplay shorthand', () => {
  const hits = matchGlossaryTerms('What order are the ST statues and can I PP in ZF GY?');
  const terms = hits.map((h) => h.term);
  assert.ok(terms.includes('ST'));
  assert.ok(terms.includes('PP'));
  assert.ok(terms.includes('ZF'));
  assert.ok(terms.includes('GY'));
  assert.match(hits.find((h) => h.term === 'GY').meaning, /Zul'Farrak Graveyard/);
});

test('glossary avoids false positives on common EN/ES/DE words', () => {
  const hits = matchGlossaryTerms('If I go de la casa ab morgen, ah it is hot with a dot on my Felbough Arm.');
  assert.deepEqual(hits, []);
});

test('glossary supports case-sensitive and context-aware matching for ambiguous terms', () => {
  assert.ok(matchGlossaryTerms('Fly to IF bank').some((h) => h.term === 'IF'));
  assert.ok(!matchGlossaryTerms('if I fly to the bank').some((h) => h.term === 'IF'));

  assert.ok(matchGlossaryTerms('Should I DE this green?').some((h) => h.term === 'DE'));
  assert.ok(!matchGlossaryTerms('¿Dónde está el mapa de la zona?').some((h) => h.term === 'DE'));

  assert.ok(matchGlossaryTerms('How do I get into HoT?').some((h) => h.term === 'HoT'));
  assert.ok(matchGlossaryTerms('Where is the hot dungeon entrance?').some((h) => h.term === 'HoT'));

  const lowDm = matchGlossaryTerms('Should I run DM?', { character: { level: 20 } });
  assert.match(lowDm[0].meaning, /^The Deadmines/);
  const highDm = matchGlossaryTerms('Should I run DM?', { character: { level: 58 } });
  assert.match(highDm[0].meaning, /^Dire Maul/);
});

test('multi-word shorthand claims its span without duplicating sub-terms', () => {
  const hits = matchGlossaryTerms('What level for SM GY and Strat UD?');
  const terms = hits.map((h) => h.term);
  assert.ok(terms.includes('SM GY'));
  assert.ok(terms.includes('Strat UD'));
  assert.ok(!terms.includes('SM'));
  assert.ok(!terms.includes('GY'));
  assert.ok(!terms.includes('Strat'));
});

test('expandQueryWithGlossary and formatGlossaryNote enrich prompts only when needed', () => {
  assert.match(expandQueryWithGlossary('ST statues'), /Sunken Temple/);
  assert.equal(formatGlossaryNote('Where is Mankrik wife?'), '');

  const msgs = buildMessages({
    question: 'What order for ST statues?',
    context: { character: { name: 'Rogue', level: 52 } },
  });
  assert.match(msgs.at(-1).content, /WoW shorthand in this question: ST = Sunken Temple/);

  const plainMsgs = buildMessages({
    question: 'Where should I quest next?',
    context: { character: { name: 'Rogue', level: 52 } },
  });
  assert.doesNotMatch(plainMsgs.at(-1).content, /WoW shorthand in this question/);
});

test('builtin wow-forever-topics.toml validates and answers Classic + Forever tribal knowledge via shorthand', () => {
  const raw = foreverGuide('wow-forever-topics.toml');
  const topics = validTopics(raw);
  assert.ok(topics, 'wow-forever-topics.toml must pass validTopics()');

  const st = selectTopics(topics, { question: 'what order do I click the ST statues?' });
  assert.match(st, /South \(S\)/);
  assert.match(st, /Northeast \(NE\)/);

  const zf = selectTopics(topics, { question: 'how do I PP through ZF GY for gold?' });
  assert.match(zf, /Zul'Farrak/);
  assert.match(zf, /Shallow Graves/i);

  const lp = selectTopics(topics, { question: 'where do I level LP from 170 to 250?' });
  assert.match(lp, /Angor Fortress/);
  assert.match(lp, /Slag Pit/);
});
