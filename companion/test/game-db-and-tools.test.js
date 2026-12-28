// Tests for all four milestones:
//   1. Fixed-size/bitpacked WDC5 + hotfix decoding + locale-aware CASC + SQLite game-db
//   2. Missing Lua context fields (completedQuests, stacks itemId/questInfo, window npcId/questId)
//      + Wire v3 compaction handshake + Companion Hydrator
//   3. Baked QuestieDB TOC (CBOR) + QuestXP importer
//   4. Joined deterministic tools (inspect_items, inspect_quest, check_quest_eligibility, find_recipes)
//      including MCP child round-trip.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  COMP_BITPACKED, COMP_BITPACKED_SIGNED, COMP_COMMON, COMP_NONE, COMP_PALLET, COMP_PALLET_ARRAY,
  FLAG_INDEX, decodeInlineRow, decodeRow, readTable,
} from '../src/wdc5.js';
import { LOCALE_ENUS, LOCALE_FLAGS, localeFlagFor, selectBuildConfig } from '../src/casc.js';
import { gameDbStatus, openGameDb, openWritableGameDb, readGameDbItemNames } from '../src/game-db.js';
import { ingestQuestieIntoDb, luaField, parseQuestieBakedToc } from '../src/quest-db.js';
import { decodeCompletedQuests, hydrateContext } from '../src/hydrate.js';
import { contextServer } from '../src/context-tools.js';
import { buildMessages } from '../src/prompt.js';
import { contextMcpPayload } from '../src/mcp.js';
import { runLua } from './helpers.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const START = path.join(root, 'bin', 'start.js');

// --- Minimal CBOR encoder for synthetic QuestieDB baked TOC fixtures ---
function cborInt(major, n) {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  if (n < 65536) { const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(n, 1); return b; }
  if (n < 0x100000000) { const b = Buffer.alloc(5); b[0] = (major << 5) | 26; b.writeUInt32BE(n, 1); return b; }
  const b = Buffer.alloc(9); b[0] = (major << 5) | 27; b.writeBigUInt64BE(BigInt(n), 1); return b;
}
function encodeCbor(val) {
  if (val === null || val === undefined) return Buffer.from([0xf6]);
  if (typeof val === 'number') {
    if (Number.isInteger(val)) return val >= 0 ? cborInt(0, val) : cborInt(1, -1 - val);
    const b = Buffer.alloc(9); b[0] = 0xfb; b.writeDoubleBE(val, 1); return b;
  }
  if (typeof val === 'string') {
    const raw = Buffer.from(val, 'utf8');
    return Buffer.concat([cborInt(2, raw.length), raw]); // Questie uses byte strings
  }
  if (Array.isArray(val)) {
    return Buffer.concat([cborInt(4, val.length), ...val.map(encodeCbor)]);
  }
  const entries = Object.entries(val);
  const parts = [cborInt(5, entries.length)];
  for (const [k, v] of entries) {
    parts.push(encodeCbor(/^\d+$/.test(k) ? Number(k) : k));
    parts.push(encodeCbor(v));
  }
  return Buffer.concat(parts);
}

// --- Synthetic fixed-size WDC5 builder testing ALL compression modes + multi-section strings ---
function buildFixedWdc5() {
  // 2 sections: sec0 has 1 row (id=10), sec1 has 1 row (id=20), plus copyTable id=30 -> 10
  // Columns:
  //   0: name (COMP_NONE, str offset at byte 0, 4 bytes)
  //   1: u5 (COMP_BITPACKED, bit 32, 5 bits)
  //   2: s6 (COMP_BITPACKED_SIGNED, bit 37, 6 bits)
  //   3: commonVal (COMP_COMMON, default 99, id 20 -> 777)
  //   4: palVal (COMP_PALLET, bit 43, 2 bits -> [100, 200])
  //   5: palArr[2] (COMP_PALLET_ARRAY, bit 45, 2 bits, cc=2 -> [10, 20, 30, 40])
  // Record size = 8 bytes (packedDataOffset = 4)
  const recordSize = 8;
  const fieldCount = 6;
  const header = Buffer.alloc(204);
  header.write('WDC5', 0, 'latin1');
  header.writeUInt32LE(5, 4);
  header.write('WOWSTATIC_1_60_1_71619', 8, 'latin1');
  header.writeInt32LE(2, 136); // recordCount (2 base rows; copy row is extra)
  header.writeInt32LE(fieldCount, 140);
  header.writeInt32LE(recordSize, 144);
  const str0 = Buffer.from('\0Alpha\0', 'utf8');
  const str1 = Buffer.from('Beta\0', 'utf8');
  header.writeInt32LE(str0.length + str1.length, 148);
  header.writeUInt32LE(0xAABBCCDD, 152); // tableHash
  header.writeUInt32LE(0x11223344, 156); // layoutHash
  header.writeInt32LE(10, 160);
  header.writeInt32LE(30, 164);
  header.writeInt32LE(4, 168);
  header.writeUInt16LE(FLAG_INDEX, 172);
  header.writeUInt16LE(0, 174);
  header.writeInt32LE(fieldCount, 176);
  header.writeInt32LE(4, 180); // packedDataOffset
  header.writeInt32LE(0, 184);
  header.writeInt32LE(fieldCount * 24, 188);

  const pal4 = Buffer.alloc(8); pal4.writeUInt32LE(100, 0); pal4.writeUInt32LE(200, 4);
  const pal5 = Buffer.alloc(16); pal5.writeUInt32LE(10, 0); pal5.writeUInt32LE(20, 4); pal5.writeUInt32LE(30, 8); pal5.writeUInt32LE(40, 12);
  const common3 = Buffer.alloc(8); common3.writeUInt32LE(20, 0); common3.writeUInt32LE(777, 4);

  header.writeInt32LE(common3.length, 192);
  header.writeInt32LE(pal4.length + pal5.length, 196);
  header.writeInt32LE(2, 200); // sectionsCount

  const fmeta = Buffer.alloc(fieldCount * 4);
  fmeta.writeInt16LE(0, 0); fmeta.writeInt16LE(0, 2);
  for (let i = 1; i < fieldCount; i++) { fmeta.writeInt16LE(32, i * 4); fmeta.writeInt16LE(4, i * 4 + 2); }

  const cmeta = Buffer.alloc(fieldCount * 24);
  const setCol = (i, recOff, size, add, comp, a, b, cc) => {
    const o = i * 24;
    cmeta.writeUInt16LE(recOff, o);
    cmeta.writeUInt16LE(size, o + 2);
    cmeta.writeUInt32LE(add, o + 4);
    cmeta.writeUInt32LE(comp, o + 8);
    cmeta.writeInt32LE(a, o + 12);
    cmeta.writeInt32LE(b, o + 16);
    cmeta.writeInt32LE(cc, o + 20);
  };
  setCol(0, 0, 32, 0, COMP_NONE, 0, 0, 0);
  setCol(1, 32, 5, 0, COMP_BITPACKED, 0, 5, 0);
  setCol(2, 37, 6, 0, COMP_BITPACKED_SIGNED, 5, 6, 0);
  setCol(3, 43, 0, common3.length, COMP_COMMON, 99, 0, 0);
  setCol(4, 43, 2, pal4.length, COMP_PALLET, 11, 2, 0);
  setCol(5, 45, 2, pal5.length, COMP_PALLET_ARRAY, 13, 2, 2);

  const sec0Offset = 204 + 2 * 40 + fmeta.length + cmeta.length + pal4.length + pal5.length + common3.length;
  // Section 0: 1 record (8 bytes) + str0 + index (4 bytes) + parentLookup (12 + 8 = 20 bytes)
  const rec0 = Buffer.alloc(8);
  // Global virtual string offset for "Alpha" is 1.
  // recordIndex=0, fieldByteOffset=0, recordCount*recordSize = 16 -> rel = 16 + 1 - 0 = 17
  rec0.writeInt32LE(17, 0);
  // packed bits at byte 4: u5=29 (top bit set in 5-bit unsigned!), s6=-5 (0b111011 = 59), pal4=1, pal5=1
  const packed0 = (29) | (59 << 5) | (1 << 11) | (1 << 13);
  rec0.writeUInt32LE(packed0 >>> 0, 4);
  const idx0 = Buffer.alloc(4); idx0.writeInt32LE(10, 0);
  const par0 = Buffer.alloc(20);
  par0.writeInt32LE(1, 0); par0.writeInt32LE(500, 4); par0.writeInt32LE(500, 8);
  par0.writeInt32LE(500, 12); par0.writeInt32LE(0, 16); // parentId=500 -> recIdx=0

  const sec0Bytes = Buffer.concat([rec0, str0, idx0, par0]);
  const sec1Offset = sec0Offset + sec0Bytes.length;

  // Section 1: 1 record (id=20) + str1 + index (4 bytes) + copyTable (id=30 <- 10)
  const rec1 = Buffer.alloc(8);
  // Global virtual string offset for "Beta" is str0.length (7).
  // recordIndex=1 -> virtualFieldPos=8 -> rel = 16 + 7 - 8 = 15
  rec1.writeInt32LE(15, 0);
  const packed1 = (7) | (12 << 5) | (0 << 11) | (0 << 13);
  rec1.writeUInt32LE(packed1 >>> 0, 4);
  const idx1 = Buffer.alloc(4); idx1.writeInt32LE(20, 0);
  const copy1 = Buffer.alloc(8); copy1.writeInt32LE(30, 0); copy1.writeInt32LE(10, 4);
  const sec1Bytes = Buffer.concat([rec1, str1, idx1, copy1]);

  const secRec = (fileOffset, numRecords, strLen, idxLen, parLen, copyCount) => {
    const b = Buffer.alloc(40);
    b.writeBigUInt64LE(0n, 0);
    b.writeInt32LE(fileOffset, 8);
    b.writeInt32LE(numRecords, 12);
    b.writeInt32LE(strLen, 16);
    b.writeInt32LE(0, 20);
    b.writeInt32LE(idxLen, 24);
    b.writeInt32LE(parLen, 28);
    b.writeInt32LE(0, 32);
    b.writeInt32LE(copyCount, 36);
    return b;
  };
  const s0 = secRec(sec0Offset, 1, str0.length, idx0.length, par0.length, 0);
  const s1 = secRec(sec1Offset, 1, str1.length, idx1.length, 0, 1);

  return Buffer.concat([header, s0, s1, fmeta, cmeta, pal4, pal5, common3, sec0Bytes, sec1Bytes]);
}

// --- Tests -------------------------------------------------------------------------------------

test('WDC5 fixed-size reader decodes all compression modes, multi-section strings, copyTable and relations', () => {
  const schema = [
    { name: 'id', type: 'i32', noninline: 'id' },
    { name: 'name', type: 'str' },
    // Intentionally declare u5 as i32 to verify COMP_BITPACKED (mode 1) stays unsigned even for i32 schema fields.
    { name: 'u5', type: 'i32' },
    { name: 's6', type: 'i8' },
    { name: 'commonVal', type: 'u32' },
    { name: 'palVal', type: 'u32' },
    { name: 'palArr', type: 'u32', count: 2 },
    { name: 'parentId', type: 'i32', noninline: 'relation' },
  ];
  const table = readTable(buildFixedWdc5(), { label: 'SyntheticFixed' });
  assert.equal(table.sparse, false);
  assert.equal(table.rows.length, 3, '2 base rows + 1 copy row');
  const byId = new Map(table.rows.map((r) => [r.id, decodeRow(table, r, schema)]));

  assert.deepEqual(byId.get(10), {
    id: 10, name: 'Alpha', u5: 29, s6: -5, commonVal: 99, palVal: 200, palArr: [30, 40], parentId: 500,
  });
  assert.deepEqual(byId.get(20), {
    id: 20, name: 'Beta', u5: 7, s6: 12, commonVal: 777, palVal: 100, palArr: [10, 20], parentId: null,
  });
  assert.deepEqual(byId.get(30), {
    id: 30, name: 'Alpha', u5: 29, s6: -5, commonVal: 99, palVal: 200, palArr: [30, 40], parentId: 500,
  });

  // Inline hotfix payload decoding with trailing noninline relation
  const hotBuf = Buffer.concat([
    Buffer.from('Gamma\0', 'utf8'),
    Buffer.from(new Int32Array([9]).buffer),
    Buffer.from([0xfe]), // i8=-2
    Buffer.from(new Uint32Array([555, 300, 1, 2, 999]).buffer),
  ]);
  assert.deepEqual(decodeInlineRow(hotBuf, 40, schema, { isHotfix: true }), {
    id: 40, name: 'Gamma', u5: 9, s6: -2, commonVal: 555, palVal: 300, palArr: [1, 2], parentId: 999,
  });
});

test('casc localeFlagFor maps Spanish, German and English client locales accurately', () => {
  assert.equal(localeFlagFor('enUS'), LOCALE_ENUS);
  assert.equal(localeFlagFor('esES'), LOCALE_FLAGS.esES);
  assert.equal(localeFlagFor('esmx'), LOCALE_FLAGS.esMX);
  assert.equal(localeFlagFor('deDE'), LOCALE_FLAGS.deDE);
  assert.equal(localeFlagFor('unknown'), LOCALE_ENUS);
});

test('Lua collects completedQuests (delta), bag quest info, window npcId/questId, and compacts Wire v3', () => {
  const env = `
    UnitName = function(u) return u == "npc" and "Deputy Willem" or "Sharp" end
    UnitGUID = function(u) return u == "npc" and "Creature-0-1-0-0-823-00001" or nil end
    UnitLevel = function() return 10 end
    UnitRace = function() return "Skyborne", "Skyborne", 95 end
    UnitClass = function() return "Hunter", "HUNTER" end
    UnitFactionGroup = function() return "Alliance" end
    GetBuildInfo = function() return "1.60.1", "71619", "Dec 2026", 16001 end
    GetLocale = function() return "enUS" end
    GetTime = function() return 1000 end
    date = os.date
    NUM_TOTAL_EQUIPPED_BAG_SLOTS = 1
    local items = {
      [1962] = { "Glowing Shadowhide Pendant", 1, 15, 15, "Quest", "Quest", 1, "" },
      [2770] = { "Copper Ore", 1, 10, 0, "Trade Goods", "Metal & Stone", 20, "" },
    }
    local function mkLink(id) return "|cffffffff|Hitem:" .. id .. "::::::::10:::::|h[" .. items[id][1] .. "]|h|r" end
    C_Item = { GetItemInfo = function(l)
      local id = tonumber(l:match("item:(%d+)"))
      local it = items[id]
      if not it then return nil end
      return it[1], l, it[2], it[3], it[4], it[5], it[6], it[7], it[8]
    end }
    C_Container = {
      GetContainerNumSlots = function(b) return b == 0 and 2 or 0 end,
      GetContainerNumFreeSlots = function() return 0 end,
      GetContainerItemInfo = function(b, s)
        if b == 0 and s == 1 then return { hyperlink = mkLink(1962), stackCount = 1 } end
        if b == 0 and s == 2 then return { hyperlink = mkLink(2770), stackCount = 12 } end
      end,
      GetContainerItemQuestInfo = function(b, s)
        if b == 0 and s == 1 then return { isQuestItem = true, questID = 178, isActive = false } end
      end,
    }
    C_QuestLog = {
      GetNumQuestLogEntries = function() return 0 end,
      GetAllCompletedQuestIDs = function() return { 18, 7, 15, 7 } end,
    }
    C_Reputation = {
      GetNumFactions = function() return 1 end,
      GetFactionDataByIndex = function() return { factionID = 72, name = "Stormwind", reaction = 5, currentStanding = 4500, currentReactionThreshold = 3000, nextReactionThreshold = 9000 } end,
    }
    C_GossipInfo = {
      GetText = function() return "Hello adventurer." end,
      GetOptions = function() return {} end,
      GetAvailableQuests = function() return { { questID = 6, title = "Bounty on Garrick Padfoot", questLevel = 5 } } end,
      GetActiveQuests = function() return {} end,
    }
    GossipFrame = { IsShown = function() return true end }
  `;

  const res = JSON.parse(runLua(`
    ns.Collect.open.gossip = true
    local snap = ns.Collect:Snapshot()
    local compactStacks = ns.Collect.CompactSection("stacks", snap.stacks)
    RESULT = ns.Json.Encode({ snap = snap, compactStacks = compactStacks })
  `, {}, ['Json.lua', 'Collect.lua'], env));

  assert.equal(res.snap.character.raceId, 95);
  assert.deepEqual(res.snap.completedQuests, [7, 8, 3], 'sorted, deduped, delta-encoded (7, 15, 18)');
  assert.deepEqual(decodeCompletedQuests(res.snap.completedQuests), [7, 15, 18]);
  assert.equal(res.snap.reputations[0].factionId, 72);
  assert.equal(res.snap.reputations[0].value, 4500);
  assert.equal(res.snap.screen.gossip.npcId, 823);
  assert.equal(res.snap.screen.gossip.availableQuests[0].questId, 6);

  const byId = Object.fromEntries(res.snap.stacks.map((s) => [s.itemId, s]));
  assert.equal(byId[1962].questId, 178);
  assert.equal(byId[1962].isQuestItem, true);
  assert.deepEqual(res.compactStacks, [[1962, 1, 178, 2], [2770, 12]]);
  assert.ok(JSON.stringify(res.compactStacks).length < JSON.stringify(res.snap.stacks).length * 0.4,
    'Wire v3 compact stacks are >60% smaller than full objects');
});

// --- End-to-end SQLite + QuestieDB + Notes + Hydrator + Joined Tools + MCP ---

function createSeededFixtureDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wwcp-gamedb-test-'));
  const wowDir = path.join(dir, 'wow');
  const qdir = path.join(wowDir, 'Interface', 'AddOns', 'QuestieDB');
  fs.mkdirSync(path.join(qdir, 'support', 'Forever', 'QuestXP'), { recursive: true });

  // Build a synthetic baked QuestieDB TOC covering all 6 user questions:
  //   Quest 18 (Brotherhood of Thieves, Alliance, level 4, prereq of 6)
  //   Quest 6  (Bounty on Garrick Padfoot, Alliance, level 5, preQuestSingle=[18], nextQuestInChain=200, objective item 182)
  //   Quest 200 (Follow-up Reward Quest, Alliance, level 8, preQuestSingle=[6], rewards item 5000)
  //   Quest 300 (Exclusive Branch Quest, exclusiveTo=[18])
  //   Quest 400 (Skyborne Alliance Quest, reqRaces = 2^32 = 4294967296, reqMinRep=[72, 9000])
  //   Quest 155 (Escort quest with scripted external-event flag)
  //   Quest 178 (Started by item 1962, which drops from boss NPC 900)
  const b64 = (v) => encodeCbor(v).toString('base64');
  const idHeader = (ids) => zlib.deflateSync(encodeCbor(ids)).toString('base64');
  const pMask = (...fields) => fields.reduce((m, f) => m + 2 ** (f - 1), 0);

  const ALLIANCE_MASK = 1 + 4 + 8 + 64 + 4294967296;
  const tocLines = [
    '## Interface: 16001',
    '## X-Flavor: Forever',
    '## X-Mode: baked',
    `## X-Quest-IDS: ${idHeader([6, 18, 155, 178, 200, 300, 400])}`,
    `## X-Item-IDS: ${idHeader([182, 1962, 2770, 5000])}`,
    `## X-Npc-IDS: ${idHeader([823, 900])}`,

    // Quest 18
    `## X-Quest-18-S: ${b64({ 1: 'Brotherhood of Thieves', 4: 2, 5: 4, 6: ALLIANCE_MASK, 17: 12, p: pMask(2, 3, 8) })}`,
    `## X-Quest-18-2: ${b64([[823]])}`,
    `## X-Quest-18-3: ${b64([[823]])}`,
    `## X-Quest-18-8: ${b64(['Bring 12 Red Burlap Bandanas to Deputy Willem.'])}`,

    // Quest 6
    `## X-Quest-6-S: ${b64({ 1: 'Bounty on Garrick Padfoot', 4: 2, 5: 5, 6: ALLIANCE_MASK, 17: 12, 22: 200, p: pMask(2, 3, 8, 10, 13) })}`,
    `## X-Quest-6-2: ${b64([[823]])}`,
    `## X-Quest-6-3: ${b64([[823]])}`,
    `## X-Quest-6-8: ${b64(['Kill Garrick Padfoot and bring his head to Deputy Willem.'])}`,
    `## X-Quest-6-10: ${b64({ 3: [[182, null, 0]] })}`,
    `## X-Quest-6-13: ${b64([18])}`,

    // Quest 200
    `## X-Quest-200-S: ${b64({ 1: 'Champion of Northshire', 4: 5, 5: 8, 6: ALLIANCE_MASK, 17: 12, p: pMask(2, 3, 13) })}`,
    `## X-Quest-200-2: ${b64([[823]])}`,
    `## X-Quest-200-3: ${b64([[823]])}`,
    `## X-Quest-200-13: ${b64([6])}`,

    // Quest 300 (exclusive to 18)
    `## X-Quest-300-S: ${b64({ 1: 'Alternative Path', 4: 2, 5: 5, 6: ALLIANCE_MASK, 17: 12, p: pMask(2, 16) })}`,
    `## X-Quest-300-2: ${b64([[823]])}`,
    `## X-Quest-300-16: ${b64([18])}`,

    // Quest 400 (Skyborne Alliance only, Honored with Stormwind)
    `## X-Quest-400-S: ${b64({ 1: 'Skyborne Oath', 4: 10, 5: 12, 6: 4294967296, 17: 12, p: pMask(2, 19) })}`,
    `## X-Quest-400-2: ${b64([[823]])}`,
    `## X-Quest-400-19: ${b64([72, 9000])}`,

    // Quest 155 (escort)
    `## X-Quest-155-S: ${b64({ 1: 'The Defias Brotherhood', 4: 14, 5: 18, 6: ALLIANCE_MASK, 17: 40, 24: 2, p: pMask(2, 8) })}`,
    `## X-Quest-155-2: ${b64([[823]])}`,
    `## X-Quest-155-8: ${b64(['Escort the Defias Traitor to their hideout.'])}`,

    // Quest 178 (started by dropped item 1962)
    `## X-Quest-178-S: ${b64({ 1: "Theocritus' Retrieval", 4: 15, 5: 23, 6: ALLIANCE_MASK, 17: 12, p: pMask(2) })}`,
    `## X-Quest-178-2: ${b64([null, null, [1962]])}`,

    // Items
    `## X-Item-182-S: ${b64({ 1: "Garrick's Head", p: pMask(2, 15) })}`,
    `## X-Item-182-2: ${b64([900])}`,
    `## X-Item-182-15: ${b64([6])}`,

    `## X-Item-1962-S: ${b64({ 1: 'Glowing Shadowhide Pendant', 5: 178, p: pMask(2) })}`,
    `## X-Item-1962-2: ${b64([900])}`,

    `## X-Item-2770-S: ${b64({ 1: 'Copper Ore', p: 0 })}`,

    `## X-Item-5000-S: ${b64({ 1: 'Northshire Signet', p: pMask(6) })}`,
    `## X-Item-5000-6: ${b64([200])}`,

    // NPCs
    `## X-Npc-823-S: ${b64({ 1: 'Deputy Willem', 4: 1, 5: 18, 9: 12, 13: 'A', 15: 2, p: pMask(7, 10, 11) })}`,
    `## X-Npc-823-7: ${b64({ 12: [[48.2, 42.9]] })}`,
    `## X-Npc-823-10: ${b64([6, 18, 200, 300, 400])}`,
    `## X-Npc-823-11: ${b64([6, 18, 200])}`,

    `## X-Npc-900-S: ${b64({ 1: 'Garrick Padfoot', 4: 5, 5: 5, 9: 12, p: pMask(7) })}`,
    `## X-Npc-900-7: ${b64({ 12: [[57.5, 48.2]] })}`,
  ];
  fs.writeFileSync(path.join(qdir, 'QuestieDB_Forever.toc'), tocLines.join('\n'));
  fs.writeFileSync(path.join(qdir, 'support', 'Forever', 'QuestXP', 'xpDB-classic.lua'),
    'QuestXP.db = {\n  [6] = {5, 335},\n  [18] = {4, 355},\n  [200] = {8, 850},\n}\n');

  // Seed SQLite with CASC items, recipes, factions, areas, then ingest QuestieDB
  const dataDir = path.join(dir, 'data');
  const wdb = openWritableGameDb(dataDir);
  wdb.prepare(`INSERT INTO items (id, name, quality, item_level, req_level, sell_price, bonding, class_id, subclass_id, start_quest_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(182, "Garrick's Head", 1, 1, 0, 0, 4, 12, 0, 0);
  wdb.prepare(`INSERT INTO items (id, name, quality, item_level, req_level, sell_price, bonding, class_id, subclass_id, start_quest_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(1962, 'Glowing Shadowhide Pendant', 1, 15, 15, 0, 1, 12, 0, 178);
  wdb.prepare(`INSERT INTO items (id, name, quality, item_level, req_level, sell_price, bonding, class_id, subclass_id, start_quest_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(2770, 'Copper Ore', 1, 10, 0, 5, 0, 7, 7, 0);
  wdb.prepare(`INSERT INTO items (id, name, quality, item_level, req_level, sell_price, bonding, class_id, subclass_id, start_quest_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(2840, 'Copper Bar', 1, 10, 0, 10, 0, 7, 7, 0);
  wdb.prepare(`INSERT INTO items (id, name, quality, item_level, req_level, sell_price, bonding, inventory_type, class_id, subclass_id, start_quest_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(5000, 'Northshire Signet', 2, 12, 8, 250, 1, 11, 4, 0, 0);
  wdb.prepare('INSERT INTO item_classes VALUES (12, 0, ?, ?)').run('Quest', 'Quest');
  wdb.prepare('INSERT INTO item_classes VALUES (7, 7, ?, ?)').run('Trade Goods', 'Metal & Stone');
  wdb.prepare('INSERT INTO spells VALUES (2657, ?, NULL, NULL)').run('Smelt Copper');
  wdb.prepare('INSERT INTO skill_lines VALUES (186, ?, 11)').run('Mining');
  wdb.prepare('INSERT INTO recipes VALUES (2657, 186, 1, 25, 70, 2840, 1, ?)').run(JSON.stringify([[2770, 1]]));
  wdb.prepare('INSERT INTO recipe_reagents VALUES (2770, 2657, 1)').run();
  wdb.prepare('INSERT INTO factions VALUES (72, ?, 469)').run('Stormwind');
  wdb.prepare('INSERT INTO areas VALUES (12, ?, 0, 0, 1)').run('Elwynn Forest');
  wdb.prepare('INSERT OR REPLACE INTO meta VALUES (?, ?)').run('build', '71619');
  wdb.prepare('INSERT OR REPLACE INTO meta VALUES (?, ?)').run('casc_counts', JSON.stringify({ items: 5, recipes: 1, spells: 1 }));

  const qRes = ingestQuestieIntoDb(wdb, { wowDir, force: true });
  assert.equal(qRes.ok, true);
  assert.equal(qRes.counts.quests, 7);
  wdb.close();

  return { dir, wowDir, dataDir };
}

test('hydrateContext expands Wire v3 compact bags/recipes and computes live canMake', () => {
  const { dir, dataDir } = createSeededFixtureDir();
  const db = openGameDb(dataDir);
  try {
    const raw = {
      completedQuests: [6, 12], // 6, 18
      stacks: [[2770, 5], [182, 1, 6, 2]],
      knownRecipes: [{ profession: 'Mining', rank: 10, max: 75, compactRecipes: [[2657, 0]] }],
    };
    const hydrated = hydrateContext(raw, db);
    assert.deepEqual(hydrated.completedQuests, [6, 18]);
    assert.equal(hydrated.stacks[0].name, 'Copper Ore');
    assert.equal(hydrated.stacks[0].count, 5);
    assert.equal(hydrated.stacks[1].name, "Garrick's Head");
    assert.equal(hydrated.stacks[1].questId, 6);
    assert.equal(hydrated.knownRecipes[0].recipes[0].name, 'Smelt Copper');
    assert.equal(hydrated.knownRecipes[0].recipes[0].canMake, 5, 'live canMake computed from current bags');
    assert.equal(hydrated.knownRecipes[0].recipes[0].reagents, '1x Copper Ore');

    // readGameDbItemNames feeds ah-store without a separate JSON file
    const names = readGameDbItemNames(dataDir);
    assert.equal(names[2770], 'Copper Ore');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('joined tools answer all 6 core player questions deterministically in 1 call each', async () => {
  const { dir, dataDir } = createSeededFixtureDir();
  const db = openGameDb(dataDir);
  try {
    const req = {
      id: 'q1',
      charKey: 'Sky-Forever',
      context: hydrateContext({
        character: { name: 'Sky', level: 12, race: 'Skyborne', raceId: 95, class: 'Hunter', classToken: 'HUNTER', faction: 'Alliance' },
        completedQuests: [6, 12], // completed 6 and 18
        quests: [],
        stacks: [[182, 1, 6, 2], [1962, 1, 178, 2], [2770, 5]],
        professions: [{ name: 'Mining', rank: 10, max: 75 }],
        reputations: [{ factionId: 72, name: 'Stormwind', standing: 'Friendly', value: 4500 }],
        target: { npcId: 823, name: 'Deputy Willem' },
      }, db),
    };
    const dp = contextServer(req, { gameDb: db, gameDbPath: db.file });

    // Q1: "Is this item needed any more or can I throw it out?" (1-call grouped bag triage)
    const questTriage = JSON.parse((await dp.call('inspect_items', { bagGroup: 'quest' })).split('\n')[1]);
    assert.equal(questTriage.mode, 'triage');
    assert.equal(questTriage.safeToDiscard[0].itemId, 182, "Garrick's Head: quest 6 is already completed");
    assert.equal(questTriage.keepQuest[0].itemId, 1962, 'Shadowhide Pendant: starts uncompleted quest 178');

    const fullBagTriage = JSON.parse((await dp.call('inspect_items', { bagGroup: 'all' })).split('\n')[1]);
    assert.equal(fullBagTriage.mode, 'triage');
    assert.equal(fullBagTriage.scannedCount, 3);
    assert.equal(fullBagTriage.safeToDiscard[0].itemId, 182);
    assert.equal(fullBagTriage.keepQuest[0].itemId, 1962);
    assert.equal(fullBagTriage.keepProfession[0].itemId, 2770);

    // Gear in bags gets compared against equipped gear right inside the 1-call triage
    const gearDp = contextServer({
      ...req,
      context: {
        ...req.context,
        gear: [{ slot: 'finger1', name: 'Old Ring', itemLevel: 8 }, { slot: 'finger2', name: 'Better Ring', itemLevel: 15 }],
        gearInBags: [[5000, 1]],
      },
    }, { gameDb: db, gameDbPath: db.file });
    const gearCheck = JSON.parse((await gearDp.call('inspect_items', { bagGroup: 'all' })).split('\n')[1]);
    assert.equal(gearCheck.scannedCount, 4);
    assert.equal(gearCheck.gearInBags.length, 1);
    assert.equal(gearCheck.gearInBags[0].itemId, 5000);
    assert.match(gearCheck.gearInBags[0].vsEquipped, /finger1: ilvl 12 vs 8 \(\+4, Old Ring\)/);
    assert.match(gearCheck.gearInBags[0].vsEquipped, /finger2: ilvl 12 vs 15 \(-3, Better Ring\)/);

    // Q1b: Single-item detailed lookup still returns full object + recipes
    const oreRes = JSON.parse((await dp.call('inspect_items', { query: 'Copper Ore' })).split('\n')[1]);
    assert.equal(oreRes.items[0].discardVerdict.verdict, 'keep_profession_reagent');
    assert.equal(oreRes.items[0].usedInYourRecipes[0].name, 'Smelt Copper');

    // Q2 & Q3: "What quests in chain?" + "I missed quest 18/6, is it worth going back?"
    const reqMissed = {
      ...req,
      context: { ...req.context, completedQuests: [] },
    };
    const dpMissed = contextServer(reqMissed, { gameDb: db, gameDbPath: db.file });
    const q18 = JSON.parse((await dpMissed.call('inspect_quest', { questId: 18 })).split('\n')[1]);
    assert.deepEqual(q18.chain.downstream.map((d) => d.questId), [6, 200]);
    assert.equal(q18.chain.downstreamSummary.uncompletedFollowUps, 2);
    assert.equal(q18.chain.downstreamSummary.totalRemainingXp, 335 + 850);
    assert.equal(q18.chain.downstreamSummary.notableRewards[0].name, 'Northshire Signet');

    // Q4: "This NPC isn't offering X quest to me, why not?" (NPC audit + Skyborne 64-bit race mask + rep + exclusiveTo)
    const npcAudit = JSON.parse((await dp.call('check_quest_eligibility', { npcId: 823 })).split('\n')[1]);
    assert.deepEqual(npcAudit.shouldOfferNow.map((q) => q.questId), [200]);
    const blockedById = Object.fromEntries(npcAudit.blocked.map((q) => [q.questId, q]));
    assert.match(blockedById[300].reasons[0], /mutually exclusive with Brotherhood of Thieves/);
    assert.match(blockedById[400].reasons[0], /Honored \(9000\) with Stormwind/);
    // Verify a Human (raceId 1) IS blocked by Skyborne-only quest 400 via BigInt mask
    const humanDp = contextServer({
      ...req,
      context: { ...req.context, character: { ...req.context.character, race: 'Human', raceId: 1 } },
    }, { gameDb: db, gameDbPath: db.file });
    const human400 = JSON.parse((await humanDp.call('check_quest_eligibility', { questId: 400 })).split('\n')[1]);
    assert.ok(human400.reasons.some((r) => /race\/faction/.test(r)));

    // Q5: "Does picking up this quest start an escort?"
    const escort = JSON.parse((await dp.call('inspect_quest', { questId: 155 })).split('\n')[1]);
    assert.equal(escort.mechanics.escort, 'possible_inferred');
    assert.match(escort.mechanics.escortHint, /escort\/protect\/defend/);

    // Q6: "Pick up before killing boss or after?"
    const before = JSON.parse((await dpMissed.call('inspect_quest', { questId: 6 })).split('\n')[1]);
    assert.equal(before.mechanics.bossOrder, 'before_kill_inferred');
    const after = JSON.parse((await dpMissed.call('inspect_quest', { questId: 178 })).split('\n')[1]);
    assert.equal(after.mechanics.bossOrder, 'after_kill_inferred');
    assert.match(after.mechanics.bossOrderHint, /Garrick Padfoot/);

    // find_recipes live calculation
    const recipes = JSON.parse((await dp.call('find_recipes', { craftableNow: true })).split('\n')[1]);
    assert.equal(recipes.recipes[0].name, 'Smelt Copper');
    assert.equal(recipes.recipes[0].canMake, 5);
    assert.equal(recipes.recipes[0].difficulty, 'orange');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('MCP child opens game-data.sqlite read-only via gameDbPath and serves inspect_quest', async () => {
  const { dir, dataDir } = createSeededFixtureDir();
  const db = openGameDb(dataDir);
  const snapshotFile = path.join(dir, 'mcp-snap.json');
  const dp = contextServer({ id: 'm1', context: { character: { name: 'Sky', level: 12, raceId: 95, faction: 'Alliance' }, completedQuests: [18] } }, { gameDb: db, gameDbPath: db.file });
  const payload = contextMcpPayload(dp);
  assert.equal(payload.gameDbPath, db.file);
  db.close();
  fs.writeFileSync(snapshotFile, JSON.stringify(payload));

  const child = spawn(process.execPath, [START, '--context-mcp-server', snapshotFile], { stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = [];
  const waiters = [];
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      try {
        const msg = JSON.parse(line);
        const w = waiters.shift();
        if (w) w(msg); else pending.push(msg);
      } catch { /* ignore non-JSON */ }
    }
  });
  const next = () => (pending.length ? Promise.resolve(pending.shift()) : new Promise((r) => waiters.push(r)));
  const rpc = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`);

  rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  await next();
  rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'inspect_quest', arguments: { questId: 6 } } });
  const res = await next();
  const body = JSON.parse(res.result.content[0].text.split('\n')[1]);
  assert.equal(body.name, 'Bounty on Garrick Padfoot');
  assert.equal(body.eligibility.eligible, true, 'prereq 18 was completed');

  child.stdin.end();
  const code = await new Promise((r) => child.on('close', (c) => r(c)));
  assert.equal(code, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('regressions: hydrateContext idempotency, prompt stripping, knowledge filter, and multi-flavor CASC selection', () => {
  const { dir, dataDir } = createSeededFixtureDir();
  const db = openGameDb(dataDir);
  try {
    // Double-hydrating completedQuests must NOT double-decode delta values.
    const raw = { completedQuests: [6, 12], stacks: [[2770, 5]] };
    const once = hydrateContext(raw, db);
    const twice = hydrateContext(once, db);
    assert.deepEqual(once.completedQuests, [6, 18]);
    assert.deepEqual(twice.completedQuests, [6, 18], 'second hydrateContext call must be idempotent');

    // Non-tool inline prompts must strip completedQuests so raw IDs don't waste tokens.
    const msgs = buildMessages({ question: 'Hi', context: once }, { contextTools: false });
    assert.equal(msgs.at(-1).content.includes('completedQuests'), false);

    // selectBuildConfig picks _forever_'s build from .build.info even when _retail_ has a higher build number.
    const wowRoot = path.join(dir, 'multi-wow');
    const cfgDir = path.join(wowRoot, 'Data', 'config', 'aa', 'bb');
    fs.mkdirSync(cfgDir, { recursive: true });
    fs.mkdirSync(path.join(wowRoot, '_forever_'), { recursive: true });
    fs.writeFileSync(path.join(cfgDir, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), [
      '# Build Configuration',
      'build-name = WOW-71619patch1.60.1_Classic',
      `root = ${'11'.repeat(16)}`,
      `encoding = ${'22'.repeat(16)} ${'33'.repeat(16)}`,
    ].join('\n'));
    fs.writeFileSync(path.join(cfgDir, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'), [
      '# Build Configuration',
      'build-name = WOW-99999patch12.0.0_Retail',
      `root = ${'44'.repeat(16)}`,
      `encoding = ${'55'.repeat(16)} ${'66'.repeat(16)}`,
    ].join('\n'));
    fs.writeFileSync(path.join(wowRoot, '.build.info'), [
      'Branch!STRING:0|Active!DEC:1|Build Key!HEX:16|Product!STRING:0',
      'wow|1|bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb|wow',
      'wow_forever|1|aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa|wow_forever',
    ].join('\n'));
    const picked = selectBuildConfig(path.join(wowRoot, 'Data'), { wowDir: path.join(wowRoot, '_forever_') });
    assert.equal(picked.build, 71619);

    // gameDbStatus reports indexed build, schema version, counts, and readiness against the install.
    const st = gameDbStatus(path.join(wowRoot, '_forever_'), dataDir);
    assert.equal(st.indexed, true);
    assert.equal(st.ready, true);
    assert.equal(st.build, 71619);
    assert.equal(st.items, 5);
    assert.equal(st.recipes, 1);
    assert.equal(st.quests, 7);
    assert.equal(st.npcs, 2);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('regressions: live quest items, reward-only vacuous truth, knownRecipes filter, and Lua Wire v3', async () => {
  const { dir, dataDir } = createSeededFixtureDir();
  const wdb = openWritableGameDb(dataDir);
  // Reward-only quest-bonded item (should NOT trigger vacuous safe_to_discard!)
  wdb.prepare(`INSERT INTO items (id, name, quality, item_level, req_level, sell_price, bonding, class_id, subclass_id, start_quest_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(5001, 'Quest Reward Relic', 2, 10, 0, 0, 4, 12, 0, 0);
  wdb.prepare('INSERT INTO item_quests VALUES (5001, 200, ?)').run('reward');
  // Forever-exclusive quest item not in QuestieDB
  wdb.prepare(`INSERT INTO items (id, name, quality, item_level, req_level, sell_price, bonding, class_id, subclass_id, start_quest_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(90001, 'Forever Relic Fragment', 1, 1, 0, 0, 4, 12, 0, 0);
  // Unlearned Mining recipe + zero-skillup recipe
  wdb.prepare('INSERT INTO spells VALUES (2658, ?, NULL, NULL)').run('Smelt Rare Alloy');
  wdb.prepare('INSERT INTO recipes VALUES (2658, 186, 1, 0, 0, 2840, 1, ?)').run(JSON.stringify([[2770, 1]]));
  wdb.prepare('INSERT INTO recipe_reagents VALUES (2770, 2658, 1)').run();
  wdb.close();

  const db = openGameDb(dataDir);
  try {
    assert.deepEqual(luaField({ 3: [1962] }, 3), [1962], 'luaField handles sparse CBOR maps');
    assert.deepEqual(luaField([null, null, [1962]], 3), [1962], 'luaField handles dense CBOR arrays');

    const dp = contextServer({
      id: 'reg1',
      context: {
        character: { name: 'Sky', level: 12, raceId: 95, classToken: 'HUNTER', faction: 'Alliance' },
        completedQuests: [6, 18],
        quests: [],
        stacks: [
          { itemId: 5001, name: 'Quest Reward Relic', count: 1 },
          { itemId: 90001, name: 'Forever Relic Fragment', count: 1, isQuestItem: true, questActive: true, questId: 99999 },
          { itemId: 2770, name: 'Copper Ore', count: 5 },
        ],
        professions: [{ name: 'Mining', rank: 10, max: 75 }],
        knownRecipes: [{ profession: 'Mining', recipes: [{ spellId: 2657, name: 'Smelt Copper', difficulty: 'orange' }] }],
      },
    }, { gameDb: db, gameDbPath: db.file });

    const triage = JSON.parse((await dp.call('inspect_items', { bagGroup: 'all' })).split('\n')[1]);
    assert.equal(triage.safeToDiscard, undefined, 'reward-only item must not be vacuously safe_to_discard');
    const keepIds = triage.keepQuest.map((x) => x.itemId).sort((a, b) => a - b);
    assert.deepEqual(keepIds, [5001, 90001]);
    const activeItem = triage.keepQuest.find((x) => x.itemId === 90001);
    assert.equal(activeItem.verdict, 'keep_active_quest');

    // find_recipes respects knownRecipes on craftableNow: true and marks zero-skillup as grey when includeUnlearned: true
    const craftKnown = JSON.parse((await dp.call('find_recipes', { craftableNow: true })).split('\n')[1]);
    assert.deepEqual(craftKnown.recipes.map((r) => r.spellId), [2657], 'unlearned recipe 2658 excluded');
    const craftAll = JSON.parse((await dp.call('find_recipes', { craftableNow: true, includeUnlearned: true })).split('\n')[1]);
    const unlearned = craftAll.recipes.find((r) => r.spellId === 2658);
    assert.equal(unlearned.known, false);
    assert.equal(unlearned.difficulty, 'grey');

    // Lua: distinct random suffixes are NOT merged, weaponDamage gearInBags stays full, dbBuild=0 clears saved build
    const luaRes = JSON.parse(runLua(`
      local bags = ns.Collect.ContainerItems({ 0 }, false)
      local kept = ns.Collect.CompactSection("gearInBags", {
        { itemId = 100, name = "Sword", count = 1, weaponDamage = "10 - 20", stats = { AGILITY = 5 } },
        { itemId = 101, name = "Plain Ring", count = 1 },
      })
      ns.db = { dbBuild = "71619", chars = {} }
      local data = ns.Core:CharData()
      data.acked = { spells = 12345 }
      ns.Core:ApplyInbox({ answers = {}, dbBuild = 0 })
      RESULT = ns.Json.Encode({
        bagCount = #bags,
        kept = kept,
        dbBuildAfterZero = ns.db.dbBuild,
        ackedKept = data.acked and data.acked.spells or nil,
      })
    `, {}, ['Json.lua', 'Collect.lua', 'Core.lua'], `
      UnitName = function() return "Sky" end
      GetRealmName = function() return "Forever" end
      GetTime = function() return 100 end
      date = os.date
      SlashCmdList = {}
      CreateFrame = function() return { RegisterEvent = function() end, SetScript = function() end } end
      C_Item = { GetItemInfo = function(l) return l:match("%[(.-)%]"), l, 2, 20, 15, "Armor", "Leather", 1, "INVTYPE_WRIST" end }
      C_Container = {
        GetContainerNumSlots = function(b) return b == 0 and 2 or 0 end,
        GetContainerItemInfo = function(b, s)
          if s == 1 then return { hyperlink = "|cff1eff00|Hitem:200::::::100:10:::::|h[Bracers of the Tiger]|h|r", stackCount = 1 } end
          if s == 2 then return { hyperlink = "|cff1eff00|Hitem:200::::::200:10:::::|h[Bracers of the Owl]|h|r", stackCount = 1 } end
        end,
      }
      ns = ns or {}
      ns.UI = { Refresh = function() end, SetStatus = function() end, IsShown = function() return false end }
      ns.Chats = { RemoveEntry = function() end, EachEntry = function() end }
      ns.Live = { OnAnswer = function() end }
    `));
    assert.equal(luaRes.bagCount, 2, 'same itemId with distinct random suffixes stays as 2 entries');
    assert.equal(Array.isArray(luaRes.kept[0]), false, 'gear with weaponDamage/stats stays full');
    assert.deepEqual(luaRes.kept[1], [101, 1], 'plain item still compacts');
    assert.equal(luaRes.dbBuildAfterZero, undefined, 'dbBuild=0 clears stale saved dbBuild');
    assert.equal(luaRes.ackedKept, 12345, 'dbBuild update does not wipe unrelated acked hashes');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('joined tools: AH prices populate inspect_items & find_recipes, localized lookups resolve, and gearInBags includes type/stats', async () => {
  const { dir, dataDir } = createSeededFixtureDir();
  const wdb = openWritableGameDb(dataDir);
  wdb.prepare(`INSERT INTO items (id, name, quality, item_level, req_level, sell_price, bonding, inventory_type, class_id, subclass_id, start_quest_id, stats)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(5002, 'Gryphon Mail Pauldrons', 2, 24, 19, 300, 2, 3, 4, 3, 0, JSON.stringify([[3, 5], [7, 4]]));
  wdb.prepare('INSERT INTO item_classes VALUES (4, 3, ?, ?)').run('Armor', 'Mail');
  wdb.close();

  const db = openGameDb(dataDir);
  try {
    const prices = {
      v: 2,
      scannedAt: '2026-12-25',
      suffixes: ['of the Tiger'],
      vendors: {},
      names: { 2770: 'Copper Ore', 2840: 'Copper Bar', 5002: 'Gryphon Mail Pauldrons' },
      catalog: {},
      realms: {
        'PvP Horde': {
          count: 3,
          items: {
            2770: { entries: [{ suffix: null, price: 250, available: 40, ageDays: 0 }] },
            2840: { entries: [{ suffix: null, price: 500, available: 15, ageDays: 1 }] },
            5002: { entries: [
              { suffix: null, price: 15000, available: 3, ageDays: 1 },
              { suffix: 1, price: 22000, available: 1, ageDays: 2 },
            ] },
          },
        },
      },
    };
    const dp = contextServer({
      id: 'ah-loc-1',
      context: {
        character: { name: 'Sky', level: 20, raceId: 95, classToken: 'HUNTER', faction: 'Alliance' },
        completedQuests: [],
        quests: [{ id: 6, title: 'Recompensa por Garrick Padfoot' }],
        gear: [{ slot: 'shoulder', name: 'Old Shoulder', itemLevel: 18 }],
        gearInBags: [{ itemId: 5002, name: 'Gryphon Mail Pauldrons', count: 1 }],
        stacks: [{ itemId: 2770, name: 'Copper Ore', count: 5 }],
        professions: [{ name: 'Mining', rank: 10, max: 75 }],
        target: { npcId: 823, name: 'Alguacil Willem' },
      },
    }, { gameDb: db, gameDbPath: db.file, prices });

    // inspect_items now populates AH prices from summarizePrices AND keeps type/stats on gearInBags
    const triage = JSON.parse((await dp.call('inspect_items', { bagGroup: 'all' })).split('\n')[1]);
    assert.equal(triage.keepProfession[0].ahPrice, '0g 2s 50c');
    assert.equal(triage.gearInBags[0].itemId, 5002);
    assert.equal(triage.gearInBags[0].ahPrice, '1g 50s 0c');
    assert.equal(triage.gearInBags[0].type, 'Mail');
    assert.deepEqual(triage.gearInBags[0].stats, { AGILITY: 5, STAMINA: 4 });

    // Non-profession tradeable item with AH price gets sell_on_ah verdict
    const sellDp = contextServer({
      id: 'ah-sell',
      context: {
        character: { name: 'Sky', level: 20, raceId: 95, classToken: 'HUNTER', faction: 'Alliance' },
        completedQuests: [],
        stacks: [{ itemId: 2770, name: 'Copper Ore', count: 5 }],
        professions: [],
      },
    }, { gameDb: db, gameDbPath: db.file, prices });
    const sellTriage = JSON.parse((await sellDp.call('inspect_items', { bagGroup: 'all' })).split('\n')[1]);
    assert.equal(sellTriage.sellOnAh[0].verdict, 'sell_on_ah');
    assert.equal(sellTriage.sellOnAh[0].ahPrice, '0g 2s 50c');

    // find_recipes populates created item AH price, supports localized profession names, and marks known: 'unknown' when unopened
    const rec = JSON.parse((await dp.call('find_recipes', { profession: 'Minería', craftableNow: true })).split('\n')[1]);
    assert.equal(rec.recipes[0].name, 'Smelt Copper');
    assert.equal(rec.recipes[0].known, 'unknown');
    assert.equal(rec.recipes[0].creates.ahPrice, '0g 5s 0c');

    // Normalized fallback matches apostrophe-dropped and suffixed item names
    const apostrophe = JSON.parse((await dp.call('inspect_items', { query: 'Garricks Head' })).split('\n')[1]);
    assert.equal(apostrophe.items[0].itemId, 182);
    const suffixed = JSON.parse((await dp.call('inspect_items', { query: 'Gryphon Mail Pauldrons of the Tiger' })).split('\n')[1]);
    assert.equal(suffixed.items[0].itemId, 5002);

    // Localized Spanish quest title / NPC name resolve via snapshot IDs against English QuestieDB
    const locQuest = JSON.parse((await dp.call('inspect_quest', { query: 'Recompensa por Garrick Padfoot' })).split('\n')[1]);
    assert.equal(locQuest.questId, 6);
    const locNpc = JSON.parse((await dp.call('check_quest_eligibility', { npcName: 'Alguacil Willem' })).split('\n')[1]);
    assert.equal(locNpc.npc.npcId, 823);

    // get_prices includes itemId alongside id
    const pRes = JSON.parse((await dp.call('get_prices', { itemIds: [2770] })).split('\n')[1]);
    assert.equal(pRes.prices[0].id, 2770);
    assert.equal(pRes.prices[0].itemId, 2770);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
