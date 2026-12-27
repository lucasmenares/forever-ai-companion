-- Macros the assistant writes. Answers can carry fenced blocks:
--
--   ```macro name="FAIC Burst" icon=Spell_Holy_HolySmite
--   #showtooltip
--   /cast Trueshot Aura
--   ```
--
-- UI.lua embeds each as a card inside the answer, where the block stood. One
-- click on the card (the icon included) makes the real macro
-- (CreateMacro/EditMacro) and puts it on the cursor (PickupMacro) so the
-- player drops it on a bar; a card can also be grabbed straight onto a slot.
-- Cards are stateless drafts: the subtitle checks the live game at render
-- time and every click re-derives the decision from the game right then (the
-- name is a macro's identity — positions shift). The macro APIs are
-- pcall-guarded and probed before use, and which of them takes a name or an
-- index depends on the client, so every path falls back (PickupMacro by name,
-- then by index).
local _, ns = ...
local L = ns.L

local Macros = {}
ns.Macros = Macros

Macros.MAX_NAME = 16        -- both limits are the game's own
Macros.MAX_BODY = 255
Macros.MAX_BLOCKS = 2       -- one answer proposes at most this many macros
Macros.DEFAULT_ICON = "INV_Misc_QuestionMark"
Macros.CARD_W, Macros.CARD_ICON = 380, 36

local function trim(s)
  return (tostring(s or ""):gsub("^%s+", ""):gsub("%s+$", ""))
end

-- UTF-8-safe byte truncation: keeps every complete character up to maxLen bytes
-- and never slices a multi-byte sequence in half.
local function trimBytes(s, maxLen)
  s = tostring(s or "")
  if #s <= maxLen then return s end
  local cut = s:sub(1, maxLen)
  local i = #cut
  while i > 0 and cut:byte(i) >= 128 and cut:byte(i) < 192 do i = i - 1 end
  if i > 0 and cut:byte(i) >= 192 then
    local b = cut:byte(i)
    local need = b >= 240 and 4 or b >= 224 and 3 or 2
    if #cut - i + 1 < need then cut = cut:sub(1, i - 1) end
  end
  return trim(cut)
end

-- Extracts ordered spell/item/slot targets from a macro body (#showtooltip /
-- #show first, then /cast, /use, /castsequence, /equip, /equipslot).
local ACTION_CMDS = {
  cast = true, use = true, castrandom = true, userandom = true,
  castsequence = true, equip = true, equipslot = true,
}

local function addTargets(out, seen, cmd, rest)
  rest = trim(rest or "")
  if rest == "" then return end
  if cmd == "equipslot" then
    rest = trim(rest:gsub("^%d+%s+", ""))
    if rest == "" then return end
  end
  for clause in (rest .. ";"):gmatch("([^;]*);") do
    local t = trim((clause:gsub("%[.-%]", "")))
    if cmd == "castsequence" then
      t = trim(t:gsub("^[Rr][Ee][Ss][Ee][Tt]=[^%s]+%s*", ""))
      t = trim(t:match("^([^,]+)") or t)
    elseif cmd == "castrandom" or cmd == "userandom" then
      t = trim(t:match("^([^,]+)") or t)
    end
    t = trim(t:gsub("^!", ""))
    if t ~= "" and not seen[t:lower()] then
      seen[t:lower()] = true
      out[#out + 1] = t
    end
  end
end

local function bodyTargets(body)
  local show, actions, seen = {}, {}, {}
  for line in (tostring(body or "") .. "\n"):gmatch("([^\n]*)\n") do
    local l = trim(line)
    local showArg = l:match("^#[Ss][Hh][Oo][Ww][Tt][Oo][Oo][Ll][Tt][Ii][Pp]%s+(.+)$")
      or l:match("^#[Ss][Hh][Oo][Ww]%s+(.+)$")
    if showArg then
      addTargets(show, seen, "show", showArg)
    else
      local cmd, rest = l:match("^/([%a]+)%s+(.+)$")
      if cmd and ACTION_CMDS[cmd:lower()] then
        addTargets(actions, seen, cmd:lower(), rest)
      end
    end
  end
  for _, t in ipairs(actions) do show[#show + 1] = t end
  return show
end

-- Clamps a macro name to the game's 16-byte limit instead of rejecting an
-- otherwise valid macro. Strips a leading "FAIC " prefix when overlong and
-- snaps to a word boundary when possible. Falls back to the first target in
-- `body` (or "Macro") when the name is omitted on a non-empty macro.
local function normalizeName(raw, body)
  local name = trim(raw or "")
  if name == "" and type(body) == "string" and trim(body) ~= "" then
    local targets = bodyTargets(body)
    name = (targets[1] and not targets[1]:match("^%d+$")) and targets[1] or "Macro"
  end
  if #name > Macros.MAX_NAME then
    local stripped = name:match("^[Ff][Aa][Ii][Cc]%s+(.+)$")
    if stripped and trim(stripped) ~= "" then name = trim(stripped) end
  end
  if #name > Macros.MAX_NAME then
    local cut = trimBytes(name, Macros.MAX_NAME)
    if name:byte(Macros.MAX_NAME + 1) ~= 32 then
      local space = cut:match("^.*()%s")
      if space and space >= 8 then cut = trim(cut:sub(1, space - 1)) end
    end
    local clean = trim(cut:gsub("[%-%:%.,;/]+$", ""))
    name = clean ~= "" and clean or cut
  end
  return name
end
Macros.NormalizeName = normalizeName

local escape = ns.Escape

-- Parse ---------------------------------------------------------------------

local OPEN = "```macro"

-- "name=..." and "icon=..." (quoted or bare token) in the fence header. The
-- header is a short line the assistant itself wrote, so a plain attribute
-- search suffices.
local function parseHeader(header)
  local h = " " .. header
  local name = h:match('%sname%s*=%s*"([^"]*)"')
    or h:match("%sname%s*=%s*'([^']*)'")
    or h:match('%sname%s*=%s*([%w_%-%.]+)')
  local icon = h:match('%sicon%s*=%s*"([^"]*)"')
    or h:match("%sicon%s*=%s*'([^']*)'")
    or h:match("%sicon%s*=%s*([%w_%-%.\\]+)")
  icon = icon and trim(icon) or nil
  if icon == "" then icon = nil end
  return trim(name or ""), icon
end

-- True when the three backticks found at b..b+3 close the block: nothing but
-- spaces follows them on that line (a "```macro" opening the next block, or a
-- stray fence inside the body, means this block was never closed).
local function closedFence(text, b)
  local nl = text:find("\n", b + 1, true)
  local lineEnd = (nl and nl - 1) or #text
  return text:sub(b + 1, lineEnd):gsub("%s", "") == ""
end

-- Reads the block whose fence starts at `a`. Returns the block and where the
-- answer text resumes. A block without a closing fence (an answer cut at the
-- 600-byte inline path, say) comes back truncated: a dead card, never a half
-- actionable one.
local function parseBlock(text, a)
  local headEnd = text:find("\n", a, true)
  if not headEnd then return { truncated = true }, #text + 1 end
  local close = text:find("\n```", headEnd, true)
  if not close or not closedFence(text, close + 3) then return { truncated = true }, #text + 1 end
  local rawName, icon = parseHeader(text:sub(a + #OPEN, headEnd - 1))
  local body = trim(text:sub(headEnd + 1, close - 1):gsub("\r", ""))
  local name = normalizeName(rawName, body)
  local block = { name = name, icon = icon, body = body }
  if rawName ~= "" and rawName ~= name then block.rawName = rawName end
  local after = text:find("\n", close + 4, true)
  return block, after and after + 1 or #text + 1
end

-- Validates a block in place: on failure, block.reason says (for the dead
-- card) what is wrong. `n` is its place in the answer (count cap).
function Macros.Validate(block, n)
  if not block.truncated and type(block.name) == "string" and (block.name == "" or #block.name > Macros.MAX_NAME) then
    block.name = normalizeName(block.name, block.body)
  end
  if block.truncated then block.reason = L.MAC_ERR_TRUNC
  elseif type(block.body) ~= "string" or block.body == "" or #block.body > Macros.MAX_BODY then block.reason = L.MAC_ERR_BODY
  elseif type(block.name) ~= "string" or block.name == "" or #block.name > Macros.MAX_NAME then block.reason = L.MAC_ERR_NAME
  end
  -- The icon is no one's business here: parse carries whatever token the
  -- assistant wrote, and whether it is a real texture is one question to the
  -- live client (realIcon) wherever the icon matters. Nothing an icon cannot
  -- resolve ever deadens a card.
  if not block.reason and n and n > Macros.MAX_BLOCKS then block.reason = L.MAC_ERR_COUNT end
  return block.reason == nil
end

-- Splits an answer into the text to show (without the blocks), the macro
-- blocks to place as cards, and the segments in answer order ({ text = ... } /
-- { block = ... }) so the cards can be embedded where the block stood. Like
-- the {{item:...}} marks, the answer text is the source of truth: replaying an
-- old chat goes through here and yields the same cards.
function Macros.Split(text)
  text = tostring(text or ""):gsub("\r\n", "\n"):gsub("\r", "\n")
  local out, blocks, segs, pos = {}, {}, {}, 1
  while true do
    local a = text:find(OPEN, pos, true)
    if not a then break end
    local seg = text:sub(pos, a - 1)
    if seg ~= "" then out[#out + 1] = seg segs[#segs + 1] = { text = seg } end
    local block, nextPos = parseBlock(text, a)
    blocks[#blocks + 1] = block
    segs[#segs + 1] = { block = block }
    pos = nextPos
  end
  local tail = text:sub(pos)
  if tail ~= "" then out[#out + 1] = tail segs[#segs + 1] = { text = tail } end
  for i, b in ipairs(blocks) do Macros.Validate(b, i) end
  return table.concat(out), blocks, segs
end

-- The answer as plain text (copy window): blocks become "[macro: Name]" —
-- nobody reads slash commands aloud.
function Macros.Plain(s)
  local out = (tostring(s or ""):gsub("```macro[^\n]*\n.-\n```", function (block)
    local h = " " .. block
    local name = trim(h:match('%sname%s*=%s*"([^"]*)"') or h:match("%sname%s*=%s*'([^']*)'") or "")
    return string.format(L.MAC_PLAIN, name)
  end))
  out = out:gsub("\n?```macro[^\n]*", ""):gsub("\n```[^\n]*", "") -- leftovers of a truncated block
  return (out:gsub("\n{3,}", "\n\n"):gsub("^%s+", ""):gsub("%s+$", ""))
end

-- The game, read fresh on every click ---------------------------------------

-- A macro's current index by name, or nil. Checked before every create or
-- pickup: whether *we* created it is irrelevant — the name is the identity.
local function macroIndex(name)
  if type(name) ~= "string" or name == "" or not GetMacroIndexByName then return nil end
  local ok, i = pcall(GetMacroIndexByName, name)
  if ok and type(i) == "number" and i > 0 then return i end
end
Macros.MacroIndex = macroIndex

local function inCombat()
  local ok, v = pcall(function()
    return (InCombatLockdown and InCombatLockdown()) or UnitAffectingCombat("player")
  end)
  return ok and v and true or false
end

-- Bodies compared as written: the game keeps what it was given, but an answer
-- that reached the game through CRLF or trailing blanks is the same macro.
local function sameBody(a, b)
  local function norm(s)
    return trim(tostring(s or ""):gsub("\r", "")):gsub("[ \t]+\n", "\n")
  end
  return norm(a) == norm(b)
end

local QUESTION_MARK_ID = 134400

local function isQuestionMarkValue(icon)
  if icon == nil or icon == "" then return true end
  if type(icon) == "number" then
    if icon == QUESTION_MARK_ID then return true end
    if type(GetFileIDFromPath) == "function" then
      local ok, qmId = pcall(GetFileIDFromPath, "Interface\\Icons\\" .. Macros.DEFAULT_ICON)
      if ok and qmId and icon == qmId then return true end
    end
    return false
  end
  if type(icon) == "string" then
    local lower = icon:lower()
    return lower == "inv_misc_questionmark" or lower:sub(-22) == "\\inv_misc_questionmark"
  end
  return true
end

local function usableIcon(tex)
  if not tex or isQuestionMarkValue(tex) then return nil end
  return tex
end

local function spellTexture(target)
  local function ask(q)
    if C_Spell and C_Spell.GetSpellTexture then
      local ok, tex = pcall(C_Spell.GetSpellTexture, q)
      if ok and usableIcon(tex) then return tex end
    end
    if C_Spell and C_Spell.GetSpellInfo then
      local ok, info = pcall(C_Spell.GetSpellInfo, q)
      if ok and type(info) == "table" and usableIcon(info.iconID) then return info.iconID end
    end
    if GetSpellTexture then
      local ok, tex = pcall(GetSpellTexture, q)
      if ok and usableIcon(tex) then return tex end
    end
    return nil
  end
  local tex = ask(target)
  if tex then return tex end
  if type(target) == "string" then
    local base = trim(target:gsub("%s*%([^)]*%)$", ""))
    if base ~= "" and base ~= target then return ask(base) end
  end
  return nil
end

local function bagOrEquippedIcon(name)
  local want = tostring(name or ""):lower()
  if want == "" then return nil end
  local function linkMatches(link)
    if type(link) ~= "string" then return false end
    local shown = link:match("%[(.-)%]")
    return shown and shown:lower() == want
  end
  if GetInventoryItemLink and GetInventoryItemTexture then
    for slot = 1, 19 do
      local ok, link = pcall(GetInventoryItemLink, "player", slot)
      if ok and linkMatches(link) then
        local ok2, tex = pcall(GetInventoryItemTexture, "player", slot)
        if ok2 and usableIcon(tex) then return tex end
      end
    end
  end
  local numSlots = (C_Container and C_Container.GetContainerNumSlots) or GetContainerNumSlots
  local getInfo = C_Container and C_Container.GetContainerItemInfo
  if numSlots and getInfo then
    for bag = 0, 4 do
      local okN, n = pcall(numSlots, bag)
      if okN and type(n) == "number" then
        for slot = 1, n do
          local okI, info = pcall(getInfo, bag, slot)
          if okI and type(info) == "table" and linkMatches(info.hyperlink) and usableIcon(info.iconFileID) then
            return info.iconFileID
          end
        end
      end
    end
  elseif numSlots and GetContainerItemLink and GetContainerItemInfo then
    for bag = 0, 4 do
      local okN, n = pcall(numSlots, bag)
      if okN and type(n) == "number" then
        for slot = 1, n do
          local okL, link = pcall(GetContainerItemLink, bag, slot)
          if okL and linkMatches(link) then
            local okI, tex = pcall(GetContainerItemInfo, bag, slot)
            if okI and usableIcon(tex) then return tex end
          end
        end
      end
    end
  end
  return nil
end

local function itemTexture(target)
  local getInfo = (C_Item and C_Item.GetItemInfo) or GetItemInfo
  if getInfo then
    local ok, _, _, _, _, _, _, _, _, _, tex = pcall(getInfo, target)
    if ok and usableIcon(tex) then return tex end
  end
  local getIcon = (C_Item and C_Item.GetItemIconByID) or GetItemIcon
  if getIcon then
    local ok, tex = pcall(getIcon, target)
    if ok and usableIcon(tex) then return tex end
  end
  if type(target) == "string" then
    return bagOrEquippedIcon(target)
  end
  return nil
end

local function targetTexture(target)
  local slot = tonumber(target)
  if slot and slot >= 1 and slot <= 19 and GetInventoryItemTexture then
    local ok, tex = pcall(GetInventoryItemTexture, "player", slot)
    if ok and usableIcon(tex) then return tex end
  end
  return spellTexture(target) or itemTexture(target)
end

-- The one authority on what an icon is: the game itself is asked at every
-- place the icon matters. Accepts:
--   - a numeric fileID (or numeric string, e.g. reused from get_macros),
--   - an Interface\Icons\<name> texture verified via GetFileIDFromPath, or
--   - a spell or item name (e.g. icon="Cannibalize"), resolved to its live
--     icon fileID via GetSpellTexture / GetItemIcon / bags.
-- Anything the game does not confirm becomes nil (falling back to the question
-- mark, which always exists).
local function realIcon(icon)
  if type(icon) == "number" then return icon > 0 and icon or nil end
  if type(icon) ~= "string" then return nil end
  icon = trim(icon)
  if icon == "" then return nil end
  if icon:match("^%d+$") then
    local n = tonumber(icon)
    return (n and n > 0) and n or nil
  end
  if isQuestionMarkValue(icon) then return Macros.DEFAULT_ICON end
  if icon:find("\\", 1, true) then return icon end
  if type(GetFileIDFromPath) == "function" then
    local ok, id = pcall(GetFileIDFromPath, "Interface\\Icons\\" .. icon)
    if ok and id then return icon end
    return spellTexture(icon) or itemTexture(icon)
  end
  -- No GetFileIDFromPath (e.g. minimal client/tests): still resolve spell/item
  -- names when those APIs exist, and only pass through bare texture-shaped tokens.
  local named = spellTexture(icon) or itemTexture(icon)
  if named then return named end
  return (not icon:find("%s")) and icon or nil
end

local function iconFileId(v)
  if type(v) == "number" then return v end
  if type(v) == "string" and type(GetFileIDFromPath) == "function" then
    local path = v:find("\\", 1, true) and v or ("Interface\\Icons\\" .. v)
    local ok, id = pcall(GetFileIDFromPath, path)
    if ok and type(id) == "number" then return id end
  end
  return nil
end

local function sameIcon(a, b)
  if type(a) == type(b) then
    return tostring(a or ""):lower() == tostring(b or ""):lower()
  end
  local idA, idB = iconFileId(a), iconFileId(b)
  if idA and idB then return idA == idB end
  return true
end

-- The icon the game would really get from a write: the asked-for one when the
-- client knows it, the macro's own icon when it doesn't (an update never
-- wrecks a good icon over a bad token), and the question mark as last resort.
local function wantedIcon(icon, current)
  return realIcon(icon) or realIcon(current) or Macros.DEFAULT_ICON
end

-- What the click should do, read from the game right then: "create" (name
-- free), "pickup" (name taken with this very body and icon — re-grabbing
-- never rewrites) or "dialog" (anything else, an icon-only change included:
-- the confirmation dialog is the update path, so the player is asked).
function Macros.Decide(name, body, icon)
  local index = macroIndex(name)
  if not index then return { action = "create" } end
  local ok, _, curIcon, existing = pcall(GetMacroInfo, index)
  -- Only an icon the client really resolves counts as an asked-for icon; one
  -- it does not know (or none at all) can change nothing, so it never turns a
  -- re-grab into a dialog.
  local req = realIcon(icon)
  local iconsMatch = not req or sameIcon(curIcon, req)
  if ok and type(existing) == "string" and sameBody(existing, body) and iconsMatch then
    return { action = "pickup", index = index, icon = curIcon }
  end
  return { action = "dialog", index = index, icon = curIcon }
end

-- Writes. CreateMacro/EditMacro are addon-callable out of combat and
-- protected during it, which is why Click refuses there. Returns the macro's
-- index, or nil.
function Macros.Create(name, icon, body)
  if not CreateMacro then return nil end
  pcall(CreateMacro, name, wantedIcon(icon, nil), body, nil)
  return macroIndex(name) -- never assume it exists: ask the game
end

function Macros.Overwrite(index, name, icon, body, keepIcon)
  if not (EditMacro and index) then return nil end
  pcall(EditMacro, index, name, wantedIcon(icon, keepIcon), body)
  return index
end

-- Does the cursor really hold a macro? PickupMacro's own return is not
-- reliable (it is nil even on success on some clients), and a second pickup
-- fired while one already sits on the cursor does not replace it cleanly — so
-- where the client can answer, the cursor decides. nil: no way to ask.
local function cursorHoldsMacro()
  if type(GetCursorInfo) ~= "function" then return nil end
  local ok, kind = pcall(GetCursorInfo)
  return ok and (kind == "macro")
end

-- The icon on the cursor, for dropping on a bar. Clients differ on whether
-- PickupMacro takes the name or the index: try the name, then the index.
-- Where the client can answer, the cursor decides each attempt — PickupMacro's
-- own return lies in both directions. A cursor holding anything else (a
-- stale, invisible pickup) would block the pickup outright, so it is cleared
-- first.
function Macros.Pickup(name, index)
  if type(PickupMacro) ~= "function" then return false end
  if type(GetCursorInfo) == "function" then
    local ok, kind = pcall(GetCursorInfo)
    if ok and kind and kind ~= "macro" then pcall(ClearCursor) end
  end
  local function attempt(v)
    local ok, res = pcall(PickupMacro, v)
    local now = cursorHoldsMacro()
    if now ~= nil then return now and true or false end
    return ok and res and true or false -- no cursor info: believe the return
  end
  if (name and attempt(name)) or (index and attempt(index)) then return true end
  -- Nothing came of it: leave no half-picked-up artifact on the cursor.
  pcall(ClearCursor)
  return false
end

-- First free suffixed name: "X 2", "X 3"…, trimmed so the suffix fits 16 chars.
function Macros.Suffix(name)
  for n = 2, 99 do
    local tag = " " .. n
    local base = trim(name)
    if #base + #tag > Macros.MAX_NAME then base = trimBytes(base, Macros.MAX_NAME - #tag) end
    local candidate = base .. tag
    if not macroIndex(candidate) then return candidate end
  end
end

local function say(msg)
  if ns.UI and ns.UI.SetStatus then
    pcall(ns.UI.SetStatus, ns.UI, msg)
  elseif print then
    pcall(print, "|cff66ccffForever AI:|r " .. msg)
  end
end
Macros.Say = say

-- A swallowed card error looks like a dead card (or, on a card click that
-- builds a window, an invisible blocker): whatever pcall ate goes to the
-- window's status line, where the player can see and report it.
local function reportError(err)
  if err == nil then return end
  say(L.MAC_CLICK_ERROR .. " " .. tostring(err))
end

-- One click on a card (or the start of dragging it), decided again from the
-- game right now. Returns what happened:
-- "invalid" | "combat" | "picked" | "dialog" | "created" | "full".
function Macros.Click(block)
  if not block or not Macros.Validate(block) then return "invalid" end
  -- In combat nothing is queued and nothing is written later behind the
  -- player's back: the click is simply refused (like the probes), and the
  -- same click out of combat runs the whole flow.
  if inCombat() then
    say(L.MAC_COMBAT)
    return "combat"
  end
  local d = Macros.Decide(block.name, block.body, block.icon)
  if d.action == "pickup" then
    if Macros.Pickup(block.name, d.index) then say(L.MAC_ON_CURSOR) end
    return "picked"
  end
  if d.action == "dialog" then
    Macros.ShowDialog(d, block)
    return "dialog"
  end
  local index = Macros.Create(block.name, block.icon, block.body)
  if not index then
    say(L.MAC_SLOTS_FULL) -- a full macro book is CreateMacro's only normal failure
    return "full"
  end
  -- The same handler that created it, so create→pickup is one click.
  Macros.Pickup(block.name, index)
  say(L.MAC_CREATED)
  return "created"
end

-- The dialog's three buttons. payload carries the card's draft (name,
-- icon, body) plus the index of the macro in its way.
-- Returns: "cancelled" | "overwritten" | "created-as" (+ the new name) | "full".
function Macros.Choose(payload, choice)
  if choice == "overwrite" then
    if not Macros.Overwrite(payload.index, payload.name, payload.icon, payload.body, payload.keepIcon) then return "failed" end
    Macros.Pickup(payload.name, payload.index)
    say(L.MAC_ON_CURSOR)
    return "overwritten"
  end
  if choice == "copy" then
    local name = payload.copyName or Macros.Suffix(payload.name)
    if not name then return "failed" end
    local index = Macros.Create(name, payload.icon, payload.body)
    if not index then
      say(L.MAC_SLOTS_FULL)
      return "full"
    end
    Macros.Pickup(name, index)
    say(string.format(L.MAC_CREATED_AS, name)) -- the bubble names the macro actually made
    return "created-as", name
  end
  return "cancelled"
end

-- Widget and dialog ------------------------------------------------------------
-- (Frames are built lazily: the module loads fine where there is no UI, and
-- the tests drive the logic above directly.)

local function isQuestionMark(icon)
  if isQuestionMarkValue(icon) then return true end
  local resolved = realIcon(icon)
  return not resolved or isQuestionMarkValue(resolved)
end

-- Display icon for the chat card: preserves any explicit non-question-mark
-- icon (texture name, fileID, or spell/item name resolved by realIcon), and
-- when the macro uses INV_Misc_QuestionMark (the #showtooltip dynamic icon),
-- resolves the actual spell/item/slot icon from the live macro or macro body
-- so the card matches what appears on the cursor and bar.
-- Note: CreateMacro/EditMacro still receive the stored question-mark icon so
-- the game's #showtooltip continues updating dynamically on the action bar.
local function resolveCardIcon(icon, body, index)
  if not isQuestionMark(icon) then return realIcon(icon) or icon end
  if index then
    if GetMacroSpell then
      local ok, spell = pcall(GetMacroSpell, index)
      if ok and spell then
        local tex = spellTexture(spell)
        if tex then return tex end
      end
    end
    if GetMacroItem then
      local ok, itemName, itemLink = pcall(GetMacroItem, index)
      if ok and (itemLink or itemName) then
        local tex = itemTexture(itemLink or itemName)
        if tex then return tex end
      end
    end
  end
  for _, target in ipairs(bodyTargets(body)) do
    local tex = targetTexture(target)
    if tex then return tex end
  end
  return icon
end
Macros.ResolveCardIcon = resolveCardIcon

local function setIcon(texture, icon)
  local resolved = realIcon(icon)
  if type(resolved) == "number" then
    texture:SetTexture(resolved)
  elseif type(resolved) == "string" and resolved:find("\\", 1, true) then
    texture:SetTexture(resolved)
  else
    -- A bare token the client has no file for shows as the question mark:
    -- a card with an invisible icon is worse than one admitting it.
    texture:SetTexture("Interface\\Icons\\" .. (resolved or Macros.DEFAULT_ICON))
  end
end

-- Once the macro exists, the card is the macro's own icon: clicking again
-- re-picks it up, and it can be dragged to a bar right off the card.
function Macros.GoLive(card)
  card.live = true
  local name = card.draft.name
  local index = macroIndex(name)
  local ok, _, icon = pcall(GetMacroInfo, index or 0)
  setIcon(card.icon, resolveCardIcon((ok and icon) or card.draft.icon, card.draft.body, index))
  card.name:SetText(escape(name))
  card.sub:SetText(L.MAC_GET)
end

-- The card's height for its current lines: the icon row, the gap, the macro
-- itself (measured after SetDraft at the card's own width), and the padding.
function Macros.Height(card)
  return 10 + Macros.CARD_ICON + 8 + (card.body:GetStringHeight() or 14) + 10
end

-- Puts a parsed block on a card: always a fresh look at the game (create or
-- update), which is what makes replaying an old chat behave: an old card
-- shows the macro as the game has it now, not as the answer once wrote it.
function Macros.SetDraft(card, block)
  card.draft, card.live = block, nil
  if block.reason then
    setIcon(card.icon, nil)
    card.name:SetText(escape(string.format(L.MAC_INVALID, block.reason)))
    card.sub:SetText("")
    card.body:SetText("")
    return
  end
  local index = macroIndex(block.name)
  local curIcon
  if index then
    local ok, _, icon = pcall(GetMacroInfo, index)
    if ok then curIcon = icon end
  end
  local preferred = (not isQuestionMark(block.icon)) and block.icon or (curIcon or block.icon)
  setIcon(card.icon, resolveCardIcon(preferred, block.body, index))
  card.name:SetText(escape(block.name))
  -- The subtitle says what the click really does, from the live game: make
  -- the macro, change it (body or icon), just put the finished one on the
  -- cursor — or, in combat, nothing at all.
  local action = Macros.Decide(block.name, block.body, block.icon).action
  card.sub:SetText(inCombat() and L.MAC_COMBAT
    or action == "create" and L.MAC_CLICK_CREATE
    or action == "pickup" and L.MAC_GET or L.MAC_CLICK_UPDATE)
  card.body:SetWidth((card:GetWidth() or Macros.CARD_W) - 20)
  card.body:SetText(escape(block.body))
end

function Macros.OnCardClick(card)
  -- rawget: card.live must read nil until GoLive sets it, even on frames
  -- whose metatable answers any key (UI.lua reads its own extras raw too).
  if rawget(card, "live") then
    local index = macroIndex(card.draft.name)
    if index and Macros.Pickup(card.draft.name, index) then say(L.MAC_ON_CURSOR) end
    return
  end
  local res = Macros.Click(card.draft)
  if res == "created" or res == "picked" then
    Macros.GoLive(card)
  else
    Macros.SetDraft(card, card.draft) -- refused (combat, dialog...): the label may have changed
  end
end

-- Press-hold-drag the card itself onto a slot: the same ensure-then-PickupMacro
-- chain; the drag only takes hold when the macro really ended up on the cursor.
function Macros.OnCardDrag(card)
  if rawget(card, "live") then
    local index = macroIndex(card.draft.name)
    return (index and Macros.Pickup(card.draft.name, index)) and true or false
  end
  local res = Macros.Click(card.draft)
  return (res == "created" or res == "picked") and true or false
end

local function tooltipOn(frame, text)
  frame:HookScript("OnEnter", function(self)
    if not GameTooltip then return end
    GameTooltip:SetOwner(self, "ANCHOR_TOP")
    GameTooltip:AddLine(text, 1, 1, 1, true)
    GameTooltip:Show()
  end)
  frame:HookScript("OnLeave", function() if GameTooltip then GameTooltip:Hide() end end)
end

-- A macro card below an answer's bubble (placed by UI:PlaceBubble). The card
-- is its own button: the icon — and the whole card — is the click or drag
-- gesture. Name and a one-line hint beside the icon, the macro itself in full
-- under them, left-aligned: a small embed, not a form with a button.
function Macros.NewCard(parent)
  local c = CreateFrame("Button", nil, parent, BackdropTemplate and "BackdropTemplate" or nil)
  c:SetSize(Macros.CARD_W, 92)
  if c.SetBackdrop then
    pcall(c.SetBackdrop, c, {
      bgFile = "Interface\\Buttons\\WHITE8X8", edgeFile = "Interface\\Tooltips\\UI-Tooltip-Border",
      tile = false, edgeSize = 14, insets = { left = 3, right = 3, top = 3, bottom = 3 },
    })
    pcall(c.SetBackdropColor, c, 0.02, 0.02, 0.02, 0.85)
    pcall(c.SetBackdropBorderColor, c, 0.78, 0.64, 0.38, 0.95)
  end
  local hl = c:CreateTexture(nil, "BACKGROUND")
  hl:SetPoint("TOPLEFT", 2, -2)
  hl:SetPoint("BOTTOMRIGHT", -2, 2)
  hl:SetTexture("Interface\\Buttons\\WHITE8X8")
  hl:SetVertexColor(1, 0.82, 0.3, 0.05)
  if c.SetHighlightTexture then c:SetHighlightTexture(hl) end

  local icon = c:CreateTexture(nil, "ARTWORK")
  icon:SetSize(Macros.CARD_ICON, Macros.CARD_ICON)
  icon:SetPoint("TOPLEFT", 10, -10)
  c.icon = icon

  local name = c:CreateFontString(nil, "OVERLAY", "GameFontNormal")
  name:SetPoint("TOPLEFT", icon, "TOPRIGHT", 12, -2)
  name:SetPoint("RIGHT", -10, 0)
  name:SetJustifyH("LEFT")
  c.name = name

  -- "click to create" / "click to update" / where the macro stands now.
  local sub = c:CreateFontString(nil, "OVERLAY", "GameFontDisableSmall")
  sub:SetPoint("TOPLEFT", name, "BOTTOMLEFT", 0, -2)
  sub:SetPoint("RIGHT", -10, 0)
  sub:SetJustifyH("LEFT")
  c.sub = sub

  -- The full macro body under the icon row, as compactly as the game's small
  -- font allows, left-aligned at the card's own edge.
  local body = c:CreateFontString(nil, "OVERLAY", "GameFontHighlightSmall")
  body:SetPoint("TOPLEFT", icon, "BOTTOMLEFT", 0, -8)
  body:SetPoint("RIGHT", -10, 0)
  body:SetJustifyH("LEFT")
  body:SetJustifyV("TOP")
  if body.SetWordWrap then body:SetWordWrap(true) end
  c.body = body

  c:RegisterForClicks("LeftButtonUp")
  c:RegisterForDrag("LeftButton")
  c:SetScript("OnClick", function()
    local ok, err = pcall(Macros.OnCardClick, c)
    if not ok then reportError(err) end
  end)
  c:SetScript("OnDragStart", function()
    local ok, started = pcall(Macros.OnCardDrag, c)
    if not ok then reportError(started) end
    return ok and started and true or false
  end)
  tooltipOn(c, L.MAC_DRAG_HINT)
  return c
end

-- The macro exists with a different body, so the game asks first: this
-- dialog *is* the update path, with the full new body in front of the player.
function Macros.ShowDialog(decision, block)
  local d = Macros.dialog
  if not d then
    -- The plugin's own window style, shared with the copy window (UI.lua):
    -- the same frame recipe, the same gold dialog border, the same inset.
    local chrome = ns.UI
    d = (chrome.NewFrame and chrome.NewFrame("Frame", "ForeverAICompanionMacroDialog", UIParent))
      or CreateFrame("Frame", "ForeverAICompanionMacroDialog", UIParent,
        BackdropTemplate and "BackdropTemplate" or nil)
    -- Frames are born visible: hide the dialog until it is fully painted.
    -- Its caller wraps this in a pcall, so an error halfway through the build
    -- must leave nothing on screen, never a size-470x330 invisible blocker
    -- (mouse on, nothing drawn) in the middle of the UI.
    d:Hide()
    d:SetSize(470, 330)
    d:SetPoint("CENTER")
    -- The copy window's strata: above the companion window itself, always.
    d:SetFrameStrata("FULLSCREEN_DIALOG")
    d:SetToplevel(true)
    d:SetClampedToScreen(true)
    d:EnableMouse(true)
    d:SetMovable(true)
    d:RegisterForDrag("LeftButton")
    d:SetScript("OnDragStart", d.StartMoving)
    d:SetScript("OnDragStop", d.StopMovingOrSizing)
    -- Plain base under the chrome: even where the shared look fails, the
    -- dialog is never floating text on thin air. -8 is the lowest sublevel
    -- the client allows (below it CreateTexture taint-errors out of the
    -- build); dialog()'s own base sits at the same one and paints over this.
    local base = d:CreateTexture(nil, "BACKGROUND", nil, -8)
    base:SetAllPoints(d)
    base:SetColorTexture(0.06, 0.055, 0.05, 0.97)
    if chrome.Dialog then pcall(chrome.Dialog, d) end
    if UISpecialFrames and tinsert then tinsert(UISpecialFrames, "ForeverAICompanionMacroDialog") end

    -- The banner and its title, as in the copy window.
    local banner, title
    if chrome.ART and chrome.ART.banner then
      banner = d:CreateTexture(nil, "ARTWORK")
      banner:SetTexture(chrome.ART.banner)
      banner:SetSize(360, 64)
      banner:SetPoint("TOP", 0, 12)
    end
    title = d:CreateFontString(nil, "OVERLAY", "GameFontNormal")
    if banner then title:SetPoint("TOP", banner, "TOP", 0, -14)
    else title:SetPoint("TOP", 0, -22) end
    title:SetText(L.MAC_DIALOG_TITLE)
    if banner and chrome.FitBanner then pcall(chrome.FitBanner, banner, title, d, 300) end
    d.title = title

    local existing = d:CreateFontString(nil, "OVERLAY", "GameFontHighlight")
    existing:SetPoint("TOPLEFT", d, "TOPLEFT", 28, -44)
    existing:SetPoint("RIGHT", d, "TOPRIGHT", -28, 0)
    existing:SetJustifyH("CENTER")
    if existing.SetWordWrap then existing:SetWordWrap(true) end
    d.existing = existing

    -- The new macro in an inset panel, like the copy window's text box. The
    -- pieces chain from one another down to the buttons, so no text can ever
    -- overlap another however it wraps.
    local inset = (chrome.NewFrame and chrome.NewFrame("Frame", nil, d)) or CreateFrame("Frame", nil, d)
    inset:SetPoint("TOPLEFT", d, "TOPLEFT", 16, -76)
    inset:SetPoint("BOTTOMRIGHT", d, "BOTTOMRIGHT", -16, 52)
    if chrome.Panel then pcall(chrome.Panel, inset) end
    d.inset = inset

    local newLabel = inset:CreateFontString(nil, "OVERLAY", "GameFontNormal")
    newLabel:SetPoint("TOPLEFT", 12, -10)
    newLabel:SetText(L.MAC_NEW_BODY)
    d.newLabel = newLabel

    local body = inset:CreateFontString(nil, "OVERLAY", "GameFontHighlightSmall")
    body:SetPoint("TOPLEFT", newLabel, "BOTTOMLEFT", 0, -6)
    body:SetPoint("RIGHT", -12, 0)
    body:SetJustifyH("LEFT")
    body:SetJustifyV("TOP")
    if body.SetWordWrap then body:SetWordWrap(true) end
    d.body = body

    local function dialogButton(label, width)
      local b = CreateFrame("Button", nil, d, "UIPanelButtonTemplate")
      b:SetSize(width, 24)
      b:SetText(label)
      return b
    end
    local cancel = dialogButton(L.CANCEL, 100)
    cancel:SetPoint("BOTTOMRIGHT", -16, 16)
    local over = dialogButton(L.MAC_OVERWRITE, 130)
    over:SetPoint("RIGHT", cancel, "LEFT", -8, 0)
    local copy = dialogButton("", 170)
    copy:SetPoint("RIGHT", over, "LEFT", -8, 0)
    d.cancel, d.over, d.copy = cancel, over, copy
    Macros.dialog = d
  end

  d.existing:SetText(escape(string.format(L.MAC_DIALOG_BODY, block.name)))
  d.body:SetText(escape(block.body))
  local copyName = Macros.Suffix(block.name)
  d.copy:SetText(string.format(L.MAC_CREATE_AS, copyName or block.name))
  local payload = { name = block.name, icon = block.icon, body = block.body,
    index = decision.index, keepIcon = decision.icon, copyName = copyName }
  d.cancel:SetScript("OnClick", function() pcall(Macros.Choose, payload, "cancel"); d:Hide() end)
  d.over:SetScript("OnClick", function() pcall(Macros.Choose, payload, "overwrite"); d:Hide() end)
  d.copy:SetScript("OnClick", function() pcall(Macros.Choose, payload, "copy"); d:Hide() end)
  d:Raise() -- never silently under another toplevel of ours when it shows
  d:Show()
end

-- /ai macros: renders a test card from a hardcoded block, exercising the whole
-- render path (same as a real answer, history replay included).
Macros.TEST_ANSWER = "Sure — click it and drop it on your bar.\n\n"
  .. '```macro name="FAIC Test" icon=Spell_Holy_HolySmite\n#showtooltip\n/startattack\n/cast Holy Smite\n```'

local testSeq = 0

function Macros:Test()
  testSeq = testSeq + 1
  -- The in-game answers the card logic needs: which of these APIs the client
  -- really has, whether GetMacroInfo carries the local/global scope flags
  -- after the body (its return count says: 3 without, 5 or more with them),
  -- and what GetNumMacros actually answers.
  local function yes(f) return type(_G[f]) == "function" end
  say(string.format("Macros: Create=%s Edit=%s Pickup=%s Cursor=%s IconFile=%s",
    yes("CreateMacro") and "y" or "n", yes("EditMacro") and "y" or "n",
    yes("PickupMacro") and "y" or "n", yes("GetCursorInfo") and "y" or "n",
    yes("GetFileIDFromPath") and "y" or "n"))
  local counts = "n/a"
  if yes("GetNumMacros") then
    local ok, a, b = pcall(GetNumMacros)
    counts = ok and (tostring(a) .. "," .. tostring(b)) or "err"
  end
  local book = ns.Collect:Snapshot().macros or {}
  local rets = "n/a"
  if book[1] and macroIndex(book[1].name) then
    rets = tostring(select("#", pcall(GetMacroInfo, macroIndex(book[1].name))) - 1)
  end
  say(string.format("Macros: Num=%s Index=%s Info=%s(%s returns) Book=%d", counts,
    yes("GetMacroIndexByName") and "y" or "n", yes("GetMacroInfo") and "y" or "n",
    rets, #book))
  -- Was the last question's frame trimmed? Level 0 sent everything; the macro
  -- book is the first big thing to go as the level climbs (Core.lua TRIMS).
  local le = (ns.Core and ns.Core.lastEncode) or {}
  say(le.failed and ("Macros: last question: " .. le.failed)
    or string.format("Macros: last question: trim level %s, %s bytes",
      tostring(le.level), tostring(le.bytes)))
  ns.UI:Show()
  local chatData = ns.Chats:Current()
  ns.Chats:AddMessage(chatData, {
    id = string.format("test%d%06d%04d", time(), testSeq % 1000000, math.random(0, 9999)),
    question = L.MAC_TEST_QUESTION, status = "done", t = time(), answer = Macros.TEST_ANSWER,
  })
  ns.UI:Refresh()
end

-- Combat in and out refreshes the window (UI:Refresh answers when it is
-- hidden): a card's subtitle says whether clicking works right now, so it
-- follows the player in and out of combat.
local regen = CreateFrame and CreateFrame("Frame")
if regen then
  for _, e in ipairs({ "PLAYER_REGEN_DISABLED", "PLAYER_REGEN_ENABLED" }) do
    pcall(regen.RegisterEvent, regen, e)
  end
  regen:SetScript("OnEvent", function()
    if ns.UI then pcall(ns.UI.Refresh, ns.UI) end
  end)
end
