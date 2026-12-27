// Analytical WoW Forever combat, rotation, enhancer, defensive, and sustain
// models aligned with MythicSim Forever Engine and WoWSims Forever.
import {
  AP_PER_DPS,
  DUAL_WIELD_MISS_PENALTY,
  FOREVER_SPELL_MISS_FLOOR,
  HUNTER_PET,
  INTELLECT_MANA_PER_POINT,
  RATINGS,
  ROGUE_POISONS,
  STAMINA_HP_PER_POINT,
  armorDamageReduction,
  classScaling,
  computeAttackTable,
} from './constants.js';
import { normalizeText } from '../guide.js';

// Parses talent ranks from either Forever's modern format (`chosen: ["Malice 5/5", "Blade Flurry"]`)
// or Classic format (`trees: [{ name, points, talents: ["Malice 5/5"] }]`).
export function parseTalents(specialization) {
  const ranks = new Map();
  const addEntry = (str) => {
    if (typeof str !== 'string') return;
    const m = str.match(/^(.+?)\s+(\d+)\s*\/\s*\d+\s*$/);
    if (m) ranks.set(normalizeText(m[1]).trim(), Number(m[2]));
    else ranks.set(normalizeText(str).trim(), 1);
  };
  const t = specialization?.talents;
  if (Array.isArray(t?.chosen)) {
    for (const s of t.chosen) addEntry(s);
  }
  if (Array.isArray(t?.trees)) {
    for (const tree of t.trees) {
      for (const s of tree?.talents || []) addEntry(s);
    }
  }
  const treePoints = {};
  if (Array.isArray(t?.trees)) {
    for (const tree of t.trees) {
      if (tree?.name) treePoints[normalizeText(tree.name).trim()] = Number(tree.points) || 0;
    }
  }
  return {
    rank(name) { return ranks.get(normalizeText(name).trim()) || 0; },
    has(name) { return (ranks.get(normalizeText(name).trim()) || 0) > 0; },
    treePoints,
    all: ranks,
  };
}

// Reads actual character weapon skills from snapshot `skills[]` (e.g. Swords 280/280).
export function parseWeaponSkills(skillsList, defaultCap) {
  const map = {};
  const aliases = [
    ['twoHandSwords', /two-handed swords|espadas de dos manos|zweihandschwerter/i],
    ['twoHandAxes', /two-handed axes|hachas de dos manos|zweihandäxte|zweihandaxte/i],
    ['twoHandMaces', /two-handed maces|mazas de dos manos|zweihandstreitkolben/i],
    ['swords', /\bswords\b|espadas|schwerter/i],
    ['axes', /\baxes\b|hachas|äxte|axte/i],
    ['maces', /\bmaces\b|mazas|streitkolben/i],
    ['daggers', /daggers|dagas|dolche/i],
    ['fist', /unarmed|fist|sin armas|faustwaffen/i],
    ['polearms', /polearms|armas de asta|stangenwaffen/i],
    ['staves', /staves|bastones|stäbe|stabe/i],
    ['bows', /\bbows\b|arcos|bögen|bogen/i],
    ['guns', /\bguns\b|armas de fuego|schusswaffen/i],
    ['crossbows', /crossbows|ballestas|armbrüste|armbruste/i],
    ['thrown', /thrown|arrojadizas|wurfwaffen/i],
  ];
  for (const s of skillsList || []) {
    if (!s?.name || s.rank == null) continue;
    for (const [key, re] of aliases) {
      if (re.test(s.name)) {
        map[key] = { rank: Number(s.rank), max: Number(s.max) || defaultCap };
        break;
      }
    }
  }
  return map;
}

// Infers spec & role from classToken, talents, and equipped gear.
export function inferSpecAndRole(classToken, talents, { mhWeapon = null, ohWeapon = null, isShield = false, roleOverride = null, specOverride = null } = {}) {
  const cls = String(classToken || '').toUpperCase();
  let spec = specOverride && specOverride !== 'auto' ? String(specOverride) : null;
  let role = roleOverride && roleOverride !== 'auto' ? String(roleOverride).toLowerCase() : null;

  if (!spec) {
    if (cls === 'ROGUE') {
      if (talents.has('mutilate') || talents.has('seal fate') || talents.has('venom')) spec = 'Assassination';
      else if (talents.has('hemorrhage') || talents.has('death mark') || talents.has('premeditation')) spec = 'Subtlety';
      else spec = 'Combat';
    } else if (cls === 'WARRIOR') {
      if (talents.has('shield slam') || talents.has('bastion') || talents.has('defiance') || isShield) spec = 'Protection';
      else if (talents.has('bloodthirst') || talents.has('flurry') || talents.has('death wish') || (mhWeapon && ohWeapon)) spec = 'Fury';
      else spec = 'Arms';
    } else if (cls === 'HUNTER') {
      if (talents.has('lacerating strikes') || talents.has('strider kick') || talents.has('expose prey')) spec = 'Survival';
      else if (talents.has('sniper shot') || talents.has('trueshot aura') || talents.has('lone wolf')) spec = 'Marksmanship';
      else spec = 'Beast Mastery';
    } else if (cls === 'MAGE') {
      if (talents.has('arcane power') || talents.has('arcane blast') || talents.has('arcane wrath')) spec = 'Arcane';
      else if (talents.has('combustion') || talents.has('heating up') || talents.has('fire power')) spec = 'Fire';
      else spec = 'Frost';
    } else if (cls === 'WARLOCK') {
      if (talents.has('incinerate') || talents.has('conflagrate') || talents.has('shadowburn')) spec = 'Destruction';
      else if (talents.has('demonic pact') || talents.has('demonic sacrifice') || talents.has('soul link')) spec = 'Demonology';
      else spec = 'Affliction';
    } else if (cls === 'PRIEST') {
      if (talents.has('shadowform') || talents.has('mind flay') || talents.has('shadow weaving')) spec = 'Shadow';
      else if (talents.has('power infusion') || talents.has('penance')) spec = 'Discipline';
      else spec = 'Holy';
    } else if (cls === 'SHAMAN') {
      if (talents.has('stormstrike') || talents.has('maelstrom weapon') || talents.has('mental dexterity') || talents.has('rage of the farseer')) spec = 'Enhancement';
      else if (talents.has('riptide') || talents.has('mana tide totem') || talents.has('water shield')) spec = 'Restoration';
      else spec = 'Elemental';
    } else if (cls === 'PALADIN') {
      if (talents.has('holy shield') || talents.has('shieldsworn') || talents.has('templar\'s bulwark') || isShield) spec = 'Protection';
      else if (talents.has('seal of command') || talents.has('unsealed wrath') || talents.has('sacred arbiter')) spec = 'Retribution';
      else spec = 'Holy';
    } else if (cls === 'DRUID') {
      if (talents.has('primal bite') || talents.has('lacerate')) spec = 'Feral Bear';
      else if (talents.has('shifting power') || talents.has('feral swiftness') || talents.has('predatory strikes')) spec = 'Feral Cat';
      else if (talents.has('wild growth') || talents.has('swiftmend') || talents.has('bloom')) spec = 'Restoration';
      else spec = 'Balance';
    } else {
      spec = 'DPS';
    }
  }

  if (!role) {
    const s = normalizeText(spec);
    if (s.includes('protection') || s.includes('bear') || s.includes('tank')) role = 'tank';
    else if (s.includes('holy') || s.includes('restoration') || s.includes('discipline') || s.includes('heal')) role = 'healer';
    else role = 'dps';
  }

  return { spec, role };
}

function highestPoisonRank(kind, level) {
  const list = ROGUE_POISONS[kind].ranks;
  let best = null;
  for (const r of list) {
    if (r.reqLevel <= level) best = r;
  }
  return best;
}

function parsePoisonSpec(text, level) {
  const s = normalizeText(text || '');
  if (!s || s === 'none') return null;
  const rankMatch = s.match(/\b(vi|v|iv|iii|ii|i|[1-6])\b/);
  const roman = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6 };
  const explicitRank = rankMatch ? (roman[rankMatch[1]] || Number(rankMatch[1])) : null;
  if (s.includes('instant')) {
    const r = explicitRank
      ? ROGUE_POISONS.instant.ranks.find((x) => x.rank === explicitRank) || highestPoisonRank('instant', level)
      : highestPoisonRank('instant', level);
    return r ? { kind: 'instant', ...r } : null;
  }
  if (s.includes('deadly')) {
    const r = explicitRank
      ? ROGUE_POISONS.deadly.ranks.find((x) => x.rank === explicitRank) || highestPoisonRank('deadly', level)
      : highestPoisonRank('deadly', level);
    return r ? { kind: 'deadly', ...r } : null;
  }
  return null;
}

function parseShamanImbue(text) {
  const s = normalizeText(text || '');
  if (!s || s === 'none') return null;
  if (s.includes('windfury')) return { kind: 'windfury' };
  if (s.includes('flametongue')) return { kind: 'flametongue' };
  if (s.includes('rockbiter')) return { kind: 'rockbiter' };
  if (s.includes('frostbrand')) return { kind: 'frostbrand' };
  return null;
}

// Resolves active or assumed combat enhancers (poisons, imbues, sharpening stones,
// Windfury Totem, Warlock stones, Hunter pet/ammo, raid buffs).
export function resolveEnhancers(snapshot, { classToken, level, talents, target, enhancersOverride = null }) {
  const cls = String(classToken || '').toUpperCase();
  const ov = enhancersOverride && typeof enhancersOverride === 'object' ? enhancersOverride : {};
  const liveWe = snapshot?.stats?.weaponEnchants || {};
  const buffs = (snapshot?.buffs || []).map((b) => normalizeText(b?.name || ''));
  const assumptions = [];
  const used = [];

  const result = {
    mhPoison: null,
    ohPoison: null,
    mhShamanImbue: null,
    ohShamanImbue: null,
    tempWeaponStoneDmg: 0,
    windfuryTotem: Boolean(ov.windfuryTotem || buffs.some((b) => b.includes('windfury totem'))),
    warlockStone: null, // 'firestone' | 'spellstone'
    petActive: ov.petActive !== undefined ? Boolean(ov.petActive) : Boolean(snapshot?.pet),
    ammoDps: Number(snapshot?.ammo?.dps) || 0,
    raidBuffs: Boolean(ov.raidBuffs),
    assumptions,
    used,
  };

  if (ov.tempWeaponStone) {
    const st = normalizeText(ov.tempWeaponStone);
    if (st.includes('dense') || st.includes('elemental')) result.tempWeaponStoneDmg = 8;
    else if (st.includes('solid')) result.tempWeaponStoneDmg = 6;
    else if (st.includes('heavy')) result.tempWeaponStoneDmg = 4;
    else if (st.includes('coarse')) result.tempWeaponStoneDmg = 3;
    else if (st.includes('rough')) result.tempWeaponStoneDmg = 2;
    else {
      const m = st.match(/(\d+)/);
      if (m) result.tempWeaponStoneDmg = Number(m[1]);
    }
    if (result.tempWeaponStoneDmg > 0) used.push(`Weapon stone (+${result.tempWeaponStoneDmg} dmg)`);
  }

  if (cls === 'ROGUE' && level >= 20) {
    const liveMh = liveWe.mainHand?.name ? parsePoisonSpec(liveWe.mainHand.name, level) : null;
    const liveOh = liveWe.offHand?.name ? parsePoisonSpec(liveWe.offHand.name, level) : null;

    if (ov.mhImbue !== undefined) {
      result.mhPoison = ov.mhImbue === 'best_known' ? highestPoisonRank('instant', level) : parsePoisonSpec(ov.mhImbue, level);
    } else if (liveMh) {
      result.mhPoison = liveMh;
    } else {
      result.mhPoison = highestPoisonRank('instant', level);
      if (result.mhPoison) assumptions.push(`Assumed Instant Poison ${result.mhPoison.rank} on MH (no active poison detected)`);
    }

    if (ov.ohImbue !== undefined) {
      result.ohPoison = ov.ohImbue === 'best_known'
        ? (target.fightLengthSec >= 45 && level >= 30 ? highestPoisonRank('deadly', level) : highestPoisonRank('instant', level))
        : parsePoisonSpec(ov.ohImbue, level);
    } else if (liveOh) {
      result.ohPoison = liveOh;
    } else {
      const preferDeadly = target.fightLengthSec >= 45 && level >= 30;
      result.ohPoison = preferDeadly ? highestPoisonRank('deadly', level) : highestPoisonRank('instant', level);
      if (result.ohPoison) assumptions.push(`Assumed ${result.ohPoison.kind === 'deadly' ? 'Deadly' : 'Instant'} Poison ${result.ohPoison.rank} on OH`);
    }
    if (result.mhPoison) used.push(`MH ${result.mhPoison.kind} poison R${result.mhPoison.rank}`);
    if (result.ohPoison) used.push(`OH ${result.ohPoison.kind} poison R${result.ohPoison.rank}`);
  }

  if (cls === 'SHAMAN') {
    const liveMh = liveWe.mainHand?.name ? parseShamanImbue(liveWe.mainHand.name) : null;
    if (ov.mhImbue !== undefined) result.mhShamanImbue = parseShamanImbue(ov.mhImbue);
    else if (liveMh) result.mhShamanImbue = liveMh;
    else if (level >= 30) {
      result.mhShamanImbue = { kind: 'windfury' };
      assumptions.push('Assumed Windfury Weapon on MH');
    } else if (level >= 10) {
      result.mhShamanImbue = { kind: 'flametongue' };
      assumptions.push('Assumed Flametongue Weapon on MH');
    }
    if (result.mhShamanImbue) used.push(`MH ${result.mhShamanImbue.kind} imbue`);
  }

  if (cls === 'WARLOCK') {
    const liveMh = normalizeText(liveWe.mainHand?.name || '');
    if (ov.mhImbue && /firestone/i.test(ov.mhImbue)) result.warlockStone = 'firestone';
    else if (ov.mhImbue && /spellstone/i.test(ov.mhImbue)) result.warlockStone = 'spellstone';
    else if (liveMh.includes('firestone')) result.warlockStone = 'firestone';
    else if (liveMh.includes('spellstone')) result.warlockStone = 'spellstone';
    if (result.warlockStone) used.push(result.warlockStone);
  }

  if (cls === 'HUNTER') {
    if (talents.has('lone wolf') && !result.petActive) {
      used.push('Lone Wolf (+15% dmg, no pet)');
    } else if (result.petActive) {
      used.push(`Pet (${snapshot?.pet?.family || 'active'})`);
    }
    if (result.ammoDps > 0) used.push(`Ammo (${result.ammoDps} DPS)`);
  }

  if (result.windfuryTotem) used.push('Windfury Totem');
  if (result.raidBuffs) used.push('Raid buffs preset');

  return result;
}

// Evaluates a single-hand white swing combat table (including glancing blows & crit cap).
function whiteHitMultiplier(table, hitPct, critPct, critMult, isDualWield) {
  const effHit = Math.max(0, (hitPct / 100) - table.hitSuppression);
  const baseMiss = table.baseMiss + (isDualWield ? DUAL_WIELD_MISS_PENALTY : 0);
  const miss = Math.max(0, baseMiss - effHit);
  const dodge = table.dodge;
  const parry = table.parry;
  const glance = table.glanceChance;

  const effCrit = Math.max(0, (critPct / 100) - table.meleeCritSuppression);
  const nonNormal = miss + dodge + parry + glance;
  const critCap = Math.max(0, 1 - nonNormal);
  const actualCrit = Math.min(effCrit, critCap);
  const normal = Math.max(0, 1 - nonNormal - actualCrit);

  const landRate = Math.max(0, 1 - miss - dodge - parry);
  const dmgMult = normal * 1.0 + glance * table.glanceMult + actualCrit * critMult;
  return { miss, dodge, parry, glance, crit: actualCrit, critCap, critCapped: effCrit > critCap, landRate, dmgMult };
}

// Evaluates yellow (special melee/ranged ability) combat table (never glances!).
function yellowHitMultiplier(table, hitPct, critPct, critMult, isRanged = false) {
  const effHit = Math.max(0, (hitPct / 100) - table.hitSuppression);
  const miss = Math.max(0, table.baseMiss - effHit);
  const dodge = isRanged ? 0 : table.dodge;
  const parry = isRanged ? 0 : table.parry;
  const landRate = Math.max(0, 1 - miss - dodge - parry);
  const effCrit = Math.max(0, (critPct / 100) - (isRanged ? 0 : table.meleeCritSuppression));
  const actualCrit = Math.min(1, effCrit);
  const dmgMult = landRate * (1 + actualCrit * (critMult - 1));
  return { miss, dodge, parry, crit: actualCrit, landRate, dmgMult };
}

// Evaluates spell hit + crit + partial resist multiplier (Forever: 0% miss floor,
// WotLK-style 10% partial resist buckets averaging ~0.94 on +3 boss).
function spellHitMultiplier(table, spellHitPct, spellCritPct, critMult, targetLevelDelta = 0, spellPen = 0) {
  const miss = Math.max(FOREVER_SPELL_MISS_FLOOR, table.baseSpellMiss - (spellHitPct / 100));
  const landRate = Math.max(0, 1 - miss);
  const crit = Math.max(0, Math.min(1, spellCritPct / 100));
  // Level-based partial resist average (~2% per level above player, reduced by spell pen).
  const resistLoss = targetLevelDelta > 0 ? Math.max(0, targetLevelDelta * 0.02 - spellPen * 0.0005) : 0;
  const dmgMult = landRate * (1 - resistLoss) * (1 + crit * (critMult - 1));
  return { miss, landRate, crit, resistLoss, dmgMult };
}

// Evaluates item & enchant procs on melee/ranged/spell attacks.
function evaluateProcs(procs, { mhSpeed, ohSpeed, mhSwingsPerSec, ohSwingsPerSec, yellowRatePerSec, mhWhiteAvg, armorMult, spellMult, critMult, ap, primaryStatMult = 1 }) {
  let procDps = 0;
  let bonusStr = 0;
  const notes = [];

  for (const p of procs || []) {
    if (!p) continue;
    if (p.kind === 'stat_buff' && p.stat === 'strength') {
      // Crusader (~1 PPM): average uptime = 1 - exp(-rate * duration).
      const rate = (p.ppm || 1.0) / 60;
      const uptime = 1 - Math.exp(-rate * (p.durationSec || 15));
      bonusStr += p.amount * uptime;
    } else if (p.kind === 'extra_swing') {
      const swings = p.extraSwings || 1;
      let ratePerSec;
      if (p.chance) {
        ratePerSec = (mhSwingsPerSec + ohSwingsPerSec + yellowRatePerSec) * p.chance;
      } else {
        const ppm = p.ppm || 1.08;
        // PPM on white swings + PPM*baseSpeed/60 on yellows!
        const whiteRate = ppm / 60;
        const yellowProcChance = (ppm * (mhSpeed || 2.4)) / 60;
        ratePerSec = whiteRate + yellowRatePerSec * yellowProcChance;
      }
      procDps += ratePerSec * swings * mhWhiteAvg * armorMult;
    } else if (p.kind === 'damage') {
      const ppm = p.ppm || 1.08;
      const whiteRate = ppm / 60;
      const yellowProcChance = (ppm * (mhSpeed || 2.4)) / 60;
      const ratePerSec = whiteRate + yellowRatePerSec * yellowProcChance;
      const mult = p.school === 'physical' ? armorMult * (1 + 0.15 * (critMult - 1)) : spellMult;
      procDps += ratePerSec * (p.avgDmg || 0) * mult;
    } else if (p.kind === 'on_use_modeled') {
      notes.push(p.label);
    }
  }
  return { procDps, bonusStr, notes };
}

// Core evaluation function: computes DPS (broken down by stream), survivability,
// sustain, and cap metrics for a given character + weapon setup + stat delta.
export function evaluateCombatState({
  snapshot,
  talents,
  weaponSkillsMap,
  mhWeapon,
  ohWeapon,
  rangedWeapon,
  isShield = false,
  statDelta,
  procs = [],
  customEffectDps = 0,
  target,
  spec,
  role,
  rotationStyle = 'auto',
  primaryAbility = null,
  enhancers,
}) {
  const ch = snapshot?.character || {};
  const st = snapshot?.stats || {};
  const classToken = String(ch.classToken || 'WARRIOR').toUpperCase();
  const level = Math.max(1, Number(ch.level) || 60);
  const scaling = classScaling(classToken, level);
  const d = statDelta;
  const specNorm = normalizeText(spec || '');

  // Pre-evaluate proc stat buffs (e.g. Crusader +100 Str uptime) so Str feeds into AP.
  const preProc = evaluateProcs(procs, {
    mhSpeed: mhWeapon?.speed || 2.4, ohSpeed: ohWeapon?.speed || 0,
    mhSwingsPerSec: 0, ohSwingsPerSec: 0, yellowRatePerSec: 0,
    mhWhiteAvg: 0, armorMult: 1, spellMult: 1, critMult: 2, ap: 0,
  });

  // Raid buff preset adds standard party/raid baseline when explicitly requested.
  const rb = enhancers.raidBuffs ? { str: 20, agi: 20, sta: 30, int: 40, spi: 30, ap: 220, crit: 3, kings: 1.10 } : { str: 0, agi: 0, sta: 0, int: 0, spi: 0, ap: 0, crit: 0, kings: 1.0 };

  const dStr = (d.strength + preProc.bonusStr) * rb.kings;
  const dAgi = d.agility * rb.kings;
  const dSta = d.stamina * rb.kings;
  const dInt = d.intellect * rb.kings;
  const dSpi = d.spirit * rb.kings;

  const isCat = classToken === 'DRUID' && specNorm.includes('cat');
  const isBear = classToken === 'DRUID' && specNorm.includes('bear');
  const isFeral = isCat || isBear;

  // Derived AP / RAP deltas (including Forever-specific talent conversions).
  let dAp = d.attackPower + dStr * scaling.strToAp + dAgi * (isCat ? (scaling.catAgiToAp || 1) : scaling.agiToAp);
  let dRap = d.rangedAttackPower + d.attackPower + dAgi * scaling.agiToRap;
  if (isFeral) dAp += d.feralAttackPower;
  if (classToken === 'HUNTER' && talents.has('careful aim')) {
    const share = Math.min(1, talents.rank('careful aim') / 3 || 1);
    dAp += dInt * share;
    dRap += dInt * share;
  }
  if (classToken === 'SHAMAN' && talents.has('mental dexterity')) {
    const share = Math.min(1, talents.rank('mental dexterity') / 3 || 1);
    dAp += dInt * share;
  }

  // Derived Spell Power & Healing Power deltas.
  let dSp = d.spellPower;
  let dHeal = d.healingPower;
  if (classToken === 'PALADIN' && talents.has('champion of the light')) {
    const share = 0.25 * Math.min(1, talents.rank('champion of the light') / 2 || 1);
    dSp += dInt * share;
    dHeal += dInt * share;
  }
  if (classToken === 'PRIEST' && talents.has('spiritual guidance')) {
    const share = 0.05 * talents.rank('spiritual guidance');
    dSp += dSpi * share;
    dHeal += dSpi * share;
  }

  const totalAp = Math.max(0, (Number(st.attackPower) || 0) + dAp + rb.ap);
  const totalRap = Math.max(0, (Number(st.rangedAttackPower) || Number(st.attackPower) || 0) + dRap + rb.ap);

  // Derived Crit, Hit, Haste, Expertise.
  const baseCritPct = (Number(st.critPct) || 5) + d.critPct + dAgi / scaling.agiPerCrit + rb.crit;
  const baseRangedCritPct = (Number(st.rangedCritPct) || Number(st.critPct) || 5) + d.rangedCritPct + dAgi / scaling.agiPerCrit + rb.crit;
  const baseSpellCritPct = (Number(st.spellCritPct) || 5) + d.spellCritPct + dInt / scaling.intPerSpellCrit + rb.crit
    + (enhancers.warlockStone === 'firestone' ? 2 : 0);

  // Hit: Forever unifies gear HitRating across melee/ranged/spell; talent hit is
  // already reflected in live `stats.hitPct` / `stats.spellHitPct` when reported.
  const talentSpellHit = (classToken === 'MAGE' ? talents.rank('precision') * 2 : 0)
    + (classToken === 'PRIEST' ? talents.rank('shadow focus') * 2 : 0);
  const totalHitPct = Math.max(0, (Number(st.hitPct) || 0) + d.hitPct);
  const totalSpellHitPct = Math.max(0, (st.spellHitPct != null ? Number(st.spellHitPct) : (Number(st.hitPct) || 0) + talentSpellHit) + d.spellHitPct);
  const totalHastePct = Math.max(0, (Number(st.hastePct) || 0) + d.hastePct + (enhancers.warlockStone === 'spellstone' ? 3 : 0));
  const totalExpertisePct = Math.max(0, (Number(st.expertisePct) || 0) + d.expertisePct);

  // Weapon skills for MH, OH, Ranged (using real snapshot `skills[]` when present!).
  const baseSkillCap = level * 5;
  const skillFor = (weapon) => {
    if (!weapon?.weaponSkillKey || isFeral) return { current: baseSkillCap, bonus: 0, untrained: false, key: weapon?.weaponSkillKey || null };
    const known = weaponSkillsMap[weapon.weaponSkillKey];
    const current = known ? known.rank : baseSkillCap;
    const bonus = d.weaponSkills?.[weapon.weaponSkillKey] || 0;
    const untrained = Boolean(known && known.rank < baseSkillCap - 15);
    return { current, bonus, untrained, key: weapon.weaponSkillKey };
  };
  const mhSkill = skillFor(mhWeapon);
  const ohSkill = skillFor(ohWeapon);
  const rangedSkill = skillFor(rangedWeapon);

  const isFrontal = role === 'tank';
  const mhTable = computeAttackTable({
    playerLevel: level, targetLevel: target.targetLevel,
    weaponSkill: mhSkill.current, bonusWeaponSkill: mhSkill.bonus,
    expertisePct: totalExpertisePct, frontal: isFrontal,
  });
  const ohTable = ohWeapon ? computeAttackTable({
    playerLevel: level, targetLevel: target.targetLevel,
    weaponSkill: ohSkill.current, bonusWeaponSkill: ohSkill.bonus,
    expertisePct: totalExpertisePct, frontal: isFrontal,
  }) : mhTable;
  const rangedTable = rangedWeapon ? computeAttackTable({
    playerLevel: level, targetLevel: target.targetLevel,
    weaponSkill: rangedSkill.current, bonusWeaponSkill: rangedSkill.bonus,
    expertisePct: 0, frontal: false,
  }) : mhTable;

  // Armor mitigation vs target (including Forever talent armor pen: Weaponmaster mace/staff 15%, Hack & Slash mace).
  let arpPct = 0;
  if (classToken === 'WARRIOR' && talents.has('weaponmaster') && (mhWeapon?.weaponType === 'mace' || mhWeapon?.weaponType === 'staff')) arpPct += 0.15;
  if (classToken === 'ROGUE' && talents.has('hack and slash') && mhWeapon?.weaponType === 'mace') arpPct += 0.03 * talents.rank('hack and slash');
  const effTargetArmor = Math.max(0, target.armor * (1 - arpPct) - d.armorPen);
  const physArmorMult = 1 - armorDamageReduction(effTargetArmor, level, 0);

  // Determine class archetype: melee_physical, ranged_physical, caster, healer.
  const isCaster = ['MAGE', 'WARLOCK'].includes(classToken)
    || (classToken === 'PRIEST' && (specNorm.includes('shadow') || role === 'dps'))
    || (classToken === 'SHAMAN' && specNorm.includes('elemental'))
    || (classToken === 'DRUID' && specNorm.includes('balance'));
  const isHunterRanged = classToken === 'HUNTER' && !specNorm.includes('survival');

  let whiteMhDps = 0;
  let whiteOhDps = 0;
  let weaponSkillDps = 0;
  let statSkillDps = 0;
  let enhancerDps = 0;
  let procDps = 0;
  let activeHitCapInfo = null;
  let dominantSchool = 'physical';

  if (isCaster || role === 'healer') {
    // --- Spellcaster / Healer Offensive Model ---
    if (classToken === 'MAGE') {
      if (primaryAbility && /fire/i.test(primaryAbility)) dominantSchool = 'fire';
      else if (primaryAbility && /arcane/i.test(primaryAbility)) dominantSchool = 'arcane';
      else if (specNorm.includes('fire')) dominantSchool = 'fire';
      else if (specNorm.includes('arcane')) dominantSchool = 'arcane';
      else dominantSchool = 'frost';
    } else if (classToken === 'WARLOCK') {
      dominantSchool = specNorm.includes('destruction') ? 'fire' : 'shadow';
    } else if (classToken === 'PRIEST') {
      dominantSchool = specNorm.includes('shadow') ? 'shadow' : 'holy';
    } else if (classToken === 'SHAMAN') {
      dominantSchool = 'nature';
    } else if (classToken === 'DRUID') {
      dominantSchool = specNorm.includes('balance') ? 'arcane' : 'nature';
    } else if (classToken === 'PALADIN') {
      dominantSchool = 'holy';
    }

    const baseSchoolSp = (Number(st.spellPowerBySchool?.[dominantSchool]) || Number(st.spellPower) || 0)
      + dSp + (d.spellPowerBySchool?.[dominantSchool] || 0)
      + (enhancers.warlockStone === 'firestone' && dominantSchool === 'fire' ? 25 : 0)
      + (enhancers.warlockStone === 'spellstone' && dominantSchool === 'shadow' ? 25 : 0);
    const schoolCrit = (Number(st.spellCritBySchool?.[dominantSchool]) || baseSpellCritPct)
      + d.spellCritPct + dInt / scaling.intPerSpellCrit;

    // Crit damage multiplier: 1.5x base, 2.0x with Ruin / Ice Shards / Elemental Fury / Vengeance / Ignite.
    const hasBigSpellCrit = talents.has('ruin') || talents.has('ice shards') || talents.has('elemental fury')
      || talents.has('ignite') || talents.has('moonfury') || talents.has('vengeance') || specNorm.includes('fire') || specNorm.includes('destruction');
    const spellCritMult = hasBigSpellCrit ? 2.0 : 1.5;
    const spMult = spellHitMultiplier(mhTable, totalSpellHitPct, schoolCrit, spellCritMult, target.levelDelta, d.spellPen);

    // Base nuke profile scaled smoothly by character level.
    const lvlScale = Math.pow(level / 60, 1.35);
    let castTime = 2.5;
    let baseAvg = 480 * lvlScale;
    let spCoeff = 0.857; // 3.0 / 3.5 standard nuke
    let dotShare = 0;

    if (classToken === 'MAGE') {
      if (dominantSchool === 'fire') { castTime = 2.9; baseAvg = 640 * lvlScale; spCoeff = 1.0; }
      else if (dominantSchool === 'arcane') { castTime = 2.3; baseAvg = 560 * lvlScale; spCoeff = 0.86; }
      else { castTime = 2.5; baseAvg = 515 * lvlScale; spCoeff = 0.814; }
    } else if (classToken === 'WARLOCK') {
      if (specNorm.includes('affliction')) { castTime = 2.5; baseAvg = 430 * lvlScale; spCoeff = 0.85; dotShare = 0.48; }
      else if (specNorm.includes('destruction')) { castTime = 2.5; baseAvg = 580 * lvlScale; spCoeff = 0.90; }
      else { castTime = 2.5; baseAvg = 520 * lvlScale; spCoeff = 0.857; }
    } else if (classToken === 'PRIEST') {
      castTime = 2.2; baseAvg = 410 * lvlScale; spCoeff = 0.78; dotShare = specNorm.includes('shadow') ? 0.35 : 0;
    } else if (classToken === 'SHAMAN') {
      castTime = 2.0; baseAvg = 460 * lvlScale; spCoeff = 0.857;
    } else if (classToken === 'DRUID') {
      castTime = 2.4; baseAvg = 485 * lvlScale; spCoeff = 0.88;
    }

    const hasteMult = 1 + totalHastePct / 100;
    const effCastTime = Math.max(1.0, castTime / hasteMult);
    const hitDmg = baseAvg + baseSchoolSp * spCoeff;
    const directDps = (hitDmg / effCastTime) * spMult.dmgMult;

    // Multi-target AoE scaling only when user specifies targetCount > 1.
    const aoeFactor = target.targetCount > 1
      ? 1 + Math.min(target.targetCount - 1, 8) * (classToken === 'MAGE' ? 0.55 : 0.35)
      : 1;

    // Mana sustain penalty on long fights if casting OOMs before fightLengthSec.
    const maxMana = Math.max(1, (Number(ch.maxPower) || 2000) + dInt * INTELLECT_MANA_PER_POINT + d.mana);
    const mp5Cast = Math.max(0, (Number(st.manaRegenCasting) || 0) * 5 + d.mp5 + dSpi * 0.25);
    const manaPerSecCost = (220 * lvlScale) / effCastTime;
    const netBurnPerSec = Math.max(0.01, manaPerSecCost - mp5Cast / 5);
    const timeToOom = maxMana / netBurnPerSec;
    const sustainMult = target.fightLengthSec > timeToOom && role !== 'healer'
      ? Math.max(0.55, (timeToOom + (target.fightLengthSec - timeToOom) * 0.45) / target.fightLengthSec)
      : 1.0;

    statSkillDps = directDps * aoeFactor * sustainMult * (1 + dotShare * 0.15);

    // Warlock pet DPS contribution (Imp/Succubus scales with level + warlock spell hit * 8/17).
    if (classToken === 'WARLOCK' && enhancers.petActive && !talents.has('demonic sacrifice')) {
      enhancerDps += 55 * lvlScale * (1 + (totalSpellHitPct * 8 / 17) * 0.005);
    }

    const procEval = evaluateProcs(procs, {
      mhSpeed: effCastTime, ohSpeed: 0, mhSwingsPerSec: 1 / effCastTime, ohSwingsPerSec: 0,
      yellowRatePerSec: 0, mhWhiteAvg: 0, armorMult: physArmorMult, spellMult: spMult.dmgMult, critMult: spellCritMult, ap: totalAp,
    });
    procDps = procEval.procDps;

    activeHitCapInfo = {
      kind: 'spell',
      currentPct: round1(totalSpellHitPct),
      capPct: mhTable.spellHitCapPct,
      overCapPct: round1(Math.max(0, totalSpellHitPct - mhTable.spellHitCapPct)),
      underCapPct: round1(Math.max(0, mhTable.spellHitCapPct - totalSpellHitPct)),
    };
  } else if (isHunterRanged) {
    // --- Hunter Ranged Physical Model ---
    const rw = rangedWeapon;
    const speed = rw?.speed > 0 ? rw.speed : (Number(st.rangedSpeed) || 2.8);
    const baseAvg = rw?.avgDmg > 0 ? rw.avgDmg : (speed * 20);
    const ammoPerShot = enhancers.ammoDps * speed;
    const quiverHaste = 1.15; // Standard hunter quiver/ammo pouch speed
    const hasteMult = (1 + totalHastePct / 100) * quiverHaste;
    const effSpeed = Math.max(0.8, speed / hasteMult);

    const critMult = talents.has('mortal shots') ? 2.3 : 2.0;
    const rHit = yellowHitMultiplier(rangedTable, totalHitPct, baseRangedCritPct, critMult, true);
    const loneWolfMult = (talents.has('lone wolf') && !enhancers.petActive) ? 1.15 : 1.0;

    // Auto Shot DPS (white ranged).
    const autoShotDmg = baseAvg + ammoPerShot + (totalRap / AP_PER_DPS) * speed;
    whiteMhDps = (autoShotDmg / effSpeed) * rHit.dmgMult * physArmorMult * loneWolfMult;

    // Weapon-damage shots: Aimed Shot (6s-10s cadence), Multi-Shot (10s CD, hits up to 3 targets!).
    const normShotDmg = baseAvg + ammoPerShot + (totalRap / AP_PER_DPS) * 2.8;
    const aimedCastsPerSec = level >= 20 ? 1 / Math.max(6.5, speed * 3.0) : 0;
    const multiCastsPerSec = level >= 18 ? 1 / 10.5 : 0;
    const multiTargets = Math.min(3, target.targetCount);
    const aimedBonus = 250 * (level / 60);
    const multiBonus = 120 * (level / 60);
    weaponSkillDps = (aimedCastsPerSec * (normShotDmg + aimedBonus) + multiCastsPerSec * multiTargets * (normShotDmg + multiBonus))
      * rHit.dmgMult * physArmorMult * loneWolfMult;

    // Arcane Shot / Serpent Sting (scales off RAP).
    const arcaneCastsPerSec = 1 / 7.5;
    statSkillDps = arcaneCastsPerSec * (110 * (level / 60) + totalRap * 0.15) * rHit.dmgMult * loneWolfMult;

    // Pet DPS (Forever scaling: 10% Hunter AP, 100% Hunter Crit, Hunter Ranged Hit).
    if (enhancers.petActive) {
      const petLvlScale = Math.pow(level / 60, 1.25);
      const petOwnDps = HUNTER_PET.baseDpsAt60 * petLvlScale;
      const petInheritedApDps = (Math.max(totalAp, totalRap) * HUNTER_PET.apInherit) / AP_PER_DPS;
      const petHit = whiteHitMultiplier(mhTable, totalHitPct * HUNTER_PET.hitInherit, baseRangedCritPct * HUNTER_PET.critInherit, 2.0, false);
      enhancerDps += (petOwnDps + petInheritedApDps) * petHit.dmgMult * physArmorMult * (talents.has('bestial wrath') ? 1.15 : 1.0);
    }

    const procEval = evaluateProcs(procs, {
      mhSpeed: speed, ohSpeed: 0, mhSwingsPerSec: (1 / effSpeed) * rHit.landRate, ohSwingsPerSec: 0,
      yellowRatePerSec: (aimedCastsPerSec + multiCastsPerSec) * rHit.landRate,
      mhWhiteAvg: autoShotDmg * rHit.dmgMult, armorMult: physArmorMult, spellMult: 1, critMult, ap: totalRap,
    });
    procDps = procEval.procDps;

    activeHitCapInfo = {
      kind: 'ranged',
      currentPct: round1(totalHitPct),
      capPct: rangedTable.yellowHitCapPct,
      overCapPct: round1(Math.max(0, totalHitPct - rangedTable.yellowHitCapPct)),
      underCapPct: round1(Math.max(0, rangedTable.yellowHitCapPct - totalHitPct)),
    };
  } else {
    // --- Melee Physical Model (Rogue, Warrior, Enh Shaman, Ret/Prot Paladin, Feral Druid, Survival Hunter) ---
    const isDw = Boolean(mhWeapon && ohWeapon && !ohWeapon.isShield && !ohWeapon.isHoldable && !mhWeapon.isTwoHand && !isFeral);
    const stoneDmg = enhancers.tempWeaponStoneDmg || 0;

    // Weapon speeds & base damage (Feral Cat/Bear uses fixed paw attack speed).
    const mhSpeed = isCat ? 1.0 : isBear ? 2.5 : (mhWeapon?.speed > 0 ? mhWeapon.speed : (Number(st.meleeSpeed) || 2.4));
    const mhNormSpeed = isFeral ? mhSpeed : (mhWeapon?.normalizedSpeed || 2.4);
    const mhBaseAvg = isCat
      ? (40 * (level / 60))
      : isBear
        ? (95 * (level / 60))
        : (mhWeapon?.avgDmg > 0 ? mhWeapon.avgDmg + stoneDmg : (mhSpeed * 22));

    const ohSpeed = isDw ? (ohWeapon?.speed > 0 ? ohWeapon.speed : (Number(st.offHandSpeed) || 1.8)) : 0;
    const ohNormSpeed = isDw ? (ohWeapon?.normalizedSpeed || 2.4) : 0;
    const ohBaseAvg = isDw ? (ohWeapon?.avgDmg > 0 ? ohWeapon.avgDmg + stoneDmg : (ohSpeed * 18)) : 0;

    // Attack speed / haste multipliers (Flurry, Slice and Dice, Weaponmaster).
    let attackSpeedMult = 1 + totalHastePct / 100;
    if (classToken === 'ROGUE') {
      const sndBonus = 0.30; // Slice and Dice ~85% uptime in sustained combat
      const sndUptime = rotationStyle === 'burst' || target.fightLengthSec <= 15 ? 0.35 : 0.85;
      attackSpeedMult *= (1 + sndBonus * sndUptime);
    }
    if ((classToken === 'WARRIOR' || classToken === 'SHAMAN') && talents.has('flurry')) {
      const flurryUptime = Math.min(0.85, (baseCritPct / 100) * 2.4);
      attackSpeedMult *= (1 + 0.30 * flurryUptime);
    }

    // Weapon-specific talent crit/extra-swing bonuses (Forever Weaponmaster / Hack & Slash / Lethality / Impale).
    let bonusCrit = 0;
    let extraSwingChance = 0;
    if (classToken === 'WARRIOR' && talents.has('weaponmaster')) {
      if (mhWeapon?.weaponType === 'axe' || mhWeapon?.weaponType === 'polearm') bonusCrit += 5;
      if (mhWeapon?.weaponType === 'sword') extraSwingChance += 0.05;
    }
    if (classToken === 'ROGUE' && talents.has('hack and slash')) {
      const r = talents.rank('hack and slash');
      if (mhWeapon?.weaponType === 'dagger' || mhWeapon?.weaponType === 'fist') bonusCrit += r;
      if (mhWeapon?.weaponType === 'sword' || mhWeapon?.weaponType === 'axe') extraSwingChance += 0.01 * r;
    }

    const effCritPct = baseCritPct + bonusCrit;
    const whiteCritMult = 2.0;
    const yellowCritMult = (classToken === 'WARRIOR' && talents.has('impale')) || (classToken === 'ROGUE' && talents.has('lethality'))
      ? 2.2
      : 2.0;

    const mhWhite = whiteHitMultiplier(mhTable, totalHitPct, effCritPct, whiteCritMult, isDw);
    const mhYellow = yellowHitMultiplier(mhTable, totalHitPct, effCritPct, yellowCritMult, false);
    const ohWhite = isDw ? whiteHitMultiplier(ohTable, totalHitPct, effCritPct, whiteCritMult, true) : null;
    const ohYellow = isDw ? yellowHitMultiplier(ohTable, totalHitPct, effCritPct, yellowCritMult, false) : null;

    const effMhSpeed = Math.max(0.5, mhSpeed / attackSpeedMult);
    const effOhSpeed = isDw ? Math.max(0.5, ohSpeed / attackSpeedMult) : 0;

    // 1. White Auto-Attack DPS
    const mhRawSwing = mhBaseAvg + (totalAp / AP_PER_DPS) * mhSpeed;
    const mhSwingsPerSec = (1 / effMhSpeed) * mhWhite.landRate;
    whiteMhDps = (mhRawSwing / effMhSpeed) * mhWhite.dmgMult * physArmorMult;

    let ohSwingsPerSec = 0;
    if (isDw) {
      const dwTalentMult = classToken === 'ROGUE'
        ? 0.50 * (1 + 0.15 * talents.rank('dual wield specialization'))
        : classToken === 'WARRIOR'
          ? 0.50 * (1 + 0.05 * talents.rank('dual wield specialization'))
          : 0.50;
      const ohRawSwing = (ohBaseAvg + (totalAp / AP_PER_DPS) * ohSpeed) * dwTalentMult;
      ohSwingsPerSec = (1 / effOhSpeed) * ohWhite.landRate;
      whiteOhDps = (ohRawSwing / effOhSpeed) * ohWhite.dmgMult * physArmorMult;
    }

    // 2. Weapon-Damage Special Abilities ("Yellows") + 3. AP-Scaling Abilities
    const mhNormDmg = mhBaseAvg + (totalAp / AP_PER_DPS) * mhNormSpeed;
    const ohNormDmg = isDw ? (ohBaseAvg + (totalAp / AP_PER_DPS) * ohNormSpeed) * 0.50 : 0;
    let mhYellowsPerSec = 0;
    let ohYellowsPerSec = 0;

    if (classToken === 'ROGUE') {
      const usesDaggerBuilder = primaryAbility === 'backstab' || primaryAbility === 'mutilate'
        || (!primaryAbility && mhWeapon?.weaponType === 'dagger' && (specNorm.includes('assassination') || specNorm.includes('subtlety') || talents.has('mutilate')));
      const usesMutilate = (primaryAbility === 'mutilate' || talents.has('mutilate')) && mhWeapon?.weaponType === 'dagger' && ohWeapon?.weaponType === 'dagger';
      const energyPerSec = 10.0 + (level >= 24 ? 1.5 : 0) + (talents.has('adrenaline rush') ? 1.2 : 0);

      if (usesMutilate) {
        // Mutilate: 60 energy, hits with BOTH daggers (100% + bonus each).
        const castsPerSec = (energyPerSec * 0.72) / 60;
        const mutBonus = 101 * (level / 60);
        weaponSkillDps += castsPerSec * ((mhNormDmg + mutBonus) * mhYellow.dmgMult + (ohNormDmg + mutBonus) * ohYellow.dmgMult) * physArmorMult;
        mhYellowsPerSec += castsPerSec * mhYellow.landRate;
        ohYellowsPerSec += castsPerSec * ohYellow.landRate;
      } else if (usesDaggerBuilder) {
        // Backstab: 60 energy, 150% MH dagger dmg + flat bonus.
        const castsPerSec = (energyPerSec * 0.70) / 60;
        const bsBonus = 150 * (level / 60);
        weaponSkillDps += castsPerSec * (mhNormDmg * 1.5 + bsBonus) * mhYellow.dmgMult * physArmorMult;
        mhYellowsPerSec += castsPerSec * mhYellow.landRate;
      } else {
        // Sinister Strike / Hemorrhage: 40 energy, 100% MH weapon dmg + flat bonus (favors SLOW high-base-dmg MH!).
        const castsPerSec = (energyPerSec * 0.72) / 40;
        const ssBonus = 68 * (level / 60);
        const aggMult = 1 + 0.02 * talents.rank('aggression');
        weaponSkillDps += castsPerSec * (mhNormDmg + ssBonus) * aggMult * mhYellow.dmgMult * physArmorMult;
        mhYellowsPerSec += castsPerSec * mhYellow.landRate;
      }
      // Forever Shank (lvl 24+, 10s CD, off-hand 50% weapon dmg, cannot miss, generates energy).
      if (isDw && level >= 24) {
        const shankRate = 1 / 10.5;
        weaponSkillDps += shankRate * ohNormDmg * (1 + (effCritPct / 100) * (yellowCritMult - 1)) * physArmorMult;
        ohYellowsPerSec += shankRate;
      }
      // Finisher: Eviscerate (AP-scaled, 5 CP ~every 10s).
      const evisRate = 1 / 11;
      const evisDmg = (340 * (level / 60) + totalAp * 0.15) * (1 + 0.05 * talents.rank('coup de grace'));
      statSkillDps += evisRate * evisDmg * mhYellow.dmgMult * physArmorMult;

      // Blade Flurry cleave when user asks about multi-target!
      if (target.targetCount > 1 && talents.has('blade flurry')) {
        const bfUptime = Math.min(1, 15 / Math.min(120, target.fightLengthSec));
        const cleaveMult = 1 + 0.9 * bfUptime; // copies melee damage to 2nd target (pays armor)
        whiteMhDps *= cleaveMult;
        whiteOhDps *= cleaveMult;
        weaponSkillDps *= cleaveMult;
      }
    } else if (classToken === 'WARRIOR') {
      // Rage generation scales with white damage + Forever +75% crit rage!
      const rageFactor = Math.max(0.65, Math.min(1.6, ((whiteMhDps + whiteOhDps) / Math.max(25, level * 1.4)) * (1 + (effCritPct / 100) * 0.35)));
      if (role === 'tank') {
        const ssRate = level >= 40 ? 1 / 6.5 : 0;
        const revRate = 1 / 6.0;
        const hsRate = (1 / Math.max(2.0, effMhSpeed * 1.6)) * rageFactor;
        const bv = (Number(st.blockValue) || 30) + d.blockValue + dStr * scaling.strToBlockValue;
        statSkillDps += ssRate * (340 * (level / 60) + bv) * mhYellow.dmgMult * physArmorMult;
        statSkillDps += revRate * (90 * (level / 60)) * mhYellow.dmgMult * physArmorMult;
        weaponSkillDps += hsRate * (138 * (level / 60)) * mhYellow.dmgMult * physArmorMult;
        mhYellowsPerSec += (ssRate + revRate + hsRate) * mhYellow.landRate;
      } else {
        // Arms (Mortal Strike + Whirlwind + Slam) vs Fury (Bloodthirst + Whirlwind + Heroic Strike).
        const wwRate = level >= 36 ? (1 / 10.5) * Math.min(4, target.targetCount) : 0;
        weaponSkillDps += wwRate * mhNormDmg * mhYellow.dmgMult * physArmorMult;
        mhYellowsPerSec += wwRate * mhYellow.landRate;

        if (talents.has('bloodthirst') || specNorm.includes('fury')) {
          const btRate = 1 / 6.5;
          statSkillDps += btRate * (totalAp * 0.45) * mhYellow.dmgMult * physArmorMult;
          mhYellowsPerSec += btRate * mhYellow.landRate;
        } else {
          // Mortal Strike / Slam: 100% MH weapon damage + flat bonus (heavily favors slow 2H!).
          const msRate = 1 / 6.5;
          weaponSkillDps += msRate * (mhNormDmg + 160 * (level / 60)) * mhYellow.dmgMult * physArmorMult;
          mhYellowsPerSec += msRate * mhYellow.landRate;
        }
        // Heroic Strike / Cleave rage dump
        const dumpRate = 0.25 * rageFactor * (target.targetCount > 1 ? Math.min(2, target.targetCount) : 1);
        weaponSkillDps += dumpRate * (138 * (level / 60)) * mhYellow.dmgMult * physArmorMult;
        mhYellowsPerSec += dumpRate * mhYellow.landRate;
      }
    } else if (classToken === 'SHAMAN') {
      // Enhancement: Stormstrike (8s CD, 100% weapon dmg) + Earth Shock + Maelstrom Lightning Bolt.
      const ssRate = talents.has('stormstrike') ? 1 / 8.5 : 0;
      weaponSkillDps += ssRate * mhNormDmg * mhYellow.dmgMult * physArmorMult;
      mhYellowsPerSec += ssRate * mhYellow.landRate;

      const spMult = spellHitMultiplier(mhTable, totalSpellHitPct, baseSpellCritPct, 1.5, target.levelDelta, d.spellPen);
      const sp = (Number(st.spellPower) || 0) + dSp;
      statSkillDps += (1 / 6.5) * (240 * (level / 60) + sp * 0.386) * spMult.dmgMult;
      if (talents.has('maelstrom weapon')) {
        // Maelstrom Weapon procs per weapon speed -> instant Lightning Bolt every ~10s.
        const lbRate = 1 / 10.5;
        enhancerDps += lbRate * (420 * (level / 60) + sp * 0.857) * spMult.dmgMult;
      }
    } else if (classToken === 'PALADIN') {
      // Retribution / Protection: Holy Strike (10s CD, weapon dmg + Holy) + Judgement + Consecration.
      const hsCd = talents.has('shieldsworn') ? 6.5 : 10.5;
      const hsRate = 1 / hsCd;
      const sp = (Number(st.spellPower) || 0) + dSp;
      const spMult = spellHitMultiplier(mhTable, totalSpellHitPct, baseSpellCritPct, 1.5, target.levelDelta, d.spellPen);
      weaponSkillDps += hsRate * (mhNormDmg * 0.9 + 110 * (level / 60) + sp * 0.35) * mhYellow.dmgMult * physArmorMult;
      mhYellowsPerSec += hsRate * mhYellow.landRate;
      // Judgement + Consecration
      statSkillDps += (1 / 10) * (160 * (level / 60) + sp * 0.43) * spMult.dmgMult;
      if (level >= 20) {
        statSkillDps += (1 / 8) * Math.min(8, target.targetCount) * (320 * (level / 60) + sp * 0.33) * spMult.dmgMult * 0.6;
      }
      // Seal of Command (~7 PPM -> 70% weapon dmg as Holy, favors slow 2H!) or Seal of Righteousness/Fury.
      if (talents.has('seal of command') && mhWeapon?.isTwoHand) {
        const socRate = (7 / 60) + mhYellowsPerSec * ((7 * mhSpeed) / 60);
        enhancerDps += socRate * (mhRawSwing * 0.70 + sp * 0.20) * mhYellow.dmgMult;
      } else {
        enhancerDps += mhSwingsPerSec * (45 * (level / 60) + sp * 0.12) * spMult.dmgMult;
      }
    } else if (isFeral) {
      // Feral Cat / Bear: Shred / Claw / Ferocious Bite / Mangle / Maul.
      const rate = isCat ? 0.28 : 0.35;
      const coeff = isCat ? 2.25 : 1.15;
      weaponSkillDps += rate * (mhNormDmg * coeff + 140 * (level / 60)) * mhYellow.dmgMult * physArmorMult;
      mhYellowsPerSec += rate * mhYellow.landRate;
      if (isCat) {
        statSkillDps += (1 / 12) * (320 * (level / 60) + totalAp * 0.18) * mhYellow.dmgMult * physArmorMult;
      }
    } else if (classToken === 'HUNTER') {
      // Survival melee-weaving: Raptor Strike / Mongoose Bite + ranged shots.
      const strikeRate = 1 / 6.0;
      weaponSkillDps += strikeRate * (mhNormDmg + 140 * (level / 60)) * mhYellow.dmgMult * physArmorMult;
      mhYellowsPerSec += strikeRate * mhYellow.landRate;
    }

    // 4. Non-Gear Enhancers (Rogue Poisons, Shaman Imbues, Windfury Totem, Extra-Swing talents)
    const poisonSpellMult = spellHitMultiplier(mhTable, totalSpellHitPct, baseSpellCritPct, 1.5, target.levelDelta, d.spellPen);
    if (classToken === 'ROGUE') {
      const impPoison = 0.02 * talents.rank('improved poisons');
      const vileMult = 1 + 0.04 * talents.rank('vile poisons');
      const venomMult = talents.has('venom') ? 1.15 : 1.0; // +30% poison dmg for 6s after 10s CD Shank

      const evalPoisonHand = (poison, swingsPerSec, yellowsPerSec) => {
        if (!poison) return 0;
        const hitsPerSec = swingsPerSec + yellowsPerSec;
        if (poison.kind === 'instant') {
          const procChance = Math.min(0.95, ROGUE_POISONS.instant.baseChance + impPoison);
          const dmg = (poison.avgDmg + totalAp * ROGUE_POISONS.instant.apCoeff) * vileMult * venomMult;
          return hitsPerSec * procChance * dmg * poisonSpellMult.dmgMult;
        }
        if (poison.kind === 'deadly') {
          const procChance = Math.min(0.95, ROGUE_POISONS.deadly.baseChance + impPoison);
          const appsPerSec = hitsPerSec * procChance * poisonSpellMult.landRate;
          // Average stack level over fightLengthSec (ramps from 0 -> 5 stacks; faster weapons ramp quicker!).
          const timeToMax = appsPerSec > 0 ? ROGUE_POISONS.deadly.maxStacks / appsPerSec : target.fightLengthSec;
          const rampShare = Math.min(1, timeToMax / Math.max(1, target.fightLengthSec));
          const avgStacks = Math.min(ROGUE_POISONS.deadly.maxStacks, appsPerSec * target.fightLengthSec * 0.5) * rampShare
            + ROGUE_POISONS.deadly.maxStacks * (1 - rampShare);
          const tickDmg = (poison.avgTick + totalAp * ROGUE_POISONS.deadly.apCoeffPerTickPerStack) * avgStacks * vileMult * venomMult;
          return (tickDmg / ROGUE_POISONS.deadly.tickIntervalSec) * (1 + poisonSpellMult.crit * 0.5);
        }
        return 0;
      };
      enhancerDps += evalPoisonHand(enhancers.mhPoison, mhSwingsPerSec, mhYellowsPerSec);
      if (isDw) enhancerDps += evalPoisonHand(enhancers.ohPoison, ohSwingsPerSec, ohYellowsPerSec);
    }

    // Windfury Weapon / Windfury Totem (20% chance on MH hits for extra MH swing -> favors slow high-base-dmg MH!).
    if (enhancers.mhShamanImbue?.kind === 'windfury') {
      const wfExtraHits = (mhSwingsPerSec + mhYellowsPerSec) * 0.20 * 2;
      const wfSwing = mhBaseAvg + ((totalAp + 315 * (level / 60)) / AP_PER_DPS) * mhSpeed;
      enhancerDps += wfExtraHits * wfSwing * mhYellow.dmgMult * physArmorMult;
    } else if (enhancers.mhShamanImbue?.kind === 'flametongue') {
      enhancerDps += (mhSwingsPerSec + mhYellowsPerSec) * (18 * mhSpeed * (level / 60)) * poisonSpellMult.dmgMult;
    }
    if (enhancers.windfuryTotem) {
      const wfTotemHits = (mhSwingsPerSec + mhYellowsPerSec) * 0.20;
      const wfSwing = mhBaseAvg + ((totalAp + 315 * (level / 60)) / AP_PER_DPS) * mhSpeed;
      enhancerDps += wfTotemHits * wfSwing * mhYellow.dmgMult * physArmorMult;
    }

    // Weapon-type talent extra swings (Sword Spec / Weaponmaster / Hack & Slash).
    if (extraSwingChance > 0) {
      enhancerDps += (mhSwingsPerSec + ohSwingsPerSec + mhYellowsPerSec) * extraSwingChance * mhRawSwing * mhWhite.dmgMult * physArmorMult;
    }

    // Item & Enchant Procs (Note: Forever allows weapon procs in Druid shapeshift forms!).
    const procEval = evaluateProcs(procs, {
      mhSpeed, ohSpeed, mhSwingsPerSec, ohSwingsPerSec,
      yellowRatePerSec: mhYellowsPerSec + ohYellowsPerSec,
      mhWhiteAvg: mhRawSwing * mhWhite.dmgMult,
      armorMult: physArmorMult, spellMult: poisonSpellMult.dmgMult, critMult: yellowCritMult, ap: totalAp,
    });
    procDps = procEval.procDps;

    activeHitCapInfo = {
      kind: isDw ? 'melee_dw' : 'melee',
      currentPct: round1(totalHitPct),
      yellowCapPct: mhTable.yellowHitCapPct,
      whiteCapPct: isDw ? mhTable.dwWhiteHitCapPct : mhTable.yellowHitCapPct,
      overYellowCapPct: round1(Math.max(0, totalHitPct - mhTable.yellowHitCapPct)),
      underYellowCapPct: round1(Math.max(0, mhTable.yellowHitCapPct - totalHitPct)),
      critCapped: mhWhite.critCapped,
    };
  }

  const totalDps = Math.max(0, whiteMhDps + whiteOhDps + weaponSkillDps + statSkillDps + enhancerDps + procDps + (Number(customEffectDps) || 0));

  // --- Defensive & Survivability Metrics (Always Computed) ---
  // WoW Forever Dec 1 hotfix: 15 HP per Stamina above 20!
  const maxHealth = Math.max(1, (Number(ch.maxHealth) || 1000) + dSta * STAMINA_HP_PER_POINT + d.health);
  const armor = Math.max(0, (Number(st.armor) || 0) + d.armor + dAgi * 2);
  const physicalDrPct = armorDamageReduction(armor, target.targetLevel, 0) * 100;
  const ehp = maxHealth / Math.max(0.25, 1 - physicalDrPct / 100);

  const defense = (Number(st.defense) || baseSkillCap) + d.defense;
  const defBonusAvoid = d.defense * RATINGS.AVOIDANCE_PER_DEFENSE;
  const dodgePct = Math.max(0, (Number(st.dodgePct) || 0) + d.dodgePct + dAgi / scaling.agiPerDodge + defBonusAvoid);
  const parryPct = Math.max(0, (Number(st.parryPct) || 0) + d.parryPct + defBonusAvoid);
  const blockPct = isShield ? Math.max(0, (Number(st.blockPct) || 0) + d.blockPct + defBonusAvoid) : 0;
  const blockValue = isShield ? Math.max(0, (Number(st.blockValue) || 0) + d.blockValue + dStr * scaling.strToBlockValue) : 0;
  // Uncrittable threshold vs +3 boss: 5.6% base enemy crit -> 140 extra defense skill above baseCap (440 at 60).
  const critTakenPct = Math.max(0, 5.0 + Math.max(0, target.levelDelta) * 0.2 - Math.max(0, defense - baseSkillCap) * RATINGS.AVOIDANCE_PER_DEFENSE);
  const totalAvoidancePct = dodgePct + parryPct + blockPct;

  // Tank threat multiplier (Forever: Warrior Defensive Stance 1.80x, Paladin Righteous Fury 1.80x, Bear 2.15x).
  const threatMult = role === 'tank'
    ? (isBear ? 2.15 : 1.80)
    : 1.0;

  // --- Sustain & Healing Metrics (Always Computed) ---
  const maxMana = scaling.manaUser
    ? Math.max(0, (Number(ch.maxPower) || 0) + dInt * INTELLECT_MANA_PER_POINT + d.mana)
    : 0;
  const mp5Casting = scaling.manaUser
    ? Math.max(0, (Number(st.manaRegenCasting) || 0) * 5 + d.mp5 + dSpi * 0.25)
    : 0;
  const mp5Idle = scaling.manaUser
    ? Math.max(0, (Number(st.manaRegenPerSec) || 0) * 5 + d.mp5 + dSpi * 1.1)
    : 0;
  const healingPower = Math.max(0, (Number(st.healingPower) || 0) + dHeal);
  const hps = role === 'healer'
    ? ((720 * Math.pow(level / 60, 1.3) + healingPower * 0.714) / Math.max(1.2, 2.0 / (1 + totalHastePct / 100))) * (1 + (baseSpellCritPct / 100) * 0.5)
    : 0;

  return {
    dps: round2(totalDps),
    breakdown: {
      whiteMh: round2(whiteMhDps),
      ...(whiteOhDps > 0 ? { whiteOh: round2(whiteOhDps) } : {}),
      weaponSkills: round2(weaponSkillDps),
      statSkills: round2(statSkillDps),
      ...(enhancerDps > 0 ? { enhancers: round2(enhancerDps) } : {}),
      ...(procDps > 0 ? { procs: round2(procDps) } : {}),
      ...(customEffectDps ? { customEffect: round2(customEffectDps) } : {}),
    },
    tps: role === 'tank' ? round2(totalDps * threatMult) : undefined,
    hps: role === 'healer' ? round2(hps) : undefined,
    defensive: {
      maxHealth: Math.round(maxHealth),
      armor: Math.round(armor),
      physicalDrPct: round2(physicalDrPct),
      ehp: Math.round(ehp),
      defense: Math.round(defense),
      dodgePct: round2(dodgePct),
      parryPct: round2(parryPct),
      blockPct: round2(blockPct),
      blockValue: Math.round(blockValue),
      totalAvoidancePct: round2(totalAvoidancePct),
      critTakenPct: round2(critTakenPct),
    },
    sustain: {
      maxMana: Math.round(maxMana),
      mp5Casting: round1(mp5Casting),
      mp5Idle: round1(mp5Idle),
      healingPower: Math.round(healingPower),
    },
    caps: {
      hit: activeHitCapInfo,
      mhWeaponSkill: mhWeapon ? {
        skill: mhSkill.key,
        current: mhSkill.current + mhSkill.bonus,
        targetDefense: mhTable.targetDefense,
        glancingMult: round2(mhTable.glanceMult),
        untrained: mhSkill.untrained,
      } : null,
      ohWeaponSkill: ohWeapon ? {
        skill: ohSkill.key,
        current: ohSkill.current + ohSkill.bonus,
        targetDefense: ohTable.targetDefense,
        glancingMult: round2(ohTable.glanceMult),
        untrained: ohSkill.untrained,
      } : null,
    },
    dominantSchool,
  };
}

function round1(n) { return Math.round((Number(n) || 0) * 10) / 10; }
function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
