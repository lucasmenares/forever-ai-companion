// Deterministic gear comparison orchestrator (`compare_gear` tool backend).
// Combines the player's live character snapshot with `game-data.sqlite` to
// evaluate single or batched gear swaps, dual-wield hand arrangements, enchant
// fairness, set bonuses, secondary statlines, and marginal stat weights.
import { resolveTargetProfile } from './constants.js';
import { addStats, emptyStats, normalizeItem } from './item-parser.js';
import {
  evaluateCombatState,
  inferSpecAndRole,
  parseTalents,
  parseWeaponSkills,
  resolveEnhancers,
} from './rotations.js';
import { normalizeText } from '../guide.js';

const DUAL_WIELD_CLASSES = new Set(['ROGUE', 'WARRIOR', 'HUNTER', 'SHAMAN']);

// Class armor proficiencies (Mail at 40 for Hunter/Shaman; Plate at 40 for Warrior/Paladin).
const ARMOR_CLASS_MAX = {
  MAGE: ['cloth'],
  PRIEST: ['cloth'],
  WARLOCK: ['cloth'],
  ROGUE: ['cloth', 'leather'],
  DRUID: ['cloth', 'leather'],
  HUNTER: ['cloth', 'leather', 'mail'],
  SHAMAN: ['cloth', 'leather', 'mail'],
  WARRIOR: ['cloth', 'leather', 'mail', 'plate'],
  PALADIN: ['cloth', 'leather', 'mail', 'plate'],
};

const ARMOR_SUBCLASS_NAME = { 1: 'cloth', 2: 'leather', 3: 'mail', 4: 'plate' };

// Collects all live items from the snapshot (linkedItems, screen.*, gearInBags, gear)
// so tooltip data is always merged with `game-data.sqlite`.
function collectSnapshotItems(sections) {
  const list = [];
  const add = (arr, source) => {
    if (!Array.isArray(arr)) return;
    for (const it of arr) {
      if (it && typeof it === 'object' && (it.itemId || it.name)) list.push({ ...it, _source: source });
    }
  };
  add(sections?.linkedItems, 'linkedItems');
  const scr = sections?.screen || {};
  add(scr.questReward?.rewards?.choices, 'questReward');
  add(scr.questReward?.rewards?.items, 'questReward');
  add(scr.questOffer?.rewards?.choices, 'questOffer');
  add(scr.questOffer?.rewards?.items, 'questOffer');
  add(scr.loot, 'loot');
  add(scr.merchant?.items, 'merchant');
  add(sections?.gearInBags, 'gearInBags');
  add(sections?.bank?.items, 'bank');
  add(sections?.gear, 'gear');
  return list;
}

function findRawItem({ itemId = null, query = null }, snapshotItems, db) {
  const id = Number(itemId) || 0;
  if (id > 0) {
    const snap = snapshotItems.find((x) => Number(x.itemId) === id);
    if (snap) return snap;
    if (db?.getItem) {
      const dbHit = db.getItem(id);
      if (dbHit) return dbHit;
    }
    return null;
  }
  const q = normalizeText(query || '').trim();
  if (!q) return null;
  const exactSnap = snapshotItems.find((x) => normalizeText(x.name || '').trim() === q);
  if (exactSnap) return exactSnap;
  const partSnap = snapshotItems.find((x) => normalizeText(x.name || '').includes(q));
  if (partSnap) return partSnap;
  if (db?.findItems) {
    const hits = db.findItems(String(query).trim(), 5);
    if (hits.length) {
      const exactDb = hits.find((x) => normalizeText(x.name || '').trim() === q);
      return exactDb || hits[0];
    }
  }
  return null;
}

function defaultCandidatesFromSnapshot(sections) {
  const linked = (sections?.linkedItems || []).filter((it) => it && typeof it === 'object' && (it.equipSlot || it.slots?.length));
  if (linked.length) return linked.map((it) => ({ itemId: it.itemId, query: it.name }));
  const scr = sections?.screen || {};
  const rewardChoices = (scr.questReward?.rewards?.choices || []).filter((it) => it && (it.equipSlot || it.slots?.length));
  if (rewardChoices.length) return rewardChoices.map((it) => ({ itemId: it.itemId, query: it.name }));
  const loot = (scr.loot || []).filter((it) => it && (it.equipSlot || it.slots?.length));
  if (loot.length) return loot.map((it) => ({ itemId: it.itemId, query: it.name }));
  return [];
}

function round1(n) { return Math.round((Number(n) || 0) * 10) / 10; }
function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

function summarizeNonZeroStatDeltas(delta) {
  const out = {};
  for (const [k, v] of Object.entries(delta)) {
    if (k === 'spellPowerBySchool') {
      for (const [sc, sv] of Object.entries(v)) {
        if (Math.abs(sv) >= 0.05) out[`${sc}SpellPower`] = round1(sv);
      }
    } else if (k === 'weaponSkills') {
      for (const [sk, sv] of Object.entries(v)) {
        if (Math.abs(sv) >= 0.05) out[`${sk}Skill`] = round1(sv);
      }
    } else if (Math.abs(v) >= 0.05) {
      out[k] = round2(v);
    }
  }
  return out;
}

function diffEval(before, after, role) {
  const dpsDelta = round2(after.dps - before.dps);
  const dpsPct = before.dps > 0 ? round2(((after.dps - before.dps) / before.dps) * 100) : 0;
  const def = {};
  const addDef = (key, a, b, digits = 0) => {
    const d = a - b;
    if (Math.abs(d) >= (digits ? 0.05 : 1)) def[key] = digits === 2 ? round2(d) : digits === 1 ? round1(d) : Math.round(d);
  };
  addDef('hpDelta', after.defensive.maxHealth, before.defensive.maxHealth, 0);
  addDef('armorDelta', after.defensive.armor, before.defensive.armor, 0);
  addDef('physicalDrPctDelta', after.defensive.physicalDrPct, before.defensive.physicalDrPct, 2);
  addDef('ehpDelta', after.defensive.ehp, before.defensive.ehp, 0);
  addDef('ehpPctDelta', before.defensive.ehp > 0 ? ((after.defensive.ehp - before.defensive.ehp) / before.defensive.ehp) * 100 : 0, 0, 2);
  addDef('defenseDelta', after.defensive.defense, before.defensive.defense, 0);
  addDef('dodgePctDelta', after.defensive.dodgePct, before.defensive.dodgePct, 2);
  addDef('parryPctDelta', after.defensive.parryPct, before.defensive.parryPct, 2);
  addDef('blockPctDelta', after.defensive.blockPct, before.defensive.blockPct, 2);
  addDef('blockValueDelta', after.defensive.blockValue, before.defensive.blockValue, 0);

  const sustain = {};
  const addSus = (key, a, b, digits = 0) => {
    const d = a - b;
    if (Math.abs(d) >= (digits ? 0.1 : 1)) sustain[key] = digits === 1 ? round1(d) : Math.round(d);
  };
  addSus('manaDelta', after.sustain.maxMana, before.sustain.maxMana, 0);
  addSus('mp5CastingDelta', after.sustain.mp5Casting, before.sustain.mp5Casting, 1);
  addSus('mp5IdleDelta', after.sustain.mp5Idle, before.sustain.mp5Idle, 1);
  addSus('healingPowerDelta', after.sustain.healingPower, before.sustain.healingPower, 0);

  let primaryMetricPct = dpsPct;
  if (role === 'tank') {
    const ehpPct = before.defensive.ehp > 0 ? ((after.defensive.ehp - before.defensive.ehp) / before.defensive.ehp) * 100 : 0;
    const tpsPct = before.tps > 0 ? ((after.tps - before.tps) / before.tps) * 100 : dpsPct;
    primaryMetricPct = ehpPct * 0.65 + tpsPct * 0.35;
  } else if (role === 'healer' && before.hps > 0) {
    primaryMetricPct = ((after.hps - before.hps) / before.hps) * 100;
  }

  let verdict = 'sidegrade';
  if (primaryMetricPct >= 5) verdict = 'major_upgrade';
  else if (primaryMetricPct >= 1.5) verdict = 'upgrade';
  else if (primaryMetricPct <= -5) verdict = 'major_downgrade';
  else if (primaryMetricPct <= -1.5) verdict = 'downgrade';

  return {
    verdict,
    dps: {
      before: before.dps,
      after: after.dps,
      delta: dpsDelta,
      pct: dpsPct,
      breakdownAfter: after.breakdown,
    },
    ...(role === 'tank' && before.tps != null ? { tps: { before: before.tps, after: after.tps, delta: round2(after.tps - before.tps) } } : {}),
    ...(role === 'healer' && before.hps != null ? { hps: { before: before.hps, after: after.hps, delta: round2(after.hps - before.hps), pct: round2(primaryMetricPct) } } : {}),
    defensive: Object.keys(def).length ? def : undefined,
    sustain: Object.keys(sustain).length ? sustain : undefined,
    primaryMetricPct: round2(primaryMetricPct),
  };
}

// Checks set-bonus thresholds before and after a swap.
function analyzeSetBonusImpact(equippedBySlot, replacedSlots, addedItems, db) {
  const beforeCounts = new Map();
  for (const it of equippedBySlot.values()) {
    if (it?.itemSet) beforeCounts.set(it.itemSet, (beforeCounts.get(it.itemSet) || 0) + 1);
  }
  const afterCounts = new Map(beforeCounts);
  for (const sl of replacedSlots) {
    const old = equippedBySlot.get(sl);
    if (old?.itemSet) afterCounts.set(old.itemSet, Math.max(0, (afterCounts.get(old.itemSet) || 0) - 1));
  }
  for (const it of addedItems) {
    if (it?.itemSet) afterCounts.set(it.itemSet, (afterCounts.get(it.itemSet) || 0) + 1);
  }

  const notes = [];
  const touched = new Set([...beforeCounts.keys(), ...afterCounts.keys()]);
  for (const setId of touched) {
    const b = beforeCounts.get(setId) || 0;
    const a = afterCounts.get(setId) || 0;
    if (b === a) continue;
    const setInfo = db?.getItemSet ? db.getItemSet(setId) : null;
    if (!setInfo) {
      notes.push(`Set #${setId} pieces change from ${b} to ${a}`);
      continue;
    }
    for (const bonus of setInfo.bonuses || []) {
      const desc = bonus.description && !/\$\w/.test(bonus.description) ? bonus.description : (bonus.spellName || `Spell #${bonus.spellId}`);
      if (b >= bonus.threshold && a < bonus.threshold) {
        notes.push(`Breaks ${setInfo.name} (${bonus.threshold}-pc): ${desc}`);
      } else if (b < bonus.threshold && a >= bonus.threshold) {
        notes.push(`Activates ${setInfo.name} (${bonus.threshold}-pc): ${desc}`);
      }
    }
  }
  return notes;
}

// Usability caveats (required level, armor proficiency, Mail/Plate at 40, untrained weapon skill).
function collectUsabilityCaveats(item, { classToken, level, capsAfter }) {
  const caveats = [];
  if (item.reqLevel && level && item.reqLevel > level) {
    caveats.push(`Requires level ${item.reqLevel} (you are level ${level})`);
  }
  if (item.classId === 4 && ARMOR_SUBCLASS_NAME[item.subclassId]) {
    const armorType = ARMOR_SUBCLASS_NAME[item.subclassId];
    const allowed = ARMOR_CLASS_MAX[classToken] || [];
    if (allowed.length && !allowed.includes(armorType)) {
      caveats.push(`${classToken} cannot equip ${armorType} armor`);
    } else if (armorType === 'mail' && (classToken === 'HUNTER' || classToken === 'SHAMAN') && level < 40) {
      caveats.push(`Mail proficiency unlocks at level 40 (you are level ${level})`);
    } else if (armorType === 'plate' && (classToken === 'WARRIOR' || classToken === 'PALADIN') && level < 40) {
      caveats.push(`Plate proficiency unlocks at level 40 (you are level ${level})`);
    }
  }
  if (capsAfter?.mhWeaponSkill?.untrained) {
    const sk = capsAfter.mhWeaponSkill;
    caveats.push(`Untrained/low MH weapon skill (${sk.skill}: ${sk.current} vs ${level * 5} cap) heavily penalizes hit & glancing until leveled`);
  }
  if (capsAfter?.ohWeaponSkill?.untrained) {
    const sk = capsAfter.ohWeaponSkill;
    caveats.push(`Untrained/low OH weapon skill (${sk.skill}: ${sk.current} vs ${level * 5} cap) penalizes OH hit & glancing until leveled`);
  }
  return caveats;
}

// Computes finite-difference marginal stat weights on the exact baseline model.
function computeStatWeights(baseEval, evalWithDelta, { role, isCaster, isHunter }) {
  const probes = isCaster
    ? [
        { name: 'spellPower', step: 10, delta: { spellPower: 10 } },
        { name: 'spellHitPct', step: 1, delta: { spellHitPct: 1, hitPct: 1 } },
        { name: 'spellCritPct', step: 1, delta: { spellCritPct: 1 } },
        { name: 'hastePct', step: 1, delta: { hastePct: 1 } },
        { name: 'intellect', step: 10, delta: { intellect: 10 } },
        { name: 'spirit', step: 10, delta: { spirit: 10 } },
      ]
    : isHunter
      ? [
          { name: 'rangedAttackPower', step: 20, delta: { rangedAttackPower: 20 } },
          { name: 'agility', step: 10, delta: { agility: 10 } },
          { name: 'hitPct', step: 1, delta: { hitPct: 1, spellHitPct: 1 } },
          { name: 'rangedCritPct', step: 1, delta: { rangedCritPct: 1, critPct: 1 } },
          { name: 'hastePct', step: 1, delta: { hastePct: 1 } },
          { name: 'intellect', step: 10, delta: { intellect: 10 } },
        ]
      : [
          { name: 'attackPower', step: 20, delta: { attackPower: 20 } },
          { name: 'strength', step: 10, delta: { strength: 10 } },
          { name: 'agility', step: 10, delta: { agility: 10 } },
          { name: 'hitPct', step: 1, delta: { hitPct: 1, spellHitPct: 1 } },
          { name: 'critPct', step: 1, delta: { critPct: 1, spellCritPct: 1 } },
          { name: 'hastePct', step: 1, delta: { hastePct: 1 } },
          { name: 'expertisePct', step: 1, delta: { expertisePct: 1 } },
          { name: 'armorPen', step: 100, delta: { armorPen: 100 } },
        ];

  const weights = {};
  const metric = (ev) => (role === 'healer' ? ev.hps : ev.dps);
  const baseVal = metric(baseEval);
  for (const p of probes) {
    const d = addStats(emptyStats(), p.delta, 1);
    const after = evalWithDelta(d);
    const perPoint = (metric(after) - baseVal) / p.step;
    weights[p.name] = round2(perPoint);
  }
  return weights;
}

// Main tool entry point.
export function toolCompareGear(args, { sections, db }) {
  const ch = sections?.character || {};
  const level = Math.max(1, Number(ch.level) || 60);
  const classToken = String(ch.classToken || 'WARRIOR').toUpperCase();
  const target = resolveTargetProfile({
    playerLevel: level,
    target: args?.target || 'auto',
    targetCount: args?.targetCount ?? 1,
    targetType: args?.targetType || 'normal',
    armorPreset: args?.armorPreset || 'auto',
    fightLengthSec: args?.fightLengthSec || null,
    position: sections?.position,
    group: sections?.group,
  });

  const talents = parseTalents(sections?.specialization);
  const weaponSkillsMap = parseWeaponSkills(sections?.skills, level * 5);
  const snapshotItems = collectSnapshotItems(sections);

  // Normalize all equipped gear (with and without enchants for apples-to-apples).
  const equippedBySlot = new Map();
  const equippedNoEnchBySlot = new Map();
  const allEquippedProcs = [];
  for (const raw of sections?.gear || []) {
    if (!raw?.slot) continue;
    const norm = normalizeItem(raw, { db, targetType: target.targetType, fightLengthSec: target.fightLengthSec });
    const normNoEnch = normalizeItem(raw, { db, targetType: target.targetType, fightLengthSec: target.fightLengthSec, stripEnchant: true });
    if (norm) {
      equippedBySlot.set(raw.slot, norm);
      allEquippedProcs.push(...norm.procs);
    }
    if (normNoEnch) equippedNoEnchBySlot.set(raw.slot, normNoEnch);
  }

  const eqMh = equippedBySlot.get('mainHand') || null;
  const eqOh = equippedBySlot.get('offHand') || null;
  const eqRanged = equippedBySlot.get('ranged') || null;
  const { spec, role } = inferSpecAndRole(classToken, talents, {
    mhWeapon: eqMh?.weapon,
    ohWeapon: eqOh?.weapon,
    isShield: Boolean(eqOh?.isShield),
    roleOverride: args?.role,
    specOverride: args?.spec,
  });

  const enhancers = resolveEnhancers(sections, {
    classToken, level, talents, target, enhancersOverride: args?.enhancers,
  });

  const evalState = ({ mh = eqMh?.weapon, oh = eqOh?.weapon, ranged = eqRanged?.weapon, shield = Boolean(eqOh?.isShield), statDelta = emptyStats(), procs = allEquippedProcs, customEffectDps = 0 } = {}) =>
    evaluateCombatState({
      snapshot: sections,
      talents,
      weaponSkillsMap,
      mhWeapon: mh,
      ohWeapon: oh,
      rangedWeapon: ranged,
      isShield: shield,
      statDelta,
      procs,
      customEffectDps,
      target,
      spec,
      role,
      rotationStyle: args?.rotationStyle || 'auto',
      primaryAbility: args?.primaryAbility || null,
      enhancers,
    });

  const baseline = evalState();
  const isCaster = ['MAGE', 'WARLOCK'].includes(classToken)
    || (classToken === 'PRIEST' && role === 'dps')
    || (classToken === 'SHAMAN' && normalizeText(spec).includes('elemental'))
    || (classToken === 'DRUID' && normalizeText(spec).includes('balance'));
  const isHunter = classToken === 'HUNTER' && !normalizeText(spec).includes('survival');

  const statWeights = computeStatWeights(
    baseline,
    (d) => evalState({ statDelta: d }),
    { role, isCaster, isHunter },
  );

  const contextHeader = {
    character: `${ch.name || 'Player'} (Lvl ${level} ${ch.class || classToken} — ${spec}, role: ${role})`,
    target: {
      preset: target.preset,
      targetLevel: target.targetLevel,
      targetCount: target.targetCount,
      targetType: target.targetType,
      armorPreset: target.armorPreset,
      fightLengthSec: target.fightLengthSec,
    },
    enhancersUsed: enhancers.used,
    ...(enhancers.assumptions.length ? { assumptions: enhancers.assumptions } : {}),
    baselineDps: baseline.dps,
    ...(baseline.tps != null ? { baselineTps: baseline.tps } : {}),
    ...(baseline.hps != null ? { baselineHps: baseline.hps } : {}),
    baselineCaps: baseline.caps,
  };

  if (args?.statWeightsOnly) {
    return `compare_gear (stat weights)\n${JSON.stringify({ context: contextHeader, statWeights })}`;
  }

  // Resolve candidate specs.
  let candSpecs = Array.isArray(args?.candidates) && args.candidates.length
    ? args.candidates
    : defaultCandidatesFromSnapshot(sections);

  if (!candSpecs.length) {
    return `compare_gear: no candidate items provided and no equippable items found in linkedItems or open quest/loot windows. Pass candidates: [{ itemId or query }] or set statWeightsOnly: true.`;
  }

  const enchantMode = String(args?.enchantMode || 'both').toLowerCase();
  const missingData = [];
  const comparisons = [];

  // Optional explicit A-vs-B baseline item (`compareAgainst`).
  let explicitBaseItem = null;
  if (args?.compareAgainst && (args.compareAgainst.itemId || args.compareAgainst.query)) {
    const rawBase = findRawItem(args.compareAgainst, snapshotItems, db);
    explicitBaseItem = rawBase
      ? normalizeItem(rawBase, { db, targetType: target.targetType, fightLengthSec: target.fightLengthSec })
      : null;
    if (!explicitBaseItem || !explicitBaseItem.hasCombatData) {
      missingData.push({
        requested: args.compareAgainst.query || `Item #${args.compareAgainst.itemId}`,
        role: 'compareAgainst',
        reasons: explicitBaseItem?.missingReasons || ['Item not found in snapshot or local game DB'],
      });
      explicitBaseItem = null;
    }
  }

  const canDw = DUAL_WIELD_CLASSES.has(classToken) && (classToken !== 'HUNTER' || level >= 20);

  for (const specItem of candSpecs) {
    const raw = findRawItem(specItem, snapshotItems, db);
    if (!raw) {
      missingData.push({
        requested: specItem.query || `Item #${specItem.itemId}`,
        reasons: [db ? 'Item not found in snapshot or local game DB' : 'Item not in snapshot and local game DB is not indexed'],
      });
      continue;
    }
    const overrideEnchant = (specItem.enchantId || specItem.enchantQuery)
      ? { enchantId: specItem.enchantId, enchantQuery: specItem.enchantQuery }
      : null;
    const cand = normalizeItem(raw, {
      db, targetType: target.targetType, fightLengthSec: target.fightLengthSec,
      overrideEnchant, stripEnchant: enchantMode === 'strip_enchants' && !overrideEnchant,
    });
    if (!cand || !cand.hasCombatData) {
      missingData.push({
        itemId: cand?.itemId || specItem.itemId || null,
        requested: cand?.name || specItem.query || `Item #${specItem.itemId}`,
        reasons: cand?.missingReasons || ['Insufficient combat data'],
      });
      continue;
    }

    // Optional paired off-hand for 1H+OH vs 2H comparisons.
    let pairedOh = null;
    if (specItem.offHandItemId || specItem.offHandQuery) {
      const rawOh = findRawItem({ itemId: specItem.offHandItemId, query: specItem.offHandQuery }, snapshotItems, db);
      pairedOh = rawOh ? normalizeItem(rawOh, { db, targetType: target.targetType, fightLengthSec: target.fightLengthSec }) : null;
      if (!pairedOh || !pairedOh.hasCombatData) {
        missingData.push({
          requested: specItem.offHandQuery || `Item #${specItem.offHandItemId}`,
          role: 'pairedOffHand',
          reasons: pairedOh?.missingReasons || ['Paired off-hand item not found or incomplete'],
        });
        continue;
      }
    }

    // Build swap scenarios to test (auto-evaluates ring1/ring2, trinket1/trinket2,
    // 2H vs MH+OH, and MH/OH hand permutations for dual-wielders!).
    const scenarios = [];
    if (explicitBaseItem) {
      const slot = specItem.slot || explicitBaseItem.slots?.[0] || cand.slots?.[0] || 'mainHand';
      scenarios.push({
        label: `${cand.name} vs ${explicitBaseItem.name}`,
        slot,
        replaced: [explicitBaseItem],
        replacedSlots: [slot],
        added: pairedOh ? [cand, pairedOh] : [cand],
        mh: slot === 'mainHand' ? cand.weapon : eqMh?.weapon,
        oh: slot === 'offHand' ? cand.weapon : (pairedOh ? pairedOh.weapon : (cand.weapon?.isTwoHand ? null : eqOh?.weapon)),
        ranged: slot === 'ranged' ? cand.weapon : eqRanged?.weapon,
        shield: slot === 'offHand' ? cand.isShield : (pairedOh ? pairedOh.isShield : (cand.weapon?.isTwoHand ? false : Boolean(eqOh?.isShield))),
      });
    } else if (pairedOh) {
      scenarios.push({
        label: `MH: ${cand.name} + OH: ${pairedOh.name}`,
        slot: 'mainHand+offHand',
        replaced: [eqMh, eqOh].filter(Boolean),
        replacedSlots: ['mainHand', 'offHand'],
        added: [cand, pairedOh],
        mh: cand.weapon,
        oh: pairedOh.weapon,
        ranged: eqRanged?.weapon,
        shield: pairedOh.isShield,
      });
    } else if (cand.weapon?.isTwoHand) {
      scenarios.push({
        label: `mainHand (replaces ${[eqMh?.name, eqOh?.name].filter(Boolean).join(' + ') || 'empty'})`,
        slot: 'mainHand',
        replaced: [eqMh, eqOh].filter(Boolean),
        replacedSlots: ['mainHand', 'offHand'],
        added: [cand],
        mh: cand.weapon,
        oh: null,
        ranged: eqRanged?.weapon,
        shield: false,
      });
    } else if (specItem.slot) {
      const sl = specItem.slot;
      const old = equippedBySlot.get(sl);
      scenarios.push({
        label: sl,
        slot: sl,
        replaced: old ? [old] : [],
        replacedSlots: [sl],
        added: [cand],
        mh: sl === 'mainHand' ? cand.weapon : eqMh?.weapon,
        oh: sl === 'offHand' ? cand.weapon : eqOh?.weapon,
        ranged: sl === 'ranged' ? cand.weapon : eqRanged?.weapon,
        shield: sl === 'offHand' ? cand.isShield : Boolean(eqOh?.isShield),
      });
    } else {
      const candidateSlots = cand.slots?.length ? cand.slots : [];
      if (!candidateSlots.length) {
        missingData.push({ itemId: cand.itemId, requested: cand.name, reasons: ['Item has no equippable gear slot'] });
        continue;
      }
      const is1HBoth = candidateSlots.includes('mainHand') && candidateSlots.includes('offHand') && cand.weapon && !cand.weapon.isTwoHand;
      if (is1HBoth && canDw) {
        // Test 1: New in MH, keep current OH
        scenarios.push({
          label: 'mainHand',
          slot: 'mainHand',
          replaced: eqMh ? [eqMh] : [],
          replacedSlots: ['mainHand'],
          added: [cand],
          mh: cand.weapon,
          oh: eqMh?.weapon?.isTwoHand ? null : eqOh?.weapon,
          ranged: eqRanged?.weapon,
          shield: eqMh?.weapon?.isTwoHand ? false : Boolean(eqOh?.isShield),
        });
        // Test 2: New in OH, keep current MH (only if MH isn't 2H)
        if (!eqMh?.weapon?.isTwoHand) {
          scenarios.push({
            label: 'offHand',
            slot: 'offHand',
            replaced: eqOh ? [eqOh] : [],
            replacedSlots: ['offHand'],
            added: [cand],
            mh: eqMh?.weapon,
            oh: cand.weapon,
            ranged: eqRanged?.weapon,
            shield: false,
          });
        }
        // Test 3: Put New in MH and move current 1H MH into OH!
        if (eqMh && eqMh.weapon && !eqMh.weapon.isTwoHand && eqOh) {
          scenarios.push({
            label: `mainHand (move ${eqMh.name} to offHand)`,
            slot: 'mainHand (swap MH->OH)',
            replaced: [eqOh],
            replacedSlots: ['offHand'],
            added: [cand],
            mh: cand.weapon,
            oh: eqMh.weapon,
            ranged: eqRanged?.weapon,
            shield: false,
          });
        }
      } else {
        for (const sl of candidateSlots) {
          if (sl === 'offHand' && !canDw && !cand.isShield && !cand.isHoldable) continue;
          const old = equippedBySlot.get(sl);
          const breaksTwoHand = sl === 'offHand' && eqMh?.weapon?.isTwoHand;
          scenarios.push({
            label: sl,
            slot: sl,
            replaced: breaksTwoHand ? [eqMh] : (old ? [old] : []),
            replacedSlots: breaksTwoHand ? ['mainHand', 'offHand'] : [sl],
            added: [cand],
            mh: sl === 'mainHand' ? cand.weapon : (breaksTwoHand ? null : eqMh?.weapon),
            oh: sl === 'offHand' ? cand.weapon : (sl === 'mainHand' && cand.weapon?.isTwoHand ? null : eqOh?.weapon),
            ranged: sl === 'ranged' ? cand.weapon : eqRanged?.weapon,
            shield: sl === 'offHand' ? cand.isShield : Boolean(eqOh?.isShield),
          });
        }
      }
    }

    const evalScenario = (sc, stripEnchantsForFairness = false) => {
      let delta = emptyStats();
      const nextProcs = [...allEquippedProcs];
      for (const old of sc.replaced) {
        const useOld = stripEnchantsForFairness && !explicitBaseItem && old.slot
          ? (equippedNoEnchBySlot.get(old.slot) || old)
          : old;
        delta = addStats(delta, useOld.stats, -1);
        for (const p of useOld.procs) {
          const idx = nextProcs.findIndex((x) => x.label === p.label);
          if (idx >= 0) nextProcs.splice(idx, 1);
        }
      }
      for (const add of sc.added) {
        const useAdd = stripEnchantsForFairness
          ? normalizeItem(add, { db, targetType: target.targetType, fightLengthSec: target.fightLengthSec, stripEnchant: true }) || add
          : add;
        delta = addStats(delta, useAdd.stats, 1);
        nextProcs.push(...useAdd.procs);
      }
      const after = evalState({
        mh: sc.mh, oh: sc.oh, ranged: sc.ranged, shield: sc.shield,
        statDelta: delta, procs: nextProcs, customEffectDps: Number(specItem.customEffectDps) || 0,
      });
      return { delta, after };
    };

    // For explicit A-vs-B (`compareAgainst`), compare both unequipped items in the
    // target slot so weapon damage/speed differences are measured directly against B.
    const evalExplicitBase = (sc) => {
      if (!explicitBaseItem) return baseline;
      const sl = sc.slot;
      const eqInSlot = equippedBySlot.get(sl);
      let dBase = emptyStats();
      const procsBase = [...allEquippedProcs];
      if (eqInSlot) {
        dBase = addStats(dBase, eqInSlot.stats, -1);
        for (const p of eqInSlot.procs) {
          const idx = procsBase.findIndex((x) => x.label === p.label);
          if (idx >= 0) procsBase.splice(idx, 1);
        }
      }
      dBase = addStats(dBase, explicitBaseItem.stats, 1);
      procsBase.push(...explicitBaseItem.procs);
      return evalState({
        mh: sl === 'mainHand' ? explicitBaseItem.weapon : eqMh?.weapon,
        oh: sl === 'offHand' ? explicitBaseItem.weapon : (explicitBaseItem.weapon?.isTwoHand ? null : eqOh?.weapon),
        ranged: sl === 'ranged' ? explicitBaseItem.weapon : eqRanged?.weapon,
        shield: sl === 'offHand' ? explicitBaseItem.isShield : (explicitBaseItem.weapon?.isTwoHand ? false : Boolean(eqOh?.isShield)),
        statDelta: dBase,
        procs: procsBase,
      });
    };

    const evaluated = scenarios.map((sc) => {
      const refEval = evalExplicitBase(sc);
      const asIsRes = evalScenario(sc, enchantMode === 'strip_enchants');
      // For explicit A-vs-B, evaluate candidate in slot relative to equipped gear too.
      let afterEval = asIsRes.after;
      if (explicitBaseItem) {
        const sl = sc.slot;
        const eqInSlot = equippedBySlot.get(sl);
        let dCand = emptyStats();
        const procsCand = [...allEquippedProcs];
        if (eqInSlot) {
          dCand = addStats(dCand, eqInSlot.stats, -1);
          for (const p of eqInSlot.procs) {
            const idx = procsCand.findIndex((x) => x.label === p.label);
            if (idx >= 0) procsCand.splice(idx, 1);
          }
        }
        dCand = addStats(dCand, cand.stats, 1);
        procsCand.push(...cand.procs);
        afterEval = evalState({
          mh: sc.mh, oh: sc.oh, ranged: sc.ranged, shield: sc.shield,
          statDelta: dCand, procs: procsCand, customEffectDps: Number(specItem.customEffectDps) || 0,
        });
      }
      const diff = diffEval(refEval, afterEval, role);
      const anyEnchantDiff = !explicitBaseItem && enchantMode === 'both' && !overrideEnchant && (
        sc.replaced.some((r) => Boolean(r.enchant)) !== sc.added.some((a) => Boolean(a.enchant))
        || sc.replaced.some((r) => r.enchant?.name && sc.added.some((a) => a.enchant?.name && a.enchant.name !== r.enchant.name))
      );
      let apples = null;
      if (anyEnchantDiff) {
        const fairRes = evalScenario(sc, true);
        const fairDiff = diffEval(refEval, fairRes.after, role);
        apples = {
          verdict: fairDiff.verdict,
          dpsDelta: fairDiff.dps.delta,
          dpsPct: fairDiff.dps.pct,
          note: `Assuming identical enchants (equipped has ${sc.replaced.map((r) => r.enchant?.name).filter(Boolean).join(', ') || 'none'})`,
        };
      }
      return { sc, delta: asIsRes.delta, after: afterEval, diff, apples };
    });

    // Pick the best slot/hand arrangement by applesToApples (when available) else asIs primary metric.
    evaluated.sort((a, b) => (b.apples?.dpsPct ?? b.diff.primaryMetricPct) - (a.apples?.dpsPct ?? a.diff.primaryMetricPct));
    const best = evaluated[0];
    if (!best) continue;

    // Hit cap nuance message.
    let capImpact = null;
    const hitBefore = baseline.caps?.hit;
    const hitAfter = best.after.caps?.hit;
    if (hitBefore && hitAfter && Math.abs((best.delta.hitPct || 0) + (best.delta.spellHitPct || 0)) >= 0.05) {
      if (hitBefore.kind === 'melee_dw') {
        if (hitBefore.overYellowCapPct > 0 && best.delta.hitPct > 0) {
          capImpact = `Already at/above ${hitBefore.yellowCapPct}% yellow hit cap (${hitBefore.currentPct}%); extra +${round1(best.delta.hitPct)}% hit only reduces DW white misses (and poison spell misses).`;
        } else if (hitAfter.underYellowCapPct > hitBefore.underYellowCapPct) {
          capImpact = `Drops hit from ${hitBefore.currentPct}% to ${hitAfter.currentPct}% (below ${hitAfter.yellowCapPct}% yellow hit cap).`;
        }
      } else {
        const cap = hitBefore.capPct ?? hitBefore.yellowCapPct;
        if (hitBefore.currentPct >= cap && (best.delta.hitPct > 0 || best.delta.spellHitPct > 0)) {
          capImpact = `Already hit-capped (${hitBefore.currentPct}% / ${cap}% cap); extra hit on this item provides no DPS value against ${target.preset} targets.`;
        } else if (hitAfter.currentPct < cap && hitBefore.currentPct >= cap) {
          capImpact = `Drops you below the ${cap}% hit cap (${hitBefore.currentPct}% -> ${hitAfter.currentPct}%).`;
        }
      }
    }

    const setImpact = explicitBaseItem
      ? []
      : analyzeSetBonusImpact(equippedBySlot, best.sc.replacedSlots, best.sc.added, db);

    const caveats = [
      ...collectUsabilityCaveats(cand, { classToken, level, capsAfter: best.after.caps }),
      ...setImpact,
    ];
    if (best.sc.replaced.some((r) => r.enchant) && !cand.enchant && !overrideEnchant) {
      caveats.push(`Equipped item has enchant (${best.sc.replaced.map((r) => r.enchant?.name).filter(Boolean).join(', ')}); candidate is unenchanted.`);
    }

    const unmodeledEffects = [
      ...cand.unmodeledEffects.map((e) => `[Candidate] ${e}`),
      ...best.sc.replaced.flatMap((r) => r.unmodeledEffects.map((e) => `[Equipped: ${r.name}] ${e}`)),
    ];

    comparisons.push({
      candidate: {
        itemId: cand.itemId,
        name: cand.name,
        itemLevel: cand.itemLevel,
        ...(cand.enchant ? { enchant: cand.enchant.name } : {}),
        ...(cand.weapon ? { weapon: `${cand.weapon.minDmg}-${cand.weapon.maxDmg} (${cand.weapon.speed}s, ${round1(cand.weapon.dps)} DPS)` } : {}),
      },
      bestSlot: best.sc.label,
      replaces: best.sc.replaced.map((r) => ({ itemId: r.itemId, name: r.name, ...(r.enchant ? { enchant: r.enchant.name } : {}) })),
      verdict: best.apples ? best.apples.verdict : best.diff.verdict,
      dps: best.diff.dps,
      ...(best.apples ? { applesToApples: best.apples } : {}),
      ...(best.diff.tps ? { tps: best.diff.tps } : {}),
      ...(best.diff.hps ? { hps: best.diff.hps } : {}),
      ...(best.diff.defensive ? { defensive: best.diff.defensive } : {}),
      ...(best.diff.sustain ? { sustain: best.diff.sustain } : {}),
      statDeltas: summarizeNonZeroStatDeltas(best.delta),
      ...(capImpact ? { capImpact } : {}),
      ...(evaluated.length > 1 ? {
        otherSlotsTested: evaluated.slice(1).map((e) => ({
          slot: e.sc.label,
          dpsDelta: e.diff.dps.delta,
          dpsPct: e.diff.dps.pct,
          ...(e.apples ? { applesToApplesPct: e.apples.dpsPct } : {}),
        })),
      } : {}),
      ...(caveats.length ? { caveats } : {}),
      ...(unmodeledEffects.length ? { unmodeledEffects } : {}),
    });
  }

  return `compare_gear (${comparisons.length} evaluated${missingData.length ? `, ${missingData.length} missing data` : ''})\n${JSON.stringify({
    context: contextHeader,
    comparisons,
    ...(missingData.length ? { missingData } : {}),
    statWeights,
  })}`;
}
