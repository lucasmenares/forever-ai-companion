local ADDON, ns = ...
local L = ns.L

local Core = {}
ns.Core = Core

local HISTORY_TURNS_SENT = 6      -- earlier Q&A of the same chat sent along
local HISTORY_ANSWER_CHARS = 600
local PENDING_TIMEOUT = 150       -- seconds

local function chat(msg)
  print("|cff66ccffForever AI:|r " .. msg)
end

function Core:FindEntry(id)
  return ns.Chats:FindEntry(id)
end

-- An answer is matched to its question by this id alone, and several can be
-- pending at once: the sequence makes ids in the same second always differ.
local idSeq = 0
function Core:NextId()
  idSeq = idSeq + 1
  return string.format("%d%06d%04d", time(), idSeq % 1000000, math.random(0, 9999))
end

-- A question sent through the invisible voice with no answer after this
-- long is also sent through the strip, as the same question (same id): the
-- app answers it once, whichever copy it got. A slow answer (the AI taking a
-- while, a first start) is not a lost question: the voice is only given up
-- for the session when no answer comes back at all (PENDING_TIMEOUT). Giving
-- it up after these 45 s left a Mac without the Screen Recording permission
-- (the strip can't be read there) with no answers until /reload.
local VOICE_TIMEOUT = 45

-- Whether any chat still waits for an answer. Pure check: changes nothing.
function Core:AnyPending()
  local any = false
  ns.Chats:EachEntry(function(e)
    if not any and e.status == "pending" then any = true end
  end)
  return any
end

-- Fails entries that waited too long, removes unanswered tips, gives up the
-- voice when one of the player's own questions got no answer at all, and asks
-- the strip again for a voice question that went quiet. Live:Tick is its only
-- owner; every other caller uses AnyPending.
function Core:ExpirePending()
  local now = time()
  local resend
  local expired = {}
  ns.Chats:EachEntry(function(e, c)
    if e.status ~= "pending" then return end
    if now - (e.t or now) > PENDING_TIMEOUT then
      -- A tip nobody answered is not worth an error in the chat: it is removed.
      -- It does not give up the voice either: unlike the player's own
      -- questions, a tip never gets the strip as a second chance, so one lost
      -- tip says nothing about the voice (and giving it up can leave a Mac
      -- without Screen Recording with no answers until /reload).
      if e.proactive then
        expired[#expired + 1] = e.id
        return
      end
      e.status = "error"
      e.answer = L.NO_ANSWER
      e.timedOut = true -- an answer that still arrives is shown (see ApplyInbox)
      -- Sent through the voice and nothing came back, not even after the strip:
      -- the voice isn't working this session.
      if e.viaVoice then ns.Voice.broken = true end
      ns.UI:SetStatus("")
      ns.UI:Refresh()
      if ns.Button then ns.Button:Update() end
      return
    end
    if e.viaVoice and not e.proactive and not e.resent and not resend and not self.working and now - (e.t or now) > VOICE_TIMEOUT then
      e.resent = true
      resend = { entry = e, question = e.shown or e.question, chatId = c.id }
    end
  end)
  for _, id in ipairs(expired) do ns.Chats:RemoveEntry(id) end
  if #expired > 0 then ns.UI:Refresh() if ns.Button then ns.Button:Update() end end
  if resend then
    C_Timer.After(0, function() Core:Ask(resend.question, nil, resend.chatId, resend.entry) end)
  end
end

-- Earlier answered turns of a chat (before the question being asked now),
-- each with its entry id so an adopted history re-aligns with later req.seen.
function Core:RecentTurns(chatData, n)
  local turns = {}
  local messages = chatData and chatData.messages or {}
  for i = #messages, 1, -1 do
    local e = messages[i]
    if e.status == "done" then
      table.insert(turns, 1, { id = e.id, q = e.question, a = (e.answer or ""):sub(1, HISTORY_ANSWER_CHARS) })
      if #turns >= n then break end
    end
  end
  return turns
end

-- Sections that change on almost every question are always sent in full.
local ALWAYS_SEND = { localTime = true, serverTime = true, diagnostics = true }

-- Work allowed per frame while preparing a question, in milliseconds.
-- Spreading the work over several frames is what keeps the game from stuttering.
Core.BUDGET_MS = 4

local floor = math.floor
local function now()
  return debugprofilestop and debugprofilestop() or GetTime() * 1000
end

-- Pauses the preparation until the next frame once this frame's budget is used.
-- Only valid inside the preparation coroutine.
function Core.step()
  if now() > (Core.deadline or 0) then coroutine.yield() end
end

-- What never gets cut, whatever the size: who the player is, where they are,
-- what they linked in the question, the times. A question without these loses
-- its meaning; everything else is a candidate for the list below.
local CORE = {
  character = true, position = true, linkedItems = true, client = true,
  localTime = true, serverTime = true, diagnostics = true,
  bags = true, emptySlots = true, lowestDurabilityPct = true,
}

-- Rungs of the ladder when a request does not fit: the most expendable
-- section is cut whole first, then the next one, until it fits. A section is
-- never sent partly: it is sent in full, skipped because the companion
-- already has this exact version ("same"), or cut; a cut section whose
-- content changed since the companion last saw it goes in req.stale, so the
-- companion keeps its copy but knows it may be out of date, and the next
-- questions try it again. "history" (the conversation of the chat) is a rung
-- of its own: follow-ups need it, but it is not character data and the app
-- can replay it from its own log up to req.seen.
-- Sections not listed are cut last (in name order), so a section added by a
-- later version can never make the frame unfixable.
local DROP_ORDER = {
  "knownRecipes", "bank", "questRewards", "knownFlightPaths",
  "recentlyCompletedQuests", "beastTraining", "stable",
  "screen", "currencies", "reputations", "lockouts", "skills",
  "specialization", "stats", "spellsNotOnBars", "spells", "actionBars",
  -- The macro book on its own rung, behind the reference lists: it is small
  -- (at most 16 + 255 bytes a macro) and nothing else can stand in for it —
  -- the model can guess a rotation, not a macro's name and body — but the
  -- big lists still outrank it.
  "macros",
  "professions", "stacks", "gearInBags", "completedQuests", "quests", "gear",
  -- The inline conversation last of the big ones: follow-ups ("the weapon I
  -- mentioned before") need it, and like every section it comes back on the
  -- next question, when there is room again.
  "history",
  "ammo", "pet", "group", "target", "buffs", "debuffs",
  "recentErrors", "recentDeaths",
}

-- Words that mark a section as what the question is about, in the three
-- client languages the addon speaks (never a list that works in only one of
-- them): a section named by the question is dropped last, behind everything
-- it did not mention. They are not immune, so the ladder always ends up
-- fitting. Plain lowercase substrings, so plurals and accents on both sides
-- mostly take care of themselves; a wrong hit only delays one small cut.
local KEYWORDS = {
  quests = { "quest", "misi", "encargo", "auftrag" },
  completedQuests = { "quest", "chain", "prereq", "offer", "npc", "throw", "discard", "delete", "keep", "needed", "misi", "cadena", "tirar", "auftrag" },
  questRewards = { "reward", "recompensa", "belohnung" },
  recentlyCompletedQuests = { "turned in", "entregu", "abgegeben" },
  gear = { "gear", "equip", "weapon", "armor", "armour", "shield", "sword", "dagger",
    "axe", "bow", "gun", "crossbow", "trinket", "ring", "cloak", "helm",
    "boots", "gloves", "chest", "legs", "offhand", "off hand", "item level",
    "arma", "armadura", "escudo", "espada", "daga", "hacha", "arco", "ballesta",
    "anillo", "capa", "yelmo", "botas", "guantes", "pantalon",
    "ausrüstung", "rüstung", "waffe", "schild", "schwert", "dolch", "axt",
    "bogen", "ring", "umhang", "helm", "stiefel", "handschuh" },
  gearInBags = { "bag", "bags", "inventory", "bolsa", "mochila", "inventario", "tasche", "beutel", "inventar" },
  stacks = { "material", "herb", "reagent", "stack", "hierba", "mineral", "lingote",
    "reactiv", "kraut", "erz", "barren", "reagenz", "stapel" },
  bank = { "bank", "banco" },
  knownRecipes = { "recipe", "craft", "cook", "receta", "fabric", "cocin", "rezept", "herstell" },
  professions = { "profession", "alchemy", "blacksmith", "mining", "skinning", "enchant",
    "engineering", "leatherwork", "tailor", "fishing", "first aid",
    "profesion", "alquimia", "herreri", "mineri", "desuello", "encantami",
    "ingenieri", "peleti", "pesca", "primeros auxilios",
    "beruf", "alchimie", "schmied", "bergbau", "verzauber", "ingenieur",
    "leder", "schneiderei", "angeln" },
  macros = { "macro", "keybind", "bind", "tecla", "makro", "makros" },
  spells = { "spell", "ability", "cast", "rotation", "hechizo", "habilidad",
    "lanzar", "zauber", "fertigkeit", "wirken" },
  currencies = { "currenc", "coin", "badge", "token", "moneda", "ficha",
    "währung", "marke", "abzeichen" },
  reputations = { "reputation", "faction", "reputaci", "faccion", "ruf", "fraktion" },
  lockouts = { "lockout", "dungeon", "raid", "instance", "reset", "mazmorra", "banda",
    "instancia", "schlachtzug", "instanz" },
  knownFlightPaths = { "flight", "fly", "flying", "travel", "vuelo", "volar", "viaj",
    "flug", "flieg", "reisen", "taxi" },
  pet = { "pet", "hunter", "beast", "mascota", "bestia", "cazador", "haustier", "jäger", "bestie" },
  beastTraining = { "train", "tame", "entrenami", "domar", "ausbild", "zähm" },
  stable = { "stable", "establo", "cuadra", "stall" },
  ammo = { "ammo", "arrow", "bullet", "quiver", "munition", "flecha", "bala",
    "carcaj", "patron", "köcher" },
  group = { "group", "party", "grupo", "gruppe" },
  target = { "target", "enemy", "boss", "objetivo", "enemigo", "jefe", "ziel", "gegner" },
  specialization = { "talent", "spec", "build", "talento", "especializ" },
  history = { "earlier", "before", "said", "mentioned", "antes", "dij", "mencion",
    "vorher", "erwähnt", "gesagt" },
}

-- The drop order with the sections the question mentions moved to the end of
-- it (order preserved inside each group): mentioned data is cut last, never
-- spared. A shift-clicked link is about that item or spell for sure, whatever
-- the words around it say.
local function protectDrop(drop, question, linked)
  local protect = {}
  local lower = type(question) == "string" and question:lower() or ""
  for section, words in pairs(KEYWORDS) do
    for _, word in ipairs(words) do
      if lower:find(word, 1, true) then protect[section] = true break end
    end
  end
  for _, link in ipairs(linked or {}) do
    if link.itemId then
      protect.gear = true
      protect.gearInBags = true
      protect.stacks = true
    elseif link.kind == "spell" then
      protect.spells = true
      protect.actionBars = true
    end
  end
  if not next(protect) then return drop end
  local out, late = {}, {}
  for _, k in ipairs(drop) do
    if protect[k] then late[#late + 1] = k else out[#out + 1] = k end
  end
  for _, k in ipairs(late) do out[#out + 1] = k end
  return out
end

-- Request JSON from sections that are (mostly) already encoded.
local function assemble(req, ctx, encoded, step)
  local keys = {}
  for k in pairs(ctx) do keys[#keys + 1] = k end
  table.sort(keys)
  local parts = {}
  for _, k in ipairs(keys) do
    parts[#parts + 1] = '"' .. k .. '":' .. (encoded[k] or ns.Json.Encode(ctx[k]))
    step()
  end
  local head = ns.Json.Encode(req) -- everything except the context
  return head:sub(1, -2) .. ',"context":{' .. table.concat(parts, ",") .. "}}"
end

-- Gathers the character data and turns it into the bytes to draw.
-- Every section travels in one of three states: in full (with its hash in
-- req.hashes), as "same" (the companion confirmed this exact hash: it goes as
-- a name with no bytes), or cut (changed since the last confirmation, it did
-- not fit: named in req.stale and tried again in the next question).
-- maxBytes: size limit for channels without the screen's limits (voice).
-- extra: more context for this question only (e.g. the items linked in it).
function Core:BuildFrame(req, step, maxBytes, extra)
  local fits = maxBytes and function(len) return len <= maxBytes end
    or function(len) return ns.Uplink:Fits(len) end
  local t0 = now()
  local snap, meta, errors = ns.Collect:Gather(step)
  for k, v in pairs(extra or {}) do snap[k] = v end
  local t1 = now()
  local charData = self:CharData() or {}
  local acked = charData.acked or {}
  -- Enable Wire v3 compact encoding whenever the companion signals `sig/db-ready.wav`
  -- or has confirmed its local CASC database matches this client's build (account-wide
  -- SavedVariables fallback for muted clients).
  local clientBuild = snap.client and tostring(snap.client.build or "") or ""
  local beaconDbReady = ns.Live and ns.Live.DbReady and ns.Live:DbReady() or false
  local savedDbBuild = (ns.db and ns.db.dbBuild) or charData.dbBuild
  local useCompact = (req.forceCompact == true)
    or beaconDbReady
    or (clientBuild ~= "" and tostring(savedDbBuild or "") == clientBuild)
  if useCompact then
    req.v = 3
    req.compact = true
  end
  local ctx, encoded, hashes, same = {}, {}, {}, {}
  for k, v in pairs(snap) do
    local m = meta[k]
    local wireVal = (useCompact and ns.Collect.CompactSection) and ns.Collect.CompactSection(k, v) or v
    local wireJson, wireHash
    if wireVal == v and m then
      wireJson, wireHash = m.json, m.hash
    elseif m then
      wireJson = ns.Json.Encode(wireVal)
      wireHash = ns.Json.Hash(wireJson)
    end
    if wireHash and not ALWAYS_SEND[k] and acked[k] == wireHash then
      same[k] = wireHash
    else
      ctx[k] = wireVal
      if wireHash then
        encoded[k] = wireJson
        hashes[k] = wireHash
      end
    end
  end
  if next(errors) then ctx.diagnostics = errors end
  local stale = {}
  req.hashes, req.same, req.stale = hashes, same, stale

  -- The sections this request actually carries, in drop order: the listed
  -- ones first, then anything from a newer Collect, in name order.
  local drop, taken = {}, {}
  local function add(k)
    if ctx[k] ~= nil and not CORE[k] and not taken[k] then
      taken[k] = true
      drop[#drop + 1] = k
    end
  end
  for _, k in ipairs(DROP_ORDER) do
    if k == "history" then
      if req.history and #req.history > 0 then drop[#drop + 1] = k end
    else
      add(k)
    end
  end
  local rest = {}
  for k in pairs(ctx) do if not taken[k] then rest[#rest + 1] = k end end
  table.sort(rest)
  for _, k in ipairs(rest) do add(k) end
  -- What the question names gets cut last.
  drop = protectDrop(drop, req.question, (extra or {}).linkedItems)

  local frame, json
  for level = 0, #drop do
    if level > 0 then
      local k = drop[level]
      if k == "history" then
        req.history = nil
      else
        ctx[k], hashes[k], encoded[k] = nil, nil, nil
        stale[#stale + 1] = k
      end
    end
    json = assemble(req, ctx, encoded, step)
    frame = ns.Uplink.Frame(json, step)
    if fits(#frame) then
      self.lastEncode = {
        level = level, bytes = #frame, json = #json,
        collectMs = floor(t1 - t0), encodeMs = floor(now() - t1),
      }
      return frame
    end
    step()
  end
  self.lastEncode = { failed = string.format(L.FRAME_TOO_BIG, #frame, #json) }
  return nil, self.lastEncode.failed
end


-- Per-character data remembered between sessions.
function Core:CharData()
  if not ns.db then return nil end
  local key = (UnitName("player") or "?") .. "-" .. (GetRealmName and GetRealmName() or "?")
  ns.db.chars = ns.db.chars or {}
  ns.db.chars[key] = ns.db.chars[key] or {}
  return ns.db.chars[key]
end

function Core:RememberBank()
  local items = ns.Collect.ContainerItems(ns.Collect.BankBags(), false)
  if items and #items > 0 then
    self:CharData().bank = { seenAt = date("%Y-%m-%d %H:%M"), items = items }
  end
end

function Core:RememberFlightPaths()
  local data = self:CharData()
  data.flightPaths = data.flightPaths or {}
  if C_TaxiMap and C_TaxiMap.GetAllTaxiNodes then
    local mapID = (GetTaxiMapID and GetTaxiMapID()) or (C_Map and C_Map.GetBestMapForUnit("player"))
    local unreachable = Enum and Enum.FlightPathState and Enum.FlightPathState.Unreachable
    for _, node in ipairs(C_TaxiMap.GetAllTaxiNodes(mapID) or {}) do
      if node.name and node.state ~= unreachable then data.flightPaths[node.name] = true end
    end
  elseif NumTaxiNodes and TaxiNodeName then
    for i = 1, NumTaxiNodes() do
      if TaxiNodeGetType(i) ~= "NONE" then data.flightPaths[TaxiNodeName(i)] = true end
    end
  end
end

-- The open profession window's recipes, remembered per character and
-- profession (the game only lists them while the window is open).
-- kind: "craft" for the classic enchanting-style window.
function Core:RememberRecipes(kind)
  local p = ns.Collect:Recipes(kind)
  if not p or not p.profession or #p.recipes == 0 then return end
  p.seenAt = date("%Y-%m-%d %H:%M")
  local data = self:CharData()
  data.recipes = data.recipes or {}
  data.recipes[p.profession] = p
end

-- What Beast Training teaches and the pet already knows, remembered (the
-- game only lists it while the window is open).
function Core:RememberBeastTraining(kind)
  local b = ns.Collect:BeastTraining(kind)
  if not b then return false end
  b.seenAt = date("%Y-%m-%d %H:%M")
  self:CharData().beastTraining = b
  return true
end

function Core:RememberStable()
  local pets = ns.Collect:StablePets()
  if pets then self:CharData().stable = { seenAt = date("%Y-%m-%d %H:%M"), pets = pets } end
end

function Core:RememberTurnIn(questID)
  local id = tonumber(questID)
  local title = C_QuestLog and C_QuestLog.GetTitleForQuestID and C_QuestLog.GetTitleForQuestID(questID)
  if not title and not id then return end
  local data = self:CharData()
  data.turnedIn = data.turnedIn or {}
  -- Normalize any legacy string entries from earlier addon versions.
  for i, entry in ipairs(data.turnedIn) do
    if type(entry) == "string" then data.turnedIn[i] = { title = entry } end
  end
  table.insert(data.turnedIn, 1, { id = id, title = title })
  while #data.turnedIn > 10 do table.remove(data.turnedIn) end
end

-- `extra`: additional request fields (used by the channel probe).
-- `chatId`: chat the question belongs to (default: the open one).
-- Returns the request id, or nil when nothing was sent.
-- again: a question already asked (its chat entry), sent once more through
-- the strip with the same id (see VOICE_TIMEOUT).
-- opts.silent: a proactive tip (see Proactive.lua): the window stays closed,
-- the question starts its own chat with no history, and nothing is said in
-- the window's status line.
function Core:Ask(question, extra, chatId, again, opts)
  local silent = opts and opts.silent
  -- Items (and spells, quests...) linked with shift-click go along with their
  -- full description; the question itself keeps just their "[Name]".
  local linked = ns.Collect:Links(question)
  local shown = linked and strtrim(question) or nil -- with the links, for the chat bubble
  question = strtrim(ns.Collect.Clean(question or "") or "")
  if question == "" then return end
  -- Asking in combat is allowed: the window then warns the player to keep an
  -- eye on the game (see Combat.lua).
  if not silent then ns.UI:Show() end
  if self.working or ns.Uplink.busy then
    if not silent then ns.UI:SetStatus(L.WAIT_PREVIOUS) end
    return
  end
  local function status(msg)
    if not silent then ns.UI:SetStatus(msg) end
  end

  -- Asking before choosing an assistant: keep the one of the character's faction.
  if not silent then
    if not ns.Personas:Chosen() then ns.Personas:Set(ns.Personas:Suggested().id) end
    ns.UI.choosing = false
  end

  -- The question belongs to the open chat (or to the given one, for resends).
  -- A tip only goes by the invisible voice, never the strip on screen.
  if silent and not ns.Voice:Available() then return end
  local chatData = ns.Chats:Get(chatId) or (silent and ns.Chats:NewProactive(question)) or ns.Chats:Current()
  local id = again and again.id or self:NextId()
  local sig, resetSignals = ns.Live:RequestFields()
  -- The id of the last answer that reached the game: the app replays its own
  -- conversation up to it, so slow or retried answers cannot desync the two.
  local seenCount, seenLast = 0, nil
  for i = #chatData.messages, 1, -1 do
    local e = chatData.messages[i]
    if e.status == "done" then
      seenCount = seenCount + 1
      seenLast = seenLast or e.id
    end
  end
  local req = {
    v = 2,
    id = id,
    question = question,
    sig = sig,
    resetSignals = resetSignals,
    charKey = (UnitName("player") or "?") .. "-" .. (GetRealmName and GetRealmName() or "?"),
    assistant = ns.Personas:Current().id,
    lang = L.code,                  -- the app writes its error messages in this language
    history = silent and {} or self:RecentTurns(chatData, HISTORY_TURNS_SENT),
    seen = { count = seenCount, last = seenLast },
  }
  for k, v in pairs(extra or {}) do req[k] = v end

  local entry = again or { id = id, question = question, shown = shown, status = "pending", t = time(), proactive = silent and req.proactive or nil }
  if not again then ns.Chats:AddMessage(chatData, entry) end
  req.chat = { id = chatData.id, title = chatData.title }

  local function fail(msg)
    Core.working = false
    entry.status = "error"
    entry.answer = msg
    status("")
    -- A tip that could not be prepared is dropped, not shown as an error.
    if entry.proactive then ns.Chats:RemoveEntry(entry.id) end
    ns.UI:Refresh()
  end

  ns.UI:Refresh()
  status(L.PREPARING)
  self.working = true

  -- The preparation runs a few milliseconds per frame (see Core.step).
  local context = linked and { linkedItems = linked } or nil
  local co = coroutine.create(function()
    if not again and not ns.Live:StripOnly() and ns.Voice:Available() then
      local frame = Core:BuildFrame(req, Core.step, ns.Voice.MAX_FRAME_BYTES, context)
      if frame and ns.Voice:Send(frame, req.id, Core.step) then
        Core.lastChannel = "voice"
        return true, "voice"
      end
    end
    if silent then return false, "no voice" end
    Core.lastChannel = "strip"
    local frame, why = Core:BuildFrame(req, Core.step, nil, context)
    if not frame then return false, why end
    return ns.Uplink:Prepare(frame, Core.step)
  end)
  self.driver = self.driver or CreateFrame("Frame")
  local frames = 0
  self.driver:SetScript("OnUpdate", function(f)
    frames = frames + 1
    Core.deadline = now() + Core.BUDGET_MS
    local resumed, ok, err = coroutine.resume(co)
    if coroutine.status(co) ~= "dead" then return end
    f:SetScript("OnUpdate", nil)
    if not resumed then
      fail(string.format(L.PREP_ERROR, tostring(ok)))
      return
    end
    if not ok then
      fail(string.format(L.PREP_FAILED, tostring(err)))
      return
    end
    if Core.lastEncode then Core.lastEncode.frames = frames end
    entry.sent = req.hashes
    if err == "voice" then
      entry.viaVoice = true
      Core.working = false
      status(string.format(L.SENT_TO, ns.Personas:Current().name))
      ns.Live:OnSent()
      return
    end
    status(string.format(L.SENDING, ns.Uplink.last.bytes / 1024))
    ns.Uplink:Reveal(function()
      Core.working = false
      status(string.format(L.SENT_TO, ns.Personas:Current().name))
      ns.Live:OnSent()
    end)
  end)
  return id
end


-- Pseudo-random bytes: a repetitive payload would compress and draw fewer
-- rows than asked for.
local function testPayload(len)
  local out, seed = {}, 2463534242
  for i = 1, len do
    seed = (seed * 1103515245 + 12345) % 2147483648
    out[i] = string.char(33 + floor(seed / 65536) % 93)
  end
  return table.concat(out)
end

-- /ia show [rows] (mostrar): draw a fixed test frame, bypassing Collect,
-- the voice and the ladder
function Core:ShowTest(rows)
  if self.working or ns.Uplink.busy or ns.Uplink.preparing then
    chat(L.WAIT_PREVIOUS)
    return
  end
  rows = math.floor(tonumber(rows) or 3)
  if rows < 2 then rows = 2 end
  if rows > 40 then rows = 40 end
  local u = ns.Uplink
  local W = tonumber(tostring(u.layout):match("^(%d+)")) or 640
  -- the compressor decides the final length: adjust until the grid has
  -- exactly `rows` rows
  local len = math.floor((rows - 2) * (W - 1) * 0.75) + 1
  local frame
  for _ = 1, 5 do
    frame = u.Frame(testPayload(len))
    local _, h = u.GridSize(#frame, W)
    if h == rows then break end
    len = math.max(1, math.floor(len * (rows - 2) / math.max(1, h - 2)))
  end
  chat(L.SHOW_STARTED)
  local ok, err = u:Send(frame, function(success)
    C_Timer.After(0.1, function()
      local last = u.last
      if not success or not last then
        chat(string.format(L.SHOW_NOT_DRAWN, "send"))
      else
        chat(string.format(L.SHOW_DRAWN, last.rows or 0, last.shownFrames or 0))
      end
      chat(L.SHOW_SEEN_APP)
    end)
  end)
  if not ok then chat(string.format(L.SHOW_NOT_DRAWN, tostring(err))) end
end

-- /ia debug (depurar): live state of the strip's window and send chain.
-- Run right after a strip vanished.
function Core:Debug()
  local u = ns.Uplink
  local layout = u.layout
  chat(string.format(L.DEBUG_STATE, tostring(self.working), tostring(u.busy),
    tostring(u.preparing), tostring(layout)))
  local g = u.grid
  if g then
    local parent = g:GetParent()
    local strata = g:GetFrameStrata()
    local level = g:GetFrameLevel()
    local gw, gh = g:GetWidth(), g:GetHeight()
    local uiShown = UIParent and UIParent:IsShown()
    chat(string.format(L.DEBUG_WINDOW, tostring(g:IsShown()),
      parent == WorldFrame and "WorldFrame" or parent == UIParent and "UIParent" or tostring(parent),
      tostring(strata), tostring(level),
      floor(tonumber(gw) or 0), floor(tonumber(gh) or 0), tostring(uiShown)))
  end
  if u.textures and #u.textures > 0 then
    local t = u.textures[1]
    local ts = t:IsShown()
    local sample = tostring(ts)
    local okA, a = pcall(t.GetAlpha, t)
    if okA and a then sample = sample .. string.format(" alpha %.2f", a) end
    local okC, r, gc, b = pcall(t.GetVertexColor, t)
    if okC and r then sample = sample .. string.format(" rgb %.2f/%.2f/%.2f", r, gc, b) end
    chat(string.format(L.DEBUG_CELLS, #u.textures, u.shownCount or 0, sample))
  end
  -- shownFrames / SHOW_SECONDS ≈ fps while the strip was up; ~40 (maxfpsbk)
  -- = window unfocused or covered: scripts ran, no frames were presented.
  local last = u.last
  if last and last.shownFrames then
    chat(string.format(L.DEBUG_REVEAL, last.shownFrames,
      floor(last.shownFrames / u.SHOW_SECONDS + 0.5)))
  end
end

function Core:ApplyInbox(inbox)
  if type(inbox) ~= "table" or type(inbox.answers) ~= "table" then return end
  local arrived = 0
  local toNotify = {}
  local answered = {}
  local dropped = {}
  local data = self:CharData()
  for _, a in ipairs(inbox.answers) do
    local entry, owner
    if type(a) == "table" then entry, owner = self:FindEntry(a.id) end
    -- Pending, or given up waiting: an answer that arrives late is still shown.
    if entry and (entry.status == "pending" or entry.timedOut) then
      entry.timedOut = nil
      -- It came back: the app got the question, so the voice works after all.
      if entry.viaVoice then ns.Voice.broken = nil end
      entry.status = a.ok and "done" or "error"
      entry.answer = a.answer
      -- Tokens the answer used (read, of which cached, written), if the AI said.
      if type(a.tokens) == "table" then
        entry.tokens = { i = tonumber(a.tokens.i) or 0, c = tonumber(a.tokens.c) or 0, o = tonumber(a.tokens.o) or 0 }
      end
      answered[#answered + 1] = { id = a.id, ok = a.ok and true or false }
      if entry.proactive and (a.skipped or not a.ok) then
        -- The app turned the tip down or the AI failed: nothing to show.
        dropped[#dropped + 1] = entry.id
      else
        arrived = arrived + 1
        -- Chats with news the player is not looking at: mark and notify.
        owner.updated = time()
        if owner.id ~= ns.db.currentChat or not ns.UI:IsShown() then
          owner.unread = true
          toNotify[#toNotify + 1] = { entry = entry, chat = owner }
        end
      end
      -- The companion has now cached these sections: next time, skip them.
      data.acked = data.acked or {}
      for k, h in pairs(entry.sent or {}) do data.acked[k] = h end
      entry.sent = nil
    end
  end
  for _, id in ipairs(dropped) do ns.Chats:RemoveEntry(id) end
  if #dropped > 0 then ns.UI:Refresh() end
  -- The companion lost its cache: send everything next time.
  if inbox.resync and tonumber(inbox.resync) and tonumber(inbox.resync) > (data.resyncSeen or 0) then
    data.resyncSeen = tonumber(inbox.resync)
    data.acked = nil
  end
  -- Companion advertises the game build its local CASC DB has indexed (or 0
  -- when unavailable, resetting a stale saved build back to Wire v2).
  -- No need to clear data.acked: compact and full payloads hash differently.
  if inbox.dbBuild ~= nil and ns.db then
    local n = tonumber(inbox.dbBuild)
    if inbox.dbBuild == false or n == 0 then
      ns.db.dbBuild = nil
    else
      ns.db.dbBuild = tostring(inbox.dbBuild)
    end
  end
  -- The companion saw our screenshot but could not read it: fail the
  -- questions sent shortly before that instead of waiting forever.
  local failedAt = tonumber(inbox.failedAt)
  if failedAt then
    ns.Chats:EachEntry(function(e)
      if e.status == "pending" and e.t and e.t <= failedAt and e.t >= failedAt - 300 then
        e.status = "error"
        e.answer = (inbox.failMessage or L.READ_FAILED) .. " " .. L.TRY_AGAIN
        arrived = arrived + 1
      end
    end)
  end
  if arrived > 0 then
    ns.Live:OnAnswer()
    ns.UI:SetStatus("")
    ns.UI:Refresh()
    if ns.Button then ns.Button:Update() end
    if #toNotify > 0 and ns.Notify then
      for _, n in ipairs(toNotify) do ns.Notify:Show(n.entry, n.chat) end
    elseif ns.Button and ns.Button.Celebrate then
      ns.Button:Celebrate() -- answer in the open chat: no card, just the hop
    end
  end
  -- The channel test waits for the app's answer before it starts.
  if ns.Probe and ns.Probe.OnAnswer then
    for _, a in ipairs(answered) do ns.Probe:OnAnswer(a.id, a.ok) end
  end
end

-- Events ------------------------------------------------------------------

local events = CreateFrame("Frame")
for _, e in ipairs({ "ADDON_LOADED", "PLAYER_LOGIN", "BANKFRAME_OPENED", "BANKFRAME_CLOSED",
                     "PLAYERBANKSLOTS_CHANGED", "TAXIMAP_OPENED", "QUEST_TURNED_IN",
                     "TRADE_SKILL_SHOW", "TRADE_SKILL_UPDATE", "TRADE_SKILL_LIST_UPDATE",
                     "CRAFT_SHOW", "CRAFT_UPDATE", "TRAINER_SHOW", "TRAINER_UPDATE",
                     "PET_STABLE_SHOW", "PET_STABLE_UPDATE" }) do
  pcall(events.RegisterEvent, events, e)
end

-- Profession windows fire their update events in bursts: read once it settles.
-- "trainer" is Beast Training (a trainer window in WoW Forever).
local RECIPE_EVENTS = {
  TRADE_SKILL_SHOW = "trade", TRADE_SKILL_UPDATE = "trade", TRADE_SKILL_LIST_UPDATE = "trade",
  CRAFT_SHOW = "craft", CRAFT_UPDATE = "craft", TRAINER_SHOW = "trainer", TRAINER_UPDATE = "trainer",
}
local recipesPending = {}
local function rememberRecipesSoon(kind)
  if recipesPending[kind] then return end
  recipesPending[kind] = true
  C_Timer.After(0.5, function()
    recipesPending[kind] = nil
    if kind == "trainer" then
      pcall(Core.RememberBeastTraining, Core)
    elseif kind == "craft" then
      -- A classic craft window is either enchanting or Beast Training.
      local ok, isBeast = pcall(Core.RememberBeastTraining, Core, "craft")
      if not (ok and isBeast) then pcall(Core.RememberRecipes, Core, kind) end
    else
      pcall(Core.RememberRecipes, Core, kind)
    end
  end)
end

events:SetScript("OnEvent", function(_, event, arg1)
  if event == "ADDON_LOADED" and arg1 == ADDON then
    ForeverAICompanion_DB = ForeverAICompanion_DB or {}
    ns.db = ForeverAICompanion_DB
    ns.Chats:Init()
    if ns.Proactive then ns.Proactive:EnsureSettings() end
  elseif event == "PLAYER_LOGIN" then
    ns.Uplink:Init()
    ns.Live:Init()
    if ns.Button then pcall(ns.Button.Init, ns.Button) end
    if ns.Proactive then pcall(ns.Proactive.Init, ns.Proactive) end
    -- Build the strip's textures in the background once the login rush is over.
    C_Timer.After(5, function() pcall(ns.Uplink.Warmup, ns.Uplink) end)
  elseif not ns.db then
    return
  elseif event == "BANKFRAME_OPENED" or event == "BANKFRAME_CLOSED" or event == "PLAYERBANKSLOTS_CHANGED" then
    -- Bank contents are only readable while it is open: remember them.
    if event ~= "BANKFRAME_CLOSED" or not Core.bankSaved then pcall(Core.RememberBank, Core) end
    Core.bankSaved = event ~= "BANKFRAME_CLOSED" and true or nil
  elseif event == "TAXIMAP_OPENED" then
    pcall(Core.RememberFlightPaths, Core)
  elseif event == "QUEST_TURNED_IN" then
    pcall(Core.RememberTurnIn, Core, arg1)
  elseif RECIPE_EVENTS[event] then
    rememberRecipesSoon(RECIPE_EVENTS[event])
  elseif event == "PET_STABLE_SHOW" or event == "PET_STABLE_UPDATE" then
    pcall(Core.RememberStable, Core)
  end
end)

-- Slash commands -------------------------------------------------------------

-- Subcommands work in English and Spanish, whatever the game's language.
local COMMANDS = {
  new = "new", nuevo = "new",
  data = "data", datos = "data",
  inbox = "inbox", buzon = "inbox", ["buzón"] = "inbox",
  status = "status", estado = "status",
  probe = "probe", probar = "probe", ["probar-canales"] = "probe",
  ["test-voice"] = "voice", ["probar-voz"] = "voice",
  button = "button", boton = "button", ["botón"] = "button",
  sound = "sound", sonido = "sound",
  assistant = "assistant", asistente = "assistant",
  proactive = "proactive", proactivo = "proactive",
  macros = "macros",
  show = "show", mostrar = "show",
  debug = "debug", depurar = "debug",
  help = "help", ayuda = "help",
}
Core.COMMANDS = COMMANDS

-- Every command works with both: /ai is the English one (artificial
-- intelligence, shown to English and German players) and /ia the Spanish one
-- (inteligencia artificial, shown to Spanish players). Never add a command or
-- a text that only works with one of them.
SLASH_FOREVERAICOMPANION1 = "/ia"
SLASH_FOREVERAICOMPANION2 = "/azia"
SLASH_FOREVERAICOMPANION3 = "/ai"
SlashCmdList.FOREVERAICOMPANION = function(msg)
  msg = strtrim(msg or "")
  local lower = msg:lower()
  local word, rest = lower:match("^(%S+)%s*(.-)$")
  local cmd = COMMANDS[word or ""]
  if lower == "" then
    ns.UI:Toggle()
  elseif cmd == "data" and rest == "" then
    ns.UI:ShowContext()
  elseif cmd == "inbox" and rest == "" then
    ns.Live:LoadNextSlot()
  elseif cmd == "status" and rest == "" then
    chat(ns.Live:Status())
  elseif cmd == "probe" and rest == "" then
    ns.Probe:Run()
  elseif cmd == "voice" and rest == "" then
    ns.Voice:Diagnose()
  elseif cmd == "button" and rest == "" then
    ns.Button:Toggle()
  elseif cmd == "button" and rest == "reset" then
    ns.Button:Reset()
    chat(L.BUTTON_RESET)
  elseif cmd == "sound" and rest == "" then
    chat(ns.Notify:ToggleSound() and L.SOUND_ON or L.SOUND_OFF)
  elseif cmd == "new" and rest == "" then
    ns.Chats:New()
    ns.UI:Show()
    ns.UI:Refresh()
  elseif cmd == "assistant" and rest == "" then
    ns.UI:ShowChooser()
  elseif cmd == "assistant" and (rest == "fizzi" or rest == "rizzik" or rest == "byte") then
    ns.Personas:Set(rest)
    chat(string.format(L.NOW_YOUR_ASSISTANT, ns.Personas:Current().name))
  elseif cmd == "proactive" and (rest == "" or rest == "on" or rest == "off") then
    chat(ns.Proactive:Command(rest))
  elseif cmd == "macros" and rest == "" then
    pcall(ns.Macros.Test, ns.Macros) -- dev: renders a test macro card from a hardcoded block
  elseif cmd == "show" then
    Core:ShowTest(rest ~= "" and rest or nil) -- dev: draws a test strip
  elseif cmd == "debug" and rest == "" then
    Core:Debug() -- dev: live strip state
  elseif cmd == "help" and rest == "" then
    chat(L.HELP)
  else
    Core:Ask(msg)
  end
end

function ForeverAICompanion_Toggle()
  ns.UI:Toggle()
end
