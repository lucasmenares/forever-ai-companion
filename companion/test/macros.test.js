// Macro blocks in answers: the addon's parser/validator/click engine (Macros.lua
// under a fake macro book), the Collect "macros" section, the app-side strips
// (cleanAnswer keeps blocks for the game, plainAnswer speaks "[macro: Name]"),
// and the prompt doc: the example block there is fed to the real Lua parser, so
// the format the model sees and the format the addon parses cannot drift apart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runLua } from './helpers.js';
import { buildSystem, cleanAnswer, MAX_ANSWER_CHARS, plainAnswer } from '../src/prompt.js';

// ---------------------------------------------------------------------------
// The answer text, as the model would write it.
const BLOCK = '```macro name="FAIC Burst" icon=Spell_Holy_HolySmite\n#showtooltip\n/cast Trueshot Aura\n```';
const ANSWER = `Here is your burst macro:\n\n${BLOCK}\n\nClick it and drop it on your bar.`;

// A fake macro book and the create/edit/pickup APIs, recording every call.
// COMBAT/FULL flip the situations a click branches on.
const FAKE_MACROS = `
  BOOK, BY_INDEX = {}, {}
  NEXT, WRITES, PICKUPS = 1, {}, {}
  FULL, COMBAT = false, false
  function DEFINE(name, icon, body)
    local m = { name = name, icon = icon, body = body, index = NEXT }
    BOOK[name], BY_INDEX[NEXT] = m, m
    NEXT = NEXT + 1
    return m.index
  end
  GetMacroIndexByName = function(n) local m = BOOK[n]; return m and m.index or 0 end
  GetMacroInfo = function(i)
    local m = BY_INDEX[i]
    if not m then return nil end
    return m.name, m.icon, m.body
  end
  CreateMacro = function(n, icon, body, perChar)
    WRITES[#WRITES + 1] = "create:" .. n .. ":" .. tostring(icon) .. ":" .. body
    if FULL or BOOK[n] then return nil end
    DEFINE(n, icon, body)
    return NEXT - 1
  end
  EditMacro = function(i, n, icon, body)
    WRITES[#WRITES + 1] = "edit:" .. i .. ":" .. n .. ":" .. icon .. ":" .. body
    local m = BY_INDEX[i]
    if m then m.name, m.icon, m.body = n, icon, body end
    return i
  end
  PickupMacro = function(v) PICKUPS[#PICKUPS + 1] = tostring(v); return 1 end
  UnitAffectingCombat = function() return COMBAT end
  InCombatLockdown = function() return false end
  GetTime = function() return 100 end
  print = function() end
`;

const runMacros = (script, globals = {}) =>
  runLua(script, globals, ['Locale.lua', 'Macros.lua'], FAKE_MACROS);

// Parse -----------------------------------------------------------------------

test('macro blocks are parsed out of the answer: name, icon, body; the text loses them', () => {
  const out = runMacros(`
    local text, blocks = ns.Macros.Split(ANSWER)
    local b = blocks[1]
    RESULT = tostring(#blocks) .. "|" .. tostring(text:find("\`\`\`macro", 1, true) == nil) .. "|"
      .. b.name .. "|" .. b.icon .. "|" .. b.body .. "|" .. tostring(b.reason)
  `, { ANSWER });
  const [n, clean, name, icon, body, reason] = out.split('|');
  assert.equal(n, '1');
  assert.equal(clean, 'true', 'the fences are gone from the bubble text');
  assert.equal(name, 'FAIC Burst');
  assert.equal(icon, 'Spell_Holy_HolySmite');
  assert.equal(body, '#showtooltip\n/cast Trueshot Aura');
  assert.equal(reason, 'nil');
});

test('several blocks in one answer; a missing icon is the default, not an error', () => {
  const answer = `a\n${BLOCK}\nb\n\`\`\`macro name="Second"\n/yell hi\n\`\`\`\nc`;
  const out = runMacros(`
    local text, blocks = ns.Macros.Split(ANSWER)
    RESULT = tostring(#blocks) .. "|" .. text .. "|" .. tostring(blocks[2].icon) .. "|"
      .. tostring(blocks[1].reason) .. "|" .. tostring(blocks[2].reason)
  `, { ANSWER: answer });
  const [n, text, icon, r1, r2] = out.split('|');
  assert.equal(n, '2');
  assert.equal(text.replace(/\r/g, ''), 'a\nb\nc');
  assert.equal(icon, 'nil');
  assert.equal(r1, 'nil');
  assert.equal(r2, 'nil', 'no icon just means the default icon');
});

test('CRLF is normalized and unicode survives the parse', () => {
  const answer = 'x\r\n\`\`\`macro name="Atajo ñ"\r\n/cast Rejuvenación\r\n\`\`\`';
  const out = runMacros(`
    local _, blocks = ns.Macros.Split(ANSWER)
    RESULT = blocks[1].name .. "|" .. blocks[1].body .. "|" .. tostring(blocks[1].reason)
  `, { ANSWER: answer });
  const [name, body, reason] = out.split('|');
  assert.equal(name, 'Atajo ñ');
  assert.equal(body, '/cast Rejuvenación');
  assert.equal(reason, 'nil');
});

test('a block cut mid-way (the 600-byte inline path) renders dead, never partially actionable', () => {
  const answer = `Here:\n\n${BLOCK.slice(0, BLOCK.length - 6)}`; // no closing fence
  const out = runMacros(`
    local text, blocks = ns.Macros.Split(ANSWER)
    local b = blocks[1]
    RESULT = tostring(#blocks) .. "|" .. b.reason .. "|" .. ns.Macros.Click(b) .. "|" .. tostring(#WRITES) .. "|" .. tostring(#PICKUPS)
  `, { ANSWER: answer });
  const [n, reason, clicked, writes, pickups] = out.split('|');
  assert.equal(n, '1');
  assert.equal(reason, 'the macro block is incomplete');
  assert.equal(clicked, 'invalid');
  assert.equal(writes, '0');
  assert.equal(pickups, '0');
});

test('a half-open fence with no body at all is still a dead card, not text', () => {
  const out = runMacros(`
    local _, blocks = ns.Macros.Split("a\\n\`\`\`macro name=\\"X\\"")
    RESULT = tostring(#blocks) .. "|" .. blocks[1].reason
  `);
  assert.equal(out, '1|the macro block is incomplete');
});

// Validate --------------------------------------------------------------------

test('over-long names are trimmed cleanly instead of producing dead cards; bad body still fails', () => {
  const names = [
    `\`\`\`macro name="${'X'.repeat(20)}"\n/a\n\`\`\``,
    `\`\`\`macro name="FAIC Eranikus Trinket"\n/use Chained Essence of Eranikus\n\`\`\``,
    `\`\`\`macro name="Eranikus Trinket Swap"\n/use 13\n\`\`\``,
  ];
  const bad = [
    `\`\`\`macro name="Ok"\n${'y'.repeat(256)}\n\`\`\``,
    '\`\`\`macro name="Empty"\n\`\`\`',
  ].join('\n');
  const out = runMacros(`
    local parts = {}
    for _, a in ipairs({ N1, N2, N3 }) do
      local _, bs = ns.Macros.Split(a)
      parts[#parts + 1] = bs[1].name .. ":" .. (bs[1].reason or "ok")
    end
    local _, badBlocks = ns.Macros.Split(BAD)
    for _, b in ipairs(badBlocks) do parts[#parts + 1] = b.name .. ":" .. (b.reason or "ok") end
    RESULT = table.concat(parts, "|")
  `, { N1: names[0], N2: names[1], N3: names[2], BAD: bad });
  assert.deepEqual(out.split('|'), [
    `${'X'.repeat(16)}:ok`,
    'Eranikus Trinket:ok',
    'Eranikus Trinket:ok',
    'Ok:the macro text is empty or over 255 bytes',
    'Empty:the macro text is empty or over 255 bytes',
  ]);
});

test('missing macro name falls back to the first target in the body, and UTF-8 trimming never splits multibyte chars', () => {
  const answer = [
    '\`\`\`macro\n#showtooltip\n/cast [@mouseover,help] Flash Heal\n\`\`\`',
    '\`\`\`macro name="Curación rápida extra"\n/cast Flash Heal\n\`\`\`',
  ].join('\n');
  const out = runMacros(`
    local _, blocks = ns.Macros.Split(ANSWER)
    local b1, b2 = blocks[1], blocks[2]
    local r1 = ns.Macros.Click(b1)
    RESULT = table.concat({ b1.name, tostring(b1.reason), r1, b2.name, tostring(#b2.name <= 16), tostring(b2.reason) }, "|")
  `, { ANSWER: answer });
  const [n1, r1, click1, n2, fits, r2] = out.split('|');
  assert.equal(n1, 'Flash Heal');
  assert.equal(r1, 'nil');
  assert.equal(click1, 'created');
  assert.equal(n2, 'Curación', 'snaps cleanly to a UTF-8 word boundary within 16 bytes');
  assert.equal(fits, 'true');
  assert.equal(r2, 'nil');
});

test('ResolveCardIcon resolves the real spell/item/slot icon when the macro uses INV_Misc_QuestionMark', () => {
  const out = runMacros(`
    GetFileIDFromPath = function(p)
      if p == "Interface\\\\Icons\\\\INV_Misc_QuestionMark" then return 134400 end
      if p == "Interface\\\\Icons\\\\Spell_Holy_HolySmite" then return 135924 end
      return nil
    end
    GetSpellTexture = function(name)
      if name == "Trueshot Aura" then return 132329 end
      return nil
    end
    GetItemIcon = function(name)
      if name == "Chained Essence of Eranikus" then return 134400 end -- placeholder ? from uncached name
      return nil
    end
    C_Container = {
      GetContainerNumSlots = function(b) return b == 0 and 2 or 0 end,
      GetContainerItemInfo = function(b, s)
        if b == 0 and s == 1 then
          return { hyperlink = "|cff0070dd|Hitem:10455|h[Chained Essence of Eranikus]|h|r", iconFileID = 134131 }
        end
      end,
    }
    GetInventoryItemTexture = function(_, slot) return slot == 13 and 135129 or nil end

    local i1 = ns.Macros.ResolveCardIcon("INV_Misc_QuestionMark", "#showtooltip Chained Essence of Eranikus\\n/equipslot 13 Chained Essence of Eranikus\\n/use 13", nil)
    local i2 = ns.Macros.ResolveCardIcon(134400, "#showtooltip\\n/cast [@focus,harm] Trueshot Aura", nil)
    local i3 = ns.Macros.ResolveCardIcon(nil, "/use 13", nil)
    local i4 = ns.Macros.ResolveCardIcon("Spell_Holy_HolySmite", "#showtooltip\\n/cast Trueshot Aura", nil)
    local i5 = ns.Macros.ResolveCardIcon("Bogus_Fake_Icon", "#showtooltip\\n/cast Trueshot Aura", nil)
    RESULT = table.concat({ tostring(i1), tostring(i2), tostring(i3), tostring(i4), tostring(i5) }, "|")
  `);
  assert.deepEqual(out.split('|'), [
    '134131',               // bag scan resolved Chained Essence of Eranikus despite GetItemIcon returning 134400
    '132329',               // conditional /cast resolved spell texture
    '135129',               // /use 13 resolved equipped trinket slot texture
    'Spell_Holy_HolySmite', // explicit valid non-? icon is preserved
    '132329',               // bogus icon token falls back to the macro's spell texture
  ]);
});

test('the live client is the only icon authority: parse keeps any token, and one that does not exist becomes the question mark', () => {
  const badIcon = '\`\`\`macro name="Poison" icon=Bogus_Holy_MadeUp\n/use Instant Poison\n\`\`\`';
  const out = runMacros(`
    GetFileIDFromPath = function(p)                    -- the live client answers for real files only
      return p == "Interface\\\\Icons\\\\Trade_Alchemy_Potion" and 12345 or nil
    end
    local _, blocks = ns.Macros.Split(ANSWER)
    local b = blocks[1]
    local res = ns.Macros.Click(b)
    RESULT = tostring(b.reason) .. "~" .. b.icon .. "~" .. res .. "~" .. WRITES[1]
  `, { ANSWER: badIcon });
  const [reason, icon, res, write] = out.split('~');
  assert.equal(reason, 'nil', 'the icon is no one\'s business at parse: no prefix gate, no reason');
  assert.equal(icon, 'Bogus_Holy_MadeUp', 'parse carries the token to the one place that can judge it');
  assert.equal(res, 'created');
  assert.equal(write, 'create:Poison:INV_Misc_QuestionMark:/use Instant Poison', 'the live client said no such file: the question mark takes it');
});

test('a real icon outside the usual prefixes survives: the game confirms it and the macro gets it as asked', () => {
  const out = runMacros(`
    GetFileIDFromPath = function(p) return p == "Interface\\\\Icons\\\\Trade_Alchemy_Potion" and 12345 or nil end
    local _, blocks = ns.Macros.Split("\`\`\`macro name=\\"Flask\\" icon=Trade_Alchemy_Potion\\n/use Instant Powder\\n\`\`\`")
    local res = ns.Macros.Click(blocks[1])
    RESULT = res .. "~" .. WRITES[1]
  `);
  const [res, write] = out.split('~');
  assert.equal(res, 'created');
  assert.equal(write, 'create:Flask:Trade_Alchemy_Potion:/use Instant Powder', 'the old prefix whitelist would have dropped this real icon to "?"');
});

test('more macros than one answer may propose: the extra blocks are dead', () => {
  const one = (n) => `\`\`\`macro name="M${n}"\n/a\n\`\`\``;
  const answer = [one(1), one(2), one(3)].join('\n');
  const out = runMacros(`
    local _, blocks = ns.Macros.Split(ANSWER)
    RESULT = tostring(ns.Macros.MAX_BLOCKS) .. "|" .. tostring(blocks[2].reason) .. "|" .. tostring(blocks[3].reason)
  `, { ANSWER: answer });
  const [max, second, third] = out.split('|');
  assert.equal(max, '2');
  assert.equal(second, 'nil');
  assert.equal(third, 'too many macros in this answer');
});

// Clicking a card ------------------------------------------------------------

test('name free: one click creates it with the exact args and puts it on the cursor', () => {
  const out = runMacros(`
    local _, blocks = ns.Macros.Split(ANSWER)
    local res = ns.Macros.Click(blocks[1])
    RESULT = res .. "~" .. WRITES[1] .. "~" .. table.concat(PICKUPS, ",") .. "~" .. tostring(#WRITES)
  `, { ANSWER });
  const [res, write, pickups, writes] = out.split('~');
  assert.equal(res, 'created');
  assert.equal(write, 'create:FAIC Burst:Spell_Holy_HolySmite:#showtooltip\n/cast Trueshot Aura');
  assert.equal(pickups, 'FAIC Burst', 'PickupMacro by name');
  assert.equal(writes, '1');
});

test('a block with no icon creates the macro with the default icon', () => {
  const out = runMacros(`
    local _, blocks = ns.Macros.Split("\`\`\`macro name=\\"Plain\\"\\n/a\\n\`\`\`")
    ns.Macros.Click(blocks[1])
    RESULT = WRITES[1]
  `);
  assert.equal(out, 'create:Plain:INV_Misc_QuestionMark:/a');
});

test('a name taken with the identical body and icon: just pick it up, never rewrite', () => {
  const out = runMacros(`
    local _, blocks = ns.Macros.Split(ANSWER)
    DEFINE(blocks[1].name, blocks[1].icon, blocks[1].body)
    local res = ns.Macros.Click(blocks[1])
    RESULT = res .. "#" .. tostring(#WRITES) .. "#" .. PICKUPS[1]
  `, { ANSWER });
  const [res, writes, pickup] = out.split('#');
  assert.equal(res, 'picked');
  assert.equal(writes, '0', 'not a single write');
  assert.equal(pickup, 'FAIC Burst');
});

test('an icon-only change is a change: the dialog opens, and Overwrite writes the icon', () => {
  const out = runMacros(`
    ns.Macros.ShowDialog = function(decision, block)
      CAPTURED = block.name .. "@" .. tostring(decision.index)
    end
    local _, blocks = ns.Macros.Split(ANSWER)
    local index = DEFINE(blocks[1].name, "Spell_Old_Icon", blocks[1].body)
    local res = ns.Macros.Click(blocks[1])           -- same body, new icon
    local payload = { name = blocks[1].name, icon = blocks[1].icon, body = blocks[1].body,
      index = index, keepIcon = "Spell_Old_Icon" }
    local made = ns.Macros.Choose(payload, "overwrite")
    RESULT = table.concat({ res, CAPTURED, made, BOOK[blocks[1].name].icon, tostring(#PICKUPS) }, "#")
  `, { ANSWER });
  const [res, captured, made, icon, pickups] = out.split('#');
  assert.equal(res, 'dialog', 'the identical body does not paper over a new icon');
  assert.equal(captured, 'FAIC Burst@1');
  assert.equal(made, 'overwritten');
  assert.equal(icon, 'Spell_Holy_HolySmite', 'the asked-for icon is what the game got');
  assert.equal(pickups, '1');
});

test('an icon the client has no file for asks for nothing, and an overwrite never wrecks the current icon', () => {
  const out = runMacros(`
    GetFileIDFromPath = function(p)                  -- the two known files, nothing else
      return (p == "Interface\\\\Icons\\\\Spell_Holy_HolySmite" or p == "Interface\\\\Icons\\\\Spell_Old_Icon") and 12345 or nil
    end
    local _, blocks = ns.Macros.Split(ANSWER)
    blocks[1].icon = "Spell_Bogus_Icon"               -- a well-formed token with no file behind it
    DEFINE(blocks[1].name, "Spell_Old_Icon", blocks[1].body)
    local res = ns.Macros.Click(blocks[1])           -- unresolvable icon: not a change -> pickup
    local payload = { name = blocks[1].name, icon = "Spell_Bogus_Icon", body = blocks[1].body,
      index = 1, keepIcon = "Spell_Old_Icon" }
    local made = ns.Macros.Choose(payload, "overwrite")
    RESULT = table.concat({ res, made, BOOK[blocks[1].name].icon, WRITES[1] }, "#")
  `, { ANSWER });
  const [res, made, icon, firstWrite] = out.split('#');
  assert.equal(res, 'picked', 'an icon that cannot be applied never turns a re-grab into a dialog');
  assert.equal(made, 'overwritten');
  assert.equal(icon, 'Spell_Old_Icon', 'the good icon survived the bogus token');
  assert.ok(!firstWrite.includes('Spell_Bogus_Icon'), 'the bogus token never reached the game');
});

test('name taken with a different body: the dialog opens, nothing is written', () => {
  const out = runMacros(`
    ns.Macros.ShowDialog = function(decision, block)
      CAPTURED = block.name .. "@" .. tostring(decision.index)
    end
    local _, blocks = ns.Macros.Split(ANSWER)
    DEFINE(blocks[1].name, "Spell_Old", "/cast Something else")
    local res = ns.Macros.Click(blocks[1])
    RESULT = res .. "#" .. CAPTURED .. "#" .. tostring(#WRITES) .. "#" .. tostring(#PICKUPS)
  `, { ANSWER });
  const [res, captured, writes, pickups] = out.split('#');
  assert.equal(res, 'dialog');
  assert.equal(captured, 'FAIC Burst@1');
  assert.equal(writes, '0');
  assert.equal(pickups, '0');
});

test('the dialog buttons: Cancel does nothing, Overwrite edits and picks up, "X 2" creates a copy', () => {
  const out = runMacros(`
    local _, blocks = ns.Macros.Split(ANSWER)
    local index = DEFINE(blocks[1].name, "Spell_Old", "/cast Something else")
    local payload = { name = blocks[1].name, icon = blocks[1].icon, body = blocks[1].body, index = index }
    local r1 = ns.Macros.Choose(payload, "cancel")
    local r2 = ns.Macros.Choose(payload, "overwrite")
    local r3, made = ns.Macros.Choose(payload, "copy")
    RESULT = table.concat({ r1, r2, r3, tostring(made), WRITES[1], WRITES[2], tostring(PICKUPS[1]), tostring(PICKUPS[2]), tostring(PICKUPS[3]) }, "~")
  `, { ANSWER });
  const [r1, r2, r3, made, edit, copy, p1, p2, p3] = out.split('~');
  assert.equal(r1, 'cancelled');
  assert.equal(r2, 'overwritten');
  assert.equal(r3, 'created-as');
  assert.equal(made, 'FAIC Burst 2');
  assert.equal(edit, `edit:1:FAIC Burst:Spell_Holy_HolySmite:${'#showtooltip\n/cast Trueshot Aura'}`);
  assert.equal(copy, 'create:FAIC Burst 2:Spell_Holy_HolySmite:#showtooltip\n/cast Trueshot Aura');
  assert.deepEqual([p1, p2, p3], ['FAIC Burst', 'FAIC Burst 2', 'nil'], 'cancel never picked up');
});

test('suffix generation skips the names already taken', () => {
  const out = runMacros(`
    DEFINE("FAIC Burst", "x", "a")
    DEFINE("FAIC Burst 2", "x", "a")
    RESULT = ns.Macros.Suffix("FAIC Burst")
  `);
  assert.equal(out, 'FAIC Burst 3');
});

test('a 16-character name is trimmed so the suffix still fits', () => {
  const out = runMacros('RESULT = ns.Macros.Suffix("1234567890123456")');
  assert.equal(out, '12345678901234 2');
});

test('a click during combat does nothing at all, and the same click works once out', () => {
  const out = runMacros(`
    COMBAT = true
    local _, blocks = ns.Macros.Split(ANSWER)
    local r1 = ns.Macros.Click(blocks[1])
    local r2 = ns.Macros.Click(blocks[1])
    local during = tostring(#WRITES) .. "-" .. tostring(#PICKUPS)
    COMBAT = false
    local r3 = ns.Macros.Click(blocks[1])
    RESULT = r1 .. "#" .. r2 .. "#" .. r3 .. "#" .. during .. "#"
      .. tostring(#WRITES) .. "#" .. tostring(#PICKUPS)
  `, { ANSWER });
  const [r1, r2, r3, during, writes, pickups] = out.split('#');
  assert.equal(r1, 'combat');
  assert.equal(r2, 'combat');
  assert.equal(during, '0-0', 'nothing is queued and nothing is written while in combat');
  assert.equal(r3, 'created', 'out of combat, the same click runs the whole flow');
  assert.equal(writes, '1');
  assert.equal(pickups, '1');
});

test('macro book full: the click says so and picks up nothing', () => {
  const out = runMacros(`
    FULL = true
    local _, blocks = ns.Macros.Split(ANSWER)
    local res = ns.Macros.Click(blocks[1])
    RESULT = res .. "#" .. tostring(#PICKUPS)
  `, { ANSWER });
  assert.equal(out, 'full#0');
});

test('re-clicking an old card: creates again after deletion, re-picks up while it exists', () => {
  const out = runMacros(`
    local _, blocks = ns.Macros.Split(ANSWER)
    local r1 = ns.Macros.Click(blocks[1])           -- name free -> created
    local r2 = ns.Macros.Click(blocks[1])           -- same body now exists -> picked up
    BOOK[blocks[1].name] = nil                       -- the player deleted it
    local r3 = ns.Macros.Click(blocks[1])           -- free again -> created fresh
    RESULT = r1 .. "#" .. r2 .. "#" .. r3 .. "#" .. tostring(#WRITES) .. "#" .. tostring(#PICKUPS)
  `, { ANSWER });
  assert.equal(out.split('#').slice(0, 3).join('#'), 'created#picked#created');
  const [, , , writes, pickups] = out.split('#');
  assert.equal(writes, '2', 'the identical middle click wrote nothing');
  assert.equal(pickups, '3');
});

test('PickupMacro falls back from the name to the index when the name is refused', () => {
  const out = runMacros(`
    PickupMacro = function(v)
      if type(v) == "string" then return nil end   -- this client only takes the index
      PICKUPS[#PICKUPS + 1] = tostring(v); return 1
    end
    local _, blocks = ns.Macros.Split(ANSWER)
    local res = ns.Macros.Click(blocks[1])
    RESULT = res .. "#" .. PICKUPS[1]
  `, { ANSWER });
  const [res, pickup] = out.split('#');
  assert.equal(res, 'created');
  assert.equal(pickup, '1', 'the index was used');
});

test('an invalid block clicked does nothing at all', () => {
  const out = runMacros(`
    local _, blocks = ns.Macros.Split("\`\`\`macro name=\\"Bad\\"\\n${'y'.repeat(256)}\\n\`\`\`")
    local res = ns.Macros.Click(blocks[1])
    RESULT = res .. "#" .. tostring(#WRITES) .. "#" .. tostring(#PICKUPS)
  `);
  assert.equal(out, 'invalid#0#0');
});

test('plain answers carry "[macro: Name]" instead of the block (copy window)', () => {
  const out = runMacros('RESULT = ns.Macros.Plain(ANSWER)', { ANSWER });
  assert.match(out, /Here is your burst macro:/);
  assert.match(out, /\[macro: FAIC Burst\]/);
  assert.ok(!out.includes('```'), 'no raw block survives into the copy');
});

// The prompt's example parses with the real addon parser (shared fixture).
test('a quoted spell or item name or numeric fileID in icon= resolves to the live icon for both card and CreateMacro', () => {
  const answer = [
    '\`\`\`macro name="Eat" icon="Cannibalize"\n/cast Cannibalize\n\`\`\`',
    '\`\`\`macro name="Trinket" icon="Chained Essence of Eranikus"\n/use 13\n\`\`\`',
  ].join('\n');
  const out = runMacros(`
    GetFileIDFromPath = function(p)
      if p == "Interface\\\\Icons\\\\INV_Misc_QuestionMark" then return 134400 end
      return nil
    end
    GetSpellTexture = function(q)
      if q == "Cannibalize" then return 132145 end
      return nil
    end
    C_Container = {
      GetContainerNumSlots = function(b) return b == 0 and 1 or 0 end,
      GetContainerItemInfo = function(b, s)
        if b == 0 and s == 1 then
          return { hyperlink = "|cff0070dd|Hitem:10455|h[Chained Essence of Eranikus]|h|r", iconFileID = 134131 }
        end
      end,
    }
    local _, blocks = ns.Macros.Split(ANSWER)
    local r1 = ns.Macros.Click(blocks[1])
    local r2 = ns.Macros.Click(blocks[2])
    local c1 = ns.Macros.ResolveCardIcon(blocks[1].icon, blocks[1].body, nil)
    local c2 = ns.Macros.ResolveCardIcon(blocks[2].icon, blocks[2].body, nil)

    -- Numeric fileID from get_macros also works directly
    local _, numBlocks = ns.Macros.Split('\`\`\`macro name="Saved" icon=132145\\n/yell hi\\n\`\`\`')
    local r3 = ns.Macros.Click(numBlocks[1])
    -- Changing a macro's icon to a different spell icon triggers the update dialog
    local dSame = ns.Macros.Decide("Eat", "/cast Cannibalize", "Cannibalize").action
    GetSpellTexture = function(q)
      if q == "Cannibalize" then return 132145 end
      if q == "Fireball" then return 135812 end
      return nil
    end
    local dDiff = ns.Macros.Decide("Eat", "/cast Cannibalize", "Fireball").action
    RESULT = table.concat({ r1, WRITES[1], tostring(c1), r2, WRITES[2], tostring(c2), r3, WRITES[3], dSame, dDiff }, "|")
  `, { ANSWER: answer });
  assert.deepEqual(out.split('|'), [
    'created',
    'create:Eat:132145:/cast Cannibalize',
    '132145',
    'created',
    'create:Trinket:134131:/use 13',
    '134131',
    'created',
    'create:Saved:132145:/yell hi',
    'pickup',
    'dialog',
  ]);
});

test('the block the prompt shows the model is parsed by the addon as-is', () => {
  const system = buildSystem('', 'fizzi', { lang: 'en' });
  assert.match(system, /icon="Cannibalize"/);
  assert.match(system, /never guess internal texture filenames/i);
  assert.match(system, /Pick Lock.*\/use <item name>, \/use <bag> <slot>/i);
  const block = /```macro[^\n]*\n[\s\S]*?\n```/.exec(system);
  assert.ok(block, 'the system prompt shows a full example block');
  const answer = `Example:\n${block[0]}\nClick it.`;
  const out = runMacros(`
    local _, blocks = ns.Macros.Split(ANSWER)
    local b = blocks[1]
    RESULT = tostring(#blocks) .. "|" .. b.name .. "|" .. tostring(b.icon) .. "|" .. tostring(b.reason)
  `, { ANSWER: answer });
  const [n, name, icon, reason] = out.split('|');
  assert.equal(n, '1');
  assert.equal(name, 'Burst');
  assert.equal(icon, 'nil');
  assert.equal(reason, 'nil');
});

// App side: the TTS/plain strips -----------------------------------------------

test('cleanAnswer keeps macro blocks whole for the game (the fence strip would tear them apart)', () => {
  assert.equal(cleanAnswer(ANSWER), ANSWER);
  // Inside the block, "#" is a macro line, not a markdown heading, and the
  // body's own text must not be touched by the markdown rules.
  assert.ok(cleanAnswer(ANSWER).includes('#showtooltip'));
  // Other fences still get stripped like before.
  assert.equal(cleanAnswer('a\n```js\nlet x = 1\n```\nb'), 'a\nlet x = 1\nb');
});

test('the length breaker lands on a line and keeps macro blocks whole', () => {
  assert.equal(cleanAnswer(ANSWER), ANSWER);
  const filler = 'Línea útil de consejo exacto para el jugador.\n'.repeat(200);
  const out = cleanAnswer(`${filler}${BLOCK}`);
  assert.ok(out.length < MAX_ANSWER_CHARS, 'the breaker actually cuts');
  assert.ok(!out.includes('```'), 'no half a block survives');
  assert.ok(out.endsWith('.'), 'cut on a line boundary');
  // The cap counts the prose; a kept block adds its size on top.
  const kept = cleanAnswer(`${'Dato. '.repeat(990)}\n${BLOCK}`);
  assert.ok(kept.length > MAX_ANSWER_CHARS, 'the block rides on top of the limit');
  assert.ok(kept.includes(BLOCK), 'kept whole');
});

test('plainAnswer (what the voice reads) says "[macro: Name]", in the player\'s language', () => {
  assert.equal(plainAnswer(ANSWER), 'Here is your burst macro:\n\n[macro: FAIC Burst]\n\nClick it and drop it on your bar.');
  assert.equal(plainAnswer(ANSWER, 'es'), plainAnswer(ANSWER, 'en'));
  assert.ok(plainAnswer(ANSWER, 'de').includes('[Makro: FAIC Burst]'));
  // A truncated block has no name worth speaking: it disappears entirely.
  assert.equal(plainAnswer('Look:\n```macro name="A"\n/cast foo'), 'Look:\n');
  // Items keep working unchanged.
  assert.equal(plainAnswer('{{item:9999|Leotardos}}'), '[Leotardos]');
});

// Collect: the macros section ----------------------------------------------------

const FAKE_MACRO_BOOK = `
  MAC_BOOK = {
    { name = "FAIC Burst", icon = "Spell_Holy_HolySmite", body = "#showtooltip\\n/cast x" },
    { name = "Run", icon = 132300, body = "/run" },
    { name = "Pet Attack", icon = "Ability_Hunter_Pet_Bite", body = "/petattack" },
  }
  GetNumMacros = function() return 2, 1 end          -- WoW order: two character slots, one account slot
  GetMacroInfo = function(i)
    local m = MAC_BOOK[i]
    if not m then return nil end
    return m.name, m.icon, m.body
  end
  GetBindingKey = function(cmd)
    if cmd == "MACRO Pet Attack" then return "SHIFT-3" end
    if cmd == "ACTIONBUTTON3" then return "3" end     -- the "Run" macro sits on bar slot 3
  end
  HasAction = function(slot) return slot == 3 end
  GetActionInfo = function(slot) if slot == 3 then return "macro", 2 end end
  GetTime = function() return 100 end
  date = os.date
`;

test('the macros section: name, icon, body, scope and keybinding per macro', () => {
  const snap = JSON.parse(runLua('RESULT = ns.Json.Encode(ns.Collect:Snapshot())', {}, ['Json.lua', 'Collect.lua'], FAKE_MACRO_BOOK));
  assert.deepEqual(snap.macros, [
    { name: 'FAIC Burst', icon: 'Spell_Holy_HolySmite', body: '#showtooltip\n/cast x', scope: 'char' },
    { name: 'Run', icon: 132300, body: '/run', scope: 'char', keybinding: '3' },
    { name: 'Pet Attack', icon: 'Ability_Hunter_Pet_Bite', body: '/petattack', scope: 'account', keybinding: 'SHIFT-3' },
  ]);
});

test('GetNumMacros missing or silent: the slots are probed anyway, scope left out', () => {
  const snap = JSON.parse(runLua(`
    GetNumMacros = nil
    RESULT = ns.Json.Encode(ns.Collect:Snapshot())
  `, {}, ['Json.lua', 'Collect.lua'], FAKE_MACRO_BOOK));
  assert.deepEqual(snap.macros.map((m) => m.name), ['FAIC Burst', 'Run', 'Pet Attack'],
    'GetMacroInfo alone is enough to see the book');
  assert.ok(snap.macros.every((m) => m.scope === undefined), 'no counts, no guessed scope');
});

test("the client's own local/global flags beat the book layout the counts guess", () => {
  const snap = JSON.parse(runLua(`
    GetMacroInfo = function(i) -- this client says the middle macro is the account's
      local m = MAC_BOOK[i]
      if not m then return nil end
      return m.name, m.icon, m.body, i ~= 2, i == 2
    end
    RESULT = ns.Json.Encode(ns.Collect:Snapshot())
  `, {}, ['Json.lua', 'Collect.lua'], FAKE_MACRO_BOOK));
  assert.deepEqual(snap.macros.map((m) => m.scope), ['char', 'account', 'char'],
    'the counts (2, 1) would have guessed "account" for the third macro');
});

test('GetNumMacros answering 0, 0 does not hide a book GetMacroInfo can read', () => {
  const snap = JSON.parse(runLua(`
    GetNumMacros = function() return 0, 0 end
    RESULT = ns.Json.Encode(ns.Collect:Snapshot())
  `, {}, ['Json.lua', 'Collect.lua'], FAKE_MACRO_BOOK));
  assert.deepEqual(snap.macros.map((m) => m.name), ['FAIC Burst', 'Run', 'Pet Attack']);
});

test('no macros (or no API): the section is simply absent', () => {
  const noMacros = `
    GetNumMacros = function() return 0, 0 end
    GetTime = function() return 100 end
    date = os.date
  `;
  const snap = JSON.parse(runLua('RESULT = ns.Json.Encode(ns.Collect:Snapshot())', {}, ['Json.lua', 'Collect.lua'], noMacros));
  assert.equal(snap.macros, undefined);
});
