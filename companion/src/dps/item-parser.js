// Normalizes items, permanent enchants, temporary weapon imbues, procs, and
// on-use effects from both the live addon snapshot and `game-data.sqlite`.
import { DEFAULT_PROC_PPM, NORMALIZED_SPEED, RATINGS } from './constants.js';
import { normalizeText } from '../guide.js';

export function emptyStats() {
  return {
    strength: 0,
    agility: 0,
    stamina: 0,
    intellect: 0,
    spirit: 0,
    armor: 0,
    attackPower: 0,
    rangedAttackPower: 0,
    feralAttackPower: 0,
    spellPower: 0,
    healingPower: 0,
    spellPowerBySchool: { holy: 0, fire: 0, nature: 0, frost: 0, shadow: 0, arcane: 0 },
    hitPct: 0,
    spellHitPct: 0,
    critPct: 0,
    rangedCritPct: 0,
    spellCritPct: 0,
    hastePct: 0,
    expertisePct: 0,
    armorPen: 0,
    spellPen: 0,
    dodgePct: 0,
    parryPct: 0,
    blockPct: 0,
    blockValue: 0,
    defense: 0,
    mp5: 0,
    hp5: 0,
    health: 0,
    mana: 0,
    weaponDamageBonus: 0,
    weaponSkills: {},
  };
}

export function addStats(a, b, sign = 1) {
  const out = emptyStats();
  for (const k of Object.keys(out)) {
    if (k === 'spellPowerBySchool') {
      for (const sc of Object.keys(out.spellPowerBySchool)) {
        out.spellPowerBySchool[sc] = (a.spellPowerBySchool?.[sc] || 0) + sign * (b.spellPowerBySchool?.[sc] || 0);
      }
    } else if (k === 'weaponSkills') {
      const keys = new Set([...Object.keys(a.weaponSkills || {}), ...Object.keys(b.weaponSkills || {})]);
      for (const sk of keys) {
        const v = (a.weaponSkills?.[sk] || 0) + sign * (b.weaponSkills?.[sk] || 0);
        if (v !== 0) out.weaponSkills[sk] = v;
      }
    } else {
      out[k] = (a[k] || 0) + sign * (b[k] || 0);
    }
  }
  return out;
}

// Curated permanent weapon & armor enchants for name lookups / fallback when DB
// enchant effects use trigger spells (e.g. Crusader, Fiery, Lifestealing).
const KNOWN_ENCHANTS = [
  { match: /crusader/i, name: 'Crusader', proc: { kind: 'stat_buff', stat: 'strength', amount: 100, durationSec: 15, ppm: 1.0, label: 'Crusader (+100 Str proc, ~1 PPM)' } },
  { match: /fiery weapon/i, name: 'Fiery Weapon', proc: { kind: 'damage', school: 'fire', avgDmg: 40, ppm: 6.0, label: 'Fiery Weapon (40 Fire dmg, ~6 PPM)' } },
  { match: /lifestealing/i, name: 'Lifestealing', proc: { kind: 'damage', school: 'shadow', avgDmg: 30, ppm: 6.0, label: 'Lifestealing (30 Shadow dmg, ~6 PPM)' } },
  { match: /icy chill/i, name: 'Icy Chill', proc: null },
  { match: /unholy weapon/i, name: 'Unholy Weapon', proc: null },
];

// Maps SpellItemEnchantment.effects STAT arg (WoW ITEM_MOD_* enum) to stat vector.
function applyRawStatCode(vec, code, val) {
  if (!val) return;
  switch (code) {
    case 0: vec.mana += val; break;
    case 1: vec.health += val; break;
    case 3: vec.agility += val; break;
    case 4: vec.strength += val; break;
    case 5: vec.intellect += val; break;
    case 6: vec.spirit += val; break;
    case 7: vec.stamina += val; break;
    case 12: vec.defense += val / RATINGS.DEFENSE_PER_SKILL; break;
    case 13: vec.dodgePct += val / RATINGS.DODGE_PER_PCT; break;
    case 14: vec.parryPct += val / RATINGS.PARRY_PER_PCT; break;
    case 15: vec.blockPct += val / RATINGS.BLOCK_PER_PCT; break;
    case 16: case 17: vec.hitPct += val / RATINGS.HIT_PER_PCT; break;
    case 18: vec.spellHitPct += val / RATINGS.HIT_PER_PCT; break;
    case 19: vec.critPct += val / RATINGS.CRIT_PER_PCT; break;
    case 20: vec.rangedCritPct += val / RATINGS.CRIT_PER_PCT; break;
    case 21: vec.spellCritPct += val / RATINGS.CRIT_PER_PCT; break;
    case 28: case 29: case 30: case 36: vec.hastePct += val / RATINGS.HASTE_PER_PCT; break;
    case 31:
      vec.hitPct += val / RATINGS.HIT_PER_PCT;
      vec.spellHitPct += val / RATINGS.HIT_PER_PCT;
      break;
    case 32:
      vec.critPct += val / RATINGS.CRIT_PER_PCT;
      vec.rangedCritPct += val / RATINGS.CRIT_PER_PCT;
      vec.spellCritPct += val / RATINGS.CRIT_PER_PCT;
      break;
    case 37: vec.expertisePct += val / RATINGS.EXPERTISE_PER_PCT; break;
    case 38: vec.attackPower += val; break;
    case 39: vec.rangedAttackPower += val; break;
    case 40: vec.feralAttackPower += val; break;
    case 41: vec.healingPower += val; break;
    case 42: vec.spellPower += val; break;
    case 43: vec.mp5 += val; break;
    case 44: vec.armorPen += Math.abs(val); break;
    case 45:
      vec.spellPower += val;
      vec.healingPower += val;
      break;
    case 46: vec.hp5 += val; break;
    case 47: vec.spellPen += val; break;
    case 48: vec.blockValue += val; break;
    case 50: vec.armor += val; break;
    case 83: vec.weaponDamageBonus += val; break;
    case 84: vec.spellPowerBySchool.holy += val; break;
    case 85: vec.spellPowerBySchool.fire += val; break;
    case 86: vec.spellPowerBySchool.nature += val; break;
    case 87: vec.spellPowerBySchool.frost += val; break;
    case 88: vec.spellPowerBySchool.shadow += val; break;
    case 89: vec.spellPowerBySchool.arcane += val; break;
    case 90: vec.weaponSkills.twoHandAxes = (vec.weaponSkills.twoHandAxes || 0) + val; break;
    case 91: vec.weaponSkills.twoHandMaces = (vec.weaponSkills.twoHandMaces || 0) + val; break;
    case 92: vec.weaponSkills.twoHandSwords = (vec.weaponSkills.twoHandSwords || 0) + val; break;
    case 93: vec.weaponSkills.axes = (vec.weaponSkills.axes || 0) + val; break;
    case 94: vec.weaponSkills.bows = (vec.weaponSkills.bows || 0) + val; break;
    case 96: vec.weaponSkills.daggers = (vec.weaponSkills.daggers || 0) + val; break;
    case 98: vec.weaponSkills.fist = (vec.weaponSkills.fist || 0) + val; break;
    case 100: vec.weaponSkills.maces = (vec.weaponSkills.maces || 0) + val; break;
    case 101: vec.weaponSkills.polearms = (vec.weaponSkills.polearms || 0) + val; break;
    case 103: vec.weaponSkills.swords = (vec.weaponSkills.swords || 0) + val; break;
    default: break;
  }
}

// Maps named keys from `GetItemStats` / `game-db.js` `formatItemRow` onto our stat vector.
export function parseStatMap(statsObj) {
  const vec = emptyStats();
  if (!statsObj || typeof statsObj !== 'object') return vec;
  for (const [rawKey, rawVal] of Object.entries(statsObj)) {
    const val = Number(rawVal);
    if (!Number.isFinite(val) || val === 0) continue;
    const k = rawKey.toUpperCase();
    switch (k) {
      case 'STRENGTH': vec.strength += val; break;
      case 'AGILITY': vec.agility += val; break;
      case 'STAMINA': vec.stamina += val; break;
      case 'INTELLECT': vec.intellect += val; break;
      case 'SPIRIT': vec.spirit += val; break;
      case 'ARMOR': vec.armor += val; break;
      case 'EXTRA_ARMOR':
        // Avoid double-counting if ARMOR already includes EXTRA_ARMOR from formatItemRow.
        if (!statsObj.ARMOR) vec.armor += val;
        break;
      case 'HEALTH': vec.health += val; break;
      case 'MANA': vec.mana += val; break;
      case 'ATTACK_POWER': vec.attackPower += val; break;
      case 'RANGED_ATTACK_POWER': vec.rangedAttackPower += val; break;
      case 'FERAL_ATTACK_POWER': vec.feralAttackPower += val; break;
      case 'SPELL_POWER':
        vec.spellPower += val;
        vec.healingPower += val;
        break;
      case 'SPELL_DAMAGE_DONE': vec.spellPower += val; break;
      case 'SPELL_HEALING_DONE': vec.healingPower += val; break;
      case 'HOLY_DAMAGE': vec.spellPowerBySchool.holy += val; break;
      case 'FIRE_DAMAGE': vec.spellPowerBySchool.fire += val; break;
      case 'NATURE_DAMAGE': vec.spellPowerBySchool.nature += val; break;
      case 'FROST_DAMAGE': vec.spellPowerBySchool.frost += val; break;
      case 'SHADOW_DAMAGE': vec.spellPowerBySchool.shadow += val; break;
      case 'ARCANE_DAMAGE': vec.spellPowerBySchool.arcane += val; break;
      case 'HIT_RATING':
        vec.hitPct += val / RATINGS.HIT_PER_PCT;
        vec.spellHitPct += val / RATINGS.HIT_PER_PCT;
        break;
      case 'HIT_MELEE_RATING':
      case 'HIT_RANGED_RATING':
        vec.hitPct += val / RATINGS.HIT_PER_PCT;
        break;
      case 'HIT_SPELL_RATING':
        vec.spellHitPct += val / RATINGS.HIT_PER_PCT;
        break;
      case 'CRIT_RATING':
        vec.critPct += val / RATINGS.CRIT_PER_PCT;
        vec.rangedCritPct += val / RATINGS.CRIT_PER_PCT;
        vec.spellCritPct += val / RATINGS.CRIT_PER_PCT;
        break;
      case 'CRIT_MELEE_RATING': vec.critPct += val / RATINGS.CRIT_PER_PCT; break;
      case 'CRIT_RANGED_RATING': vec.rangedCritPct += val / RATINGS.CRIT_PER_PCT; break;
      case 'CRIT_SPELL_RATING': vec.spellCritPct += val / RATINGS.CRIT_PER_PCT; break;
      case 'HASTE_RATING':
      case 'HASTE_MELEE_RATING':
      case 'HASTE_RANGED_RATING':
      case 'HASTE_SPELL_RATING':
        vec.hastePct += val / RATINGS.HASTE_PER_PCT;
        break;
      case 'EXPERTISE_RATING': vec.expertisePct += val / RATINGS.EXPERTISE_PER_PCT; break;
      case 'ARMOR_PENETRATION_RATING': vec.armorPen += Math.abs(val); break;
      case 'SPELL_PENETRATION': vec.spellPen += val; break;
      case 'DODGE_RATING': vec.dodgePct += val / RATINGS.DODGE_PER_PCT; break;
      case 'PARRY_RATING': vec.parryPct += val / RATINGS.PARRY_PER_PCT; break;
      case 'BLOCK_RATING': vec.blockPct += val / RATINGS.BLOCK_PER_PCT; break;
      case 'BLOCK_VALUE': vec.blockValue += val; break;
      case 'DEFENSE_SKILL_RATING': vec.defense += val / RATINGS.DEFENSE_PER_SKILL; break;
      case 'MANA_REGENERATION': vec.mp5 += val; break;
      case 'HEALTH_REGEN': vec.hp5 += val; break;
      case 'WEAPON_DAMAGE': vec.weaponDamageBonus += val; break;
      case 'AXES_SKILL': vec.weaponSkills.axes = (vec.weaponSkills.axes || 0) + val; break;
      case 'SWORDS_SKILL': vec.weaponSkills.swords = (vec.weaponSkills.swords || 0) + val; break;
      case 'MACES_SKILL': vec.weaponSkills.maces = (vec.weaponSkills.maces || 0) + val; break;
      case 'DAGGERS_SKILL': vec.weaponSkills.daggers = (vec.weaponSkills.daggers || 0) + val; break;
      case 'FIST_WEAPONS_SKILL': vec.weaponSkills.fist = (vec.weaponSkills.fist || 0) + val; break;
      case 'TWO_HANDED_AXES_SKILL': vec.weaponSkills.twoHandAxes = (vec.weaponSkills.twoHandAxes || 0) + val; break;
      case 'TWO_HANDED_MACES_SKILL': vec.weaponSkills.twoHandMaces = (vec.weaponSkills.twoHandMaces || 0) + val; break;
      case 'TWO_HANDED_SWORDS_SKILL': vec.weaponSkills.twoHandSwords = (vec.weaponSkills.twoHandSwords || 0) + val; break;
      case 'POLEARMS_SKILL': vec.weaponSkills.polearms = (vec.weaponSkills.polearms || 0) + val; break;
      case 'BOWS_SKILL': vec.weaponSkills.bows = (vec.weaponSkills.bows || 0) + val; break;
      default: break;
    }
  }
  return vec;
}

// Parses a permanent enchant from either DB `SpellItemEnchantment` row or a text query like "+15 Agility" / "Crusader".
export function parseEnchant({ enchantId = null, enchantQuery = null, enchantName = null } = {}, db = null) {
  const stats = emptyStats();
  const procs = [];
  const unmodeled = [];
  let row = null;
  if (enchantId && db?.getEnchant) {
    row = db.getEnchant(Number(enchantId));
  }
  const label = row?.name || enchantName || enchantQuery || (enchantId ? `Enchant #${enchantId}` : null);
  if (!label && !row) return null;

  let parsedAny = false;
  if (row?.effects?.length) {
    for (const eff of row.effects) {
      // WoW SpellItemEnchantment Effect types:
      //   2 = Damage (weapon dmg), 4 = Defense/Armor, 5 = Stat (arg = ITEM_MOD_*), 3 = Equip Spell, 1 = Combat Spell proc
      if (eff.type === 5 && eff.points) {
        applyRawStatCode(stats, eff.arg, eff.points);
        parsedAny = true;
      } else if (eff.type === 2 && eff.points) {
        stats.weaponDamageBonus += eff.points;
        parsedAny = true;
      } else if (eff.type === 4 && eff.points) {
        stats.armor += eff.points;
        parsedAny = true;
      }
    }
  }

  // Match known proc enchants (Crusader, Fiery, Lifestealing).
  const text = String(label || '');
  for (const k of KNOWN_ENCHANTS) {
    if (k.match.test(text)) {
      if (k.proc) { procs.push(k.proc); parsedAny = true; }
      return { id: row?.id || enchantId || null, name: label, stats, procs, unmodeled };
    }
  }

  // Fallback text parser for enchant queries ("+15 Agility", "+30 Spell Power", "+5 Weapon Damage", "+4 All Stats").
  if (!parsedAny && text) {
    parsedAny = parseStatTextInto(text, stats);
  }
  if (!parsedAny && text) {
    unmodeled.push(`Enchant: ${text}`);
  }
  return { id: row?.id || enchantId || null, name: label, stats, procs, unmodeled };
}

function parseStatTextInto(text, stats) {
  let matched = false;
  const s = String(text || '');
  const allStats = s.match(/\+(\d+)\s+to\s+all\s+stats|\+(\d+)\s+all\s+stats/i);
  if (allStats) {
    const n = Number(allStats[1] || allStats[2]);
    stats.strength += n; stats.agility += n; stats.stamina += n; stats.intellect += n; stats.spirit += n;
    matched = true;
  }
  const rules = [
    [/\+(\d+)\s*(?:to\s*)?strength\b/i, (n) => { stats.strength += n; }],
    [/\+(\d+)\s*(?:to\s*)?agility\b/i, (n) => { stats.agility += n; }],
    [/\+(\d+)\s*(?:to\s*)?stamina\b/i, (n) => { stats.stamina += n; }],
    [/\+(\d+)\s*(?:to\s*)?intellect\b/i, (n) => { stats.intellect += n; }],
    [/\+(\d+)\s*(?:to\s*)?spirit\b/i, (n) => { stats.spirit += n; }],
    [/\+(\d+)\s*(?:to\s*)?health\b/i, (n) => { stats.health += n; }],
    [/\+(\d+)\s*(?:to\s*)?mana\b/i, (n) => { stats.mana += n; }],
    [/\+(\d+)\s*(?:to\s*)?armor\b/i, (n) => { stats.armor += n; }],
    [/\+(\d+)\s*(?:to\s*)?defense\b/i, (n) => { stats.defense += n; }],
    [/\+(\d+)\s*(?:to\s*)?ranged attack power\b/i, (n) => { stats.rangedAttackPower += n; }],
    [/\+(\d+)\s*(?:to\s*)?attack power\b/i, (n) => { stats.attackPower += n; }],
    [/\+(\d+)\s*(?:to\s*)?(?:spell power|spell damage and healing|damage and healing)\b/i, (n) => { stats.spellPower += n; stats.healingPower += n; }],
    [/\+(\d+)\s*(?:to\s*)?healing(?:\s*power|\s*spells)?\b/i, (n) => { stats.healingPower += n; }],
    [/\+(\d+)\s*(?:to\s*)?(?:weapon\s+)?damage\b/i, (n) => { stats.weaponDamageBonus += n; }],
    [/\+(\d+(?:\.\d+)?)%\s*(?:chance to )?hit\b/i, (n) => { stats.hitPct += n; stats.spellHitPct += n; }],
    [/\+(\d+(?:\.\d+)?)%\s*(?:chance to )?crit(?:ical strike)?\b/i, (n) => { stats.critPct += n; stats.rangedCritPct += n; stats.spellCritPct += n; }],
    [/\+(\d+(?:\.\d+)?)%\s*(?:attack\s+)?(?:speed|haste)\b/i, (n) => { stats.hastePct += n; }],
    [/(\d+)\s*mana\s*(?:per|every)\s*5/i, (n) => { stats.mp5 += n; }],
  ];
  for (const [re, fn] of rules) {
    const m = s.match(re);
    if (m) { fn(Number(m[1])); matched = true; }
  }
  return matched;
}

// Parses weapon damage string ("66 - 124" or "66-124") into { min, max }.
export function parseWeaponDamageRange(str) {
  if (typeof str !== 'string') return null;
  const m = str.match(/(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const min = Number(m[1]);
  const max = Number(m[2]);
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= 0) return null;
  return { min, max };
}

// Infers weapon category and normalized speed from item type / subclass / equipSlot.
export function classifyWeapon(rawItem, dbItem = null) {
  const equipSlot = rawItem.equipSlot || dbItem?.equipSlot || '';
  const typeText = normalizeText(rawItem.type || dbItem?.type || '');
  const classId = dbItem?.classId;
  const sub = dbItem?.subclassId;

  const isTwoHand = equipSlot === 'INVTYPE_2HWEAPON'
    || (classId === 2 && [1, 5, 6, 8, 10].includes(sub))
    || /two-hand|2h|polearm|staff|staves/.test(typeText);

  const isRanged = ['INVTYPE_RANGED', 'INVTYPE_RANGEDRIGHT', 'INVTYPE_THROWN'].includes(equipSlot)
    || (classId === 2 && [2, 3, 16, 18, 19].includes(sub));

  const isWand = (classId === 2 && sub === 19) || /\bwand/.test(typeText);
  const isShield = equipSlot === 'INVTYPE_SHIELD' || (classId === 4 && sub === 6) || /\bshield/.test(typeText);
  const isHoldable = equipSlot === 'INVTYPE_HOLDABLE';
  const isWeapon = classId === 2
    || ['INVTYPE_WEAPON', 'INVTYPE_2HWEAPON', 'INVTYPE_WEAPONMAINHAND', 'INVTYPE_WEAPONOFFHAND', 'INVTYPE_RANGED', 'INVTYPE_RANGEDRIGHT', 'INVTYPE_THROWN'].includes(equipSlot)
    || Boolean(rawItem.weaponDamage || rawItem.weaponSpeed || dbItem?.weaponMinDmg);

  let weaponSkillKey = null;
  let weaponType = null;
  if (isWeapon && !isWand) {
    if (sub === 15 || /dagger/.test(typeText)) { weaponType = 'dagger'; weaponSkillKey = 'daggers'; }
    else if (sub === 13 || /fist/.test(typeText)) { weaponType = 'fist'; weaponSkillKey = 'fist'; }
    else if (sub === 6 || /polearm/.test(typeText)) { weaponType = 'polearm'; weaponSkillKey = 'polearms'; }
    else if (sub === 10 || /stave|staff/.test(typeText)) { weaponType = 'staff'; weaponSkillKey = 'staves'; }
    else if (sub === 2 || /\bbow/.test(typeText)) { weaponType = 'bow'; weaponSkillKey = 'bows'; }
    else if (sub === 3 || /\bgun/.test(typeText)) { weaponType = 'gun'; weaponSkillKey = 'guns'; }
    else if (sub === 18 || /crossbow/.test(typeText)) { weaponType = 'crossbow'; weaponSkillKey = 'crossbows'; }
    else if (sub === 16 || /thrown/.test(typeText)) { weaponType = 'thrown'; weaponSkillKey = 'thrown'; }
    else if (sub === 1 || (isTwoHand && /axe/.test(typeText))) { weaponType = 'axe'; weaponSkillKey = 'twoHandAxes'; }
    else if (sub === 5 || (isTwoHand && /mace/.test(typeText))) { weaponType = 'mace'; weaponSkillKey = 'twoHandMaces'; }
    else if (sub === 8 || (isTwoHand && /sword/.test(typeText))) { weaponType = 'sword'; weaponSkillKey = 'twoHandSwords'; }
    else if (sub === 0 || /axe/.test(typeText)) { weaponType = 'axe'; weaponSkillKey = 'axes'; }
    else if (sub === 4 || /mace/.test(typeText)) { weaponType = 'mace'; weaponSkillKey = 'maces'; }
    else if (sub === 7 || /sword/.test(typeText)) { weaponType = 'sword'; weaponSkillKey = 'swords'; }
  }

  let normalizedSpeed = NORMALIZED_SPEED.oneHand;
  if (weaponType === 'dagger') normalizedSpeed = NORMALIZED_SPEED.dagger;
  else if (isTwoHand) normalizedSpeed = NORMALIZED_SPEED.twoHand;
  else if (isRanged) normalizedSpeed = NORMALIZED_SPEED.ranged;

  return { isWeapon, isTwoHand, isRanged, isWand, isShield, isHoldable, weaponType, weaponSkillKey, normalizedSpeed };
}

// Curated iconic Classic/Forever item effects (by itemId) whose proc rates are
// well established in Classic/Forever logs and sims.
const ICONIC_ITEM_PROCS = {
  11815: [{ kind: 'extra_swing', chance: 0.02, label: 'Hand of Justice (2% extra attack)' }],
  17705: [{ kind: 'extra_swing', chance: 0.04, label: 'Thrash Blade (~4% extra attack)' }],
  11684: [{ kind: 'extra_swing', chance: 0.04, extraSwings: 2, label: 'Ironfoe (~4% for 2 extra attacks)' }],
  871:   [{ kind: 'extra_swing', chance: 0.045, label: 'Flurry Axe (~4.5% extra attack)' }],
};

// Parses Equip:, Use:, and Chance on hit: lines into stats/procs, while sending
// anything unrecognized verbatim into `unmodeledEffects`.
function parseItemEffects(effectLines, dbEffects, itemId, existingStats, { targetType = 'normal', fightLengthSec = 60 } = {}) {
  const extraStats = emptyStats();
  const procs = [];
  const unmodeled = [];

  if (ICONIC_ITEM_PROCS[itemId]) {
    procs.push(...ICONIC_ITEM_PROCS[itemId]);
  }

  // Combine tooltip lines + DB effect descriptions (deduplicating similar text).
  const rawLines = [];
  const seen = new Set();
  const pushLine = (text, meta = {}) => {
    const clean = String(text || '').trim();
    if (!clean) return;
    // Skip set bonus lines (handled cleanly by set tracker).
    if (/^\(\d+\)\s*set\b|^set:/i.test(clean)) return;
    const key = normalizeText(clean);
    if (seen.has(key)) return;
    seen.add(key);
    rawLines.push({ text: clean, ...meta });
  };
  for (const l of effectLines || []) pushLine(l, {});
  for (const e of dbEffects || []) {
    const desc = e.description && !/\$\w/.test(e.description) ? e.description : null;
    if (desc) pushLine(`${e.trigger}: ${desc}`, { trigger: e.trigger, cooldownSec: e.cooldownSec, spellName: e.spellName });
  }

  for (const entry of rawLines) {
    const line = entry.text;
    const isEquip = /^equip:/i.test(line) || entry.trigger === 'Equip';
    const isUse = /^use:/i.test(line) || entry.trigger === 'Use';
    const isProc = /^chance on hit:/i.test(line) || entry.trigger === 'Chance on hit';

    if (ICONIC_ITEM_PROCS[itemId] && (isProc || /extra attack/i.test(line))) {
      continue; // Already modeled by iconic table
    }

    // 1. Conditional vs-mob-type AP / SP ("Increases attack power by 81 when fighting Undead.")
    const vsMatch = line.match(/increases?\s+(attack power|ranged attack power|spell (?:damage|power)(?: and healing)?)\s+by\s+(?:up to\s+)?(\d+)\s+when\s+fighting\s+(undead|demons?|beasts?|dragonkin|elementals?|giants?|humanoids?)/i);
    if (vsMatch) {
      const kind = vsMatch[1].toLowerCase();
      const val = Number(vsMatch[2]);
      const mob = vsMatch[3].toLowerCase().replace(/s$/, '');
      if (targetType && targetType.replace(/s$/, '') === mob) {
        if (kind.includes('ranged')) extraStats.rangedAttackPower += val;
        else if (kind.includes('attack')) extraStats.attackPower += val;
        else extraStats.spellPower += val;
      }
      continue;
    }

    // 2. Equip: flat % hit / crit / dodge / parry / block / spell power / MP5 / weapon skill.
    //    Only apply when not ALREADY carried in `existingStats` (prevents double-counting
    //    Forever items that send BOTH HIT_RATING=10 AND "Equip: Improves your chance to hit by 1.0%.").
    if (isEquip) {
      let handled = false;
      let m;
      if ((m = line.match(/chance to hit with spells.*?(\d+(?:\.\d+)?)%/i))) {
        if (!existingStats.spellHitPct) extraStats.spellHitPct += Number(m[1]);
        handled = true;
      } else if ((m = line.match(/chance to hit.*?(\d+(?:\.\d+)?)%/i))) {
        if (!existingStats.hitPct) {
          extraStats.hitPct += Number(m[1]);
          extraStats.spellHitPct += Number(m[1]);
        }
        handled = true;
      } else if ((m = line.match(/critical strike with spells.*?(\d+(?:\.\d+)?)%/i))) {
        if (!existingStats.spellCritPct) extraStats.spellCritPct += Number(m[1]);
        handled = true;
      } else if ((m = line.match(/critical strike.*?(\d+(?:\.\d+)?)%/i))) {
        if (!existingStats.critPct) {
          extraStats.critPct += Number(m[1]);
          extraStats.rangedCritPct += Number(m[1]);
          extraStats.spellCritPct += Number(m[1]);
        }
        handled = true;
      } else if ((m = line.match(/chance to dodge.*?(\d+(?:\.\d+)?)%/i))) {
        if (!existingStats.dodgePct) extraStats.dodgePct += Number(m[1]);
        handled = true;
      } else if ((m = line.match(/chance to parry.*?(\d+(?:\.\d+)?)%/i))) {
        if (!existingStats.parryPct) extraStats.parryPct += Number(m[1]);
        handled = true;
      } else if ((m = line.match(/chance to block.*?(\d+(?:\.\d+)?)%/i))) {
        if (!existingStats.blockPct) extraStats.blockPct += Number(m[1]);
        handled = true;
      } else if ((m = line.match(/block value of your shield by (\d+)/i))) {
        if (!existingStats.blockValue) extraStats.blockValue += Number(m[1]);
        handled = true;
      } else if ((m = line.match(/increased defense \+(\d+)/i))) {
        if (!existingStats.defense) extraStats.defense += Number(m[1]);
        handled = true;
      } else if ((m = line.match(/damage and healing done by magical spells and effects by up to (\d+)/i))) {
        if (!existingStats.spellPower) { extraStats.spellPower += Number(m[1]); extraStats.healingPower += Number(m[1]); }
        handled = true;
      } else if ((m = line.match(/healing done by spells and effects by up to (\d+)/i))) {
        if (!existingStats.healingPower) extraStats.healingPower += Number(m[1]);
        handled = true;
      } else if ((m = line.match(/damage done by (holy|fire|nature|frost|shadow|arcane) spells and effects by up to (\d+)/i))) {
        const sc = m[1].toLowerCase();
        if (!existingStats.spellPowerBySchool[sc]) extraStats.spellPowerBySchool[sc] += Number(m[2]);
        handled = true;
      } else if ((m = line.match(/restores (\d+) mana per 5 sec/i))) {
        if (!existingStats.mp5) extraStats.mp5 += Number(m[1]);
        handled = true;
      } else if ((m = line.match(/\+(\d+)\s*(?:ranged )?attack power/i))) {
        const isRanged = /ranged/i.test(m[0]);
        if (isRanged) { if (!existingStats.rangedAttackPower) extraStats.rangedAttackPower += Number(m[1]); }
        else if (!existingStats.attackPower) extraStats.attackPower += Number(m[1]);
        handled = true;
      } else if ((m = line.match(/increased (two-handed )?(axes|swords|maces|daggers|bows|guns|crossbows|polearms|staves|fist weapons) \+(\d+)/i))) {
        const twoH = Boolean(m[1]);
        const base = m[2].toLowerCase();
        const key = base === 'fist weapons' ? 'fist' : twoH ? `twoHand${base[0].toUpperCase()}${base.slice(1)}` : base;
        if (!existingStats.weaponSkills[key]) extraStats.weaponSkills[key] = Number(m[3]);
        handled = true;
      } else if ((m = line.match(/(\d+)% chance on melee hit to gain an extra attack/i))) {
        procs.push({ kind: 'extra_swing', chance: Number(m[1]) / 100, label: line });
        handled = true;
      }
      if (handled) continue;
    }

    // 3. Use: timed stat buff trinkets/weapons ("Use: Increases attack power by 200 for 20 sec. (2 Min Cooldown)")
    if (isUse) {
      const m = line.match(/increases?\s+(?:your\s+)?(attack power|ranged attack power|spell (?:power|damage(?: and healing)?)|damage and healing(?: done by magical spells and effects)?|healing|attack speed|haste|strength|agility)\s+by\s+(?:up to\s+)?(\d+)(%?)\s+for\s+(\d+)\s*sec/i);
      if (m) {
        const kind = m[1].toLowerCase();
        const val = Number(m[2]);
        const dur = Number(m[4]);
        const cdMin = line.match(/\((\d+(?:\.\d+)?)\s*min\s*cooldown\)/i);
        const cdSecMatch = line.match(/\((\d+)\s*sec\s*cooldown\)/i);
        const cdSec = entry.cooldownSec || (cdMin ? Number(cdMin[1]) * 60 : cdSecMatch ? Number(cdSecMatch[1]) : 120);
        // Effective uptime across fightLengthSec: active for min(dur, fightLen) per cdSec window.
        const uses = Math.max(1, Math.floor((fightLengthSec - 1) / cdSec) + 1);
        const activeSec = Math.min(fightLengthSec, uses * dur);
        const uptime = fightLengthSec > 0 ? activeSec / fightLengthSec : dur / cdSec;
        const avgVal = val * uptime;
        if (kind.includes('ranged')) extraStats.rangedAttackPower += avgVal;
        else if (kind.includes('attack power')) extraStats.attackPower += avgVal;
        else if (kind.includes('healing') && !kind.includes('damage')) extraStats.healingPower += avgVal;
        else if (kind.includes('spell') || kind.includes('damage and healing')) {
          extraStats.spellPower += avgVal;
          extraStats.healingPower += avgVal;
        } else if (kind.includes('speed') || kind.includes('haste')) extraStats.hastePct += avgVal;
        else if (kind.includes('strength')) extraStats.strength += avgVal;
        else if (kind.includes('agility')) extraStats.agility += avgVal;
        procs.push({ kind: 'on_use_modeled', label: `${line} (~${Math.round(uptime * 100)}% avg uptime over ${fightLengthSec}s)` });
        continue;
      }
    }

    // 4. Chance on hit: direct damage or DoT procs using Forever default 1.08 PPM
    //    (mythicsim-forever-engine docs/forever-chance-on-hit.md: 1.8% * weaponSpeed).
    if (isProc) {
      const extraSwing = line.match(/grants?\s+(?:an?\s+)?(\d+)?\s*extra\s+attack/i);
      if (extraSwing) {
        procs.push({ kind: 'extra_swing', ppm: DEFAULT_PROC_PPM, extraSwings: Number(extraSwing[1]) || 1, label: `${line} (~${DEFAULT_PROC_PPM} PPM)` });
        continue;
      }
      const directDmg = line.match(/(?:for|causing|dealing|deals?)\s+(\d+)(?:\s*to\s*(\d+))?\s*(physical|fire|frost|shadow|nature|arcane|holy)?\s*damage/i);
      const dotDmg = line.match(/(\d+)\s*(?:additional\s+)?(?:physical|fire|frost|shadow|nature|arcane|holy)?\s*damage\s+every\s+(\d+(?:\.\d+)?)\s*sec\s+for\s+(\d+)\s*sec/i);
      const overDmg = line.match(/for\s+(\d+)\s*(?:physical|fire|frost|shadow|nature|arcane|holy)?\s*damage\s+over\s+(\d+)\s*sec/i);
      if (directDmg || dotDmg || overDmg) {
        let avg = 0;
        let school = 'physical';
        if (directDmg) {
          const lo = Number(directDmg[1]);
          const hi = directDmg[2] ? Number(directDmg[2]) : lo;
          avg += (lo + hi) / 2;
          if (directDmg[3]) school = directDmg[3].toLowerCase();
        }
        if (dotDmg) {
          const tick = Number(dotDmg[1]);
          const period = Number(dotDmg[2]) || 2;
          const dur = Number(dotDmg[3]) || period;
          avg += tick * (dur / period);
        } else if (overDmg && !directDmg) {
          avg += Number(overDmg[1]);
        }
        if (avg > 0) {
          procs.push({ kind: 'damage', school, avgDmg: avg, ppm: DEFAULT_PROC_PPM, label: `${line} (~${DEFAULT_PROC_PPM} PPM est.)` });
          continue;
        }
      }
    }

    // Anything not cleanly modeled is preserved verbatim for the LLM!
    unmodeled.push(line);
  }

  return { extraStats, procs, unmodeled };
}

// Builds a normalized item model by combining live snapshot data (if any) with
// `game-data.sqlite` data (always consulted when db is available).
export function normalizeItem(rawItem, { db = null, targetType = 'normal', fightLengthSec = 60, overrideEnchant = null, stripEnchant = false } = {}) {
  const itemId = Number(rawItem?.itemId) || 0;
  const dbItem = itemId > 0 && db?.getItem ? db.getItem(itemId) : null;
  const dbEffects = itemId > 0 && db?.getItemEffects ? db.getItemEffects(itemId) : [];

  if (!rawItem && !dbItem) return null;
  const src = rawItem || {};

  // Prefer live tooltip stats when present (they include random suffixes & exact
  // client values), filling in any missing base fields from game-data.sqlite.
  const mergedStatMap = {
    ...(dbItem?.stats || {}),
    ...(src.stats || {}),
  };
  const baseStats = parseStatMap(mergedStatMap);
  if (!baseStats.armor && dbItem?.armor > 0) baseStats.armor = dbItem.armor;

  const wClass = classifyWeapon(src, dbItem);
  const liveRange = parseWeaponDamageRange(src.weaponDamage);
  const minDmg = liveRange?.min ?? src.weaponMinDmg ?? dbItem?.weaponMinDmg ?? 0;
  const maxDmg = liveRange?.max ?? src.weaponMaxDmg ?? dbItem?.weaponMaxDmg ?? 0;
  const speed = Number(src.weaponSpeed) || Number(dbItem?.weaponSpeed) || 0;
  const avgDmg = minDmg > 0 && maxDmg > 0 ? (minDmg + maxDmg) / 2 : 0;
  const weaponDps = avgDmg > 0 && speed > 0
    ? avgDmg / speed
    : Number(src.stats?.DAMAGE_PER_SECOND) || Number(dbItem?.weaponDps) || 0;

  // Permanent enchant handling:
  // `GetItemStats(link)` on WoW clients returns BASE item stats (excluding most
  // permanent enchants), so equipped items carry `enchantId` separately.
  const existingEnchant = (src.enchantId || src.enchant)
    ? parseEnchant({ enchantId: src.enchantId, enchantName: src.enchant }, db)
    : null;
  const activeEnchant = overrideEnchant
    ? parseEnchant(overrideEnchant, db)
    : stripEnchant
      ? null
      : existingEnchant;

  const { extraStats, procs, unmodeled } = parseItemEffects(
    src.effects,
    dbEffects,
    itemId,
    baseStats,
    { targetType, fightLengthSec },
  );

  let totalStats = addStats(baseStats, extraStats, 1);
  const allProcs = [...procs];
  const allUnmodeled = [...unmodeled];
  if (activeEnchant) {
    totalStats = addStats(totalStats, activeEnchant.stats, 1);
    allProcs.push(...activeEnchant.procs);
    allUnmodeled.push(...activeEnchant.unmodeled);
  }

  // Data completeness checks (strictly report missing combat info rather than guessing).
  const missingReasons = [];
  const hasAnyStats = Object.entries(totalStats).some(([k, v]) => {
    if (k === 'spellPowerBySchool') return Object.values(v).some((x) => x !== 0);
    if (k === 'weaponSkills') return Object.keys(v).length > 0;
    return v !== 0;
  });
  if (wClass.isWeapon && !wClass.isWand && !(avgDmg > 0 && speed > 0)) {
    missingReasons.push('Missing weapon min/max damage or attack speed');
  }
  if (!wClass.isWeapon && !hasAnyStats && allProcs.length === 0 && allUnmodeled.length === 0) {
    missingReasons.push('No combat stats or effects found in snapshot or local game DB');
  }

  const equipSlot = src.equipSlot || dbItem?.equipSlot || null;
  const slots = src.slots || dbItem?.slots || (src.slot ? [src.slot] : null);
  const effectiveMinDmg = minDmg > 0 ? minDmg + totalStats.weaponDamageBonus : 0;
  const effectiveMaxDmg = maxDmg > 0 ? maxDmg + totalStats.weaponDamageBonus : 0;
  const effectiveAvgDmg = effectiveMinDmg > 0 && effectiveMaxDmg > 0 ? (effectiveMinDmg + effectiveMaxDmg) / 2 : 0;

  return {
    itemId: itemId || null,
    name: src.name || dbItem?.name || (itemId ? `Item #${itemId}` : 'Unknown Item'),
    quality: src.quality || dbItem?.quality || null,
    itemLevel: src.itemLevel || dbItem?.itemLevel || null,
    reqLevel: src.reqLevel || dbItem?.reqLevel || null,
    type: src.type || dbItem?.type || null,
    slot: src.slot || null,
    equipSlot,
    slots,
    classId: dbItem?.classId ?? null,
    subclassId: dbItem?.subclassId ?? null,
    itemSet: src.itemSet || dbItem?.itemSet || null,
    allowableClass: dbItem?.allowableClass ?? -1,
    enchant: activeEnchant,
    originalEnchant: existingEnchant,
    stats: totalStats,
    procs: allProcs,
    unmodeledEffects: allUnmodeled,
    weapon: wClass.isWeapon ? {
      ...wClass,
      minDmg: effectiveMinDmg,
      maxDmg: effectiveMaxDmg,
      avgDmg: effectiveAvgDmg,
      speed,
      dps: speed > 0 && effectiveAvgDmg > 0 ? effectiveAvgDmg / speed : weaponDps,
    } : null,
    isShield: wClass.isShield,
    isHoldable: wClass.isHoldable,
    hasCombatData: missingReasons.length === 0,
    missingReasons,
  };
}
