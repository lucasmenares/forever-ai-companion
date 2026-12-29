-- Minimal JSON encoder (WoW has none built in).
-- Defensive: any value that cannot be encoded (for example a Midnight
-- "secret value" that errors on comparison or string operations) becomes
-- null instead of breaking the whole document.
local _, ns = ...

local Json = {}
ns.Json = Json

local ESC = {
  ['"'] = '\\"', ['\\'] = '\\\\', ['\b'] = '\\b', ['\f'] = '\\f',
  ['\n'] = '\\n', ['\r'] = '\\r', ['\t'] = '\\t',
}

local function encodeString(s)
  local out = s:gsub('[%c"\\]', function(c)
    return ESC[c] or string.format("\\u%04x", c:byte())
  end)
  return '"' .. out .. '"'
end

local function encodeNumber(n)
  if n ~= n or n == math.huge or n == -math.huge then return "null" end
  if n % 1 == 0 and n > -1e15 and n < 1e15 then return string.format("%d", n) end
  local s = string.format("%.2f", n)
  s = s:gsub("0+$", "")
  s = s:gsub("%.$", "")
  return s
end

local function isArray(t)
  local n = #t
  if n == 0 then return next(t) == nil end
  -- WoW's # may return either border of a hole table; without the count check
  -- the same table flips between array and object output across sessions.
  local count = 0
  for k in pairs(t) do
    if type(k) ~= "number" or k < 1 or k > n or k % 1 ~= 0 then return false end
    count = count + 1
  end
  return count == n
end

local function isSecret(v)
  if not issecretvalue then return false end
  local ok, secret = pcall(issecretvalue, v)
  return not ok or secret
end

local encode

local function encodeTable(t, depth)
  local parts = {}
  if isArray(t) then
    for i = 1, #t do parts[i] = encode(t[i], depth + 1) end
    return "[" .. table.concat(parts, ",") .. "]"
  end
  local numeric, strings, seen = {}, {}, {}
  for k in pairs(t) do
    if type(k) == "string" and not isSecret(k) then
      strings[#strings + 1] = k
    elseif type(k) == "number" then
      numeric[#numeric + 1] = { k, tostring(k) }
    end
  end
  table.sort(numeric, function(a, b) return a[1] < b[1] end)
  for _, e in ipairs(numeric) do
    seen[e[2]] = true
    parts[#parts + 1] = encodeString(e[2]) .. ":" .. encode(t[e[1]], depth + 1)
  end
  table.sort(strings)
  for _, k in ipairs(strings) do
    -- t[1] and t["1"] both spell "1"; the numeric pass already took it.
    if not seen[k] then
      parts[#parts + 1] = encodeString(k) .. ":" .. encode(t[k], depth + 1)
    end
  end
  return "{" .. table.concat(parts, ",") .. "}"
end

encode = function(v, depth)
  if isSecret(v) then return "null" end
  local t = type(v)
  local fn
  if t == "nil" then return "null"
  elseif t == "boolean" then return v and "true" or "false"
  elseif t == "number" then fn = encodeNumber
  elseif t == "string" then fn = encodeString
  elseif t == "table" and depth <= 20 then
    local ok, out = pcall(encodeTable, v, depth)
    return ok and out or "null"
  else
    return "null"
  end
  local ok, out = pcall(fn, v)
  return ok and out or "null"
end

function Json.Encode(v)
  return encode(v, 0)
end

-- Adler-32 of a string: tells whether a section changed (Collect) and is the
-- strip's checksum (Uplink). `step`, where accepted, is called every so often
-- during long loops so the caller can pause and continue on the next frame
-- (see Core: no freezes).
function Json.Hash(s, step)
  local a, b = 1, 0
  for i = 1, #s do
    a = (a + s:byte(i)) % 65521
    b = (b + a) % 65521
    if step and i % 4096 == 0 then step() end
  end
  return b * 65536 + a
end
