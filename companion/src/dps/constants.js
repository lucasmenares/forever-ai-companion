// WoW Forever combat constants, rating conversions, attack tables, and armor
// mitigation formulas, aligned with MythicSim Forever Engine
// (sage3648/mythicsim-forever-engine) and WoWSims Forever (wowsims/forever).
//
// All values are kept data-driven in this module so future WoW Forever
// hotfixes require only targeted constant updates.

// Combat ratings per 1% (or 1 skill point for Defense).
// Verified against wowsims/forever assets/db_inputs/basestats-forever/CombatRatings.txt
// (constant across levels 1-60 in WoW Forever).
export const RATINGS = {
  HIT_PER_PCT: 10,           // Unified: feeds Melee, Ranged, and Spell Hit %
  CRIT_PER_PCT: 14,          // Unified: feeds Melee, Ranged, and Spell Crit %
  HASTE_PER_PCT: 10,         // Unified: feeds Melee, Ranged, and Spell Haste %
  EXPERTISE_PER_PCT: 10,     // Reduces target Dodge & Parry %
  DODGE_PER_PCT: 12,
  PARRY_PER_PCT: 15,
  BLOCK_PER_PCT: 5,
  DEFENSE_PER_SKILL: 1,      // 1 skill = 0.04% miss/dodge/parry/block/-crit taken
  AVOIDANCE_PER_DEFENSE: 0.04,
};

// WoW Forever Dec 1, 2026 hotfix: 15 HP per Stamina above 20 (was 10 in Classic).
export const STAMINA_HP_PER_POINT = 15;
export const INTELLECT_MANA_PER_POINT = 15;
export const AP_PER_DPS = 14;
export const DUAL_WIELD_MISS_PENALTY = 0.19;
export const FOREVER_SPELL_MISS_FLOOR = 0.0; // Unremovable 1% boss spell miss removed in Forever
export const DEFAULT_PROC_PPM = 1.08;        // 1.8% * weaponSpeed (Forever default ProcChance=101)

// Normalized weapon speeds (wowsims/forever sim/core/attack.go).
export const NORMALIZED_SPEED = {
  dagger: 1.7,
  oneHand: 2.4,
  twoHand: 3.3,
  ranged: 2.8,
};

// Per-class primary stat scaling at level 60. Agility->Crit and Intellect->SpellCrit
// scale smoothly with character level via levelFactor(level).
export const CLASS_STAT_SCALING = {
  WARRIOR: {
    strToAp: 2, agiToAp: 0, agiToRap: 1, agiPerCrit60: 20, agiPerDodge60: 20,
    intPerSpellCrit60: 80, strToBlockValue: 0.05, manaUser: false,
  },
  PALADIN: {
    strToAp: 2, agiToAp: 0, agiToRap: 0, agiPerCrit60: 20, agiPerDodge60: 20,
    intPerSpellCrit60: 54, strToBlockValue: 0.05, manaUser: true,
  },
  HUNTER: {
    strToAp: 1, agiToAp: 1, agiToRap: 2, agiPerCrit60: 53, agiPerDodge60: 26.5,
    intPerSpellCrit60: 80, strToBlockValue: 0, manaUser: true,
  },
  ROGUE: {
    strToAp: 1, agiToAp: 1, agiToRap: 1, agiPerCrit60: 29, agiPerDodge60: 14.5,
    intPerSpellCrit60: 80, strToBlockValue: 0, manaUser: false,
  },
  PRIEST: {
    strToAp: 1, agiToAp: 0, agiToRap: 0, agiPerCrit60: 20, agiPerDodge60: 20,
    intPerSpellCrit60: 59.5, strToBlockValue: 0, manaUser: true,
  },
  SHAMAN: {
    strToAp: 2, agiToAp: 0, agiToRap: 0, agiPerCrit60: 20, agiPerDodge60: 20,
    intPerSpellCrit60: 59.5, strToBlockValue: 0.05, manaUser: true,
  },
  MAGE: {
    strToAp: 1, agiToAp: 0, agiToRap: 0, agiPerCrit60: 20, agiPerDodge60: 20,
    intPerSpellCrit60: 59.5, strToBlockValue: 0, manaUser: true,
  },
  WARLOCK: {
    strToAp: 1, agiToAp: 0, agiToRap: 0, agiPerCrit60: 20, agiPerDodge60: 20,
    intPerSpellCrit60: 60.6, strToBlockValue: 0, manaUser: true,
  },
  DRUID: {
    strToAp: 2, agiToAp: 0, agiToRap: 0, agiPerCrit60: 20, agiPerDodge60: 20,
    intPerSpellCrit60: 60, strToBlockValue: 0, manaUser: true,
    // Cat Form grants +1 AP/Agi in addition to +2 AP/Str.
    catAgiToAp: 1,
  },
};

export function classScaling(classToken, level = 60) {
  const base = CLASS_STAT_SCALING[String(classToken || '').toUpperCase()] || CLASS_STAT_SCALING.WARRIOR;
  const lvl = Math.max(1, Math.min(60, Number(level) || 60));
  // Lower levels require proportionally fewer Agi/Int points per 1% crit/dodge.
  const scale = 0.25 + 0.75 * (lvl / 60);
  return {
    ...base,
    agiPerCrit: base.agiPerCrit60 * scale,
    agiPerDodge: base.agiPerDodge60 * scale,
    intPerSpellCrit: base.intPerSpellCrit60 * scale,
  };
}

// Armor mitigation formula (verified against wowsims/forever sim/core/armor_test.go):
//   armorConstant = 400 + 85 * attackerLevel
//   DR = min(0.75, effectiveArmor / (effectiveArmor + armorConstant))
export function armorConstant(attackerLevel) {
  const lvl = Math.max(1, Number(attackerLevel) || 60);
  return 400 + 85 * lvl;
}

export function armorDamageReduction(armor, attackerLevel, armorPen = 0) {
  const eff = Math.max(0, (Number(armor) || 0) - Math.max(0, Number(armorPen) || 0));
  const c = armorConstant(attackerLevel);
  return Math.min(0.75, eff / (eff + c));
}

// Target encounter presets.
export function resolveTargetProfile({ playerLevel = 60, target = 'auto', targetCount = 1, targetType = 'normal', armorPreset = 'auto', fightLengthSec = null, position = null, group = null } = {}) {
  const lvl = Math.max(1, Math.min(60, Number(playerLevel) || 60));
  let preset = String(target || 'auto').toLowerCase();
  if (preset === 'auto') {
    const inst = String(position?.instanceType || '').toLowerCase();
    if (inst === 'raid' || (lvl >= 60 && group?.raid)) preset = 'raid_boss';
    else if (inst === 'party' || (group?.size >= 3 && group?.size <= 5)) preset = 'dungeon';
    else if (lvl >= 60) preset = 'raid_boss';
    else preset = 'leveling';
  }
  const levelDelta = preset === 'raid_boss' ? 3 : preset === 'dungeon' ? 2 : 0;
  const targetLevel = lvl + levelDelta;

  // Baseline target armor (3731 for lvl 63 raid boss per wowsims/forever armor_test.go).
  const baseArmor = preset === 'raid_boss'
    ? Math.round(3731 * (targetLevel / 63))
    : preset === 'dungeon'
      ? Math.round(2900 * (targetLevel / 62))
      : Math.round(2200 * (targetLevel / 60));

  const resolvedArmorPreset = armorPreset === 'auto'
    ? (preset === 'raid_boss' ? 'raid_debuffed' : 'solo')
    : String(armorPreset).toLowerCase();

  // Raid debuffs (Sunder Armor + Faerie Fire + Curse of Recklessness) reduce boss armor substantially.
  const armorReductionDebuff = resolvedArmorPreset === 'raid_debuffed'
    ? Math.min(baseArmor, Math.round(baseArmor * 0.72))
    : 0;
  const armor = Math.max(0, baseArmor - armorReductionDebuff);

  const duration = Number(fightLengthSec) > 0
    ? Number(fightLengthSec)
    : preset === 'raid_boss' ? 150 : preset === 'dungeon' ? 60 : 20;

  return {
    preset,
    levelDelta,
    targetLevel,
    targetCount: Math.max(1, Math.min(20, Math.round(Number(targetCount) || 1))),
    targetType: String(targetType || 'normal').toLowerCase(),
    armorPreset: resolvedArmorPreset,
    baseArmor,
    armor,
    fightLengthSec: duration,
  };
}

// Weapon-skill avoidance helper from mythicsim-forever-engine prepare/weapon_skill.rs.
function weaponSkillAvoidance(gap, perPointFar) {
  if (gap > 10) return 0.05 + gap * perPointFar;
  if (gap >= 0) return 0.05 + gap * 0.001;
  return Math.max(0, 0.05 + gap * 0.0004);
}

// Attack table for player vs enemy at `levelDelta = targetLevel - playerLevel`.
// Matches mythicsim-forever-engine prepare/attack.rs + docs/level-gap.md + prepare/weapon_skill.rs.
export function computeAttackTable({
  playerLevel = 60,
  targetLevel = 60,
  weaponSkill = null,     // Actual character skill (e.g. 280 or 300 or 305); defaults to playerLevel * 5
  bonusWeaponSkill = 0,   // Additional weapon skill from gear/talents/sets
  expertisePct = 0,       // Boss dodge/parry suppression %
  frontal = false,
} = {}) {
  const lvl = Math.max(1, Number(playerLevel) || 60);
  const baseSkillCap = lvl * 5;
  const effectiveSkill = (weaponSkill != null ? Number(weaponSkill) : baseSkillCap) + (Number(bonusWeaponSkill) || 0);
  const targetDefense = Math.max(5, Number(targetLevel) * 5);
  const delta = Math.round(targetLevel - lvl);
  const gap = targetDefense - effectiveSkill; // 15 for lvl 60 at 300 skill vs lvl 63 boss; 10 at 305 skill

  // Base table by level delta when at exact base skill cap (mythicsim prepare/attack.rs).
  const byDelta = (m2, d0, d1, d2, d3, d4 = d3, d5 = d3) => {
    if (delta <= -2) return m2;
    if (delta === -1) return (m2 + d0) / 2;
    if (delta === 0) return d0;
    if (delta === 1) return d1;
    if (delta === 2) return d2;
    if (delta === 3) return d3;
    if (delta === 4) return d4;
    return d5;
  };

  let baseMiss = byDelta(0.04, 0.05, 0.055, 0.06, 0.08, 0.09, 0.10);
  let baseDodge = byDelta(0.04, 0.05, 0.055, 0.06, 0.065, 0.07, 0.075);
  let baseParry = frontal ? byDelta(0.04, 0.05, 0.055, 0.06, 0.14, 0.17, 0.20) : 0;
  let hitSuppression = byDelta(0, 0, 0, 0, 0.01, 0.01, 0.01);
  let glanceChance = byDelta(0, 0.10, 0.20, 0.30, 0.40, 0.50, 0.60);
  let glanceMult = byDelta(0.95, 0.95, 0.95, 0.85, 0.65, 0.45, 0.25);

  // Adjust miss, dodge, hit suppression, and glancing multiplier when weapon skill differs
  // from baseSkillCap (either bonus skill > 0 OR under-leveled weapon skill!).
  if (effectiveSkill !== baseSkillCap && delta >= 0) {
    baseMiss = weaponSkillAvoidance(gap, 0.002);
    baseDodge = weaponSkillAvoidance(gap, 0.001);
    hitSuppression = gap > 10 ? Math.min(0.01, (gap - 10) * 0.002) : 0;
    // Glancing damage penalty scales smoothly from 0.65 at gap=15 to 0.85 at gap=10 to 0.95 at gap<=7.
    if (glanceChance > 0) {
      const low = Math.max(0.01, Math.min(0.91, 1.3 - 0.05 * gap));
      const high = Math.max(0.20, Math.min(0.99, 1.2 - 0.03 * gap));
      glanceMult = Math.max(0.15, Math.min(0.95, (low + high) / 2));
    }
  } else if (effectiveSkill < baseSkillCap && delta < 0) {
    // Under-trained weapon skill still penalizes miss/glancing even on lower mobs.
    const underGap = Math.max(0, targetDefense - effectiveSkill);
    baseMiss = Math.max(baseMiss, weaponSkillAvoidance(underGap, 0.002));
    if (underGap > 0) {
      glanceChance = Math.max(glanceChance, Math.min(0.40, 0.10 + underGap * 0.02));
      glanceMult = Math.max(0.35, Math.min(0.95, 1.0 - underGap * 0.02));
    }
  }

  const exp = Math.max(0, Number(expertisePct) || 0) / 100;
  const dodge = Math.max(0, baseDodge - exp);
  const parry = Math.max(0, baseParry - exp);

  // Spell miss (0% floor under Forever rules; 17% at +3 boss).
  const baseSpellMiss = byDelta(0.02, 0.04, 0.05, 0.06, 0.17, 0.28, 0.39);
  const meleeCritSuppression = byDelta(0, 0, 0.01, 0.02, 0.048, 0.058, 0.068);

  return {
    effectiveSkill,
    baseSkillCap,
    targetDefense,
    skillGap: gap,
    baseMiss,
    hitSuppression,
    yellowHitCapPct: Math.round((baseMiss + hitSuppression) * 1000) / 10,
    dwWhiteHitCapPct: Math.round((baseMiss + DUAL_WIELD_MISS_PENALTY + hitSuppression) * 1000) / 10,
    spellHitCapPct: Math.round(baseSpellMiss * 1000) / 10,
    dodge,
    parry,
    glanceChance,
    glanceMult,
    baseSpellMiss,
    meleeCritSuppression,
  };
}

// Rogue Poison data aligned with wowsims/forever sim/rogue/poisons.go.
export const ROGUE_POISONS = {
  instant: {
    baseChance: 0.20,
    apCoeff: 0.0100 * 1.205, // 0.01205 per proc (Build 71309 Forever raise)
    ranks: [
      { rank: 1, reqLevel: 20, avgDmg: 22 },
      { rank: 2, reqLevel: 28, avgDmg: 35 },
      { rank: 3, reqLevel: 36, avgDmg: 50 },
      { rank: 4, reqLevel: 44, avgDmg: 74 },
      { rank: 5, reqLevel: 52, avgDmg: 102 },
      { rank: 6, reqLevel: 60, avgDmg: 130 },
    ],
  },
  deadly: {
    baseChance: 0.30,
    apCoeffPerTickPerStack: 0.0089 * (24 / 18), // 0.011867 per tick per stack (Build 71309)
    maxStacks: 5,
    tickIntervalSec: 3,
    ranks: [
      { rank: 1, reqLevel: 30, avgTick: 9 },
      { rank: 2, reqLevel: 38, avgTick: 13 },
      { rank: 3, reqLevel: 46, avgTick: 20 },
      { rank: 4, reqLevel: 54, avgTick: 27 },
      { rank: 5, reqLevel: 60, avgTick: 34 },
    ],
  },
};

// Hunter Pet Forever scaling (mythicsim-forever-engine docs/mechanics.md).
export const HUNTER_PET = {
  apInherit: 0.10,        // 10% of hunter's higher AP (melee or ranged)
  critInherit: 1.0,       // 100% of hunter crit
  hitInherit: 1.0,        // 100% of hunter ranged hit
  spellHitRatio: 17 / 8,  // Pet spell hit = 17/8 * hunter ranged hit
  hpPerStamina: 2,
  baseDpsAt60: 60.5,      // 18.1 from own AP + 42.3 from weapon at lvl 60
};
