// The strip holds a limited frame: as it fills up, Core:BuildFrame cuts whole
// sections off, most expendable first (never part of one: what is sent is
// sent in full). The chat history must be one of the last things to go:
// inventory and quests are fresh (and huge) in almost every question, so with
// history trimmed early the follow-ups ("the weapon I mentioned before")
// reached the AI with no conversation at all.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeImage } from '../src/image.js';
import { decodeGrid } from '../src/grid.js';
import { encodePNG, renderGrid, runLua } from './helpers.js';

const ADDON_FILES = ['Json.lua', 'Uplink.lua', 'Core.lua'];

// Stub of the handful of game APIs Core.lua touches at load time and inside
// BuildFrame: a frame object that swallows event registration, a big screen
// (so only Uplink.MAX_FRAME_BYTES binds the frame) and an empty data DB.
const STUBS = `
  function CreateFrame() return {
    RegisterEvent = function() end, SetScript = function() end,
    SetParent = function() end, Hide = function() end,
  } end
  C_Timer = { After = function() end, NewTicker = function() end }
  function GetPhysicalScreenSize() return 2560, 1440 end
  function UnitName() return "Tester" end
  function GetRealmName() return "Forever" end
  function GetTime() return 0 end
  SlashCmdList = {}
`;

// A context shaped like the one from the reported bug: inventory and quests
// fresh (they change with every kill), and two earlier turns of the chat with
// 600-byte answers, exactly as the addon sends them.
const SCRIPT = `
  ns.L = setmetatable({}, { __index = function(_, k) return k end })
  ns.db = { chars = {}, prices = {} }
  local padding = function(n, tag)
    local out = {}
    for i = 1, n do
      out[i] = {
        name = tag .. " item number " .. i .. " of the " .. (i % 7 + 1) .. "th kind",
        count = i, quality = "common", slot = "chest", itemId = 1000 + i,
        itemLevel = 20 + (i % 13), reqLevel = 18 + (i % 9),
        stats = { STAMINA = i % 11, AGILITY = i % 8, CRIT = i % 5 },
      }
    end
    return out
  end
  -- Varied prose, so the compression cannot shrink the history away.
  local answer = ""
  for i = 1, 22 do
    answer = answer .. "Turn " .. i .. ": the Outlaw Sabre swings for " .. (38 + i) .. " to " .. (72 + i * 2)
      .. " damage at 2." .. (i % 9) .. " seconds, roughly " .. (21 + i) .. "." .. (i % 10) .. " DPS. "
  end
  local snap = {
    character = { name = "Tester", class = "Rogue", level = 35, money = "55g 47s 36c" },
    position = { zone = "Thousand Needles", x = 67.1, y = 82.4 },
    stats = { agility = 104, stamina = 97, attackPower = 369 },
    buffs = { { name = "Poised" } },
    recentErrors = { { text = "Out of range.", minutesAgo = 0 } },
    bags = { freeSlots = 29, totalSlots = 68 },
    -- As big as the real ones the app cached for this character:
    gearInBags = padding(70, "bag"),
    quests = padding(108, "quest"),
  }
  local meta = {}
  for k, v in pairs(snap) do
    local json = ns.Json.Encode(v)
    meta[k] = { json = json, hash = ns.Json.Hash(json) }
  end
  ns.Collect = { Gather = function() return snap, meta, {} end }
  local req = {
    v = 2, id = "17965017468338", question = "I'm talking about the weapon I referenced before.",
    charKey = "Tester-Forever", assistant = "rizzik", lang = "en",
    history = {
      { id = "17965016511423", q = "is [Electrocutioner Leg] better than what I have equipped?", a = answer:sub(1, 600) },
      { id = "17965017088688", q = "could I put the electro leg in my off hand?", a = answer:sub(1, 600) },
    },
    seen = { count = 2, last = "17965017088688" },
    chat = { id = "c17965009681043", title = "is [Electrocutioner Leg] better than..." },
  }
  local Core = ns.Core
  local frame = Core:BuildFrame(req, function() end, nil, nil)
  if not frame then
    RESULT = "NOFRAME " .. tostring(Core.lastEncode and Core.lastEncode.failed or "?")
    return
  end
  local W, H, cells = ns.Uplink.BuildGrid(frame, 853)
  RESULT = "OK trim=" .. tostring(Core.lastEncode.level) .. " bytes=" .. tostring(Core.lastEncode.bytes)
    .. "\\0" .. W .. "," .. H .. "," .. table.concat(cells, ",")
`;

function buildFrame() {
  const out = runLua(SCRIPT, {}, ADDON_FILES, STUBS);
  const [status, grid] = out.split('\0');
  const [W, H, ...cells] = grid.split(',').map(Number);
  return { status, W, H, cells };
}

test('a full mid-play frame keeps the chat history (data is cut whole, never shaved)', () => {
  const { status, W, H, cells } = buildFrame();
  assert.ok(status.startsWith('OK'), status);
  const img = renderGrid(W, H, cells, { pitch: 3 });
  const decoded = decodeGrid(decodeImage(encodePNG(img), 'WoWScrnShot_1.png'));
  assert.ok(decoded, 'grid not detected');
  const req = JSON.parse(decoded.toString('utf8'));
  assert.ok(Array.isArray(req.history) && req.history.length === 2,
    'the two earlier turns must ride along; frame said: ' + status);
  assert.equal(req.history[0].q, 'is [Electrocutioner Leg] better than what I have equipped?');
  assert.equal(req.history[0].id, '17965016511423', 'inline turns carry their entry id');
  assert.equal(req.seen.last, '17965017088688', 'the signifier survives every trim');
  assert.equal(req.seen.count, 2);
  assert.ok(req.context.gearInBags, 'gearInBags still rides along');
});

// The three states of the drop ladder, end to end: every section the addon
// has is either sent in full (with its hash), skipped because the app already
// confirmed that exact hash (same), or cut and named in stale so the app
// knows its copy may be out of date. Cut sections are never acknowledged, so
// the next question tries them again; the sections that did get through stop
// costing anything. The ladder can therefore only converge.
const LIFECYCLE = `
  ns.L = setmetatable({}, { __index = function(_, k) return k end })
  ns.db = { chars = {}, prices = {} }
  local padding = function(n, tag)
    local out = {}
    for i = 1, n do
      out[i] = {
        name = tag .. " item number " .. i .. " of the " .. (i % 7 + 1) .. "th kind",
        count = i, quality = "common", slot = "chest", itemId = 1000 + i,
        itemLevel = 20 + (i % 13), reqLevel = 18 + (i % 9),
        stats = { STAMINA = i % 11, AGILITY = i % 8, CRIT = i % 5 },
      }
    end
    return out
  end
  local snap = {
    character = { name = "Tester", class = "Rogue", level = 35, money = "55g 47s 36c" },
    position = { zone = "Thousand Needles", x = 67.1, y = 82.4 },
    stats = { agility = 104, stamina = 97, attackPower = 369 },
    bags = { freeSlots = 29, totalSlots = 68 },
    gearInBags = padding(70, "bag"),
    quests = padding(108, "quest"),
    gear = padding(19, "gear"),
    bank = padding(40, "bank"),
    localTime = "2026-12-23 20:00",
  }
  local meta = {}
  for k, v in pairs(snap) do
    local json = ns.Json.Encode(v)
    meta[k] = { value = v, json = json, hash = ns.Json.Hash(json) }
  end
  ns.Collect = { Gather = function() return snap, meta, {} end }
  local mk = function(n) return {
    v = 2, id = "q" .. n, question = "what should I do now?",
    charKey = "Tester-Forever", assistant = "rizzik", lang = "en",
    history = { { id = "t1", q = "earlier question", a = "earlier answer" } },
    seen = { count = 1, last = "t1" },
  } end
  local function count(t) local n = 0 for _ in pairs(t) do n = n + 1 end return n end

  -- Question 1, nothing acknowledged yet: it must drop something at 6000 bytes.
  local q1 = mk(1)
  assert(ns.Core:BuildFrame(q1, function() end, 6000, nil))
  local level1, sent1 = ns.Core.lastEncode.level, count(q1.hashes)

  -- The answer came back: ApplyInbox acknowledged exactly what was sent.
  local acked = {}
  for k, h in pairs(q1.hashes) do acked[k] = h end
  ns.Core:CharData().acked = acked

  -- Question 2, same data: the sent sections are free now (same), so the
  -- ones that were cut fit again; nothing that got through is stale.
  local q2 = mk(2)
  assert(ns.Core:BuildFrame(q2, function() end, 6000, nil))
  local overlap = 0
  local q1Hash = {}
  for k in pairs(q1.hashes) do q1Hash[k] = true end
  for _, k in ipairs(q2.stale) do if q1Hash[k] then overlap = overlap + 1 end end
  local same1 = {}
  for k in pairs(q1.same) do same1[k] = true end

  RESULT = table.concat({
    level1, sent1, count(q1.same), #q1.stale,
    ns.Core.lastEncode.level, count(q2.hashes), count(q2.same), #q2.stale,
    overlap,
    same1.gearInBags and 1 or 0,
  }, "|")
`;

test('the drop ladder converges: cut sections are retried, sent ones never paid twice', () => {
  const [level1, sent1, same1, stale1, level2, sent2, same2, stale2, overlap, q1SameWear] =
    runLua(LIFECYCLE, {}, ADDON_FILES, STUBS).split('|').map(Number);
  assert.ok(level1 > 0 && stale1 > 0, `the first question must drop something: level=${level1}`);
  assert.equal(same1, 0, 'nothing is confirmed yet');
  assert.equal(q1SameWear, 0);
  assert.ok(level2 < level1, `the second question fits earlier: ${level2} < ${level1}`);
  assert.ok(same2 > 0, 'the acknowledged sections now ride for free');
  assert.ok(sent2 < sent1 + stale1, 'far less is re-sent once the app confirmed the rest');
  assert.equal(overlap, 0, 'a section that reached the app is never stale in the next question');
});

// Keyword protection: sections the question (in any of the three client
// languages) names are cut last, and shift-clicked links protect their data
// for sure. Protected does not mean immune: with a small enough cap the
// ladder still cuts everything, so it always converges.
const KEYWORDS = `
  ns.L = setmetatable({}, { __index = function(_, k) return k end })
  ns.db = { chars = {}, prices = {} }
  local padding = function(n, tag)
    local out = {}
    for i = 1, n do
      out[i] = {
        name = tag .. " item number " .. i .. " of the " .. (i % 7 + 1) .. "th kind",
        count = i, quality = "common", slot = "chest", itemId = 1000 + i,
        itemLevel = 20 + (i % 13), reqLevel = 18 + (i % 9),
        stats = { STAMINA = i % 11, AGILITY = i % 8, CRIT = i % 5 },
      }
    end
    return out
  end
  local macroBodies = {}
  for i = 1, 20 do
    macroBodies[i] = { name = "WWCP Macro " .. i, icon = "INV_Misc_QuestionMark",
      body = "#showtooltip\\n/cast Swing Strike\\n" .. string.rep("x", 150), scope = "account" }
  end
  local snap = {
    character = { name = "Tester", class = "Rogue", level = 35 },
    position = { zone = "Thousand Needles", x = 67.1, y = 82.4 },
    bank = padding(60, "bank"),
    stacks = padding(80, "stack"),
    gearInBags = padding(30, "wear"),
    quests = padding(60, "quest"),
    questRewards = padding(60, "reward"),
    knownRecipes = padding(30, "recipe"),
    macros = macroBodies,
    gear = padding(19, "gear"),
    localTime = "2026-12-23 20:00",
  }
  local meta = {}
  for k, v in pairs(snap) do
    local json = ns.Json.Encode(v)
    meta[k] = { value = v, json = json, hash = ns.Json.Hash(json) }
  end
  ns.Collect = { Gather = function() return snap, meta, {} end }
  local function staleOf(n, question, linked)
    ns.Core:CharData().acked = nil
    local req = {
      v = 2, id = "k" .. n, question = question,
      charKey = "Tester-Forever", assistant = "rizzik", lang = "en",
      history = { { id = "t1", q = "earlier question", a = "earlier answer" } },
      seen = { count = 1, last = "t1" },
    }
    assert(ns.Core:BuildFrame(req, function() end, 7000, linked and { linkedItems = linked } or nil))
    local s = "|"
    for _, k in ipairs(req.stale) do s = s .. k .. "|" end
    return s
  end
  RESULT = table.concat({
    staleOf(1, "what should I do now?"),
    staleOf(2, "can you fix my WWCP Burst macro?"),
    staleOf(3, "what do you think of this one?",
      { { itemId = 2001, name = "Mystery Blade", slots = { "mainHand" } } }),
    staleOf(4, "¿cuál recompensa de la misión elijo?"),
    staleOf(5, "wo fliege ich als nächstes hin?"),
  }, "#")
`;

test('questions protect what they name: keywords in en/es/de and shift-clicked links', () => {
  const [plain, macro, linked, es, de] = runLua(KEYWORDS, {}, ADDON_FILES, STUBS).split('#');
  assert.ok(plain.includes('|macros|') && plain.includes('|bank|'), `a general question cuts the usual lists: ${plain}`);
  assert.ok(!macro.includes('|macros|'), `a macro question keeps the macro book: ${macro}`);
  assert.ok(macro.includes('|bank|'), 'the rest still makes room first');
  const linkedWear = linked.includes('|gearInBags|') || linked.includes('|gear|') || linked.includes('|stacks|');
  assert.ok(!linkedWear, `a shift-clicked item protects the gear data: ${linked}`);
  assert.ok(linked.includes('|bank|'), 'and the rest still pays the price');
  assert.ok(!es.includes('|questRewards|') && !es.includes('|quests|'), `the Spanish question protects quests and rewards: ${es}`);
  assert.ok(es.includes('|bank|'), 'unmentioned lists still go');
  assert.ok(!de.includes('|knownFlightPaths|'), `the German flight question protects flight paths: ${de}`);
  assert.ok(de.includes('|bank|'));
});