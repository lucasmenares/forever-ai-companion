// WoW Classic & Forever shorthand / abbreviation glossary.
// Used in three ways:
//  1. `lookup_glossary` tool: the model can look up any WoW acronym/shorthand
//     (including ambiguous multi-meaning terms like MC, SS, CoD, BS, MH) on demand.
//  2. Non-destructive prompt hint (prompt.js): when the player's question uses
//     unambiguous or Forever-specific shorthand, a single compact line is added
//     above the question without rewriting what the player wrote.
//  3. Pre-prompt local topic matching (guide.js): expands unambiguous shorthand
//     internally before scoring wow-forever-topics.toml sections. Never mutates
//     queries the model passes to search tools.

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Each entry:
// - term: display label
// - aliases: matched as whole words (multi-word aliases matched first)
// - meaning: string or ({ level, zone, question }) => string
// - expand: canonical names appended to search/topic queries (string or fn)
// - caseSensitive: true when lowercase collides with common EN/ES/DE words
//   (e.g. "if", "de", "ab", "ah", "hot", "dot")
// - contextRe: optional fallback regex allowing lowercase match when gaming
//   context words are present in the same question
export const GLOSSARY = [
  // --- Forever new dungeons (9) ---
  {
    term: 'HoT',
    aliases: ['HoT', 'HOT'],
    caseSensitive: true,
    contextRe: /\b(?:dungeon|instance|mazmorra|ironforge|forjaz|boss|loot|quest|run|heal)\b/i,
    lowerAliases: ['hot'],
    meaning: 'The Hall of Thanes (13-18 Forever dungeon under Ironforge) or Heal over Time',
    expand: 'Hall of Thanes',
  },
  {
    term: 'RoL',
    aliases: ['rol'],
    meaning: 'Ruins of Lordaeron (15-20 Forever dungeon under Undercity)',
    expand: 'Ruins of Lordaeron',
  },
  {
    term: 'ESW',
    aliases: ['esw'],
    meaning: 'Excavation Site: Wetlands (24-29 Forever dungeon in Wetlands)',
    expand: 'Excavation Site Wetlands',
  },
  {
    term: 'CoD',
    aliases: ['cod'],
    autoHint: false,
    meaning: 'City of Dalaran (28-33 Forever dungeon in Hillsbrad Foothills) or Cash on Delivery (mail)',
    expand: '',
  },
  {
    term: 'DC',
    aliases: ['DC'],
    caseSensitive: true,
    contextRe: /\b(?:dungeon|instance|mazmorra|stranglethorn|boss|loot|quest|run)\b/i,
    lowerAliases: ['dc'],
    meaning: 'The Drowned City (35-40 Forever dungeon west of Stranglethorn Vale) or Disconnect',
    expand: 'The Drowned City',
  },
  {
    term: 'KDS',
    aliases: ['kds'],
    meaning: "Krol'dok Stronghold (40-45 Forever dungeon)",
    expand: "Krol'dok Stronghold",
  },
  {
    term: 'Alcaz',
    aliases: ['alcaz'],
    meaning: 'Alcaz Prison (48-53 Forever dungeon on Alcaz Island, Dustwallow Marsh)',
    expand: 'Alcaz Prison',
  },
  {
    term: 'BMH',
    aliases: ['bmh'],
    meaning: 'Blackmaw Hold (55-60 Forever dungeon)',
    expand: 'Blackmaw Hold',
  },
  {
    term: 'STer',
    aliases: ['ster'],
    meaning: "Shaper's Terrace (58-60 Forever dungeon)",
    expand: "Shaper's Terrace",
  },

  // --- Classic dungeons & wings ---
  {
    term: 'RFC',
    aliases: ['rfc'],
    meaning: 'Ragefire Chasm (13-18 dungeon in Orgrimmar)',
    expand: 'Ragefire Chasm',
  },
  {
    term: 'WC',
    aliases: ['wc'],
    meaning: 'Wailing Caverns (17-24 dungeon in The Barrens)',
    expand: 'Wailing Caverns',
  },
  {
    term: 'VC',
    aliases: ['vc'],
    meaning: 'The Deadmines (17-26 dungeon in Westfall; named after final boss Edwin VanCleef)',
    expand: 'Deadmines Edwin VanCleef',
  },
  {
    term: 'DM',
    aliases: ['dm'],
    meaning: ({ level }) => {
      if (level > 0 && level <= 35) return 'The Deadmines (17-26 dungeon in Westfall; at 54+ DM means Dire Maul)';
      if (level >= 48) return 'Dire Maul (54-60 dungeon in Feralas; at low level DM means The Deadmines)';
      return 'The Deadmines (17-26 dungeon in Westfall) or Dire Maul (54-60 dungeon in Feralas)';
    },
    expand: ({ level }) => {
      if (level > 0 && level <= 35) return 'Deadmines';
      if (level >= 48) return 'Dire Maul';
      return 'Deadmines Dire Maul';
    },
  },
  {
    term: 'SFK',
    aliases: ['sfk'],
    meaning: 'Shadowfang Keep (22-30 dungeon in Silverpine Forest)',
    expand: 'Shadowfang Keep',
  },
  {
    term: 'BFD',
    aliases: ['bfd'],
    meaning: 'Blackfathom Deeps (24-32 dungeon in Ashenvale)',
    expand: 'Blackfathom Deeps',
  },
  {
    term: 'Stocks',
    aliases: ['stocks', 'stockades'],
    meaning: 'The Stockade (25-32 dungeon in Stormwind)',
    expand: 'The Stockade',
  },
  {
    term: 'Gnomer',
    aliases: ['gnomer'],
    meaning: 'Gnomeregan (29-38 dungeon in Dun Morogh)',
    expand: 'Gnomeregan',
  },
  {
    term: 'RFK',
    aliases: ['rfk'],
    meaning: 'Razorfen Kraul (29-38 dungeon in Southern Barrens)',
    expand: 'Razorfen Kraul',
  },
  {
    term: 'SM GY',
    aliases: ['sm gy', 'smgy'],
    meaning: 'Scarlet Monastery Graveyard (30-38 wing in Tirisfal Glades)',
    expand: 'Scarlet Monastery Graveyard',
  },
  {
    term: 'SM Lib',
    aliases: ['sm lib', 'smlib'],
    meaning: 'Scarlet Monastery Library (33-41 wing in Tirisfal Glades)',
    expand: 'Scarlet Monastery Library',
  },
  {
    term: 'SM Arm',
    aliases: ['sm arm', 'smarm', 'sm armory'],
    meaning: 'Scarlet Monastery Armory (36-44 wing in Tirisfal Glades)',
    expand: 'Scarlet Monastery Armory',
  },
  {
    term: 'SM Cath',
    aliases: ['sm cath', 'smcath', 'cath'],
    meaning: 'Scarlet Monastery Cathedral (37-46 wing in Tirisfal Glades)',
    expand: 'Scarlet Monastery Cathedral',
  },
  {
    term: 'SM',
    aliases: ['sm'],
    meaning: 'Scarlet Monastery (30-46 four-wing dungeon in Tirisfal Glades: Graveyard, Library, Armory, Cathedral)',
    expand: 'Scarlet Monastery',
  },
  {
    term: 'RFD',
    aliases: ['rfd'],
    meaning: 'Razorfen Downs (37-46 dungeon in Southern Barrens)',
    expand: 'Razorfen Downs',
  },
  {
    term: 'Ulda',
    aliases: ['ulda'],
    meaning: 'Uldaman (41-51 dungeon in Badlands)',
    expand: 'Uldaman',
  },
  {
    term: 'ZF',
    aliases: ['zf'],
    meaning: "Zul'Farrak (44-54 outdoor dungeon in Tanaris)",
    expand: "Zul'Farrak",
  },
  {
    term: 'GY',
    aliases: ['gy'],
    meaning: ({ question }) => {
      if (/\b(?:zf|zul'?farrak)\b/i.test(question)) return "Zul'Farrak Graveyard (shallow graves area used for solo farming)";
      if (/\b(?:sm|scarlet)\b/i.test(question)) return 'Scarlet Monastery Graveyard wing';
      return "Graveyard (spirit healer respawn, Scarlet Monastery Graveyard, or Zul'Farrak Graveyard)";
    },
    expand: ({ question }) => (/\b(?:zf|zul'?farrak)\b/i.test(question) ? "Zul'Farrak Graveyard" : 'Graveyard'),
  },
  {
    term: 'Mara',
    aliases: ['mara'],
    meaning: 'Maraudon (46-55 dungeon in Desolace: Purple, Orange, and Inner/Princess wings)',
    expand: 'Maraudon',
  },
  {
    term: 'ST',
    aliases: ['st'],
    meaning: "Sunken Temple / Temple of Atal'Hakkar (50-60 dungeon in Swamp of Sorrows)",
    expand: "Sunken Temple Temple of Atal'Hakkar",
  },
  {
    term: 'BRD',
    aliases: ['brd'],
    meaning: 'Blackrock Depths (52-60 dungeon in Blackrock Mountain)',
    expand: 'Blackrock Depths',
  },
  {
    term: 'DME',
    aliases: ['dme', 'dm east', 'dm:e'],
    meaning: 'Dire Maul East (54-60 wing in Feralas; popular for jump runs)',
    expand: 'Dire Maul East',
  },
  {
    term: 'DMN',
    aliases: ['dmn', 'dm north', 'dm:n', 'dm trib', 'dmt'],
    meaning: 'Dire Maul North (55-60 wing in Feralas; Tribute run skips guards to kill only King Gordok)',
    expand: 'Dire Maul North Tribute',
  },
  {
    term: 'DMW',
    aliases: ['dmw', 'dm west', 'dm:w'],
    meaning: 'Dire Maul West (55-60 wing in Feralas)',
    expand: 'Dire Maul West',
  },
  {
    term: 'LBRS',
    aliases: ['lbrs'],
    meaning: 'Lower Blackrock Spire (55-60 dungeon in Blackrock Mountain)',
    expand: 'Lower Blackrock Spire',
  },
  {
    term: 'UBRS',
    aliases: ['ubrs'],
    meaning: 'Upper Blackrock Spire (58-60 10-player dungeon in Blackrock Mountain; requires Seal of Ascension)',
    expand: 'Upper Blackrock Spire',
  },
  {
    term: 'Scholo',
    aliases: ['scholo'],
    meaning: 'Scholomance (58-60 dungeon in Western Plaguelands)',
    expand: 'Scholomance',
  },
  {
    term: 'Strat Live',
    aliases: ['strat live', 'strat scarlet'],
    meaning: 'Stratholme Live / Main Gate (58-60 Scarlet side in Eastern Plaguelands)',
    expand: 'Stratholme Live',
  },
  {
    term: 'Strat UD',
    aliases: ['strat ud', 'strat dead', 'strat baron'],
    meaning: 'Stratholme Undead / Service Gate (58-60 Baron Rivendare side in Eastern Plaguelands)',
    expand: 'Stratholme Undead Baron',
  },
  {
    term: 'Strat',
    aliases: ['strat'],
    meaning: 'Stratholme (58-60 dungeon in Eastern Plaguelands: Live/Main Gate and Dead/Service Gate)',
    expand: 'Stratholme',
  },

  // --- Raids ---
  {
    term: 'Ony',
    aliases: ['ony'],
    meaning: "Onyxia's Lair (level 60 raid in Dustwallow Marsh)",
    expand: "Onyxia's Lair",
  },
  {
    term: 'MC',
    aliases: ['mc'],
    autoHint: false,
    meaning: 'Molten Core (level 60 raid in Blackrock Mountain) or Mind Control (Priest spell)',
    expand: '',
  },
  {
    term: 'BWL',
    aliases: ['bwl'],
    meaning: 'Blackwing Lair (level 60 raid in Blackrock Mountain)',
    expand: 'Blackwing Lair',
  },
  {
    term: 'ZG',
    aliases: ['zg'],
    meaning: "Zul'Gurub (level 60 20-player raid in Stranglethorn Vale)",
    expand: "Zul'Gurub",
  },
  {
    term: 'AQ20',
    aliases: ['aq20'],
    meaning: "Ruins of Ahn'Qiraj (level 60 20-player raid in Silithus)",
    expand: "Ruins of Ahn'Qiraj",
  },
  {
    term: 'AQ40',
    aliases: ['aq40'],
    meaning: "Temple of Ahn'Qiraj (level 60 40-player raid in Silithus)",
    expand: "Temple of Ahn'Qiraj",
  },
  {
    term: 'Naxx',
    aliases: ['naxx'],
    meaning: 'Naxxramas (level 60 raid in Eastern Plaguelands)',
    expand: 'Naxxramas',
  },

  // --- Cities, hubs & zones ---
  {
    term: 'SW',
    aliases: ['sw'],
    meaning: 'Stormwind City (Alliance capital in Elwynn Forest)',
    expand: 'Stormwind',
  },
  {
    term: 'IF',
    aliases: ['IF'],
    caseSensitive: true,
    meaning: 'Ironforge (Alliance capital in Dun Morogh)',
    expand: 'Ironforge',
  },
  {
    term: 'Darn',
    aliases: ['darn'],
    meaning: 'Darnassus (Night Elf capital in Teldrassil)',
    expand: 'Darnassus',
  },
  {
    term: 'Org',
    aliases: ['org', 'orgr'],
    meaning: 'Orgrimmar (Horde capital in Durotar)',
    expand: 'Orgrimmar',
  },
  {
    term: 'UC',
    aliases: ['uc'],
    meaning: 'Undercity (Forsaken capital in Tirisfal Glades)',
    expand: 'Undercity',
  },
  {
    term: 'TB',
    aliases: ['tb'],
    meaning: 'Thunder Bluff (Tauren capital in Mulgore)',
    expand: 'Thunder Bluff',
  },
  {
    term: 'XR',
    aliases: ['xr'],
    meaning: 'The Crossroads (central Horde hub in The Barrens)',
    expand: 'Crossroads Barrens',
  },
  {
    term: 'BB',
    aliases: ['bb'],
    meaning: 'Booty Bay (neutral goblin port in southern Stranglethorn Vale)',
    expand: 'Booty Bay',
  },
  {
    term: 'GS',
    aliases: ['gs'],
    meaning: 'Goldshire (town in Elwynn Forest)',
    expand: 'Goldshire',
  },
  {
    term: 'TM',
    aliases: ['tm'],
    meaning: 'Tarren Mill (Horde town in Hillsbrad Foothills)',
    expand: 'Tarren Mill',
  },
  {
    term: 'SS',
    aliases: ['ss'],
    autoHint: false,
    meaning: 'Southshore (Alliance town in Hillsbrad Foothills), Soulstone (Warlock), or Sinister Strike (Rogue)',
    expand: '',
  },
  {
    term: 'LH',
    aliases: ['lh', 'lhc'],
    meaning: "Light's Hope Chapel (neutral hub in Eastern Plaguelands)",
    expand: "Light's Hope Chapel",
  },
  {
    term: 'MH',
    aliases: ['mh'],
    autoHint: false,
    meaning: 'Mount Hyjal (level 60 Forever zone/raid), Menethil Harbor (Wetlands port), or Main Hand weapon',
    expand: '',
  },
  {
    term: 'STV',
    aliases: ['stv'],
    meaning: 'Stranglethorn Vale (level 30-45 zone in Eastern Kingdoms)',
    expand: 'Stranglethorn Vale',
  },
  {
    term: 'WPL',
    aliases: ['wpl'],
    meaning: 'Western Plaguelands (level 51-58 zone)',
    expand: 'Western Plaguelands',
  },
  {
    term: 'EPL',
    aliases: ['epl'],
    meaning: 'Eastern Plaguelands (level 53-60 zone)',
    expand: 'Eastern Plaguelands',
  },
  {
    term: 'BRM',
    aliases: ['brm'],
    meaning: 'Blackrock Mountain (between Searing Gorge and Burning Steppes; holds BRD, LBRS, UBRS, MC, BWL)',
    expand: 'Blackrock Mountain',
  },
  {
    term: 'SoS',
    aliases: ['sos'],
    meaning: 'Swamp of Sorrows (level 35-45 zone; entrance to Sunken Temple)',
    expand: 'Swamp of Sorrows',
  },
  {
    term: '1kN',
    aliases: ['1kn', '1k needles'],
    meaning: 'Thousand Needles (level 25-35 zone in Kalimdor)',
    expand: 'Thousand Needles',
  },
  {
    term: 'Gad',
    aliases: ['gad', 'gadget'],
    meaning: 'Gadgetzan (neutral goblin town in Tanaris)',
    expand: 'Gadgetzan Tanaris',
  },
  {
    term: 'RG',
    aliases: ['rg'],
    meaning: 'Riverglades (36-44 Forever zone)',
    expand: 'Riverglades',
  },

  // --- Professions, Rogue skills & common WoW shorthand ---
  {
    term: 'Alch',
    aliases: ['alch'],
    meaning: 'Alchemy',
    expand: 'Alchemy',
  },
  {
    term: 'BS',
    aliases: ['bs'],
    autoHint: false,
    meaning: 'Blacksmithing (profession) or Burning Steppes (50-58 zone)',
    expand: '',
  },
  {
    term: 'Ench',
    aliases: ['ench'],
    meaning: 'Enchanting',
    expand: 'Enchanting',
  },
  {
    term: 'Engi',
    aliases: ['engi', 'eng'],
    meaning: 'Engineering',
    expand: 'Engineering',
  },
  {
    term: 'FA',
    aliases: ['fa'],
    meaning: 'First Aid (in Forever, healing potions are crafted under First Aid)',
    expand: 'First Aid',
  },
  {
    term: 'LW',
    aliases: ['lw'],
    meaning: 'Leatherworking',
    expand: 'Leatherworking',
  },
  {
    term: 'LP',
    aliases: ['lp'],
    meaning: 'Lockpicking (Rogue skill, leveled 1-300 via lockboxes and junkboxes)',
    expand: 'Lockpicking',
  },
  {
    term: 'PP',
    aliases: ['pp'],
    meaning: 'Pick Pocket / Pickpocketing (Rogue ability used for junkboxes and solo gold farms)',
    expand: 'Pickpocket Pickpocketing',
  },
  {
    term: 'DE',
    aliases: ['DE'],
    caseSensitive: true,
    autoHint: false,
    meaning: 'Disenchant (Enchanting ability to break green+ gear into dust/essences/shards)',
    expand: '',
  },
  {
    term: 'AH',
    aliases: ['AH'],
    caseSensitive: true,
    contextRe: /\b(?:buy|sell|price|prices|gold|auction|item|worth|cheap|list|post)\b/i,
    lowerAliases: ['ah'],
    meaning: 'Auction House',
    expand: 'Auction House',
  },
  {
    term: 'BoE',
    aliases: ['boe'],
    meaning: 'Bind on Equip (tradeable/sellable on Auction House until equipped)',
    expand: 'Bind on Equip',
  },
  {
    term: 'BoP',
    aliases: ['bop'],
    meaning: 'Bind on Pickup (soulbound immediately; cannot be traded or sold on AH)',
    expand: 'Bind on Pickup',
  },
  {
    term: 'BiS',
    aliases: ['bis', 'pre-bis', 'prebis'],
    meaning: 'Best in Slot (pre-BiS = best gear obtainable before raiding)',
    expand: 'Best in Slot',
  },
  {
    term: 'mats',
    aliases: ['mats'],
    meaning: 'Crafting materials / reagents',
    expand: 'materials reagents',
  },
  {
    term: 'FP',
    aliases: ['fp', 'fps'],
    meaning: 'Flight Path / Flight Point',
    expand: 'flight paths',
  },
  {
    term: 'HS',
    aliases: ['hs'],
    meaning: 'Hearthstone',
    expand: 'Hearthstone',
  },
  {
    term: 'BG',
    aliases: ['bg', 'bgs'],
    meaning: 'Battleground (Warsong Gulch, Arathi Basin, Alterac Valley)',
    expand: 'Battlegrounds',
  },
  {
    term: 'WSG',
    aliases: ['wsg'],
    meaning: 'Warsong Gulch (10v10 capture-the-flag battleground)',
    expand: 'Warsong Gulch',
  },
  {
    term: 'AB',
    aliases: ['AB'],
    caseSensitive: true,
    contextRe: /\b(?:bg|battleground|pvp|honor|rep|queue|mark|marks|arathi)\b/i,
    lowerAliases: ['ab'],
    meaning: 'Arathi Basin (15v15 resource battleground)',
    expand: 'Arathi Basin',
  },
  {
    term: 'AV',
    aliases: ['av'],
    meaning: 'Alterac Valley (40v40 battleground)',
    expand: 'Alterac Valley',
  },
  {
    term: 'PUG',
    aliases: ['pug', 'pugs'],
    meaning: 'Pick-Up Group (group formed with random players)',
    expand: '',
  },
  {
    term: 'CC',
    aliases: ['cc'],
    meaning: 'Crowd Control (Sheep, Sap, Trap, Fear, Banish, Hibernate)',
    expand: '',
  },
  {
    term: 'LoS',
    aliases: ['los'],
    meaning: 'Line of Sight (using corners/pillars to pull casters closer or dodge spells)',
    expand: '',
  },
  {
    term: 'OOM',
    aliases: ['oom'],
    meaning: 'Out of Mana',
    expand: '',
  },
  {
    term: 'DoT',
    aliases: ['DoT', 'DoTs', 'DOT', 'DOTS'],
    caseSensitive: true,
    contextRe: /\b(?:damage|spell|curse|warlock|priest|druid|bleed|dps|tick|cast)\b/i,
    lowerAliases: ['dot', 'dots'],
    meaning: 'Damage over Time',
    expand: '',
  },
  {
    term: 'AoE',
    aliases: ['aoe'],
    meaning: 'Area of Effect (multi-target damage/farming)',
    expand: '',
  },
  {
    term: 'GPH',
    aliases: ['gph'],
    meaning: 'Gold Per Hour (farming efficiency)',
    expand: 'gold making farm',
  },
];

// Precompile matchers once at module load, sorting longer multi-word aliases
// ahead of shorter ones so e.g. "SM GY" claims "SM" and "GY" cleanly.
const COMPILED = GLOSSARY.map((entry) => {
  const flags = entry.caseSensitive ? '' : 'i';
  const primary = entry.aliases.map((a) => new RegExp(`(?<![A-Za-z0-9])${escapeRegex(a)}(?![A-Za-z0-9])`, flags));
  const fallback = (entry.lowerAliases || []).map((a) => new RegExp(`(?<![A-Za-z0-9])${escapeRegex(a)}(?![A-Za-z0-9])`, 'i'));
  const maxLen = Math.max(...entry.aliases.map((a) => a.length));
  return { entry, primary, fallback, maxLen };
}).sort((a, b) => b.maxLen - a.maxLen);

function resolveField(val, info) {
  return typeof val === 'function' ? val(info) : val;
}

// Finds WoW shorthand present in `text`. Longer multi-word terms ("SM GY",
// "Strat UD") consume their span so "SM" and "GY" aren't duplicated redundantly.
export function matchGlossaryTerms(text, context = null) {
  const raw = String(text || '');
  if (!raw.trim()) return [];
  const level = Number(context?.character?.level) || 0;
  const zone = String(context?.position?.zone || '');
  const info = { level, zone, question: raw };

  const claimed = []; // [[start, end], ...]
  const overlaps = (s, e) => claimed.some(([cs, ce]) => s < ce && e > cs);
  const matches = [];

  for (const item of COMPILED) {
    let hit = null;
    for (const re of item.primary) {
      const m = re.exec(raw);
      if (m && !overlaps(m.index, m.index + m[0].length)) {
        hit = m;
        break;
      }
    }
    if (!hit && item.fallback.length && item.entry.contextRe?.test(raw)) {
      for (const re of item.fallback) {
        const m = re.exec(raw);
        if (m && !overlaps(m.index, m.index + m[0].length)) {
          hit = m;
          break;
        }
      }
    }
    if (!hit) continue;
    claimed.push([hit.index, hit.index + hit[0].length]);
    matches.push({
      term: item.entry.term,
      matched: hit[0],
      autoHint: item.entry.autoHint !== false,
      meaning: resolveField(item.entry.meaning, info),
      expand: resolveField(item.entry.expand, info) || '',
    });
  }
  return matches;
}

// Appends expanded canonical names for unambiguous shorthand for pre-prompt
// local topic matching (guide.js). Never called on model tool-call arguments.
export function expandQueryWithGlossary(query, context = null) {
  const q = String(query || '').trim();
  if (!q) return q;
  const hits = matchGlossaryTerms(q, context).filter((h) => h.autoHint);
  if (!hits.length) return q;
  const lower = q.toLowerCase();
  const additions = [];
  for (const h of hits) {
    if (!h.expand) continue;
    if (!lower.includes(h.expand.toLowerCase())) additions.push(h.expand);
  }
  return additions.length ? `${q} ${additions.join(' ')}` : q;
}

// Compact single-line non-destructive hint for buildMessages() when unambiguous
// or Forever-specific shorthand appears in the player's question. Returns ''
// when nothing matched (zero token cost).
export function formatGlossaryNote(question, context = null, maxTerms = 6) {
  const hits = matchGlossaryTerms(question, context).filter((h) => h.autoHint).slice(0, maxTerms);
  if (!hits.length) return '';
  return `WoW shorthand in this question: ${hits.map((h) => `${h.term} = ${h.meaning}`).join('; ')}.`;
}

// --- On-demand lookup_glossary tool --------------------------------------------

export function lookupGlossary(args = {}, context = null) {
  const level = Number(context?.character?.level) || 0;
  const zone = String(context?.position?.zone || '');
  const info = { level, zone, question: '' };

  const rawTerms = Array.isArray(args?.terms)
    ? args.terms.map((t) => String(t || '').trim()).filter(Boolean)
    : [];
  const rawQuery = typeof args?.query === 'string' ? args.query.trim() : '';

  if (!rawTerms.length && !rawQuery) {
    return 'lookup_glossary: pass "terms" (array of shorthand like ["ST", "ZF", "MC", "SS"]) or "query" (a term or keyword to search).';
  }

  const found = [];
  const seen = new Set();
  const missing = [];

  const addEntry = (entry, qContext = '') => {
    if (seen.has(entry.term)) return;
    seen.add(entry.term);
    found.push({
      term: entry.term,
      meaning: resolveField(entry.meaning, { ...info, question: qContext }),
    });
  };

  for (const raw of rawTerms) {
    const low = raw.toLowerCase();
    const exact = GLOSSARY.find((e) =>
      e.term.toLowerCase() === low ||
      e.aliases.some((a) => a.toLowerCase() === low) ||
      (e.lowerAliases || []).some((a) => a.toLowerCase() === low));
    if (exact) {
      addEntry(exact, rawTerms.join(' '));
    } else {
      missing.push(raw);
    }
  }

  if (rawQuery) {
    const low = rawQuery.toLowerCase();
    for (const e of GLOSSARY) {
      const m = resolveField(e.meaning, { ...info, question: rawQuery });
      if (
        e.term.toLowerCase() === low ||
        e.aliases.some((a) => a.toLowerCase() === low) ||
        (e.lowerAliases || []).some((a) => a.toLowerCase() === low) ||
        m.toLowerCase().includes(low)
      ) {
        addEntry(e, rawQuery);
        if (found.length >= 15) break;
      }
    }
  }

  const lines = found.map((f) => `- ${f.term}: ${f.meaning}`);
  if (missing.length) lines.push(`Not in glossary: ${missing.join(', ')}`);
  if (!lines.length) return `lookup_glossary: no glossary entries match "${rawQuery.slice(0, 80)}".`;
  return `WoW glossary:\n${lines.join('\n')}`;
}

export const GLOSSARY_TOOL_DEFS = [
  {
    name: 'lookup_glossary',
    summary: 'look up WoW Classic & Forever acronyms, dungeon/zone abbreviations, and player shorthand (e.g. ST, ZF, MC, SS, HoT, LP, PP, BoE)',
    description: 'Look up unfamiliar WoW Classic & Forever shorthand, dungeon/raid/zone abbreviations, or player jargon (including multi-meaning terms like MC, SS, CoD, BS, MH, DM, GY). Pass an array of "terms" to decode several at once, or a "query" keyword to search.',
    parameters: {
      type: 'object',
      properties: {
        terms: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional: shorthand terms to decode in one call, e.g. ["MC", "SS", "BRD", "LP"]',
        },
        query: {
          type: 'string',
          description: 'Optional: single term or keyword to search across terms and definitions, e.g. "Sunken Temple" or "Dire Maul"',
        },
      },
      additionalProperties: false,
    },
  },
];

export const GLOSSARY_TOOL_NAMES = GLOSSARY_TOOL_DEFS.map((d) => d.name);
