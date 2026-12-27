// CASC DB2 + Hotfix ingestion layer for `game-data.sqlite`.
//
// Reads all active DB2 tables from the player's local CASC archives and merges
// DBCache.bin hotfix rows. Hardened against partial reads and schema drift:
//   - If ItemSparse fails or falls below the sanity floor, existing data is kept.
//   - If a secondary table fails (e.g., layoutHash changed in a patch), its prior
//     rows are preserved rather than wiped, and every problem is logged loudly.
import fs from 'node:fs';

import { cacheStamp, gameDataDir, openInstall } from './casc.js';
import { cacheFile, candidateKeys, merge, readHotfixCache } from './hotfix.js';
import { decodeInlineRow, decodeRow, readTable } from './wdc5.js';
import { DB2_TABLES, SPELL_EFFECT_CREATE_ITEM } from './db2-schemas.js';
import { cleanName } from './item-names.js';

export const GAME_DB_VERSION = 3;
const MIN_ITEM_ROWS = 5_000;

// WoW Forever item static flags (verified against wowsims/forever dbc/flags.go).
const FLAG1_CASTER_WEAPON = 0x00000200;
const FLAG4_REDUCED_CASTER_DPS = 0x00000100;
const FLAG4_CASTER_SPELL_POWER = 0x00000200;
const FLAG4_CASTER_HEALING_POWER = 0x00000400;

// Slot budget column index into RandPropPoints.{epic,superior,good}[0..4].
function randomPropSlotIndex(classId, subclassId, invType) {
  if (classId === 2) {
    // 2H weapons: 2H Axe(1), 2H Mace(5), Polearm(6), 2H Sword(8), Staff(10)
    if (subclassId === 1 || subclassId === 5 || subclassId === 6 || subclassId === 8 || subclassId === 10) return 0;
    // Ranged / Wand / Thrown: Bow(2), Gun(3), Thrown(16), Crossbow(18), Wand(19)
    if (subclassId === 2 || subclassId === 3 || subclassId === 16 || subclassId === 18 || subclassId === 19) return 4;
    return 3; // 1H weapons
  }
  if (classId === 4) {
    if (invType === 1 || invType === 5 || invType === 7 || invType === 20) return 0; // Head, Chest, Legs, Robe
    if (invType === 3 || invType === 6 || invType === 8 || invType === 10 || invType === 12) return 1; // Shoulder, Waist, Feet, Hands, Trinket
    if (invType === 2 || invType === 9 || invType === 11 || invType === 14 || invType === 16 || invType === 22 || invType === 23 || invType === 28) return 2;
  }
  return -1;
}

function randPropBudget(randPropByIlvl, itemLevel, quality, slotIdx) {
  if (slotIdx < 0 || !itemLevel) return 0;
  const row = randPropByIlvl.get(itemLevel);
  if (!row) return 0;
  if (quality >= 4) return row.epic?.[slotIdx] || 0;
  if (quality === 3) return row.superior?.[slotIdx] || 0;
  if (quality === 2) return row.good?.[slotIdx] || 0;
  return 0;
}

function computeItemArmor(item, meta, armorTables) {
  if (meta?.classId !== 4 || !item.itemLevel || item.quality == null || item.quality < 0 || item.quality > 6) return 0;
  const sub = meta.subclassId;
  const ilvl = item.itemLevel;
  if (sub === 6) { // Shield
    const shield = armorTables.shieldByIlvl.get(ilvl);
    const val = shield?.quality?.[item.quality];
    return val > 0 ? Math.floor(val + 0.5) : 0;
  }
  const totalRow = armorTables.totalByIlvl.get(ilvl);
  if (!totalRow) return 0;
  const total = sub === 1 ? totalRow.cloth
    : sub === 2 ? totalRow.leather
    : sub === 3 ? totalRow.mail
    : sub === 4 ? totalRow.plate
    : 0;
  if (total <= 0) return 0;
  let slot = item.inventoryType ?? meta.inventoryType ?? 0;
  if (slot === 20) slot = 5; // Robe -> Chest
  const loc = armorTables.locationBySlot.get(slot);
  const qual = armorTables.qualityByIlvl.get(ilvl);
  if (!loc || !qual) return 0;
  const qMod = qual.qualityMod?.[item.quality] || 0;
  const locMod = sub === 1 ? loc.clothModifier
    : sub === 2 ? loc.leatherModifier
    : sub === 3 ? loc.chainModifier
    : sub === 4 ? loc.plateModifier
    : 0;
  const raw = total * qMod * locMod;
  return raw > 0 ? Math.floor(raw + 0.5) : 0;
}

function computeWeaponDamage(item, meta, damageTables) {
  const classId = meta?.classId;
  const sub = meta?.subclassId;
  const invType = item.inventoryType ?? meta?.inventoryType ?? 0;
  const ilvl = item.itemLevel || 0;
  const q = item.quality != null ? (item.quality > 6 ? 4 : item.quality) : -1;
  if (ilvl <= 0 || q < 0 || q > 6) return null;

  // Ammo (class 6 or invType 24)
  if (classId === 6 || invType === 24) {
    const row = damageTables.ammo.get(ilvl);
    const dps = row?.quality?.[q];
    if (dps > 0) return { min: 0, max: 0, dps: Math.round(dps * 100) / 100 };
    return null;
  }
  if (classId !== 2 || !item.delayMs) return null;

  const flags1 = item.flags?.[1] || 0;
  const flags4 = item.flags?.[4] || 0;
  const isCaster = (flags1 & FLAG1_CASTER_WEAPON) !== 0;
  let table = null;
  let reducedShare = 1;
  if (invType === 13 || invType === 21 || invType === 22) {
    table = isCaster ? damageTables.oneHandCaster : damageTables.oneHand;
    reducedShare = 2 / 3;
  } else if (invType === 17) {
    table = isCaster ? damageTables.twoHandCaster : damageTables.twoHand;
    reducedShare = 29 / 39;
  } else if (invType === 15 || invType === 25 || invType === 26) {
    if (sub === 2 || sub === 3 || sub === 18) table = damageTables.ranged;
    else if (sub === 16) table = damageTables.thrown;
    else if (sub === 19) table = damageTables.wand;
  }
  if (!table) return null;
  const row = table.get(ilvl);
  let dps = row?.quality?.[q] || 0;
  if (dps <= 0) return null;
  if ((flags4 & FLAG4_REDUCED_CASTER_DPS) !== 0) dps *= reducedShare;
  const speed = item.delayMs / 1000;
  const variance = Number.isFinite(item.dmgVariance) ? item.dmgVariance : 0;
  const qMod = Number.isFinite(item.qualityModifier) ? item.qualityModifier : 0;
  let low = dps * speed * (1 - variance / 2) + qMod * speed;
  let high = dps * speed * (1 + variance / 2) + qMod * speed;
  if (low < 0) low = 1;
  if (high < 0) high = 1;
  const min = Math.floor(low);
  const max = Math.floor(high + 0.5);
  const actualDps = speed > 0 ? Math.round(((min + max) / 2 / speed) * 10) / 10 : Math.round(dps * 10) / 10;
  return { min, max, dps: actualDps };
}

function loadDb2Table(install, hotEntries, name, def) {
  const discovered = [];
  for (const p of def.names || []) {
    for (const id of install.discover(p)) if (!discovered.includes(id)) discovered.push(id);
  }
  const candidates = [...new Set([...discovered, def.fileDataId])];
  let table = null;
  const errors = [];
  for (const id of candidates) {
    const f = install.file(id, { label: `${name}.db2` });
    if (!f.buffer) { errors.push(`fdid ${id}: ${f.error}`); continue; }
    try {
      const t = readTable(f.buffer, { label: `${name}.db2` });
      if (t.tableHash !== def.tableHash) {
        errors.push(`fdid ${id}: tableHash 0x${t.tableHash.toString(16)} != 0x${def.tableHash.toString(16)}`);
        continue;
      }
      if (def.layoutHash && t.layoutHash !== def.layoutHash) {
        errors.push(`fdid ${id}: layoutHash 0x${t.layoutHash.toString(16)} != 0x${def.layoutHash.toString(16)} (schema changed)`);
        continue;
      }
      table = t;
      break;
    } catch (e) {
      errors.push(`fdid ${id}: ${e.message}`);
    }
  }
  if (!table) return { ok: false, rows: new Map(), lockedIds: [], error: errors.join('; ') };

  const rows = new Map();
  let decodeErrors = 0;
  for (const r of table.rows) {
    try {
      const decoded = decodeRow(table, r, def.schema);
      if (decoded && Number.isSafeInteger(decoded.id) && decoded.id >= 0) {
        rows.set(decoded.id, decoded);
      }
    } catch { decodeErrors++; }
  }

  const lockedIds = [];
  for (const list of table.lockedIds || []) {
    for (const id of list) lockedIds.push(id);
  }

  const merged = merge(hotEntries, def.tableHash);
  let hotApplied = 0;
  let hotErrors = 0;
  for (const [id, entry] of merged.live) {
    try {
      const decoded = decodeInlineRow(entry.payload, id, def.schema, { isHotfix: true });
      if (decoded) {
        rows.set(id, decoded);
        hotApplied++;
      }
    } catch { hotErrors++; }
  }
  for (const id of merged.removed) {
    if (!merged.live.has(id)) rows.delete(id);
  }

  return {
    ok: true,
    rows,
    lockedIds,
    stats: { base: table.rows.length, hotApplied, total: rows.size, locked: lockedIds.length, decodeErrors, hotErrors },
  };
}

export function cascStamp(wowDir, locale = null) {
  const dataDir = gameDataDir(wowDir);
  const hot = cacheFile(wowDir, locale || 'enUS');
  let hotStamp = 'absent';
  if (hot) {
    try {
      const s = fs.statSync(hot.file);
      hotStamp = `${hot.locale}:${Math.round(s.mtimeMs)}-${s.size}`;
    } catch { /* absent */ }
  }
  return `${GAME_DB_VERSION}|${dataDir ?? 'none'}|${locale || hot?.locale || 'enUS'}|${cacheStamp(dataDir)}|${hotStamp}`;
}

export function ingestCascIntoDb(db, { wowDir, locale = null, log = () => {}, minItems = MIN_ITEM_ROWS } = {}) {
  const report = { ok: false, complete: false, build: 0, locale: locale || 'enUS', tables: {}, problems: [] };
  const dataDir = gameDataDir(wowDir);
  if (!dataDir) {
    report.problems.push('no game data folder found');
    log(`game-db: skipped CASC index (${report.problems[0]})`);
    return report;
  }

  const hot = cacheFile(wowDir, locale || 'enUS');
  const effectiveLocale = locale || hot?.locale || 'enUS';
  report.locale = effectiveLocale;
  const hotRead = hot ? readHotfixCache(hot.file) : { entries: [], build: 0, error: null };
  if (hotRead.error) report.problems.push(`hotfix cache: ${hotRead.error}`);
  const keys = candidateKeys(hotRead.entries);

  const install = openInstall(dataDir, { keys, locale: effectiveLocale, wowDir, preferredBuild: hotRead.build });
  if (install.error) {
    report.problems.push(install.error);
    log(`game-db: CASC open failed (${install.error})`);
    return report;
  }
  report.build = install.build;

  const loaded = {};
  for (const [name, def] of Object.entries(DB2_TABLES)) {
    const res = loadDb2Table(install, hotRead.entries, name, def);
    loaded[name] = res;
    if (!res.ok) {
      report.problems.push(`${name}: ${res.error}`);
    } else {
      report.tables[name] = res.stats;
      if (res.stats.decodeErrors > 0) report.problems.push(`${name}: ${res.stats.decodeErrors} row decode error(s)`);
      if (res.stats.hotErrors > 0) report.problems.push(`${name}: ${res.stats.hotErrors} hotfix decode error(s)`);
    }
  }

  const itemSparse = loaded.ItemSparse?.rows;
  if (!loaded.ItemSparse?.ok || !itemSparse || itemSparse.size < minItems) {
    report.problems.push(`ItemSparse incomplete (${itemSparse?.size ?? 0} rows, need >= ${minItems})`);
    log(`game-db: keeping existing index (${report.problems.join('; ')})`);
    return report;
  }

  // Required core tables: if any of these failed, do not advertise `build` as ready.
  const coreOk = loaded.ItemSparse.ok && loaded.Item?.ok && loaded.SpellName?.ok && loaded.SpellItemEnchantment?.ok;
  const recipesOk = loaded.SkillLine?.ok && loaded.SkillLineAbility?.ok && loaded.SpellReagents?.ok && loaded.SpellEffect?.ok;

  const itemMeta = loaded.Item?.rows || new Map();
  const itemEffects = loaded.ItemEffect?.rows || new Map();
  const itemXEffects = loaded.ItemXItemEffect?.rows || new Map();
  const itemClasses = loaded.ItemClass?.rows || new Map();
  const itemSubClasses = loaded.ItemSubClass?.rows || new Map();
  const spellNames = loaded.SpellName?.rows || new Map();
  const spellsSparse = loaded.Spell?.rows || new Map();
  const spellReagents = loaded.SpellReagents?.rows || new Map();
  const spellEffects = loaded.SpellEffect?.rows || new Map();
  const enchants = loaded.SpellItemEnchantment?.rows || new Map();
  const skillLines = loaded.SkillLine?.rows || new Map();
  const skillLineAbilities = loaded.SkillLineAbility?.rows || new Map();
  const factions = loaded.Faction?.rows || new Map();
  const areas = loaded.AreaTable?.rows || new Map();
  const randPropByIlvl = loaded.RandPropPoints?.rows || new Map();
  const byIlvl = (map) => {
    const out = new Map();
    if (!map) return out;
    for (const r of map.values()) out.set(r.itemLevel || r.id, r);
    return out;
  };
  const damageTables = {
    oneHand: byIlvl(loaded.ItemDamageOneHand?.rows),
    oneHandCaster: byIlvl(loaded.ItemDamageOneHandCaster?.rows),
    twoHand: byIlvl(loaded.ItemDamageTwoHand?.rows),
    twoHandCaster: byIlvl(loaded.ItemDamageTwoHandCaster?.rows),
    ranged: byIlvl(loaded.ItemDamageRanged?.rows),
    thrown: byIlvl(loaded.ItemDamageThrown?.rows),
    wand: byIlvl(loaded.ItemDamageWand?.rows),
    ammo: byIlvl(loaded.ItemDamageAmmo?.rows),
  };
  const armorTables = {
    totalByIlvl: byIlvl(loaded.ItemArmorTotal?.rows),
    qualityByIlvl: loaded.ItemArmorQuality?.rows || new Map(),
    shieldByIlvl: byIlvl(loaded.ItemArmorShield?.rows),
    locationBySlot: loaded.ArmorLocation?.rows || new Map(),
  };
  const hasRandProp = randPropByIlvl.size > 0;

  // Map spellId -> { itemId, count } for CREATE_ITEM effects.
  // In WoW Classic/Forever SpellEffect, BasePoints is N-1 (plus DieSides=1),
  // so 0 means 1 crafted item.
  const createdBySpell = new Map();
  for (const eff of spellEffects.values()) {
    if (eff.effect === SPELL_EFFECT_CREATE_ITEM && eff.itemType > 0 && eff.spellId > 0) {
      if (!createdBySpell.has(eff.spellId)) {
        const count = Math.max(1, Math.round((eff.basePoints || 0) + 1));
        createdBySpell.set(eff.spellId, { itemId: eff.itemType, count });
      }
    }
  }

  const reagentsBySpell = new Map();
  for (const sr of spellReagents.values()) {
    if (!sr.spellId) continue;
    const list = [];
    for (let i = 0; i < 8; i++) {
      const rid = sr.reagents?.[i] || 0;
      const cnt = sr.counts?.[i] || 0;
      if (rid > 0 && cnt > 0) list.push([rid, cnt]);
    }
    if (list.length) reagentsBySpell.set(sr.spellId, list);
  }

  const classNames = new Map();
  for (const c of itemClasses.values()) classNames.set(c.classId, c.name);

  db.exec('BEGIN IMMEDIATE');
  try {
    // Only clear and rewrite each table whose source DB2(s) loaded cleanly,
    // so a layoutHash break on one secondary table never wipes prior good rows.
    db.exec('DELETE FROM items');
    const insItem = db.prepare(`INSERT OR REPLACE INTO items (
      id, name, description, quality, item_level, req_level, sell_price, buy_price,
      stackable, max_count, bonding, inventory_type, class_id, subclass_id, item_set,
      delay_ms, start_quest_id, bag_family, container_slots, req_skill, req_skill_rank,
      min_faction_id, min_reputation, allowable_class, stats,
      armor, weapon_min_dmg, weapon_max_dmg, weapon_dps
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

    let itemCount = 0;
    for (const r of itemSparse.values()) {
      const name = cleanName(r.name);
      if (!name) continue;
      const meta = itemMeta.get(r.id);
      const invType = r.inventoryType ?? meta?.inventoryType ?? 0;
      const slotIdx = randomPropSlotIndex(meta?.classId, meta?.subclassId, invType);
      const budget = hasRandProp ? randPropBudget(randPropByIlvl, r.itemLevel ?? 0, r.quality ?? 0, slotIdx) : 0;
      const statMap = new Map();
      for (let i = 0; i < 10; i++) {
        const st = r.statTypes?.[i];
        const sv = r.statValues?.[i];
        if (st !== undefined && st >= 0 && sv) {
          const val = hasRandProp && budget > 0 ? Math.round(sv * budget * 0.0001) : sv;
          if (val !== 0) statMap.set(st, (statMap.get(st) || 0) + val);
        }
      }
      // Caster weapon implicit Spell Power / Healing Power (Flags4 0x200 / 0x400).
      const flags4 = r.flags?.[4] || 0;
      if (hasRandProp && ((flags4 & FLAG4_CASTER_SPELL_POWER) || (flags4 & FLAG4_CASTER_HEALING_POWER))) {
        const b0 = randPropBudget(randPropByIlvl, r.itemLevel ?? 0, r.quality ?? 0, 0);
        if (b0 > 0) {
          if (flags4 & FLAG4_CASTER_HEALING_POWER) {
            const heal = Math.floor(37600 * b0 / 10000);
            if (heal > 0) {
              statMap.set(41, (statMap.get(41) || 0) + heal);
              statMap.set(42, (statMap.get(42) || 0) + Math.floor(heal / 3));
            }
          } else {
            const sp = Math.floor(20000 * b0 / 10000);
            if (sp > 0) statMap.set(45, (statMap.get(45) || 0) + sp);
          }
        }
      }
      const stats = [...statMap.entries()];
      const armor = computeItemArmor(r, meta, armorTables);
      const dmg = computeWeaponDamage(r, meta, damageTables);
      insItem.run(
        r.id, name, r.description || null, r.quality ?? null, r.itemLevel ?? 0,
        r.reqLevel ?? 0, r.sellPrice ?? 0, r.buyPrice ?? 0, r.stackable ?? 1,
        r.maxCount ?? 0, r.bonding ?? 0, invType,
        meta?.classId ?? null, meta?.subclassId ?? null, r.itemSet ?? 0,
        r.delayMs ?? 0, r.startQuestId ?? 0, r.bagFamily ?? 0, r.containerSlots ?? 0,
        r.reqSkill ?? 0, r.reqSkillRank ?? 0, r.minFactionId ?? 0, r.minReputation ?? 0,
        r.allowableClass ?? -1, stats.length ? JSON.stringify(stats) : null,
        armor, dmg?.min ?? 0, dmg?.max ?? 0, dmg?.dps ?? 0,
      );
      itemCount++;
    }

    if (loaded.ItemEffect?.ok && loaded.ItemXItemEffect?.ok) {
      db.exec('DELETE FROM item_effects');
      const insEff = db.prepare('INSERT OR REPLACE INTO item_effects (item_id, effect_id, trigger_type, spell_id, cooldown_ms) VALUES (?, ?, ?, ?, ?)');
      for (const x of itemXEffects.values()) {
        const eff = itemEffects.get(x.itemEffectId);
        if (x.itemId > 0 && eff && eff.spellId > 0) {
          insEff.run(x.itemId, eff.id, eff.triggerType ?? 0, eff.spellId, eff.cooldownMs ?? 0);
        }
      }
    }

    if (loaded.ItemClass?.ok && loaded.ItemSubClass?.ok) {
      db.exec('DELETE FROM item_classes');
      const insClass = db.prepare('INSERT OR REPLACE INTO item_classes (class_id, subclass_id, class_name, subclass_name) VALUES (?, ?, ?, ?)');
      for (const sc of itemSubClasses.values()) {
        insClass.run(sc.classId, sc.subclassId, classNames.get(sc.classId) || '', sc.name || sc.verboseName || '');
      }
    }

    if (loaded.SpellName?.ok) {
      db.exec('DELETE FROM spells');
      const insSpell = db.prepare('INSERT OR REPLACE INTO spells (id, name, subtext, description) VALUES (?, ?, ?, ?)');
      for (const [id, sn] of spellNames) {
        if (!sn.name) continue;
        const sp = spellsSparse.get(id);
        insSpell.run(id, sn.name, sp?.subtext || null, sp?.description || null);
      }
    }

    if (loaded.SpellItemEnchantment?.ok) {
      db.exec('DELETE FROM enchants');
      const insEnch = db.prepare('INSERT OR REPLACE INTO enchants (id, name, horde_name, effects) VALUES (?, ?, ?, ?)');
      for (const e of enchants.values()) {
        if (!e.name && !e.hordeName) continue;
        const effs = [];
        for (let i = 0; i < 3; i++) {
          if (e.effects?.[i]) effs.push({ type: e.effects[i], points: e.pointsMin?.[i] || 0, arg: e.args?.[i] || 0 });
        }
        insEnch.run(e.id, e.name || '', e.hordeName || null, effs.length ? JSON.stringify(effs) : null);
      }
    }

    if (loaded.SkillLine?.ok) {
      db.exec('DELETE FROM skill_lines');
      const insSkill = db.prepare('INSERT OR REPLACE INTO skill_lines (id, name, category_id) VALUES (?, ?, ?)');
      for (const sl of skillLines.values()) {
        if (sl.name) insSkill.run(sl.id, sl.name, sl.categoryId ?? 0);
      }
    }

    let recipeCount = 0;
    if (recipesOk) {
      db.exec('DELETE FROM recipes');
      db.exec('DELETE FROM recipe_reagents');
      const insRecipe = db.prepare(`INSERT OR REPLACE INTO recipes (
        spell_id, skill_line_id, min_skill, yellow_skill, grey_skill, created_item_id, created_count, reagents
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
      const insReagent = db.prepare('INSERT OR REPLACE INTO recipe_reagents (item_id, spell_id, count) VALUES (?, ?, ?)');
      const seenRecipeSpells = new Set();
      for (const sla of skillLineAbilities.values()) {
        if (!sla.spellId || !sla.skillLineId || seenRecipeSpells.has(sla.spellId)) continue;
        const slName = skillLines.get(sla.skillLineId)?.name || '';
        if (/\[DNT\]/i.test(slName)) continue;
        const reagents = reagentsBySpell.get(sla.spellId);
        const created = createdBySpell.get(sla.spellId);
        if (!reagents && !created) continue;
        seenRecipeSpells.add(sla.spellId);
        insRecipe.run(
          sla.spellId, sla.skillLineId, sla.minSkill ?? 0, sla.yellowSkill ?? 0, sla.greySkill ?? 0,
          created?.itemId ?? 0, created?.count ?? 0, reagents ? JSON.stringify(reagents) : null,
        );
        if (reagents) {
          for (const [rid, cnt] of reagents) insReagent.run(rid, sla.spellId, cnt);
        }
        recipeCount++;
      }
    }

    if (loaded.Faction?.ok) {
      db.exec('DELETE FROM factions');
      const insFaction = db.prepare('INSERT OR REPLACE INTO factions (id, name, parent_id) VALUES (?, ?, ?)');
      for (const f of factions.values()) {
        if (f.name) insFaction.run(f.id, f.name, f.parentFactionId ?? 0);
      }
    }

    if (loaded.AreaTable?.ok) {
      db.exec('DELETE FROM areas');
      const insArea = db.prepare('INSERT OR REPLACE INTO areas (id, name, parent_id, continent_id, exploration_level) VALUES (?, ?, ?, ?, ?)');
      for (const a of areas.values()) {
        if (a.name) insArea.run(a.id, a.name, a.parentAreaId ?? 0, a.continentId ?? 0, a.explorationLevel ?? 0);
      }
    }

    if (loaded.ItemSet?.ok) {
      db.exec('DELETE FROM item_sets');
      const insSet = db.prepare('INSERT OR REPLACE INTO item_sets (id, name, item_ids) VALUES (?, ?, ?)');
      for (const s of loaded.ItemSet.rows.values()) {
        const ids = (s.itemIds || []).filter((id) => id > 0);
        if (s.name) insSet.run(s.id, s.name, JSON.stringify(ids));
      }
    }

    if (loaded.ItemSetSpell?.ok) {
      db.exec('DELETE FROM item_set_spells');
      const insSetSpell = db.prepare('INSERT OR REPLACE INTO item_set_spells (id, item_set_id, spell_id, threshold) VALUES (?, ?, ?, ?)');
      for (const ss of loaded.ItemSetSpell.rows.values()) {
        if (ss.itemSetId > 0 && ss.spellId > 0 && ss.threshold > 0) {
          insSetSpell.run(ss.id, ss.itemSetId, ss.spellId, ss.threshold);
        }
      }
    }

    db.exec('DELETE FROM locked_ids');
    const insLocked = db.prepare('INSERT OR IGNORE INTO locked_ids (table_name, id) VALUES (?, ?)');
    for (const [name, res] of Object.entries(loaded)) {
      for (const id of res.lockedIds || []) insLocked.run(name, id);
    }

    const complete = coreOk && recipesOk && report.problems.length === 0;
    const setMeta = db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)');
    setMeta.run('version', String(GAME_DB_VERSION));
    setMeta.run('casc_stamp', cascStamp(wowDir, effectiveLocale));
    setMeta.run('casc_complete', complete ? '1' : '0');
    // Only advertise `build` (which enables Wire v3 & `sig/db-ready.wav`) when core tables loaded cleanly.
    if (coreOk) setMeta.run('build', String(install.build));
    else db.prepare('DELETE FROM meta WHERE key = ?').run('build');
    setMeta.run('locale', effectiveLocale);
    setMeta.run('casc_updated_at', String(Date.now()));
    setMeta.run('casc_counts', JSON.stringify({
      items: itemCount, spells: spellNames.size, recipes: recipeCount,
      enchants: enchants.size, factions: factions.size, areas: areas.size,
    }));

    db.exec('COMMIT');
    report.ok = coreOk;
    report.complete = complete;
    report.counts = { items: itemCount, spells: spellNames.size, recipes: recipeCount, enchants: enchants.size, factions: factions.size, areas: areas.size };
    const warn = report.problems.length ? ` (warnings: ${report.problems.join('; ')})` : '';
    log(`game-db: indexed CASC build ${install.build} (${effectiveLocale}) — ${itemCount} items, ${recipeCount} recipes, ${spellNames.size} spells${warn}`);
  } catch (e) {
    db.exec('ROLLBACK');
    report.problems.push(e.message);
    log(`game-db: CASC write failed (${e.message})`);
  }
  return report;
}
