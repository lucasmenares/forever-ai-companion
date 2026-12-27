// Unified local game database (`game-data.sqlite`) powered by Node's built-in
// `node:sqlite`. Combines two layers:
//   1. CASC DB2 + Hotfix layer (game-db-ingest.js)
//   2. Relational Quest/NPC/Drop layer (quest-db.js)
//
// Readers (including the per-question MCP child in mcp.js) open the SQLite
// file read-only with lazily prepared statements. Background refreshes run in
// a child process (`--refresh-game-db`) so multi-second archive walks never
// block the main event loop or the beacon heartbeat.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

import { cacheStamp, gameDataDir, selectBuildConfig } from './casc.js';
import { cacheFile, readHotfixCache } from './hotfix.js';
import { BONDING_NAMES, INVENTORY_TYPE_SLOTS, QUALITY_NAMES, STAT_NAMES, TRIGGER_NAMES } from './db2-schemas.js';
import { GAME_DB_VERSION, cascStamp, ingestCascIntoDb } from './game-db-ingest.js';
import { normalizeText } from './guide.js';
import { findQuestieDbToc, ingestQuestieIntoDb } from './quest-db.js';

export { GAME_DB_VERSION, cascStamp, ingestCascIntoDb };
export const gameDbFile = (dataDir) => path.join(dataDir, 'game-data.sqlite');
const REFRESH_FLAG = '--refresh-game-db';

// Load `node:sqlite` lazily so older Node 22 builds without unflagged sqlite
// degrade cleanly instead of crashing on import.
const require = createRequire(import.meta.url);
let cachedSqlite = undefined;
function getDatabaseSync() {
  if (cachedSqlite !== undefined) return cachedSqlite;
  try {
    cachedSqlite = require('node:sqlite').DatabaseSync;
  } catch {
    cachedSqlite = null;
  }
  return cachedSqlite;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  quality INTEGER,
  item_level INTEGER,
  req_level INTEGER,
  sell_price INTEGER,
  buy_price INTEGER,
  stackable INTEGER,
  max_count INTEGER,
  bonding INTEGER,
  inventory_type INTEGER,
  class_id INTEGER,
  subclass_id INTEGER,
  item_set INTEGER,
  delay_ms INTEGER,
  start_quest_id INTEGER,
  bag_family INTEGER,
  container_slots INTEGER,
  req_skill INTEGER,
  req_skill_rank INTEGER,
  min_faction_id INTEGER,
  min_reputation INTEGER,
  allowable_class INTEGER,
  stats TEXT,
  armor INTEGER DEFAULT 0,
  weapon_min_dmg INTEGER DEFAULT 0,
  weapon_max_dmg INTEGER DEFAULT 0,
  weapon_dps REAL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_items_name ON items(name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_items_start_quest ON items(start_quest_id) WHERE start_quest_id > 0;

CREATE TABLE IF NOT EXISTS item_effects (
  item_id INTEGER NOT NULL,
  effect_id INTEGER NOT NULL,
  trigger_type INTEGER,
  spell_id INTEGER NOT NULL,
  cooldown_ms INTEGER,
  PRIMARY KEY (item_id, effect_id)
);
CREATE INDEX IF NOT EXISTS idx_item_effects_item ON item_effects(item_id);

CREATE TABLE IF NOT EXISTS item_classes (
  class_id INTEGER NOT NULL,
  subclass_id INTEGER NOT NULL,
  class_name TEXT,
  subclass_name TEXT,
  PRIMARY KEY (class_id, subclass_id)
);

CREATE TABLE IF NOT EXISTS spells (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  subtext TEXT,
  description TEXT
);
CREATE INDEX IF NOT EXISTS idx_spells_name ON spells(name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS enchants (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  horde_name TEXT,
  effects TEXT
);

CREATE TABLE IF NOT EXISTS skill_lines (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  category_id INTEGER
);

CREATE TABLE IF NOT EXISTS recipes (
  spell_id INTEGER PRIMARY KEY,
  skill_line_id INTEGER NOT NULL,
  min_skill INTEGER,
  yellow_skill INTEGER,
  grey_skill INTEGER,
  created_item_id INTEGER,
  created_count INTEGER,
  reagents TEXT
);
CREATE INDEX IF NOT EXISTS idx_recipes_skill ON recipes(skill_line_id);
CREATE INDEX IF NOT EXISTS idx_recipes_created ON recipes(created_item_id) WHERE created_item_id > 0;

CREATE TABLE IF NOT EXISTS recipe_reagents (
  item_id INTEGER NOT NULL,
  spell_id INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (item_id, spell_id)
);
CREATE INDEX IF NOT EXISTS idx_recipe_reagents_item ON recipe_reagents(item_id);

CREATE TABLE IF NOT EXISTS factions (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id INTEGER
);

CREATE TABLE IF NOT EXISTS areas (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id INTEGER,
  continent_id INTEGER,
  exploration_level INTEGER
);

CREATE TABLE IF NOT EXISTS item_sets (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  item_ids TEXT
);

CREATE TABLE IF NOT EXISTS item_set_spells (
  id INTEGER PRIMARY KEY,
  item_set_id INTEGER NOT NULL,
  spell_id INTEGER NOT NULL,
  threshold INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_item_set_spells_set ON item_set_spells(item_set_id);

CREATE TABLE IF NOT EXISTS locked_ids (
  table_name TEXT NOT NULL,
  id INTEGER NOT NULL,
  PRIMARY KEY (table_name, id)
);

CREATE TABLE IF NOT EXISTS quests (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  req_level INTEGER,
  quest_level INTEGER,
  req_races INTEGER,
  req_classes INTEGER,
  zone_or_sort INTEGER,
  objectives_text TEXT,
  started_by TEXT,
  finished_by TEXT,
  objectives TEXT,
  source_item_id INTEGER,
  req_source_items TEXT,
  pre_quest_group TEXT,
  pre_quest_single TEXT,
  child_quests TEXT,
  in_group_with TEXT,
  exclusive_to TEXT,
  next_quest_in_chain INTEGER,
  parent_quest INTEGER,
  req_skill TEXT,
  req_min_rep TEXT,
  req_max_rep TEXT,
  quest_flags INTEGER,
  special_flags INTEGER,
  rep_reward TEXT,
  breadcrumb_for INTEGER,
  breadcrumbs TEXT,
  req_spell INTEGER,
  req_max_level INTEGER,
  avail_until_completed INTEGER,
  avail_starting_with INTEGER,
  disabled_by_quest INTEGER,
  xp INTEGER
);
CREATE INDEX IF NOT EXISTS idx_quests_name ON quests(name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS quest_edges (
  from_quest_id INTEGER NOT NULL,
  to_quest_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  PRIMARY KEY (from_quest_id, to_quest_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_quest_edges_from ON quest_edges(from_quest_id);
CREATE INDEX IF NOT EXISTS idx_quest_edges_to ON quest_edges(to_quest_id);

CREATE TABLE IF NOT EXISTS item_quests (
  item_id INTEGER NOT NULL,
  quest_id INTEGER NOT NULL,
  relation TEXT NOT NULL,
  PRIMARY KEY (item_id, quest_id, relation)
);
CREATE INDEX IF NOT EXISTS idx_item_quests_item ON item_quests(item_id);
CREATE INDEX IF NOT EXISTS idx_item_quests_quest ON item_quests(quest_id);

CREATE TABLE IF NOT EXISTS item_sources (
  item_id INTEGER PRIMARY KEY,
  npc_drops TEXT,
  object_drops TEXT,
  item_drops TEXT,
  vendors TEXT,
  teaches_spell INTEGER
);

CREATE TABLE IF NOT EXISTS npcs (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  sub_name TEXT,
  min_level INTEGER,
  max_level INTEGER,
  rank INTEGER,
  zone_id INTEGER,
  friendly TEXT,
  npc_flags INTEGER,
  spawns TEXT,
  quest_starts TEXT,
  quest_ends TEXT
);
CREATE INDEX IF NOT EXISTS idx_npcs_name ON npcs(name COLLATE NOCASE);
`;

export function initSchema(db) {
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 3000;');
  db.exec(SCHEMA_SQL);
  // Idempotent migration for existing v2/legacy SQLite files.
  const cols = new Set(db.prepare('PRAGMA table_info(items)').all().map((c) => c.name));
  if (!cols.has('armor')) db.exec('ALTER TABLE items ADD COLUMN armor INTEGER DEFAULT 0');
  if (!cols.has('weapon_min_dmg')) db.exec('ALTER TABLE items ADD COLUMN weapon_min_dmg INTEGER DEFAULT 0');
  if (!cols.has('weapon_max_dmg')) db.exec('ALTER TABLE items ADD COLUMN weapon_max_dmg INTEGER DEFAULT 0');
  if (!cols.has('weapon_dps')) db.exec('ALTER TABLE items ADD COLUMN weapon_dps REAL DEFAULT 0');
  // Legacy DBs may have an older `item_sets (id, name, items, bonuses)` table;
  // replace it cleanly since it is derived entirely from CASC DB2.
  const setCols = new Set(db.prepare('PRAGMA table_info(item_sets)').all().map((c) => c.name));
  if (!setCols.has('item_ids')) {
    db.exec('DROP TABLE IF EXISTS item_sets');
    db.exec(`CREATE TABLE item_sets (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      item_ids TEXT
    )`);
  }
  const setSpellCols = new Set(db.prepare('PRAGMA table_info(item_set_spells)').all().map((c) => c.name));
  if (!setSpellCols.has('threshold') || !setSpellCols.has('item_set_id')) {
    db.exec('DROP TABLE IF EXISTS item_set_spells');
    db.exec(`CREATE TABLE item_set_spells (
      id INTEGER PRIMARY KEY,
      item_set_id INTEGER NOT NULL,
      spell_id INTEGER NOT NULL,
      threshold INTEGER NOT NULL
    )`);
    db.exec('CREATE INDEX IF NOT EXISTS idx_item_set_spells_set ON item_set_spells(item_set_id)');
  }
}

// Stats both the main `.sqlite` file and its `-wal` sidecar so cache checks
// never miss writes that have not yet checkpointed back into the main file.
function sqliteFileStamp(file) {
  let main;
  try { main = fs.statSync(file); } catch { return null; }
  let wal = '0';
  try {
    const ws = fs.statSync(`${file}-wal`);
    wal = `${Math.round(ws.mtimeMs)}-${ws.size}`;
  } catch { /* no wal */ }
  return `${Math.round(main.mtimeMs)}-${main.size}|${wal}`;
}

// --- Read-only query handle (lazily prepared statements) --------------------------------------

const parseJson = (s, fallback = null) => {
  if (!s) return fallback;
  try { return JSON.parse(s); } catch { return fallback; }
};

function formatItemRow(r, classLookup) {
  if (!r) return null;
  const inv = INVENTORY_TYPE_SLOTS[r.inventory_type];
  const rawStats = parseJson(r.stats, []);
  const stats = {};
  for (const [st, sv] of rawStats) {
    const k = STAT_NAMES[st] || `STAT_${st}`;
    stats[k] = sv;
  }
  const baseArmor = Number(r.armor) || 0;
  const extraArmor = Number(stats.EXTRA_ARMOR) || 0;
  if (baseArmor > 0 || extraArmor > 0) {
    stats.ARMOR = baseArmor + extraArmor;
  }
  const weaponMinDmg = Number(r.weapon_min_dmg) || 0;
  const weaponMaxDmg = Number(r.weapon_max_dmg) || 0;
  const weaponDps = Number(r.weapon_dps) || 0;
  if (weaponDps > 0 && !stats.DAMAGE_PER_SECOND) {
    stats.DAMAGE_PER_SECOND = Math.round(weaponDps * 10) / 10;
  }
  const typeInfo = r.class_id != null ? classLookup?.(r.class_id, r.subclass_id ?? 0) : null;
  return {
    itemId: r.id,
    name: r.name,
    description: r.description || undefined,
    quality: QUALITY_NAMES[r.quality] ?? r.quality,
    itemLevel: r.item_level || undefined,
    reqLevel: r.req_level > 1 ? r.req_level : undefined,
    sellPrice: r.sell_price || 0,
    buyPrice: r.buy_price || 0,
    stackable: r.stackable || 1,
    maxCount: r.max_count || 0,
    bonding: BONDING_NAMES[r.bonding] || 'none',
    equipSlot: inv?.equipSlot || undefined,
    slots: inv?.slots?.length ? inv.slots : undefined,
    classId: r.class_id,
    subclassId: r.subclass_id,
    type: typeInfo?.subclass_name || typeInfo?.class_name || undefined,
    itemSet: r.item_set || undefined,
    weaponSpeed: r.delay_ms > 0 ? Math.round(r.delay_ms / 100) / 10 : undefined,
    ...(weaponMinDmg > 0 && weaponMaxDmg > 0 ? {
      weaponDamage: `${weaponMinDmg} - ${weaponMaxDmg}`,
      weaponMinDmg,
      weaponMaxDmg,
    } : {}),
    ...(weaponDps > 0 ? { weaponDps: Math.round(weaponDps * 10) / 10 } : {}),
    ...(baseArmor > 0 ? { armor: baseArmor } : {}),
    startQuestId: r.start_quest_id || undefined,
    containerSlots: r.container_slots || undefined,
    reqSkill: r.req_skill || undefined,
    reqSkillRank: r.req_skill_rank || undefined,
    minFactionId: r.min_faction_id || undefined,
    minReputation: r.min_reputation || undefined,
    allowableClass: r.allowable_class,
    stats: Object.keys(stats).length ? stats : undefined,
  };
}

function formatQuestRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    name: r.name,
    reqLevel: r.req_level || 0,
    questLevel: r.quest_level || 0,
    reqRaces: r.req_races || 0,
    reqClasses: r.req_classes || 0,
    zoneOrSort: r.zone_or_sort || 0,
    objectivesText: parseJson(r.objectives_text, []),
    startedBy: parseJson(r.started_by, null),
    finishedBy: parseJson(r.finished_by, null),
    objectives: parseJson(r.objectives, null),
    sourceItemId: r.source_item_id || 0,
    reqSourceItems: parseJson(r.req_source_items, []),
    preQuestGroup: parseJson(r.pre_quest_group, []),
    preQuestSingle: parseJson(r.pre_quest_single, []),
    childQuests: parseJson(r.child_quests, []),
    inGroupWith: parseJson(r.in_group_with, []),
    exclusiveTo: parseJson(r.exclusive_to, []),
    nextQuestInChain: r.next_quest_in_chain || 0,
    parentQuest: r.parent_quest || 0,
    reqSkill: parseJson(r.req_skill, null),
    reqMinRep: parseJson(r.req_min_rep, null),
    reqMaxRep: parseJson(r.req_max_rep, null),
    questFlags: r.quest_flags || 0,
    specialFlags: r.special_flags || 0,
    repReward: parseJson(r.rep_reward, []),
    breadcrumbFor: r.breadcrumb_for || 0,
    breadcrumbs: parseJson(r.breadcrumbs, []),
    reqSpell: r.req_spell || 0,
    reqMaxLevel: r.req_max_level || 0,
    availUntilCompleted: r.avail_until_completed || 0,
    availStartingWith: r.avail_starting_with || 0,
    disabledByQuest: r.disabled_by_quest || 0,
    xp: r.xp || 0,
  };
}

function formatNpcRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    name: r.name,
    subName: r.sub_name || undefined,
    minLevel: r.min_level || 0,
    maxLevel: r.max_level || 0,
    rank: r.rank || 0,
    zoneId: r.zone_id || 0,
    friendly: r.friendly || null,
    npcFlags: r.npc_flags || 0,
    spawns: parseJson(r.spawns, null),
    questStarts: parseJson(r.quest_starts, []),
    questEnds: parseJson(r.quest_ends, []),
  };
}

const QUERIES = {
  meta: 'SELECT key, value FROM meta',
  itemById: 'SELECT * FROM items WHERE id = ?',
  itemsByName: 'SELECT * FROM items WHERE name LIKE ? COLLATE NOCASE ORDER BY length(name), id LIMIT ?',
  itemClass: 'SELECT class_name, subclass_name FROM item_classes WHERE class_id = ? AND subclass_id = ?',
  itemEffects: `
    SELECT e.effect_id, e.trigger_type, e.spell_id, e.cooldown_ms, s.name AS spell_name, s.description AS spell_desc
    FROM item_effects e LEFT JOIN spells s ON s.id = e.spell_id
    WHERE e.item_id = ?`,
  spellById: 'SELECT * FROM spells WHERE id = ?',
  enchantById: 'SELECT * FROM enchants WHERE id = ?',
  skillLineById: 'SELECT * FROM skill_lines WHERE id = ?',
  skillLinesAll: 'SELECT * FROM skill_lines',
  recipeBySpell: `
    SELECT r.*, s.name AS spell_name, sl.name AS skill_name, ci.name AS created_item_name
    FROM recipes r
    LEFT JOIN spells s ON s.id = r.spell_id
    LEFT JOIN skill_lines sl ON sl.id = r.skill_line_id
    LEFT JOIN items ci ON ci.id = r.created_item_id
    WHERE r.spell_id = ?`,
  recipesForReagent: `
    SELECT rr.count AS reagent_count, r.*, s.name AS spell_name, sl.name AS skill_name, ci.name AS created_item_name
    FROM recipe_reagents rr
    JOIN recipes r ON r.spell_id = rr.spell_id
    LEFT JOIN spells s ON s.id = r.spell_id
    LEFT JOIN skill_lines sl ON sl.id = r.skill_line_id
    LEFT JOIN items ci ON ci.id = r.created_item_id
    WHERE rr.item_id = ?`,
  recipesBySkill: `
    SELECT r.*, s.name AS spell_name, sl.name AS skill_name, ci.name AS created_item_name
    FROM recipes r
    LEFT JOIN spells s ON s.id = r.spell_id
    LEFT JOIN skill_lines sl ON sl.id = r.skill_line_id
    LEFT JOIN items ci ON ci.id = r.created_item_id
    WHERE r.skill_line_id = ?
    ORDER BY r.min_skill, r.spell_id`,
  factionById: 'SELECT * FROM factions WHERE id = ?',
  areaById: 'SELECT * FROM areas WHERE id = ?',
  locked: 'SELECT 1 FROM locked_ids WHERE table_name = ? AND id = ?',
  allItemNames: 'SELECT id, name FROM items',
  allQuestNames: 'SELECT id, name FROM quests',
  allNpcNames: 'SELECT id, name FROM npcs',
  questCount: 'SELECT count(*) AS n FROM quests',
  questById: 'SELECT * FROM quests WHERE id = ?',
  questsByName: 'SELECT * FROM quests WHERE name LIKE ? COLLATE NOCASE ORDER BY length(name), id LIMIT ?',
  questEdgesFrom: 'SELECT to_quest_id, kind FROM quest_edges WHERE from_quest_id = ?',
  questsForItem: `
    SELECT iq.quest_id, iq.relation, q.name AS quest_name, q.quest_level, q.req_races, q.req_classes
    FROM item_quests iq LEFT JOIN quests q ON q.id = iq.quest_id
    WHERE iq.item_id = ?`,
  itemsForQuest: `
    SELECT iq.item_id, iq.relation, i.name AS item_name, i.quality
    FROM item_quests iq LEFT JOIN items i ON i.id = iq.item_id
    WHERE iq.quest_id = ?`,
  itemSourcesById: 'SELECT * FROM item_sources WHERE item_id = ?',
  npcById: 'SELECT * FROM npcs WHERE id = ?',
  npcsByName: 'SELECT * FROM npcs WHERE name LIKE ? COLLATE NOCASE ORDER BY length(name), id LIMIT ?',
  itemSetById: 'SELECT * FROM item_sets WHERE id = ?',
  itemSetSpells: `
    SELECT iss.threshold, iss.spell_id, s.name AS spell_name, s.description AS spell_desc
    FROM item_set_spells iss LEFT JOIN spells s ON s.id = iss.spell_id
    WHERE iss.item_set_id = ?
    ORDER BY iss.threshold, iss.id`,
};

export function openGameDb(fileOrDataDir) {
  const DatabaseSync = getDatabaseSync();
  if (!DatabaseSync) return null;
  const file = fileOrDataDir?.endsWith('.sqlite') ? fileOrDataDir : gameDbFile(fileOrDataDir);
  if (!file || !fs.existsSync(file)) return null;
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
  } catch {
    return null;
  }

  const stmts = new Map();
  const q = (key) => {
    let s = stmts.get(key);
    if (!s) {
      s = db.prepare(QUERIES[key]);
      stmts.set(key, s);
    }
    return s;
  };

  const classCache = new Map();
  const classLookup = (cid, scid) => {
    const k = `${cid}:${scid}`;
    if (!classCache.has(k)) classCache.set(k, q('itemClass').get(cid, scid) || null);
    return classCache.get(k);
  };

  const formatRecipe = (r) => ({
    spellId: r.spell_id, name: r.spell_name || undefined, skillLineId: r.skill_line_id,
    skillName: r.skill_name || undefined, minSkill: r.min_skill, yellowSkill: r.yellow_skill,
    greySkill: r.grey_skill, createdItemId: r.created_item_id || undefined,
    createdItemName: r.created_item_name || undefined, createdCount: r.created_count || 1,
    ...(r.reagent_count !== undefined ? { reagentCount: r.reagent_count } : {}),
    reagents: parseJson(r.reagents, []),
  });

  let cachedHasQuests = null;
  const normLookup = (s) => normalizeText(String(s || '').replace(/['’]/g, '')).trim();
  const normFallback = (listKey, query, limit, allowQueryContainsName = false) => {
    const nq = normLookup(query);
    if (nq.length < 2) return [];
    const hits = [];
    for (const r of q(listKey).all()) {
      const nn = normLookup(r.name);
      if (!nn) continue;
      if (nn === nq) hits.push({ id: r.id, rank: 0, len: nn.length });
      else if (nn.includes(nq)) hits.push({ id: r.id, rank: 1, len: nn.length });
      else if (allowQueryContainsName && nn.length >= 4 && nq.includes(nn)) hits.push({ id: r.id, rank: 2, len: -nn.length });
    }
    hits.sort((a, b) => a.rank - b.rank || a.len - b.len || a.id - b.id);
    return hits.slice(0, limit).map((h) => h.id);
  };

  return {
    file,
    meta() {
      const out = {};
      for (const r of q('meta').all()) out[r.key] = r.value;
      return out;
    },
    hasQuestData() {
      if (cachedHasQuests === null) cachedHasQuests = (q('questCount').get()?.n || 0) > 0;
      return cachedHasQuests;
    },
    getItem(id) {
      return formatItemRow(q('itemById').get(Number(id)), classLookup);
    },
    findItems(query, limit = 15) {
      const s = String(query || '').trim();
      if (!s) return [];
      const direct = q('itemsByName').all(`%${s}%`, limit).map((r) => formatItemRow(r, classLookup));
      if (direct.length) return direct;
      return normFallback('allItemNames', s, limit, true)
        .map((id) => formatItemRow(q('itemById').get(id), classLookup))
        .filter(Boolean);
    },
    getItemEffects(itemId) {
      return q('itemEffects').all(Number(itemId)).map((r) => ({
        effectId: r.effect_id,
        trigger: TRIGGER_NAMES[r.trigger_type] || `trigger_${r.trigger_type}`,
        spellId: r.spell_id,
        spellName: r.spell_name || undefined,
        description: r.spell_desc || undefined,
        cooldownSec: r.cooldown_ms > 0 ? Math.round(r.cooldown_ms / 1000) : undefined,
      }));
    },
    getSpell(id) {
      const r = q('spellById').get(Number(id));
      return r ? { id: r.id, name: r.name, subtext: r.subtext || undefined, description: r.description || undefined } : null;
    },
    getEnchant(id) {
      const r = q('enchantById').get(Number(id));
      if (!r) return null;
      const effects = parseJson(r.effects, []);
      const formatLabel = (s) => (s ? s.replace(/\$k([1-3])/g, (_, idx) => String(effects[Number(idx) - 1]?.points ?? '')) : '');
      return {
        id: r.id,
        name: formatLabel(r.name),
        hordeName: r.horde_name ? formatLabel(r.horde_name) : undefined,
        effects,
      };
    },
    getSkillLine(id) { return q('skillLineById').get(Number(id)) || null; },
    getSkillLines() { return q('skillLinesAll').all(); },
    getRecipe(spellId) {
      const r = q('recipeBySpell').get(Number(spellId));
      return r ? formatRecipe(r) : null;
    },
    getRecipesForReagent(itemId) { return q('recipesForReagent').all(Number(itemId)).map(formatRecipe); },
    getRecipesBySkill(skillLineId) { return q('recipesBySkill').all(Number(skillLineId)).map(formatRecipe); },
    getFaction(id) { return q('factionById').get(Number(id)) || null; },
    getArea(id) { return q('areaById').get(Number(id)) || null; },
    isLocked(tableName, id) { return Boolean(q('locked').get(tableName, Number(id))); },
    getAllItemNames() {
      const out = {};
      for (const r of q('allItemNames').all()) out[r.id] = r.name;
      return out;
    },
    getQuest(id) { return formatQuestRow(q('questById').get(Number(id))); },
    findQuests(query, limit = 15) {
      const s = String(query || '').trim();
      if (!s) return [];
      const direct = q('questsByName').all(`%${s}%`, limit).map(formatQuestRow);
      if (direct.length) return direct;
      return normFallback('allQuestNames', s, limit)
        .map((id) => formatQuestRow(q('questById').get(id)))
        .filter(Boolean);
    },
    getQuestEdgesFrom(questId) { return q('questEdgesFrom').all(Number(questId)); },
    getQuestsForItem(itemId) { return q('questsForItem').all(Number(itemId)); },
    getItemsForQuest(questId) { return q('itemsForQuest').all(Number(questId)); },
    getItemSources(itemId) {
      const r = q('itemSourcesById').get(Number(itemId));
      if (!r) return null;
      return {
        itemId: r.item_id,
        npcDrops: parseJson(r.npc_drops, []),
        objectDrops: parseJson(r.object_drops, []),
        itemDrops: parseJson(r.item_drops, []),
        vendors: parseJson(r.vendors, []),
        teachesSpell: r.teaches_spell || undefined,
      };
    },
    getNpc(id) { return formatNpcRow(q('npcById').get(Number(id))); },
    findNpcs(query, limit = 15) {
      const s = String(query || '').trim();
      if (!s) return [];
      const direct = q('npcsByName').all(`%${s}%`, limit).map(formatNpcRow);
      if (direct.length) return direct;
      return normFallback('allNpcNames', s, limit)
        .map((id) => formatNpcRow(q('npcById').get(id)))
        .filter(Boolean);
    },
    getItemSet(id) {
      const setId = Number(id);
      if (!setId) return null;
      try {
        const r = q('itemSetById').get(setId);
        if (!r) return null;
        const bonuses = q('itemSetSpells').all(setId).map((b) => ({
          threshold: b.threshold,
          spellId: b.spell_id,
          spellName: b.spell_name || undefined,
          description: b.spell_desc || undefined,
        }));
        return {
          id: r.id,
          name: r.name,
          itemIds: parseJson(r.item_ids, []),
          bonuses,
        };
      } catch {
        return null;
      }
    },
    close() { try { db.close(); } catch { /* already closed */ } },
  };
}

// Cached id -> name map from game-data.sqlite for ah-store.js, invalidated when
// either the sqlite file or its WAL sidecar changes.
let namesCache = { file: '', stamp: '', names: null };
export function readGameDbItemNames(dataDir) {
  if (!dataDir) return null;
  const file = gameDbFile(dataDir);
  const stamp = sqliteFileStamp(file);
  if (!stamp) return null;
  if (namesCache.file === file && namesCache.stamp === stamp) return namesCache.names;
  const db = openGameDb(file);
  if (!db) return null;
  try {
    const names = db.getAllItemNames();
    const out = Object.keys(names).length ? names : null;
    namesCache = { file, stamp, names: out };
    return out;
  } finally {
    db.close();
  }
}

// Cheap, cached check used by beacon.js (every 3 s) to drive `sig/db-ready.wav`:
// true iff `game-data.sqlite` exists and its indexed build matches the selected
// CASC build configuration for this WoW flavor.
let readyCache = { key: '', ready: false };
export function isGameDbReadyForInstall(wowDir, dataDir) {
  if (!wowDir || !dataDir) return false;
  const file = gameDbFile(dataDir);
  const dbStamp = sqliteFileStamp(file);
  if (!dbStamp) return false;
  const gDir = gameDataDir(wowDir);
  if (!gDir) return false;
  const cfgStamp = cacheStamp(gDir);
  let infoStamp = '0';
  try {
    const s = fs.statSync(path.join(path.dirname(gDir), '.build.info'));
    infoStamp = `${Math.round(s.mtimeMs)}-${s.size}`;
  } catch { /* no .build.info */ }
  const key = `${path.resolve(wowDir)}|${file}|${dbStamp}|${gDir}|${cfgStamp}|${infoStamp}`;
  if (readyCache.key === key) return readyCache.ready;

  let ready = false;
  const db = openGameDb(file);
  if (db) {
    try {
      const dbBuild = Number(db.meta().build) || 0;
      const hot = cacheFile(wowDir);
      const preferredBuild = hot ? readHotfixCache(hot.file).build : 0;
      const selected = selectBuildConfig(gDir, { wowDir, preferredBuild });
      const targetBuild = selected?.build || 0;
      ready = dbBuild > 0 && targetBuild > 0 && dbBuild === targetBuild;
    } finally {
      db.close();
    }
  }
  readyCache = { key, ready };
  return ready;
}

// Cached summary for the app's Status page (polled every 2 s): reports indexed
// build, DB schema version, item/recipe/quest counts, and whether it matches
// the current install.
let statusCache = { key: '', value: null };
export function gameDbStatus(wowDir, dataDir) {
  const file = dataDir ? gameDbFile(dataDir) : null;
  const dbStamp = file ? sqliteFileStamp(file) : null;
  const ready = Boolean(wowDir && dataDir && isGameDbReadyForInstall(wowDir, dataDir));
  const questieInstalled = Boolean(wowDir && findQuestieDbToc(wowDir));
  const key = `${wowDir || ''}|${file || ''}|${dbStamp || 'none'}|${ready ? 1 : 0}|${questieInstalled ? 1 : 0}`;
  if (statusCache.key === key) return statusCache.value;

  const empty = {
    ready: false,
    indexed: false,
    build: null,
    locale: null,
    schemaVersion: null,
    updatedAt: null,
    complete: false,
    items: 0,
    recipes: 0,
    quests: 0,
    npcs: 0,
    questieInstalled,
    questieFlavor: null,
  };
  if (!dbStamp) {
    statusCache = { key, value: empty };
    return empty;
  }
  const db = openGameDb(file);
  if (!db) {
    statusCache = { key, value: empty };
    return empty;
  }
  try {
    const m = db.meta();
    const casc = parseJson(m.casc_counts, {});
    const qst = parseJson(m.questie_counts, {});
    const build = Number(m.build) || null;
    const value = {
      ready,
      indexed: Boolean(build || (casc?.items || 0) > 0),
      build,
      locale: m.locale || null,
      schemaVersion: Number(m.version) || GAME_DB_VERSION,
      updatedAt: Number(m.casc_updated_at) || null,
      complete: m.casc_complete === '1',
      items: Number(casc?.items) || 0,
      recipes: Number(casc?.recipes) || 0,
      quests: Number(qst?.quests) || 0,
      npcs: Number(qst?.npcs) || 0,
      questieInstalled,
      questieFlavor: m.questie_flavor || null,
    };
    statusCache = { key, value };
    return value;
  } finally {
    db.close();
  }
}

// Opens (creating if needed) a writable SQLite handle for background indexing.
export function openWritableGameDb(dataDir) {
  const DatabaseSync = getDatabaseSync();
  if (!DatabaseSync) throw new Error('node:sqlite is unavailable in this Node runtime');
  const file = gameDbFile(dataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  initSchema(db);
  return db;
}

export function getMeta(db, key) {
  try {
    return db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value ?? null;
  } catch {
    return null;
  }
}

// Rebuilds whichever layers (CASC DB2, QuestieDB) are stale.
export function refreshGameDb({
  wowDir, dataDir, locale = null, force = false, log = () => {},
  ingestQuests = null,
} = {}) {
  const db = openWritableGameDb(dataDir);
  const results = { casc: null, quests: null };
  try {
    if (wowDir) {
      const wantCasc = cascStamp(wowDir, locale);
      if (force || getMeta(db, 'casc_stamp') !== wantCasc) {
        results.casc = ingestCascIntoDb(db, { wowDir, locale, log });
      }
    }
    if (typeof ingestQuests === 'function') {
      results.quests = ingestQuests(db, { wowDir, force, log });
    }
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch { /* reader open */ }
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
  return results;
}

// Child-process entry point (`--refresh-game-db <json>`), invoked by
// `startGameDbRefresh` so multi-second archive walks never block the main
// event loop or stall the 3-second beacon heartbeat.
export async function maybeRunGameDbRefresh(argv = process.argv.slice(2)) {
  const i = argv.indexOf(REFRESH_FLAG);
  if (i === -1 || !argv[i + 1]) return false;
  try {
    const opts = JSON.parse(argv[i + 1]);
    const log = (msg) => process.stdout.write(`${msg}\n`);
    refreshGameDb({
      wowDir: opts.wowDir || null,
      dataDir: opts.dataDir,
      locale: opts.locale || null,
      force: Boolean(opts.force),
      log,
      ingestQuests: (db, o) => ingestQuestieIntoDb(db, o),
    });
  } catch (e) {
    process.stderr.write(`game-db: ${e.message}\n`);
  }
  return true;
}

function refreshSpawnArgs(payload) {
  const entry = process.argv[1] && /\.m?js$/i.test(String(process.argv[1])) ? process.argv[1] : null;
  return { command: process.execPath, args: [...(entry ? [entry] : []), REFRESH_FLAG, payload] };
}

export function runGameDbRefreshChild({ wowDir, dataDir, locale = null, force = false, log = () => {} } = {}) {
  const payload = JSON.stringify({ wowDir, dataDir, locale, force: Boolean(force) });
  const { command, args } = refreshSpawnArgs(payload);
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) {
      log(`game-db: ${e.message}`);
      resolve({ ok: false, error: e.message });
      return;
    }
    let out = '';
    let errOut = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { errOut += d; });
    child.on('error', (e) => {
      log(`game-db: ${e.message}`);
      resolve({ ok: false, error: e.message });
    });
    child.on('close', (code) => {
      for (const line of out.split(/\r?\n/)) if (line.trim()) log(line.trim());
      for (const line of errOut.split(/\r?\n/)) {
        const t = line.trim();
        if (t && !/ExperimentalWarning|trace-warnings/i.test(t)) log(t);
      }
      resolve({ ok: code === 0, code, child: null });
    });
  });
}

export function startGameDbRefresh({
  wowDir, dataDir, locale = null, log = () => {}, isBusy = () => false,
  onDone = () => {},
  ingestQuests = null,
  inProcess = false,
  firstMs = 4_000, everyMs = 10 * 60 * 1000,
} = {}) {
  let said = '';
  const say = (m) => { if (m && m !== said) { said = m; log(m); } };
  let activeChild = null;
  let activePromise = null;
  let stopped = false;

  const refresh = ({ force = false } = {}) => {
    if (stopped) return Promise.resolve(null);
    if (activePromise) return activePromise;
    if (!force && isBusy()) return Promise.resolve(null);
    if (inProcess || ingestQuests) {
      try {
        const res = refreshGameDb({
          wowDir, dataDir, locale, force, log: say,
          ingestQuests: ingestQuests || ((db, o) => ingestQuestieIntoDb(db, o)),
        });
        onDone();
        return Promise.resolve(res);
      } catch (e) {
        say(`game-db: ${e.message}`);
        return Promise.resolve(null);
      }
    }

    const payload = JSON.stringify({ wowDir, dataDir, locale, force: Boolean(force) });
    const { command, args } = refreshSpawnArgs(payload);
    activePromise = new Promise((resolve) => {
      try {
        const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        activeChild = child;
        let out = '';
        let errOut = '';
        child.stdout.on('data', (d) => { out += d; });
        child.stderr.on('data', (d) => { errOut += d; });
        const finish = (res) => {
          if (activeChild === child) activeChild = null;
          activePromise = null;
          if (!stopped) onDone();
          resolve(res);
        };
        child.on('error', (e) => {
          say(`game-db: ${e.message}`);
          finish({ ok: false, error: e.message });
        });
        child.on('close', (code) => {
          for (const line of out.split(/\r?\n/)) if (line.trim()) say(line.trim());
          for (const line of errOut.split(/\r?\n/)) {
            const t = line.trim();
            if (t && !/ExperimentalWarning|trace-warnings/i.test(t)) say(t);
          }
          finish({ ok: code === 0, code });
        });
      } catch (e) {
        activePromise = null;
        say(`game-db: ${e.message}`);
        resolve({ ok: false, error: e.message });
      }
    });
    return activePromise;
  };

  const first = setTimeout(() => refresh(), firstMs);
  const timer = setInterval(() => refresh(), everyMs);
  first.unref?.();
  timer.unref?.();
  return {
    refresh,
    isRefreshing: () => Boolean(activePromise),
    stop: () => {
      stopped = true;
      clearTimeout(first);
      clearInterval(timer);
      if (activeChild) {
        try { activeChild.kill(); } catch { /* already exited */ }
        activeChild = null;
      }
      activePromise = null;
    },
  };
}
