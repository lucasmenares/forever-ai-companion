// The context data plane and the inline-policy fork in buildMessages.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMessages, CORE_SECTIONS, coreContext, LENGTH_REMINDER } from '../src/prompt.js';
import { buildSnapshot, buildSystemSection, contextServer, anthropicTools, openaiTools, TOOL_DEFS, TOOL_NAMES, TOOL_SECTIONS } from '../src/context-tools.js';
import { parseTopics } from '../src/guide.js';
import { supportsContextTools } from '../src/providers.js';

const daysAgoAt = (now, n) => {
  const d = new Date(now.getTime() - n * 86400000);
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const fixtureReq = (over = {}) => ({
  id: 'r1',
  charKey: 'Sharp-Forever',
  lang: 'en',
  question: 'What can I craft?',
  history: [{ q: 'hi', a: 'hello' }],
  context: {
    character: { name: 'Sharp', class: 'Hunter', level: 24 },
    position: { zone: 'Duskwood', x: 44, y: 2 },
    quests: [{ id: 1, title: 'Wolves' }],
    questRewards: [{ id: 1, xp: 500, items: [{ itemId: 12, name: 'Sharp Sword' }] }],
    gear: [{ slot: 'MainHand', name: 'Sharp Sword' }],
    skills: [{ name: 'Bows', level: 150, cap: 180 }],
    inventory: [{ name: 'Wool', count: 20 }],
    gearInBags: [{ name: 'Worn Shortsword', equipSlot: 'INVTYPE_MAINHAND', itemId: 25 }],
    stacks: [{ name: 'Linen Cloth', count: 4, quality: 'common', type: 'Tela' }],
    bank: { seenAt: daysAgoAt(new Date('2026-12-04T12:00:00'), 3), items: [{ name: 'Copper Ore', count: 5 }] },
    professions: [{ name: 'Leatherworking', level: 150 }],
    knownRecipes: [{ profession: 'Leatherworking', recipes: [] }],
    pet: { name: 'Fang', level: 23, family: 'Wolf' },
    reputations: [{ name: 'Stormwind', standing: 'Friendly' }],
    currencies: [{ name: 'Copper', count: 100 }],
    lockouts: [],
    spells: [{ tab: 'Beast Mastery', spells: ['Growl'] }],
    actionBars: [{ bar: 1, slots: ['Growl'] }],
    spellsNotOnBars: [],
    macros: [
      { name: 'FAIC Burst', icon: 'Spell_Holy_HolySmite', body: '#showtooltip\n/cast Growl', scope: 'account', keybinding: '1' },
      { name: 'Pet Attack', icon: 'Ability_Hunter_Pet_Bite', body: '/petattack', scope: 'char' },
    ],
    beastTraining: { seenAt: daysAgoAt(new Date('2026-12-04T12:00:00'), 1), abilities: [{ name: 'Bite' }] },
    stable: { seenAt: daysAgoAt(new Date('2026-12-04T12:00:00'), 9), pets: [{ name: 'Sleepy' }] },
    knownFlightPaths: ['Stormwind', 'Ironforge'],
    recentlyCompletedQuests: [{ id: 99, title: 'Done Deal' }],
  },
  ...over,
});

const NOW = new Date('2026-12-04T12:00:00');
const server = (req = fixtureReq(), over = {}) => contextServer(req, { now: NOW, ...over });

const TOPICS = parseTopics(`date = "2026-11-15"
gameVersion = "1.60.1"
build = 70938

[[sections]]
id = "wailing-caverns"
title = "The Wailing Caverns (es: Cuevos de los Lamentos)"
keywords = ["wailing caverns", "wc", "cuevos de los lamentos"]
body = '''
- Level 17-24. Entrance in the Barrens.
'''

[[sections]]
id = "gnomeregan"
title = "Gnomeregan"
keywords = ["gnomeregan", "gnomer"]
body = '''
- Level 29-38.
'''`);

test('tool defs: one per serving tool plus discovery, guide, prices and game DB tools, all valid', () => {
  assert.deepEqual([...TOOL_NAMES].sort(), [
    'check_quest_eligibility', 'compare_gear', 'find_recipes', 'get_bank', 'get_context_index', 'get_gear',
    'get_guide_topic', 'get_inventory', 'get_macros', 'get_pet', 'get_prices',
    'get_professions', 'get_quests', 'get_reputation', 'get_spells', 'get_travel',
    'inspect_items', 'inspect_quest',
  ]);
  // get_prices is the one tool that does not serve a section the game sent: it
  // answers from the price store the app read from disk (see ah-store.js).
  assert.equal(TOOL_SECTIONS.get_prices, undefined);
  for (const d of TOOL_DEFS) {
    assert.ok(d.name && d.description && d.summary, `${d.name}: name, description and summary`);
    assert.equal(d.parameters.type, 'object');
  }
  assert.deepEqual(TOOL_DEFS.filter((d) => d.parameters.required).map((d) => d.name), ['get_guide_topic']);
  assert.deepEqual(anthropicTools().map((t) => t.name), TOOL_NAMES);
  assert.ok(anthropicTools()[0].input_schema.type === 'object');
  assert.deepEqual(openaiTools().map((t) => t.function.name), TOOL_NAMES);
  assert.ok(openaiTools()[0].function.parameters.type === 'object');
});

test('snapshot: full sections plus exactly the inline core', () => {
  const snap = buildSnapshot(fixtureReq());
  assert.equal(snap.charKey, 'Sharp-Forever');
  assert.equal(snap.reqId, 'r1');
  assert.equal(snap.lang, 'en');
  assert.deepEqual(Object.keys(snap.inlineCore).sort(), ['character', 'position']);
  assert.equal(snap.sections.quests.length, 1);
  assert.equal(snap.history, undefined, 'chat history lives in the session log, not the snapshot');
  const empty = buildSnapshot({ id: 'r2' });
  assert.deepEqual(empty.sections, {});
  assert.deepEqual(empty.inlineCore, {});
});

test('sections come back with a staleness line and one JSON object', async () => {
  const text = await server().call('get_quests');
  const [header, json] = text.split('\n');
  assert.equal(header, 'quests: read at question time; questRewards: read at question time; recentlyCompletedQuests: read at question time');
  const data = JSON.parse(json);
  assert.equal(data.quests[0].title, 'Wolves');
  assert.equal(data.recentlyCompletedQuests[0].title, 'Done Deal');
});

test('sections with seenAt say when they were last opened', async () => {
  const text = await server().call('get_bank');
  assert.match(text, /^bank: last opened 3 days ago\n\{/);
  const pet = await server().call('get_pet');
  assert.match(pet, /^pet: read at question time; beastTraining: last opened 1 day ago; stable: last opened 9 days ago\n/);
  // Sections whose entries carry their own seenAt (recipes) get the newest one.
  const req = fixtureReq();
  req.context.knownRecipes = [{ profession: 'Alchemy', seenAt: daysAgoAt(NOW, 2), recipes: [] }];
  assert.match(await server(req).call('get_professions'), /^professions: read at question time; knownRecipes: last opened 2 days ago\n/);
});

test('sections rehydrated from the cache are announced as possibly outdated', async () => {
  const req = fixtureReq({ staleResolved: ['bank', 'macros', 'knownRecipes'] });
  const index = await server(req).call('get_context_index');
  assert.match(index, /bank: [^(]+\(get_bank; possibly outdated: the game could not send a newer copy, last opened 3 days ago\)/);
  assert.match(index, /macros: [^(]+\(get_macros; possibly outdated: the game could not send a newer copy\)/);
  assert.match(index, /quests: [^(]+\(get_quests\)/, 'fresh sections say nothing about staleness');

  const bank = await server(req).call('get_bank');
  assert.match(bank, /^bank: possibly outdated, the game could not send a newer copy with this question \(last opened 3 days ago\)\n\{/);
  const macros = await server(req).call('get_macros');
  assert.match(macros, /^macros: possibly outdated, the game could not send a newer copy with this question\n/);
  // get_professions builds its own header: it marks stale sections there too.
  const prof = await server(req).call('get_professions');
  assert.match(prof, /knownRecipes: possibly outdated/);
});

test('buildMessages: the inline context names the stale sections', () => {
  const note = buildMessages(fixtureReq({ staleResolved: ['bank'] })).at(-1).content;
  assert.match(note, /may be out of date: bank/);
  assert.ok(!buildMessages(fixtureReq()).at(-1).content.includes('out of date'), 'nothing is noted without stale sections');
  // With the tools on the heavy sections are not inline: the tools say it instead.
  const forked = buildMessages(fixtureReq({ staleResolved: ['bank'] }), { contextTools: true }).at(-1).content;
  assert.ok(!forked.includes('out of date'));
});

test('each tool serves exactly its sections', async () => {
  const inv = await server().call('get_inventory');
  assert.deepEqual(Object.keys(JSON.parse(inv.split('\n')[1])).sort(), ['gearInBags', 'inventory', 'stacks'],
    'get_inventory serves only the bag sections, the new ones and the old name alike');
  const q3 = JSON.parse((await server().call('get_quests')).split('\n')[1]);
  assert.deepEqual(Object.keys(q3).sort(), ['questRewards', 'quests', 'recentlyCompletedQuests']);
  const gear = JSON.parse((await server().call('get_gear')).split('\n')[1]);
  assert.deepEqual(Object.keys(gear).sort(), ['gear', 'skills']);
  const travel = await server().call('get_travel');
  assert.deepEqual(JSON.parse(travel.split('\n')[1]).knownFlightPaths, ['Stormwind', 'Ironforge']);
  const rep = await server().call('get_reputation');
  assert.deepEqual(Object.keys(JSON.parse(rep.split('\n')[1])).sort(), ['currencies', 'lockouts', 'reputations']);
  const spells = await server().call('get_spells');
  assert.deepEqual(Object.keys(JSON.parse(spells.split('\n')[1])).sort(), ['actionBars', 'spells', 'spellsNotOnBars']);
});

test('item tools take a name filter: the model queries instead of dumping', async () => {
  const req = fixtureReq({ context: {
    character: { name: 'S' },
    inventory: [{ name: 'Wool Cloth', count: 20 }, { name: 'Copper Ore', count: 5 }, { name: 'Light Leather', count: 9 }],
    bank: { seenAt: daysAgoAt(NOW, 3), items: [{ name: 'Wool Cloth', count: 40 }, { name: 'Iron Ore', count: 12 }] },
  } });
  const s = server(req);

  const inv = await s.call('get_inventory', { filter: 'ore' });
  assert.match(inv, /^inventory: read at question time · 1 of 3 match "ore"\n/);
  assert.deepEqual(JSON.parse(inv.split('\n')[1]).inventory.map((e) => e.name), ['Copper Ore']);

  const bank = await s.call('get_bank', { filter: 'wool' });
  assert.match(bank, /^bank: last opened 3 days ago · 1 of 2 match "wool"\n/);
  const bankBody = JSON.parse(bank.split('\n')[1]);
  assert.deepEqual(bankBody.bank.items.map((e) => e.name), ['Wool Cloth']);
  assert.equal(bankBody.bank.seenAt, req.context.bank.seenAt, 'the staleness data survives the filter');

  const miss = await s.call('get_inventory', { filter: 'silithyst' });
  assert.match(miss, / · nothing matches "silithyst"$/);
  assert.ok(!miss.includes('{'), 'no data payload on a miss');

  // Without a filter the tool serves everything.
  const whole = JSON.parse((await s.call('get_inventory')).split('\n')[1]);
  assert.equal(whole.inventory.length, 3);

  // A filter on a tool without one is ignored, not applied half-way.
  const quests = await server().call('get_quests', { filter: 'wolves' });
  assert.equal(quests.split('\n').length, 2);
  assert.ok(!quests.includes('match'));
});

test('a keyed object is filtered entry by entry (no section sends this shape; kept defensively)', async () => {
  const req = fixtureReq({ context: {
    character: { name: 'S' },
    inventory: { 1234: { name: 'Wool Cloth', count: 20 }, 5678: { name: 'Copper Ore', count: 5 } },
  } });
  const inv = JSON.parse((await server(req).call('get_inventory', { filter: 'copper' })).split('\n')[1]);
  assert.deepEqual(inv.inventory, { 5678: { name: 'Copper Ore', count: 5 } });
});

test('get_macros: the full macro book, narrowable by name', async () => {
  const all = await server().call('get_macros');
  assert.match(all, /^macros: read at question time\n/);
  const body = JSON.parse(all.split('\n')[1]);
  assert.deepEqual(body.macros.map((m) => m.name), ['FAIC Burst', 'Pet Attack']);

  const one = await server().call('get_macros', { filter: 'burst' });
  assert.match(one, /^macros: read at question time · 1 of 2 match "burst"\n/);
  assert.deepEqual(JSON.parse(one.split('\n')[1]).macros.map((m) => m.name), ['FAIC Burst']);

  const none = await server().call('get_macros', { filter: 'zzz' });
  assert.match(none, / · nothing matches "zzz"$/);
});

test('a section the game did not provide says so instead of guessing', async () => {
  const req = fixtureReq({ context: { character: { name: 'Sharp' } } });
  const text = await server(req).call('get_pet');
  assert.match(text, /^pet, beastTraining and stable: not available right now/);
  assert.ok(!text.includes('{'));
});

test('get_context_index: only the pullable sections, with size, tool and freshness', async () => {
  const text = await server().call('get_context_index');
  assert.match(text, /quests: .* \(get_quests\)/);
  assert.match(text, /bank: .* \(get_bank; last opened 3 days ago\)/);
  assert.match(text, /knownFlightPaths: .* \(get_travel\)/);
  assert.ok(!/character:|position:|screen:/.test(text), 'inline sections are not listed: the model already sees them');
  assert.ok(!/already in your prompt/.test(text), 'no inline marker: the index advertises pulls, nothing else');
  assert.ok(!/Not available right now/.test(text), 'every tool section exists in the fixture');
  const tiny = await server(fixtureReq({ context: { character: { name: 'S' } } })).call('get_context_index');
  assert.match(tiny, /Not available right now \(the game did not provide them\): quests,/);
});

test('every section the addon can send is inline core or served by a tool', () => {
  // The addon's snapshot keys (Collect.lua sections + remembered + recent +
  // linkedItems + times; diagnostics is dropped by the app before the AI).
  // A new addon section missing here is invisible in auto mode: neither in the
  // question's JSON nor pullable — this test is what makes that impossible.
  const addonSections = new Set([
    'client', 'character', 'specialization', 'stats', 'gear', 'emptySlots', 'lowestDurabilityPct',
    'ammo', 'bags', 'gearInBags', 'stacks', 'inventory', 'position', 'quests', 'questRewards',
    'professions', 'skills', 'lockouts',
    'spells', 'actionBars', 'macros', 'buffs', 'debuffs', 'reputations', 'currencies', 'pet', 'group',
    'target', 'screen', 'recentErrors', 'recentDeaths', 'bank', 'knownFlightPaths',
    'recentlyCompletedQuests', 'knownRecipes', 'beastTraining', 'stable',
    'localTime', 'serverTime', 'linkedItems',
  ]);
  const covered = new Set([...CORE_SECTIONS, ...Object.values(TOOL_SECTIONS).flat()]);
  assert.deepEqual([...addonSections].filter((s) => !covered.has(s)), []);
});

test('unknown tools are named and cost nothing', async () => {
  const s = server();
  const text = await s.call('get_not_a_tool');
  assert.match(text, /^\[Unknown tool: get_not_a_tool\. Available: /);
  assert.deepEqual(s.stats(), { calls: 0, bytes: 0 });
});

test('every pull serves data, and the log keeps count', async () => {
  const s = server();
  for (let i = 0; i < 20; i++) {
    const text = await s.call('get_travel');
    assert.match(text, /^knownFlightPaths: read at question time\n/);
  }
  assert.equal(s.stats().calls, 20);
  assert.ok(s.stats().bytes > 0, 'served bytes are still counted for the dashboard log');
});

test('oversized sections are served whole, never cut', async () => {
  const req = fixtureReq({
    context: {
      character: { name: 'S' },
      gear: Array.from({ length: 40 }, () => ({ slot: 's', name: 'y'.repeat(600) })),
    },
  });
  const s = server(req);
  const text = await s.call('get_gear');
  const body = JSON.parse(text.split('\n')[1]);
  assert.equal(body.gear.length, 40, 'every entry survives, whatever the size');
  assert.ok(!text.includes('[Truncated'));
});

test('get_professions: filter by profession and craft chance; a miss lists what is remembered', async () => {
  const req = fixtureReq();
  req.context.knownRecipes = [
    { profession: 'Alchemy', rank: 225, max: 300, seenAt: daysAgoAt(NOW, 2), recipes: [
      { name: 'Healing Potion', difficulty: 'orange', reagents: '1x Sungrass' },
      { name: 'Minor Seal', difficulty: 'grey' },
    ] },
    { profession: 'Cooking', rank: 150, max: 225, seenAt: daysAgoAt(NOW, 5), recipes: [{ name: 'Boiled Clams', difficulty: 'yellow' }] },
  ];
  const s = server(req);
  const hit = await s.call('get_professions', { profession: 'alchemy' });
  assert.match(hit, /^Alchemy: last opened 2 days ago\n/);
  const body = JSON.parse(hit.split('\n')[1]);
  assert.deepEqual(body.knownRecipes.map((e) => e.profession), ['Alchemy']);
  assert.equal(body.knownRecipes[0].recipes.length, 2);
  assert.ok(body.professions, 'profession levels still included');

  const easy = JSON.parse((await s.call('get_professions', { profession: 'Alchemy', difficulty: ['orange'] })).split('\n')[1]);
  assert.deepEqual(easy.knownRecipes[0].recipes.map((r) => r.name), ['Healing Potion']);

  const miss = await s.call('get_professions', { profession: 'enchanteering' });
  assert.match(miss, /^No recipes known for "enchanteering"\. Remembered: Alchemy \(2 recipes\), Cooking \(1 recipe\)\.$/);

  const none = await server(fixtureReq({ context: { professions: [{ name: 'Alchemy', level: 1 }] } })).call('get_professions', { profession: 'alchemy' });
  assert.match(none, /Remembered: none yet/);
});

test('get_professions: whole recipe lists, filters still narrow', async () => {
  const recipes = [];
  for (let i = 0; i < 300; i++) {
    recipes.push({ name: `Recipe ${i} of the long list`, difficulty: ['orange', 'yellow', 'green', 'grey'][i % 4], reagents: '2x Wool Cloth, 1x Red Dye' });
  }
  const req = fixtureReq({ context: {
    character: { name: 'S' },
    professions: [{ name: 'Alchemy', level: 225 }],
    knownRecipes: [{ profession: 'Alchemy', rank: 225, max: 300, seenAt: daysAgoAt(NOW, 1), recipes }],
  } });
  const s = server(req);
  const text = await s.call('get_professions');
  const body = JSON.parse(text.split('\n')[1]);
  assert.equal(body.knownRecipes[0].recipes.length, 300, 'nothing left out, whatever the size');
  assert.equal(body.knownRecipes[0].recipes[0].name, 'Recipe 0 of the long list', 'the addon\'s own order');
  assert.ok(!text.includes('[Truncated'));

  // A difficulty filter narrows instead of dumping.
  const grey = JSON.parse((await s.call('get_professions', { difficulty: ['grey'] })).split('\n')[1]);
  assert.ok(grey.knownRecipes[0].recipes.every((r) => r.difficulty === 'grey'));
  assert.equal(grey.knownRecipes[0].recipes.length, 75);
});

test('get_guide_topic: fenced reference data by title or keyword; a miss lists the topics', async () => {
  const s = server(fixtureReq(), { topics: TOPICS });
  const hit = await s.call('get_guide_topic', { topic: 'wailing caverns' });
  assert.match(hit, /^guide topic: reviewed 2026-11-15\n/);
  assert.ok(hit.includes('<forever-guide>') && hit.includes('</forever-guide>'));
  assert.ok(hit.includes('The Wailing Caverns') && hit.includes('Level 17-24'));
  const keyword = await s.call('get_guide_topic', { topic: 'gnomer' });
  assert.ok(keyword.includes('Gnomeregan'));
  const miss = await s.call('get_guide_topic', { topic: 'zzz nothing matches this' });
  assert.match(miss, /no topic matches/);
  assert.ok(miss.includes('The Wailing Caverns (es: Cuevos de los Lamentos); Gnomeregan'));
  const none = await server().call('get_guide_topic', { topic: 'gnomeregan' });
  assert.match(none, /^guide topic: the WoW Forever topics guide is not available right now\.$/);
  const noArg = await server(fixtureReq(), { topics: TOPICS }).call('get_guide_topic', {});
  assert.match(noArg, /^guide topic: name a topic/);
});

test('the system prompt section lists every tool (full) and filters to available tools per snapshot', async () => {
  const full = buildSystemSection();
  for (const name of TOOL_NAMES) assert.ok(full.includes(`- ${name}: `), `${name} is listed`);
  assert.match(full, /When to call which tool:/);
  assert.match(full, /Pull what the question needs, then answer/);

  // A snapshot without topics, prices or gameDb only advertises its present character sections.
  const s = server();
  const names = s.toolDefs().map((d) => d.name);
  assert.ok(names.includes('get_context_index') && names.includes('get_gear') && names.includes('get_pet'));
  assert.ok(!names.includes('get_prices') && !names.includes('get_guide_topic') && !names.includes('inspect_items'));
  const filtered = s.systemSection();
  assert.ok(filtered.includes('- get_gear: ') && !filtered.includes('- get_prices: '));

  // A warrior without a pet or bank does not get get_pet or get_bank advertised,
  // while wiki and glossary lookup tools stay available regardless of webSearch.
  const slim = server(fixtureReq({ context: { character: { name: 'Tank', class: 'Warrior' }, gear: [{ slot: 'head', name: 'Helm' }] } }));
  assert.deepEqual(slim.toolDefs().map((d) => d.name).sort(), ['compare_gear', 'get_context_index', 'get_gear', 'get_wiki_page', 'lookup_glossary', 'search_wiki']);
});

test('manifest summarizes available sections, professions, staleness, prices and topics', () => {
  const s = server(fixtureReq({ staleResolved: ['bank'] }), { topics: TOPICS });
  const m = s.manifest();
  assert.match(m, /Pullable character data:/);
  assert.match(m, /professions\(Leatherworking 150\) -> get_professions/);
  assert.match(m, /bank\(1, stale, 3 days ago\) -> get_bank/);
  assert.match(m, /WoW Forever guide \(2 topics\) -> get_guide_topic/);

  const withManifest = buildMessages(fixtureReq(), { contextTools: true, manifest: m });
  assert.ok(withManifest.at(-1).content.includes('Pullable character data:'));
});

test('get_guide_topic lists other related matching topics alongside the top hit', async () => {
  const multi = parseTopics(`date = "2026-12-01"
gameVersion = "1.60.1"

[[sections]]
id = "macros-syntax"
title = "Macros: modern syntax"
keywords = ["macro", "macros"]
body = '''
- Use [@mouseover] and conditions.
'''

[[sections]]
id = "macros-patterns"
title = "Macros: proven patterns"
keywords = ["macro", "macros", "mouseover"]
body = '''
- Common mouseover heal macros.
'''`);
  const s = server(fixtureReq(), { topics: multi });
  const hit = await s.call('get_guide_topic', { topic: 'macro' });
  assert.match(hit, /Other related topics: Macros: proven patterns/);
});

test('inline fork: on sends only the core; off inlines the full context', () => {
  const req = fixtureReq();
  const forked = buildMessages(req, { contextTools: true });
  assert.equal(forked.length, 3, 'history turns still go first');
  const last = forked[forked.length - 1].content;
  assert.ok(last.startsWith('Current state of my character (JSON):'));
  assert.ok(last.includes('"character"') && last.includes('"position"'), 'core sections inline');
  assert.ok(!last.includes('"quests"') && !last.includes('"bank"') && !last.includes('"inventory"'), 'heavy sections left to the tools');
  assert.ok(!last.includes('"knownFlightPaths"'), 'flight paths are pulled with get_travel now');
  assert.ok(last.includes(`Question: ${req.question}`));

  // Off (and no option at all): the full context inline.
  const expected = `Current state of my character (JSON):\n${JSON.stringify(req.context)}\n\nQuestion: ${req.question}\n\n${LENGTH_REMINDER}`;
  assert.equal(buildMessages(req)[2].content, expected);
  assert.deepEqual(buildMessages(req), buildMessages(req, { contextTools: false }));

  // Proactive tips keep their shape; the fork only changes the context JSON.
  const tip = buildMessages({ ...req, proactive: { kind: 'level' } }, { contextTools: true });
  assert.equal(tip.length, 1);
  assert.ok(tip[0].content.includes('"character"'));
});

test('coreContext picks the core sections in a stable order, never diagnostics', () => {
  const core = coreContext({ localTime: 'x', character: { name: 'S' }, quests: [], serverTime: 'y', diagnostics: { a: 1 } });
  assert.deepEqual(Object.keys(core), ['character', 'localTime', 'serverTime']);
  assert.equal(core.diagnostics, undefined, 'read errors are for the dashboard log, never for the AI');
  assert.deepEqual(coreContext(null), {});
  assert.deepEqual(coreContext(undefined), {});
});

test('supportsContextTools: the switch on with a provider that can serve tools, nobody else', () => {
  assert.equal(supportsContextTools({ provider: 'anthropic', contextTools: true }), true);
  assert.equal(supportsContextTools({ provider: 'openai', contextTools: true }), true);
  assert.equal(supportsContextTools({ provider: 'claude-code', contextTools: true }), true, 'the CLIs pull through the per-question MCP server');
  assert.equal(supportsContextTools({ provider: 'codex', contextTools: true }), true);
  assert.equal(supportsContextTools({ provider: 'antigravity', contextTools: true }), false, 'no per-question MCP settings: keeps the full inline context');
  assert.equal(supportsContextTools({ provider: 'echo', contextTools: true }), false);
  assert.equal(supportsContextTools({ provider: 'anthropic', contextTools: false }), false);
  assert.equal(supportsContextTools({ provider: 'anthropic', contextTools: 'nonsense' }), false);
  assert.equal(supportsContextTools({ provider: 'anthropic' }), false);
});