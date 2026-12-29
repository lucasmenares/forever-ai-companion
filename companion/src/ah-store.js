// Auctionator keeps a price database per ruleset and faction in
//   WTF\Account\<ACCOUNT>\SavedVariables\Auctionator.lua
// as one CBOR document per realm (C_EncodingUtil:SerializeCBOR, LibCBOR fallback; see its
// Source/Variables/Main.lua). Each record holds the last seen minimum buyout and, per day, the
// lowest and highest low price and the quantity available. We read that file, keep what the AI
// needs in a JSON store next to the context cache, and serve it with get_prices. The file belongs
// to the player and is only ever read, never written.
//
// Gear is keyed per auction suffix, so one item is usually ~20 records. The first version folded
// them into one price per item and quoted a 2g pauldron at 1g, one suffix's name beside the
// family's aggregate — so nothing is ever merged, averaged or picked between records again: an
// answer is every entry the addon holds, each with its own price, quantity and age (see lookup).
import fs from 'node:fs';
import path from 'node:path';
import { containerInfo, decodeCbor } from './cbor.js';
import { normalizeText } from './guide.js';
import { cleanName, readItemIndex } from './item-names.js';
import { readGameDbItemNames } from './game-db.js';

function subdirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(dir, d.name));
  } catch {
    return [];
  }
}

function savedVariablesDirs(wowDir) {
  const out = [];
  for (const account of subdirs(path.join(wowDir, 'WTF', 'Account'))) {
    out.push(path.join(account, 'SavedVariables'));
    for (const realm of subdirs(account)) {
      if (path.basename(realm).toLowerCase() === 'savedvariables') continue;
      for (const character of subdirs(realm)) out.push(path.join(character, 'SavedVariables'));
    }
  }
  return out.filter((d) => fs.existsSync(d));
}

export const PRICE_DB_VERSION = 8;
const SOURCE_FILE = 'Auctionator.lua';
const DAY_SECONDS = 86400;
// Auctionator's SCAN_DAY_0: local midnight of Jan 1 2020. Prices are stored by
// day number, not by timestamp, so the same day the player sees in game.
const DAY_0 = Math.floor(new Date(2020, 0, 1, 0, 0, 0).getTime() / 1000);
// Re-read the addon's file at most this often; its own date only changes on a reload or logout.
const RECHECK_MS = 5 * 60 * 1000;
const NAME_FLUSH_MS = 60 * 1000;
// A realm with more records than this is not a real market. Bounded so a file
// that is not what it claims to cannot keep the app busy or fill memory.
const MAX_RECORDS = 200_000;
// The addon's file is a couple of megabytes; far bigger is not that file, and reading it all
// into memory would become the app's problem.
const MAX_SOURCE_BYTES = 48 * 1024 * 1024;

export const scanDay = (epochSeconds = Date.now() / 1000) => Math.floor((epochSeconds - DAY_0) / DAY_SECONDS);

// "2547" -> the day it stands for, in YYYY-MM-DD. DAY_0 is local midnight because it is the
// addon's own SCAN_DAY_0 (Constants/Main.lua:14), which the addon renders with local date()
// (Database/Mixin.lua:170); toISOString() would move the day outside Greenwich.
export const dayDate = (day) => {
  const d = new Date((DAY_0 + Number(day) * DAY_SECONDS) * 1000);
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

// Same shape the addon sends money in (Collect.lua's money()).
export const money = (copper) => {
  // Missing is not zero: a price rendered as "0g 0s 0c" when there is none is a wrong number the model repeats.
  const c = typeof copper === 'number' ? Math.round(copper)
    : typeof copper === 'string' && copper.trim() ? Math.round(Number(copper)) : NaN;
  if (!Number.isFinite(c) || c < 0) return null;
  return `${Math.floor(c / 10000)}g ${Math.floor(c / 100) % 100}s ${c % 100}c`;
};

// --- the addon's file -------------------------------------------------------

// Every Auctionator.lua the account left behind, newest first. The account one holds the price
// database; per-character ones are usually empty stubs.
export function sourceFiles(wowDir) {
  const found = [];
  for (const dir of savedVariablesDirs(wowDir)) {
    const file = path.join(dir, SOURCE_FILE);
    try {
      const st = fs.statSync(file);
      if (st.isFile() && st.size > 0 && st.size <= MAX_SOURCE_BYTES) found.push({ file, mtimeMs: st.mtimeMs, size: st.size });
    } catch { /* not here */ }
  }
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs || b.size - a.size);
}

// The suffix number in "gr:<itemId>:<n>" indexes a 1-based Lua array of labels in
// Data_Forever/Suffixes.lua: label n is entry n - 1. Without the file, entries still work as
// "suffix 7" instead of "of the Bear".
export function readSuffixLabels(wowDir) {
  if (!wowDir) return [];
  const addon = path.join(wowDir, 'Interface', 'AddOns', 'Auctionator');
  const dirs = ['Data_Forever'];
  try {
    for (const one of fs.readdirSync(addon)) if (/^Data_/.test(one) && !dirs.includes(one)) dirs.push(one);
  } catch { /* the addon is not installed */ }
  for (const dir of dirs) {
    try {
      const text = fs.readFileSync(path.join(addon, dir, 'Suffixes.lua'), 'latin1');
      const from = text.indexOf('SuffixLabels = {');
      if (from === -1) continue;
      const end = text.indexOf('}', from);
      const labels = [];
      for (const one of text.slice(from, end === -1 ? text.length : end).matchAll(/"([^"\r\n]{1,48})"/g)) {
        labels.push(one[1].trim());
      }
      if (labels.length) return labels.slice(0, 512);
    } catch { /* try the next set of data */ }
  }
  return [];
}

// The bytes of a Lua string literal, WoW's escapes resolved to the exact bytes the game wrote:
// escapes read as Lua reads them (up to three digits, greedy), so output is what Auctionator handed WoW.
function luaString(text, quoteAt) {
  const out = [];
  for (let i = quoteAt + 1; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x5c) { // backslash
      const next = text.charCodeAt(i + 1);
      if (next >= 0x30 && next <= 0x39) {
        let digits = '';
        let j = i + 1;
        while (j < text.length && digits.length < 3 && text.charCodeAt(j) >= 0x30 && text.charCodeAt(j) <= 0x39) {
          digits += text[j]; j++;
        }
        out.push(Number(digits));
        i = j - 1;
      } else if (next === 0x6e) { out.push(10); i++; }
      else if (next === 0x74) { out.push(9); i++; }
      else if (next === 0x72) { out.push(13); i++; }
      else { out.push(next); i++; }
    } else if (code === 0x22) { // the closing quote
      return { bytes: Buffer.from(out), end: i };
    } else out.push(code & 0xff);
  }
  return { bytes: Buffer.from(out), end: -1 };
}

// The globals we want, read out of the file as text. Only the price database
// is binary; the rest is plain `["key"] = value`.
export function readSource(file) {
  // One newline up front, so a global starting at the very first byte is found like one mid-file.
  const text = `\n${fs.readFileSync(file, 'latin1')}`;
  const out = { file, dbVersion: null, realms: [], vendors: {}, scannedAt: null, priceDatabaseOff: false };
  // WoW writes CRLF. A global ends at the next newline, searched after its own header: searching
  // from the header's second character would find this header again.
  const region = (name) => {
    const from = new RegExp(`\r?\n${name} = \{`).exec(text);
    if (!from) return null;
    const until = new RegExp('\r?\nAUCTIONATOR_', 'g');
    until.lastIndex = from.index + from[0].length;
    const end = until.exec(text);
    return text.slice(from.index, end ? end.index : text.length);
  };

  const db = region('AUCTIONATOR_PRICE_DATABASE');
  if (db) {
    const version = /"__dbversion"\]\s*=\s*(\d+)/.exec(db);
    out.dbVersion = version ? Number(version[1]) : null;
    const key = /\["([^"]+)"\]\s*=\s*"/g;
    for (let m = key.exec(db); m; m = key.exec(db)) {
      const literal = luaString(db, m.index + m[0].length - 1);
      if (m[1] !== '__dbversion') out.realms.push({ key: m[1], bytes: literal.bytes });
    }
  }
  const vendors = region('AUCTIONATOR_VENDOR_PRICE_CACHE');
  if (vendors) {
    for (const m of vendors.matchAll(/\["(\d+)"\]\s*=\s*([0-9.]+)/g)) {
      const price = Math.round(Number(m[2]));
      if (Number.isFinite(price) && price >= 0 && price < 1e9) out.vendors[m[1]] = price;
    }
  }
  const state = region('AUCTIONATOR_SAVEDVARS');
  if (state) {
    const seen = /TimeOfLastBrowseScan"\]\s*=\s*(\d+)/.exec(state);
    if (seen) out.scannedAt = Number(seen[1]);
  }
  // The flag lives with the addon's own settings, and SavedVariables writes its globals
  // in no guaranteed order: checking the region, and only the whole file when that
  // global is missing, is what keeps the switch found wherever the game put it.
  out.priceDatabaseOff = /\["no_price_database"\]\s*=\s*true/.test(state ?? text);
  return out;
}

// --- the realm document -----------------------------------------------------

// Two key shapes, from the addon's own DBKeyFromLink.lua: gear under "gr:<itemId>:<suffix>" (the
// suffix indexes the label list in Data_Forever/Suffixes.lua) AND under the bare item id, so one
// item is usually several records; everything else lives under the bare id. "version" and
// "suffixes" are the map's bookkeeping and hold no prices.
const GR_KEY = /^gr:(\d+):(\d+)$/;
const ID_KEY = /^\d+$/;

// A key is a short string and a record is four small day maps: anything needing more room is not
// one, and the reader says so at once instead of following a length the file cannot back up.
const KEY_BUDGET = { maxDepth: 2, maxEntries: 64 };
const RECORD_BUDGET = { maxDepth: 6, maxEntries: 4000 };
// How far to look for the next entry once one has failed to read.
const RESYNC_WINDOW = 65536;

const asText = (value) => (Buffer.isBuffer(value) ? value.toString('latin1') : String(value));

// Where the entries resume after a failed read: the next byte opening a string that reads as a key
// followed by something that reads as a record. Only reached when the walk went wrong.
function resync(buf, from) {
  const limit = Math.min(buf.length, from + RESYNC_WINDOW);
  for (let i = from; i < limit; i++) {
    const major = buf[i] >> 5;
    if (major !== 2 && major !== 3) continue; // keys are strings
    try {
      const key = decodeCbor(buf, i, KEY_BUDGET);
      const name = asText(key.value);
      if (!GR_KEY.test(name) && !ID_KEY.test(name)) continue;
      decodeCbor(buf, key.at, RECORD_BUDGET);
      return i;
    } catch { /* not a resumption point: keep looking */ }
  }
  return -1;
}

// The day maps come as objects keyed by the day, and an empty Lua table comes
// back as an empty array: both mean "no days".
const dayMap = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const daysOf = (...maps) => Object.keys(Object.assign({}, ...maps)).map(Number).filter(Number.isFinite).sort((a, b) => a - b);

// One record: { l, h, a, m } -> one price entry: the price, how many were on sale the day it last
// saw them, and how many days ago. The day maps are read only to find that last day: keeping and
// merging them across an item's records used to sum twenty suffixes into one phantom "24 up".
function record(raw, today) {
  // Some versions keep a record as a CBOR document of its own inside the map.
  if (Buffer.isBuffer(raw)) {
    try { raw = decodeCbor(raw, 0, RECORD_BUDGET).value; } catch { return null; }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const l = dayMap(raw.l);
  const h = dayMap(raw.h);
  const a = dayMap(raw.a);
  const days = daysOf(l, h, a);
  if (!days.length && typeof raw.m !== 'number') return null;
  const last = days[days.length - 1];
  const low = Number(l[last] ?? h[last] ?? raw.m);
  const price = typeof raw.m === 'number' && Number.isFinite(raw.m) && raw.m > 0 ? raw.m : low;
  if (!Number.isFinite(price) || price <= 0) return null;
  return {
    price,
    available: Number(a[last]) || null,
    ageDays: Number.isFinite(last) ? today - last : null,
  };
}

// Folds one record into its item's list of entries as written: the summary and a suffix's price
// are two different facts (file header: nothing is chosen, averaged or merged here).
function addRecord(found, itemId, suffix, one) {
  let at = found.get(itemId);
  if (!at) found.set(itemId, (at = []));
  const entry = { suffix, price: one.price, available: one.available, ageDays: one.ageDays };
  // One document holds each key once, so a second one for the same suffix means a
  // file that was concatenated: keep the fresher rather than quoting it twice.
  const twice = at.findIndex((row) => row.suffix === suffix);
  if (twice >= 0) {
    if ((entry.ageDays ?? 9999) <= (at[twice].ageDays ?? 9999)) at[twice] = entry;
    return;
  }
  at.push(entry);
}

// The item's entries, cheapest first; the addon's own summary (the bare id, suffix null) takes
// its place in that order like any other price. Items are dropped whole, never part of one.
function flatten(list) {
  if (!list.length) return null;
  return { entries: list.slice().sort((a, b) => a.price - b.price) };
}

// Decodes a realm document into { itemId: { entries: [record, …] } }. The map says how many
// entries it holds, so the walk runs that many times and an unknown key costs one entry, not the
// file; a failed record is counted and the walk resumes at the next — a partial market is worth
// far more than none.
export function parseRealm(bytes, today = scanDay()) {
  const found = new Map();
  let parsed = 0;
  let skipped = 0;
  let meta = 0;
  let at;
  let entries;
  try {
    const head = containerInfo(bytes, 0);
    entries = Math.min(head.entries, MAX_RECORDS);
    at = head.at;
  } catch {
    return { items: {}, parsed: 0, skipped: 0, meta: 0 };
  }
  for (let i = 0; i < entries && at < bytes.length; i++) {
    const from = at;
    try {
      const key = decodeCbor(bytes, at, KEY_BUDGET);
      const value = decodeCbor(bytes, key.at, RECORD_BUDGET);
      at = value.at > from ? value.at : from + 1; // always forward, whatever the bytes said
      const name = asText(key.value);
      const gr = GR_KEY.exec(name);
      let id;
      let suffix = null;
      if (gr) { id = Number(gr[1]); suffix = Number(gr[2]); }
      else if (ID_KEY.test(name)) id = Number(name);
      else { meta++; continue; } // "version", "suffixes": the map's own business
      if (!Number.isSafeInteger(id) || id <= 0) { meta++; continue; }
      if (suffix !== null && !Number.isSafeInteger(suffix)) { meta++; continue; }
      const one = record(value.value, today);
      if (one) { addRecord(found, id, suffix, one); parsed++; }
      else skipped++;
    } catch {
      skipped++;
      const next = resync(bytes, from + 1);
      if (next === -1) break;
      at = next;
    }
  }
  const items = {};
  for (const [id, entry] of found) {
    const one = flatten(entry);
    if (one) items[id] = one;
  }
  return { items, parsed, skipped, meta };
}

// --- the store on disk ------------------------------------------------------

const storeDir = (dataDir) => path.join(dataDir, 'prices');
const storeFile = (dataDir) => path.join(storeDir(dataDir), 'auction-house.json');
const namesFile = (dataDir) => path.join(storeDir(dataDir), 'item-names.json');
const noteFile = (dataDir) => path.join(storeDir(dataDir), 'note.json');

// Why there is no store, left next to it so the MCP child, which only has the data folder,
// gives get_prices the same reason the app had.
function writeNote(dataDir, note) {
  writeFileAtomic(noteFile(dataDir), JSON.stringify({ note, at: new Date().toISOString() }));
}

function readNote(dataDir) {
  try {
    const note = JSON.parse(fs.readFileSync(noteFile(dataDir), 'utf8')).note;
    return typeof note === 'string' ? note : null;
  } catch {
    return null;
  }
}

function clearNote(dataDir) {
  try { fs.rmSync(noteFile(dataDir), { force: true }); } catch { /* locked or gone */ }
}

function writeFileAtomic(file, content) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
}

// Builds the store from the addon's file. Returns { store } when one was built; otherwise
// { store: null, note }, where note names the situation for get_prices: "not-installed", "off",
// "mismatch:<version>" (nothing parsed), "unreadable" (realm documents that did not parse)
// or "empty". See pricesNoteText.
export function ingest({ wowDir, dataDir, log = () => {}, now = Date.now() }) {
  const sources = sourceFiles(wowDir);
  let failure = sources.length ? null : { note: 'not-installed' };
  for (const source of sources) {
    const out = ingestFile(source, { wowDir, dataDir, log, now });
    if (out.store) {
      clearNote(dataDir);
      return { store: out.store };
    }
    if (out.note && !failure) { failure = out; if (out.log) log(out.log); }
  }
  const note = failure ? failure.note : 'empty';
  writeNote(dataDir, note);
  return { store: null, note };
}

// One SavedVariables file: the account's holds the price database, per-character ones are usually
// stubs. A database from another Auctionator version is still parsed (the CBOR walk resyncs, and
// the store carries the observed dbVersion so answers say the versions differ); a failure is only
// when nothing parses.
function ingestFile(source, { wowDir, dataDir, log = () => {}, now }) {
  const read = readSource(source.file);
  if (read.dbVersion === null && !read.realms.length) return { store: null };
  if (read.priceDatabaseOff) {
    return { store: null, note: 'off', log: 'Auctionator has its price database switched off: no auction house data to read.' };
  }
  if (!read.realms.length) return { store: null };
  const mismatch = read.dbVersion !== PRICE_DB_VERSION;
  const today = scanDay(now / 1000);
  const realms = {};
  let records = 0;
  let unread = 0;
  for (const realm of read.realms) {
    const one = parseRealm(realm.bytes, today);
    const count = Object.keys(one.items).length;
    if (!count) continue;
    realms[realm.key] = { count, items: one.items, scanned: one.parsed, unread: one.skipped };
    records += one.parsed;
    unread += one.skipped;
  }
  if (!Object.keys(realms).length) {
    if (mismatch) {
      const seen = read.dbVersion ?? '?';
      return {
        store: null,
        note: `mismatch:${seen}`,
        log: `Auctionator's price database is version ${seen}, this app reads ${PRICE_DB_VERSION}, and none of it parsed: no auction house data.`,
      };
    }
    if (!read.realms.length) return { store: null };
    const n = read.realms.length;
    return {
      store: null,
      note: 'unreadable',
      log: `Auctionator's price database holds ${n} realm document${n === 1 ? '' : 's'} and this app parsed none of them: no auction house data.`,
    };
  }
  const store = {
    v: 2,
    source: path.basename(source.file),
    // Rounded once, here: this number is compared against the file's own mtime.
    sourceMtimeMs: Math.round(source.mtimeMs),
    importedAt: new Date(now).toISOString(),
    scannedAt: read.scannedAt ? dayDate(scanDay(read.scannedAt)) : null,
    // Only set when it differs from PRICE_DB_VERSION: answers then carry the mismatch note.
    ...(mismatch ? { dbVersion: read.dbVersion } : {}),
    suffixes: readSuffixLabels(wowDir),
    realms,
    vendors: read.vendors,
  };
  writeFileAtomic(storeFile(dataDir), JSON.stringify(store));
  const where = Object.entries(realms).map(([key, one]) => `"${key}" (${one.count} items)`).join(', ');
  log(`Auction house: ${where}${store.scannedAt ? `, last scan ${store.scannedAt}` : ''} · vendor prices for ${Object.keys(read.vendors).length} items` +
    `${mismatch ? ` · its price database is version ${read.dbVersion}, this app reads ${PRICE_DB_VERSION}` : ''}` +
    `${unread ? ` · ${unread} of ${records + unread} price records in a format this app does not read` : ''}.`);
  return { store };
}

let cache = { store: null, note: null, checked: 0 };

// The store for this question. The addon only writes its file on a reload or logout, so the
// re-read runs on a timer: inside that window, while the source file is untouched, a question costs
// a dictionary lookup and no file reads. No store: { pricesNote } names why (see pricesNoteText).
// Never throws: an unreadable file means no extra data, not a failed question.
export function loadPrices({ wowDir, dataDir, log = () => {}, now = Date.now() }) {
  try {
    if (!wowDir) return null;
    // The window holds for a missing store too: re-walking SavedVariables and rewriting the
    // note on every question is waste when the answer is the same for five minutes.
    if ((cache.store || cache.note) && now - cache.checked < RECHECK_MS) {
      return cache.store ? withNames(cache.store, dataDir) : { pricesNote: cache.note };
    }
    cache.checked = now;
    const sources = sourceFiles(wowDir);
    // The store names the file it came from: while that file is still there with the same
    // date, the store is current, and per-character stubs changing their dates cost a stat.
    const current = cache.store && sources.some((one) =>
      Math.round(one.mtimeMs) === cache.store.sourceMtimeMs && path.basename(one.file) === cache.store.source);
    if (current) return withNames(cache.store, dataDir);
    const stored = readStore(dataDir);
    const onDisk = stored && sources.some((one) =>
      Math.round(one.mtimeMs) === stored.sourceMtimeMs && path.basename(one.file) === stored.source);
    if (onDisk) {
      cache = { store: stored, note: null, checked: now };
      return withNames(cache.store, dataDir);
    }
    const out = ingest({ wowDir, dataDir, log, now });
    cache = { store: out.store, note: out.store ? null : out.note, checked: now };
    return cache.store ? withNames(cache.store, dataDir) : { pricesNote: cache.note };
  } catch (e) {
    log(`Auction house data could not be read: ${String(e?.message || e).slice(0, 200)}`);
    cache = { store: null, note: null, checked: now };
    return null;
  }
}

// The store this app wrote, or null. A store from another app version is treated as absent, not
// guessed at: v1 kept one price per item with the suffixes folded into it, v2 keeps one entry
// per record the addon wrote.
export function readStore(dataDir) {
  try {
    const store = JSON.parse(fs.readFileSync(storeFile(dataDir), 'utf8'));
    return store && store.v === 2 ? store : null;
  } catch {
    return null;
  }
}

// The store on disk with the item names, from this app's data folder only; the MCP child serves
// the same tool from the same files (see mcp.js). Without a store, { pricesNote } if a reason was left behind.
export function openStore(dataDir) {
  // The note first: its very presence says the last ingest failed, so any
  // store still on disk behind it is stale and the app would not serve it.
  const note = readNote(dataDir);
  if (note) return { pricesNote: note };
  const store = readStore(dataDir);
  return store ? withNames(store, dataDir) : null;
}

// The model-facing sentence for each reason a store can be missing (the notes ingest leaves).
// Lives with the notes so both sides of the tool say the same.
export function pricesNoteText(note) {
  if (note === 'not-installed') {
    return 'auction house prices: Auctionator is not installed on this computer, so there is no price database to read. The player can use Auctionator in game for live prices.';
  }
  if (note === 'off') {
    return "auction house prices: Auctionator's price database is switched off, so there is nothing to read here. The player can switch it back on in Auctionator's settings, or use it in game for live prices.";
  }
  if (note === 'empty') {
    return 'auction house prices: Auctionator is installed but has saved no prices yet: its database is only written when the player reloads the interface or logs out. Ask them to browse something with Auctionator, reload, then ask again.';
  }
  if (note === 'unreadable') {
    return 'auction house prices: Auctionator has saved a price database, but none of it was in a shape this app could parse, so there is nothing to read. This is a fault here, not an empty market; the player can use Auctionator in game for live prices.';
  }
  if (typeof note === 'string' && note.startsWith('mismatch')) {
    const seen = note.split(':')[1] || '?';
    return `auction house prices: Auctionator's price database is version ${seen} and this app reads version ${PRICE_DB_VERSION}: none of it parsed. The player can use Auctionator in game for live prices.`;
  }
  return 'auction house prices: no price database on this computer: Auctionator is not installed, its price database is switched off, or it has not saved since it was installed; it only writes on a reload or logout. The player can use Auctionator in game for live prices.';
}

// --- item names -------------------------------------------------------------

// The addon's database is keyed by item id alone. Names come from three places,
// merged here: what each question carries (learned below, one item at a time),
// what earlier questions showed, and this player's own install (installNames).
let names = { map: null, dirty: false, flushed: 0 };

function loadNames(dataDir) {
  if (!names.map) {
    try {
      names.map = JSON.parse(fs.readFileSync(namesFile(dataDir), 'utf8'));
    } catch {
      names.map = {};
    }
  }
  return names.map;
}

// The install's own names: prefers unified game-data.sqlite when present,
// falling back to the legacy install-item-names.json cache.
const installNames = (dataDir) => readGameDbItemNames(dataDir) ?? readItemIndex(dataDir)?.names ?? {};

const withNames = (store, dataDir) => ({ ...store, names: loadNames(dataDir), catalog: installNames(dataDir) });

export function nameCount(dataDir) {
  return Object.keys(loadNames(dataDir)).length;
}

// The {itemId: name} pairs in one question's data: bags, bank, gear, linked items, an open
// auction house window, quest rewards. Pure, so the tool can use the names this very question
// carries as well as remembered ones (see context-tools.js).
export function contextNames(context) {
  return walk(context, 0);
}

// Any object in the question's data that pairs an item id with a clean name counts.
export function rememberNames(context, { dataDir, now = Date.now() } = {}) {
  try {
    const map = loadNames(dataDir);
    const seen = contextNames(context);
    let changed = 0;
    for (const [id, name] of seen) {
      if (map[id] !== name) { map[id] = name; changed++; }
    }
    names.dirty = names.dirty || changed > 0;
    if (names.dirty && now - names.flushed >= NAME_FLUSH_MS) flushNames(dataDir, now);
    return changed;
  } catch {
    return 0;
  }
}

export function flushNames(dataDir = null, now = Date.now()) {
  if (!dataDir || !names.dirty) return false;
  writeFileAtomic(namesFile(dataDir), JSON.stringify(names.map || {}));
  names.dirty = false;
  names.flushed = now;
  return true;
}

function walk(value, depth, into = new Map()) {
  if (depth > 8 || !value || typeof value !== 'object') return into;
  if (Array.isArray(value)) {
    for (const one of value) walk(one, depth + 1, into);
    return into;
  }
  // Only an item id counts: a bare `id` in the same question is a quest, spell or
  // achievement id, and mapping that to an item name would teach a wrong pairing.
  const id = Number(value.itemId ?? value.itemID);
  const name = typeof value.name === 'string' ? cleanName(value.name) : null;
  if (Number.isInteger(id) && id > 0 && name && !into.has(id)) into.set(id, name);
  for (const one of Object.values(value)) walk(one, depth + 1, into);
  return into;
}

// --- serving ----------------------------------------------------------------

// Realms by the name the player would say, biggest first.
export const realmNames = (store) => Object.entries(store?.realms || {})
  .sort((a, b) => b[1].count - a[1].count)
  .map(([key, value]) => ({ key, count: value.count }));

export function pickRealm(store, wanted) {
  const realms = realmNames(store);
  if (!realms.length) return null;
  if (wanted) {
    const q = normalizeText(String(wanted));
    const hit = realms.find((r) => normalizeText(r.key) === q) || realms.find((r) => normalizeText(r.key).includes(q));
    if (hit) return hit.key;
  }
  return realms[0].key;
}
// --- answering get_prices -----------------------------------------------------

// An answer is a table for a model to read, not a price for this file to choose: no headline
// price, average, trend or "cheapest recent variant" — the file header says why. Every entry the
// addon holds for the matched items, cheapest first.
const MAX_ITEMS = 20;
const DEFAULT_ITEMS = 10;
// A broad word is big, and wide gear items carry dozens of entries each, so this cap drops whole
// items and never part of one: what the model quotes is always a complete item, and `matched`
// against `returned` says how much was left out.
const MAX_ENTRIES = 250;

const cleanLimit = (value) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n > 0 ? Math.min(MAX_ITEMS, n) : DEFAULT_ITEMS;
};

const seenText = (ageDays) => (ageDays === null || ageDays === undefined
  ? 'unknown when'
  : ageDays <= 0 ? 'today' : `${ageDays} day${ageDays === 1 ? '' : 's'} ago`);

// The name this item gets in the answer, never one carrying a stat suffix (see the file header).
// Names often arrive as they were on screen — "Gryphon Mail Pauldrons of the Tiger" — so a trailing
// suffix label is split off, unless this player's own game calls this very id by the longer string
// ("Scroll of Strength" is an item, not an item plus a suffix).
function itemName(raw, own, tails) {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name || name === own) return name;
  for (const one of tails) {
    const at = name.toLowerCase().lastIndexOf(one.want);
    if (at > 0 && at + one.want.length === name.length) return name.slice(0, at).trim();
  }
  return name;
}

// One item's rows. `suffix: null` is the addon's own summary for the item across all its
// suffixes; a named suffix is one specific item. Two label-list numbers can share a label, so a
// repeated label carries its number to keep two prices apart.
function itemRow(id, item, name, labels, vendors) {
  const entries = Array.isArray(item.entries) ? item.entries : [];
  const times = new Map();
  for (const one of entries) {
    const label = one.suffix === null ? null : labels[one.suffix - 1] || `suffix ${one.suffix}`;
    if (label) times.set(label, (times.get(label) ?? 0) + 1);
  }
  const out = { id, itemId: id, name };
  if (vendors[id]) out.vendorPrice = money(vendors[id]);
  out.entries = entries.map((one) => {
    const row = {};
    if (one.suffix !== null) {
      const label = labels[one.suffix - 1] || `suffix ${one.suffix}`;
      row.suffix = times.get(label) > 1 ? `${label} (#${one.suffix})` : label;
    } else row.suffix = null;
    row.price = money(one.price);
    row.copper = one.price;
    if (one.available) row.available = one.available;
    row.seen = seenText(one.ageDays);
    return row;
  });
  return out;
}

// The tool's whole job in one function: answer with everything there is for the items that
// matched, and say what it could not do rather than stay silent — the model must answer the
// player either way.
export function lookup(store, params = {}, options = {}) {
  const key = pickRealm(store, params.realm);
  const out = {
    realm: key,
    realms: realmNames(store).map((one) => `${one.key} (${one.count} items)`),
    lastScan: store?.scannedAt ?? null,
    matched: 0,
    returned: 0,
    entriesReturned: 0,
    prices: [],
  };
  // A store ingested from an Auctionator version this app does not know: the
  // prices are the ones that parsed, and the answer says the versions differ.
  if (store?.dbVersion && store.dbVersion !== PRICE_DB_VERSION) {
    out.dbVersion = store.dbVersion;
    out.versionNote = `The price database comes from Auctionator version ${store.dbVersion}; this app reads version ${PRICE_DB_VERSION}. Everything it could parse is here and some records may be missing.`;
  }
  const realm = key ? store?.realms?.[key] : null;
  if (!realm) {
    out.note = 'No auction house data on this computer: Auctionator is not installed, is switched off, or has not saved a scan since it was installed.';
    return out;
  }
  const labels = Array.isArray(store.suffixes) ? store.suffixes : [];
  // Three places a name can come from, best first: what this question carries (the item is on the
  // screen this second), what this player has shown before, and this player's own game files (what
  // lets a first-day install name items). Each names the item, never a suffix: see itemName.
  const fresh = params.known && typeof params.known === 'object' ? params.known : {};
  const learned = store.names || {};
  const book = options.catalog && typeof options.catalog === 'object'
    ? options.catalog
    : store.catalog && typeof store.catalog === 'object' ? store.catalog : {};
  // A name is looked up hundreds of times per answer (match, sort, print), each ending in a
  // scan of the suffix labels: prepare the labels once and memoize the name per item.
  const tails = labels.filter(Boolean).map((label) => ({ label, want: ` ${label}`.toLowerCase() }));
  const nameMemo = new Map();
  const nameOf = (id) => {
    let name = nameMemo.get(id);
    if (name === undefined) {
      name = itemName(fresh[id] ?? learned[id] ?? book[id], book[id], tails);
      nameMemo.set(id, name);
    }
    return name;
  };
  const vendors = store.vendors || {};
  const limit = cleanLimit(params.limit);
  const items = realm.items;

  const ids = (Array.isArray(params.itemIds) ? params.itemIds : [params.itemIds])
    .map((one) => Number(one)).filter((one) => Number.isSafeInteger(one) && one > 0);
  const q = normalizeText(String(params.query ?? '')).trim();

  // Which items this answer is about: the ids passed, in order, or everything whose name
  // contains what was typed. Tried only when no name matched at all: the words typed
  // containing the item's name, for the player repeating a whole tooltip, suffix included.
  let matched = [];
  if (ids.length) {
    const misses = [];
    for (const id of ids) {
      if (items[id]) matched.push({ id, rank: 0 });
      else misses.push(id);
    }
    // Named ids: ones this database has no record for are said out loud, not replaced by a near miss.
    if (misses.length) out.notInDatabase = misses.map((id) => (nameOf(id) ? `${id} (${nameOf(id)})` : String(id)));
  } else if (q) {
    for (const id of Object.keys(items)) {
      const name = nameOf(Number(id));
      if (typeof name !== 'string' || !name) continue;
      const flat = normalizeText(name).trim();
      if (flat.includes(q)) matched.push({ id: Number(id), rank: 0 });
      else if (q.includes(flat)) matched.push({ id: Number(id), rank: 1 });
    }
    // The name the player typed is the one they mean: a name containing their words outranks
    // their words containing the name; within each, the shorter name wins.
    matched.sort((a, b) => a.rank - b.rank
      || normalizeText(nameOf(a.id)).length - normalizeText(nameOf(b.id)).length
      || nameOf(a.id).localeCompare(nameOf(b.id)));
  } else {
    out.note = 'get_prices: say what to look for, e.g. "Flask of Supreme Mana", or pass item ids.';
    return out;
  }

  // "The market has nothing" and "this app cannot read the name" are different sentences and
  // must stay different: the first is a fact about the server, the second a fact about us.
  out.matched = matched.length;
  if (!matched.length) {
    // The line between "nothing is called that" and "nothing could have been found":
    // how many priced items a name could have found at all.
    const named = Object.keys(items).reduce((n, id) => (nameOf(Number(id)) ? n + 1 : n), 0);
    const asked = String(params.query || '').slice(0, 60);
    out.note = params.query && !ids.length
      ? named
        ? `Nothing priced in "${key}" is called anything like "${asked}". ${realm.count.toLocaleString('en-US')} items are priced there, ${named.toLocaleString('en-US')} of them by name; the item the player means may be an unnamed one, so this is not proof of an empty market. Try a shorter word, ask them to shift-click the item, or pass itemIds.`
        : `No match for "${asked}", and this app cannot name any of the ${realm.count} priced items in "${key}": it could not read the names from this player's own game files and has been shown nothing yet — a fault here, not an empty market. Ask them to shift-click the item, or pass itemIds.`
      : `Nothing in "${key}" matches those item ids: this database has no record for them (${realm.count.toLocaleString('en-US')} items priced, ${named.toLocaleString('en-US')} of them known by name).`;
    // An auction suffix is a stat line, not an item: naming only a suffix is unanswerable, so it
    // says so with the count and how to ask again, rather than show ten random matches.
    if (q && !ids.length) {
      const suffixed = Object.keys(items).filter((id) => (items[id].entries ?? []).some((one) => one.suffix !== null
        && normalizeText(labels[one.suffix - 1] || '').trim().includes(q))).length;
      if (suffixed) {
        out.note = `${out.note} ${suffixed.toLocaleString('en-US')} priced ${suffixed === 1 ? 'item has' : 'items have'} a suffix matching "${asked}", and a suffix is not an item: name the item too (e.g. "Gryphon Mail Pauldrons of the Tiger") to get that suffix's price among its entries.`;
      }
    }
    return out;
  }

  // Items are taken whole, in match order, so a search gives the same items every time rather than
  // a set that shuffles with the market; a cap drops the last whole items, so the cheapest and
  // dearest entry of any quoted item are both always there.
  const shown = [];
  let entries = 0;
  for (const one of matched) {
    const item = items[one.id];
    const count = (item.entries ?? []).length;
    if (!count) continue; // an item with no entries is not a price: it does not appear
    if (shown.length >= limit || (shown.length && entries + count > MAX_ENTRIES)) break;
    shown.push(one.id);
    entries += count;
  }
  out.returned = shown.length;
  out.entriesReturned = entries;
  out.prices = shown.map((id) => itemRow(id, items[id], nameOf(id) || `item ${id} (this install could not name it)`, labels, vendors));
  if (shown.length < matched.length) {
    out.more = `Only ${shown.length} of the ${matched.length} matching items are here (${entries} prices): this is not everything the auction house has. Narrow the words, or raise limit to at most ${MAX_ITEMS}.`;
  }
  if (out.prices.some((one) => String(one.name).startsWith('item '))) {
    out.nameNote = 'Names come from this install and from items this character has had in hand, so an item can be priced and still be unnamed here.';
  }
  return out;
}

// Fast uncapped batch price summary for joined tools (inspect_items, find_recipes).
// Preserves suffix distinctions without hitting lookup()'s 20-item / 250-entry display caps.
export function summarizePrices(store, itemIds, { realm } = {}) {
  const out = new Map();
  if (!store || !Array.isArray(itemIds) || !itemIds.length) return out;
  const key = pickRealm(store, realm);
  const realmData = key ? store?.realms?.[key] : null;
  if (!realmData?.items) return out;
  const seenIds = new Set();
  for (const rawId of itemIds) {
    const id = Number(rawId);
    if (!Number.isSafeInteger(id) || id <= 0 || seenIds.has(id)) continue;
    seenIds.add(id);
    const rec = realmData.items[id];
    const entries = Array.isArray(rec?.entries) ? rec.entries : [];
    if (!entries.length) continue;
    const summaryEntry = entries.find((e) => e.suffix === null) || null;
    const hasSuffixes = entries.some((e) => e.suffix !== null);
    if (hasSuffixes) {
      out.set(id, {
        realm: key,
        ...(summaryEntry ? {
          price: money(summaryEntry.price),
          ...(summaryEntry.available ? { available: summaryEntry.available } : {}),
          seen: seenText(summaryEntry.ageDays),
        } : {}),
        cheapestSuffix: money(entries[0].price),
        suffixVariants: entries.length,
      });
    } else {
      out.set(id, {
        realm: key,
        price: money(entries[0].price),
        ...(entries[0].available ? { available: entries[0].available } : {}),
        seen: seenText(entries[0].ageDays),
      });
    }
  }
  return out;
}
