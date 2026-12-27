// Unit and integration tests for the WoW Forever DPS & Gear Comparison Engine
// (`companion/src/dps/*`) and the `compare_gear` tool (including MCP round-trip).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  RATINGS,
  STAMINA_HP_PER_POINT,
  armorDamageReduction,
  computeAttackTable,
} from '../src/dps/constants.js';
import { toolCompareGear } from '../src/dps/compare.js';
import { contextServer } from '../src/context-tools.js';
import { openGameDb, openWritableGameDb } from '../src/game-db.js';
import { hydrateContext } from '../src/hydrate.js';
import { contextMcpPayload } from '../src/mcp.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const START = path.join(root, 'bin', 'start.js');

function parseToolJson(text) {
  const nl = text.indexOf('\n');
  assert.ok(nl > 0, `expected header + JSON, got: ${text}`);
  return JSON.parse(text.slice(nl + 1));
}

function makeTempDb(setupFn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faic-dps-test-'));
  const wdb = openWritableGameDb(dir);
  setupFn(wdb);
  wdb.close();
  const db = openGameDb(dir);
  return {
    dir,
    db,
    cleanup() {
      try { db?.close(); } catch { /* ignore */ }
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    },
  };
}

// --- 1. WoW Forever Verified Combat Constants & Tables ---

test('Forever armor mitigation and attack tables match MythicSim / WoWSims Forever benchmarks', () => {
  // wowsims/forever sim/core/armor_test.go: 3731 armor vs level 60 attacker = 40.42% DR.
  const dr60 = armorDamageReduction(3731, 60, 0);
  assert.ok(Math.abs(dr60 - 0.4042) < 0.0002, `expected ~0.4042, got ${dr60}`);
  // Boss attacker lvl 63: 75% cap reached at 3*(400+85*63)=17265 armor.
  assert.equal(armorDamageReduction(17265, 63, 0), 0.75);
  assert.equal(armorDamageReduction(50000, 63, 0), 0.75);

  // mythicsim-forever-engine prepare/attack.rs + weapon_skill.rs:
  // Level 60 at 300 skill vs lvl 63 boss -> 8% base miss + 1% suppression = 9% yellow cap, 17% spell cap, 40% glance @ 0.65.
  const boss300 = computeAttackTable({ playerLevel: 60, targetLevel: 63, weaponSkill: 300 });
  assert.equal(boss300.yellowHitCapPct, 9);
  assert.equal(boss300.spellHitCapPct, 17);
  assert.equal(boss300.glanceChance, 0.40);
  assert.equal(boss300.glanceMult, 0.65);

  // +5 weapon skill (305 vs 315 defense, gap=10) -> 6% yellow cap, 0% hit suppression, much better glancing.
  const boss305 = computeAttackTable({ playerLevel: 60, targetLevel: 63, weaponSkill: 300, bonusWeaponSkill: 5 });
  assert.equal(boss305.yellowHitCapPct, 6);
  assert.equal(boss305.hitSuppression, 0);
  assert.ok(boss305.glanceMult > 0.80, `expected >0.80 glancing at 305 skill, got ${boss305.glanceMult}`);

  // Same-level leveling mob -> 5% melee cap, 4% spell cap.
  const sameLvl = computeAttackTable({ playerLevel: 56, targetLevel: 56, weaponSkill: 280 });
  assert.equal(sameLvl.yellowHitCapPct, 5);
  assert.equal(sameLvl.spellHitCapPct, 4);

  assert.equal(RATINGS.HIT_PER_PCT, 10);
  assert.equal(RATINGS.CRIT_PER_PCT, 14);
  assert.equal(STAMINA_HP_PER_POINT, 15);
});

// --- 2. Hit Cap Saturation & Dual-Wield Nuance ---

test('hit cap saturation: extra hit gives ~0 DPS for capped caster/2H, while remaining valuable below cap', () => {
  const makeMage = (spellHitPct) => ({
    character: { name: 'Frosty', class: 'Mage', classToken: 'MAGE', level: 60, maxHealth: 3200, maxPower: 5500 },
    specialization: { talents: { chosen: ['Precision 3/3', 'Ice Shards 5/5', 'Ice Barrier'] } },
    stats: { intellect: 280, stamina: 160, spirit: 180, spellPower: 300, spellCritPct: 14, spellHitPct, hitPct: spellHitPct, armor: 800, manaRegenCasting: 12, manaRegenPerSec: 35 },
    gear: [
      {
        slot: 'finger1', itemId: 1001, name: 'Plain Band', itemLevel: 55,
        stats: { INTELLECT: 10, SPELL_POWER: 15 },
      },
      {
        slot: 'finger2', itemId: 1003, name: 'Other Band', itemLevel: 58,
        stats: { INTELLECT: 15, SPELL_POWER: 25 },
      },
    ],
    linkedItems: [{
      itemId: 1002, name: 'Band of Precision', itemLevel: 58, equipSlot: 'INVTYPE_FINGER', slots: ['finger1', 'finger2'],
      stats: { INTELLECT: 10, SPELL_POWER: 15, HIT_RATING: 20 }, // +2% hit only!
    }],
  });

  // Below cap (8% vs 17% raid boss cap): +2% hit is a real upgrade!
  const under = parseToolJson(toolCompareGear({ target: 'raid_boss' }, { sections: makeMage(8), db: null }));
  assert.ok(under.comparisons[0].dps.pct > 1.8, `expected >1.8% DPS gain below cap, got ${under.comparisons[0].dps.pct}%`);

  // Already capped (17% vs 17% raid boss cap): +2% hit adds 0 DPS and flags capImpact!
  const capped = parseToolJson(toolCompareGear({ target: 'raid_boss' }, { sections: makeMage(17), db: null }));
  assert.equal(capped.comparisons[0].dps.delta, 0);
  assert.match(capped.comparisons[0].capImpact, /already hit-capped/i);
  assert.equal(capped.statWeights.spellHitPct, 0);
});

// --- 3. Weapon Base Damage (Slow MH) vs Poison Procs (Fast OH) & Hand Swap ---

test('Combat Rogue: slow MH wins for Sinister Strike, fast OH wins for Poisons, and hand-swap is recommended', () => {
  const rogueSnap = {
    character: { name: 'Mistereman', class: 'Rogue', classToken: 'ROGUE', level: 60, maxHealth: 3600, maxPower: 110, powerType: 'ENERGY' },
    specialization: { talents: { chosen: ['Sinister Strike 2/2', 'Aggression 3/3', 'Hack and Slash 5/5', 'Dual Wield Specialization 2/2', 'Precision 3/3', 'Adrenaline Rush', 'Blade Flurry', 'Improved Poisons 5/5', 'Vile Poisons 5/5'] } },
    stats: { strength: 90, agility: 260, stamina: 150, attackPower: 750, critPct: 20, hitPct: 9, spellHitPct: 9, armor: 1500, meleeSpeed: 1.5, offHandSpeed: 2.8 },
    skills: [{ name: 'Swords', rank: 300, max: 300 }],
    gear: [
      { slot: 'mainHand', itemId: 2001, name: 'Fast Shortsword', equipSlot: 'INVTYPE_WEAPON', slots: ['mainHand', 'offHand'], weaponDamage: '55 - 95', weaponSpeed: 1.5, type: 'One-Handed Swords', stats: { DAMAGE_PER_SECOND: 50 } },
      { slot: 'offHand', itemId: 2002, name: 'Weak Offhand', equipSlot: 'INVTYPE_WEAPON', slots: ['mainHand', 'offHand'], weaponDamage: '45 - 75', weaponSpeed: 2.0, type: 'One-Handed Swords', stats: { DAMAGE_PER_SECOND: 30 } },
    ],
  };

  // Candidate: Slow 2.8s sword at EXACT same 50 DPS as Fast Shortsword (140 avg dmg vs 75 avg dmg!).
  const slowSword = {
    itemId: 2003, name: 'Slow Broadsword', equipSlot: 'INVTYPE_WEAPON', slots: ['mainHand', 'offHand'],
    weaponDamage: '110 - 170', weaponSpeed: 2.8, type: 'One-Handed Swords', stats: { DAMAGE_PER_SECOND: 50 },
  };
  const res = parseToolJson(toolCompareGear(
    { target: 'raid_boss', enhancers: { mhImbue: 'Instant Poison VI', ohImbue: 'Instant Poison VI' } },
    { sections: { ...rogueSnap, linkedItems: [slowSword] }, db: null },
  ));
  const comp = res.comparisons[0];
  // Best arrangement MUST put Slow Broadsword in MH and move Fast Shortsword (1.5s) to OH!
  assert.match(comp.bestSlot, /move Fast Shortsword to offHand/i);
  assert.ok(comp.dps.delta > 20, `expected big DPS gain from slow MH + fast OH, got ${comp.dps.delta}`);

  // Direct A-vs-B in OH specifically: Fast 1.4s 45 DPS sword beats Slow 2.8s 45 DPS sword in OH because of Instant Poison!
  const fastOh = { itemId: 2004, name: 'Swift Needle', equipSlot: 'INVTYPE_WEAPON', slots: ['mainHand', 'offHand'], weaponDamage: '53 - 73', weaponSpeed: 1.4, type: 'One-Handed Swords', stats: { DAMAGE_PER_SECOND: 45 } };
  const slowOh = { itemId: 2005, name: 'Heavy Cudgel', equipSlot: 'INVTYPE_WEAPON', slots: ['mainHand', 'offHand'], weaponDamage: '106 - 146', weaponSpeed: 2.8, type: 'One-Handed Swords', stats: { DAMAGE_PER_SECOND: 45 } };
  const ohCmp = parseToolJson(toolCompareGear(
    {
      candidates: [{ itemId: 2004, slot: 'offHand' }],
      compareAgainst: { itemId: 2005 },
      target: 'raid_boss',
      enhancers: { mhImbue: 'Instant Poison VI', ohImbue: 'Instant Poison VI' },
    },
    { sections: { ...rogueSnap, gearInBags: [fastOh, slowOh] }, db: null },
  ));
  assert.ok(ohCmp.comparisons[0].dps.delta > 0, `fast OH should beat slow OH of equal DPS with Instant Poison, got delta=${ohCmp.comparisons[0].dps.delta}`);
});

// --- 4. Enchant Fairness (asIs vs applesToApples) + DB2 Enchants + Set Bonuses ---

test('enchant fairness separates Crusader on equipped weapon from unenchanted upgrade, and flags broken set bonuses', () => {
  const { db, cleanup } = makeTempDb((wdb) => {
    wdb.prepare('INSERT INTO enchants (id, name, effects) VALUES (?, ?, ?)').run(1900, 'Crusader', '[{"type":1,"points":0,"arg":20007}]');
    wdb.prepare('INSERT INTO enchants (id, name, effects) VALUES (?, ?, ?)').run(2564, '+15 Agility', '[{"type":5,"points":15,"arg":3}]');
    wdb.prepare('INSERT INTO spells (id, name, description) VALUES (?, ?, ?)').run(14056, 'Attack Power 50', '+50 Attack Power.');
    wdb.prepare('INSERT INTO item_sets (id, name, item_ids) VALUES (?, ?, ?)').run(41, "Dal'Rend's Arms", '[12940,12939]');
    wdb.prepare('INSERT INTO item_set_spells (id, item_set_id, spell_id, threshold) VALUES (?, ?, ?, ?)').run(1, 41, 14056, 2);
    // Candidate stored ONLY in game-data.sqlite (unlinked query!)
    wdb.prepare(`INSERT INTO items (id, name, quality, item_level, req_level, inventory_type, class_id, subclass_id, delay_ms, item_set, stats, armor, weapon_min_dmg, weapon_max_dmg, weapon_dps)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      17075, "Vis'kag the Bloodletter", 4, 74, 60, 13, 2, 7, 2600, 0, '[[38,20]]', 0, 100, 187, 55.2,
    );
  });
  try {
    const snap = hydrateContext({
      character: { name: 'Blade', class: 'Rogue', classToken: 'ROGUE', level: 60, maxHealth: 3500, maxPower: 100 },
      specialization: { talents: { chosen: ['Aggression 3/3', 'Dual Wield Specialization 2/2'] } },
      stats: { strength: 80, agility: 240, stamina: 140, attackPower: 700, critPct: 18, hitPct: 8, armor: 1400 },
      skills: [{ name: 'Swords', rank: 300, max: 300 }],
      gear: [
        { slot: 'mainHand', itemId: 12940, enchantId: 1900, itemSet: 41, name: "Dal'Rend's Sacred Charge", weaponDamage: '81 - 151', weaponSpeed: 2.8, type: 'One-Handed Swords', stats: { STRENGTH: 4, CRIT_RATING: 14 } },
        { slot: 'offHand', itemId: 12939, itemSet: 41, name: "Dal'Rend's Tribal Guardian", weaponDamage: '52 - 97', weaponSpeed: 1.8, type: 'One-Handed Swords', stats: { ARMOR: 100, DEFENSE_SKILL_RATING: 7 } },
      ],
    }, db);

    assert.equal(snap.gear[0].enchant, 'Crusader');

    const res = parseToolJson(toolCompareGear(
      { candidates: [{ query: "Vis'kag the Bloodletter", slot: 'mainHand' }], target: 'raid_boss' },
      { sections: snap, db },
    ));
    const comp = res.comparisons[0];
    assert.equal(comp.candidate.itemId, 17075);
    assert.ok(comp.applesToApples, 'should compute applesToApples when equipped has Crusader and candidate is unenchanted');
    assert.ok(comp.applesToApples.dpsDelta > comp.dps.delta, 'applesToApples delta must exceed asIs delta when old weapon has Crusader');
    assert.ok(comp.caveats.some((c) => /Breaks Dal'Rend's Arms \(2-pc\)/i.test(c)), 'must warn about breaking 2-pc set bonus');
    assert.ok(comp.caveats.some((c) => /Crusader/i.test(c)), 'must note enchant difference');
  } finally {
    cleanup();
  }
});

// --- 5. Forever Stamina (15 HP/pt), Tank EHP, Multi-Target Lever, Unmodeled Procs & Missing Data ---

test('secondary statlines (15 HP/Sta, Armor/EHP), targetCount cleave lever, unmodeledEffects and missingData work cleanly', () => {
  const warriorSnap = {
    character: { name: 'Bulwark', class: 'Warrior', classToken: 'WARRIOR', level: 60, maxHealth: 4500, maxPower: 100 },
    specialization: { talents: { chosen: ['Mortal Strike', 'Weaponmaster', 'Impale 2/2'] } },
    stats: { strength: 220, agility: 90, stamina: 240, attackPower: 800, critPct: 18, hitPct: 7, armor: 4200, defense: 300, dodgePct: 6, parryPct: 7, blockPct: 5 },
    skills: [{ name: 'Two-Handed Axes', rank: 300, max: 300 }, { name: 'Two-Handed Swords', rank: 10, max: 300 }],
    gear: [
      { slot: 'chest', itemId: 3001, name: 'DPS Breastplate', stats: { STRENGTH: 20, CRIT_RATING: 14, ARMOR: 600 } },
      { slot: 'mainHand', itemId: 3002, name: 'Arcanite Reaper', equipSlot: 'INVTYPE_2HWEAPON', weaponDamage: '153 - 256', weaponSpeed: 3.8, type: 'Two-Handed Axes', stats: { STAMINA: 13, ATTACK_POWER: 62 } },
    ],
    linkedItems: [
      {
        itemId: 3003, name: 'Fortress Plate', equipSlot: 'INVTYPE_CHEST', slots: ['chest'],
        stats: { STAMINA: 30, ARMOR: 1000, DEFENSE_SKILL_RATING: 15 },
        effects: ['Equip: Absorbs 150 shadow damage every time you shout.'],
      },
      {
        itemId: 3004, name: 'Untrained Greatsword', equipSlot: 'INVTYPE_2HWEAPON', slots: ['mainHand', 'offHand'],
        weaponDamage: '165 - 260', weaponSpeed: 3.6, type: 'Two-Handed Swords', stats: { STRENGTH: 25 },
      },
    ],
  };

  // Single-target default (targetCount=1) + tank chest comparison
  const st = parseToolJson(toolCompareGear(
    { candidates: [{ itemId: 3003 }, { itemId: 3004 }, { query: 'Nonexistent Mystery Blade' }], target: 'raid_boss' },
    { sections: warriorSnap, db: null },
  ));
  assert.equal(st.context.target.targetCount, 1);
  assert.equal(st.missingData.length, 1);
  assert.equal(st.missingData[0].requested, 'Nonexistent Mystery Blade');

  const chestComp = st.comparisons.find((c) => c.candidate.itemId === 3003);
  // +30 Stamina * 15 HP/Sta = +450 HP (Forever Dec 1 rule!)
  assert.equal(chestComp.defensive.hpDelta, 450);
  assert.equal(chestComp.defensive.armorDelta, 400);
  assert.equal(chestComp.defensive.defenseDelta, 15);
  assert.ok(chestComp.defensive.ehpDelta > 500);
  assert.ok(chestComp.unmodeledEffects.some((e) => /Absorbs 150 shadow damage/i.test(e)), 'exotic effect must appear in unmodeledEffects');

  // Untrained weapon skill warning on 10/300 Two-Handed Swords!
  const swordComp = st.comparisons.find((c) => c.candidate.itemId === 3004);
  assert.ok(swordComp.caveats.some((c) => /Untrained\/low MH weapon skill/i.test(c)));

  // Multi-target lever (targetCount=3) increases baseline DPS via Whirlwind/Cleave!
  const mt = parseToolJson(toolCompareGear(
    { statWeightsOnly: true, target: 'dungeon', targetCount: 3 },
    { sections: warriorSnap, db: null },
  ));
  assert.equal(mt.context.target.targetCount, 3);
  assert.ok(mt.context.baselineDps > st.context.baselineDps, 'multi-target cleave should produce higher DPS than single-target');
});

// --- 6. MCP Child Round-Trip for compare_gear ---

test('MCP child serves compare_gear end-to-end using game-data.sqlite', async () => {
  const { dir, db, cleanup } = makeTempDb((wdb) => {
    wdb.prepare(`INSERT INTO items (id, name, quality, item_level, req_level, inventory_type, class_id, subclass_id, delay_ms, item_set, stats, armor, weapon_min_dmg, weapon_max_dmg, weapon_dps)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      5001, 'Epic Hunter Bow', 4, 65, 60, 15, 2, 2, 3000, 0, '[[3,12],[31,10]]', 0, 110, 190, 50.0,
    );
  });
  const snapFile = path.join(dir, 'mcp-snap.json');
  try {
    const req = {
      id: 'dps-mcp-1',
      context: {
        character: { name: 'Arrow', class: 'Hunter', classToken: 'HUNTER', level: 60, maxHealth: 3400, maxPower: 2800 },
        specialization: { talents: { chosen: ['Careful Aim 3/3', 'Mortal Shots 5/5', 'Trueshot Aura'] } },
        stats: { agility: 290, intellect: 110, stamina: 150, rangedAttackPower: 950, rangedCritPct: 21, hitPct: 6, armor: 1800, rangedSpeed: 2.8 },
        ammo: { name: 'Thorium Headed Arrow', equipped: 500, dps: 17.5 },
        pet: { name: 'Fang', level: 60, family: 'Cat' },
        gear: [{ slot: 'ranged', itemId: 5000, name: 'Blue Dungeon Bow', weaponDamage: '70 - 130', weaponSpeed: 2.8, type: 'Bows', stats: { AGILITY: 5 } }],
      },
    };
    const dp = contextServer(req, { gameDb: db, gameDbPath: db.file });
    fs.writeFileSync(snapFile, JSON.stringify(contextMcpPayload(dp)));

    const child = spawn(process.execPath, [START, '--context-mcp-server', snapFile], { stdio: ['pipe', 'pipe', 'pipe'] });
    const responses = [];
    let buf = '';
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      for (let nl; (nl = buf.indexOf('\n')) >= 0;) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) responses.push(JSON.parse(line));
      }
    });

    const send = (obj) => child.stdin.write(`${JSON.stringify(obj)}\n`);
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'compare_gear', arguments: { candidates: [{ itemId: 5001 }], target: 'raid_boss' } } });
    child.stdin.end();

    await new Promise((resolve) => child.on('close', resolve));
    const listResp = responses.find((r) => r.id === 2);
    assert.ok(listResp?.result?.tools?.some((t) => t.name === 'compare_gear'), 'compare_gear listed in MCP tools/list');
    const callResp = responses.find((r) => r.id === 3);
    const body = parseToolJson(callResp?.result?.content?.[0]?.text || '');
    assert.equal(body.comparisons[0].candidate.name, 'Epic Hunter Bow');
    assert.equal(body.comparisons[0].verdict, 'major_upgrade');
    assert.ok(body.comparisons[0].dps.pct > 5, `expected >5% total DPS major upgrade, got ${body.comparisons[0].dps.pct}%`);
  } finally {
    cleanup();
  }
});

// --- 7. Regression: Legacy item_sets table migration & bank weapon lookup ---

test('initSchema migrates legacy item_sets (items/bonuses) table and hydrates bank weapon damage', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'faic-legacy-db-'));
  const file = path.join(dir, 'game-data.sqlite');
  try {
    // Seed a legacy v2 database with v2 `items` (no armor/weapon_* cols) and old `item_sets (id, name, items, bonuses)`.
    const legacy = new DatabaseSync(file);
    legacy.exec(`
      CREATE TABLE items (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT, quality INTEGER,
        item_level INTEGER, req_level INTEGER, sell_price INTEGER, buy_price INTEGER,
        stackable INTEGER, max_count INTEGER, bonding INTEGER, inventory_type INTEGER,
        class_id INTEGER, subclass_id INTEGER, item_set INTEGER, delay_ms INTEGER,
        start_quest_id INTEGER, bag_family INTEGER, container_slots INTEGER,
        req_skill INTEGER, req_skill_rank INTEGER, min_faction_id INTEGER,
        min_reputation INTEGER, allowable_class INTEGER, stats TEXT
      );
      CREATE TABLE item_sets (id INTEGER PRIMARY KEY, name TEXT NOT NULL, items TEXT, bonuses TEXT);
    `);
    legacy.close();

    // openWritableGameDb runs initSchema(), which must migrate `items` AND recreate `item_sets`.
    const wdb = openWritableGameDb(dir);
    wdb.prepare('INSERT INTO item_sets (id, name, item_ids) VALUES (?, ?, ?)').run(41, "Dal'Rend's Arms", '[12940,12939]');
    wdb.prepare(`INSERT INTO items (id, name, quality, item_level, req_level, inventory_type, class_id, subclass_id, delay_ms, item_set, stats, armor, weapon_min_dmg, weapon_max_dmg, weapon_dps)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      17705, 'Thrash Blade', 3, 53, 0, 13, 2, 7, 2700, 0, null, 0, 66, 124, 35.2,
    );
    wdb.close();

    const db = openGameDb(dir);
    try {
      const hydrated = hydrateContext({
        character: { name: 'Mistereman', class: 'Rogue', classToken: 'ROGUE', level: 56, maxHealth: 2641, maxPower: 110 },
        specialization: { talents: { chosen: ['Aggression 3/3', 'Dual Wield Specialization 2/2', 'Hack and Slash 5/5'] } },
        stats: { strength: 80, agility: 199, stamina: 106, attackPower: 529, critPct: 13.42, hitPct: 3, armor: 1238 },
        skills: [{ name: 'Swords', rank: 279, max: 280 }, { name: 'Daggers', rank: 278, max: 280 }],
        gear: [
          { slot: 'mainHand', itemId: 10803, name: 'Blade of the Wretched', weaponDamage: '52 - 98', weaponSpeed: 2.1, type: 'One-Handed Swords', stats: { DAMAGE_PER_SECOND: 35.7 } },
          { slot: 'offHand', itemId: 9467, name: "Gahz'rilla Fang", weaponDamage: '40 - 76', weaponSpeed: 1.8, type: 'Daggers', stats: { DAMAGE_PER_SECOND: 32.2 } },
        ],
        bank: { seenAt: '2026-12-27 11:00', items: [[17705, 1]] },
      }, db);

      assert.equal(hydrated.bank.items[0].weaponDamage, '66 - 124');
      assert.equal(hydrated.bank.items[0].weaponDps, 35.2);

      const res = parseToolJson(toolCompareGear(
        { candidates: [{ itemId: 17705 }], target: 'dungeon' },
        { sections: hydrated, db },
      ));
      assert.equal(res.missingData, undefined, 'Thrash Blade must have complete weapon damage');
      assert.equal(res.comparisons.length, 1);
      assert.equal(res.comparisons[0].candidate.itemId, 17705);
      assert.match(res.comparisons[0].candidate.weapon, /66-124/);
    } finally {
      db.close();
    }
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows SQLite lock */ }
  }
});
