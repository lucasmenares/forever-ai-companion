// A structural and field-level reader for WDC5 table files (`.db2`) plus inline
// hotfix payloads (`DBCache.bin`).
//
// Supports both sparse tables (`FLAG_SPARSE`, e.g. `ItemSparse.db2`, `Spell.db2`)
// and fixed-size / bitpacked tables (`Item.db2`, `SpellReagents.db2`,
// `SkillLineAbility.db2`, `SpellEffect.db2`, `SpellName.db2`, `AreaTable.db2`,
// etc.), including all WDC5 column compression modes (raw, bitpacked unsigned/
// signed, common data, pallet, pallet array), copy tables, string tables,
// parent-relation lookups, and key-locked sections.
//
// Fork-specific layout details (measured on WoW Forever 1.60.1):
//   * 128-byte schema name ("WOWSTATIC_1_60_1_71619") sits between the magic/
//     schemaVersion and the standard header counts;
//   * key-locked sections arrive zero-filled with their ids in `lockedIds` and
//     are counted rather than silently dropped.

export const FLAG_SPARSE = 0x1;
export const FLAG_SECONDARY_KEY = 0x2;
export const FLAG_INDEX = 0x4;

// Column compression modes in WDC5.
export const COMP_NONE = 0;
export const COMP_BITPACKED = 1;
export const COMP_COMMON = 2;
export const COMP_PALLET = 3;
export const COMP_PALLET_ARRAY = 4;
export const COMP_BITPACKED_SIGNED = 5;

class Cursor {
  constructor(buf, pos = 0) { this.buf = buf; this.pos = pos; }
  need(n) {
    if (n < 0 || this.pos + n > this.buf.length) {
      throw new Error(`EOF: need ${n} at ${this.pos}, file ${this.buf.length}`);
    }
    const b = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return b;
  }

  u16() { return this.need(2).readUInt16LE(0); }
  i16() { return this.need(2).readInt16LE(0); }
  u32() { return this.need(4).readUInt32LE(0); }
  i32() { return this.need(4).readInt32LE(0); }
  u64() { return this.need(8).readBigUInt64LE(0); }
}

const isZeroBytes = (b) => b.every((one) => one === 0);
const isZeroInts = (v) => v.every((one) => one === 0);

// Reads up to 32 unsigned bits starting at `bitOffset` in little-endian byte order.
export function readBitsU32(buf, bitOffset, bitWidth) {
  if (bitWidth <= 0) return 0;
  const byteOff = bitOffset >>> 3;
  const bitShift = bitOffset & 7;
  // Need enough bytes to cover bitShift + bitWidth bits (up to 5 bytes for 32 bits).
  let lo = 0n;
  const bytesNeeded = ((bitShift + bitWidth + 7) >>> 3);
  for (let i = 0; i < bytesNeeded && byteOff + i < buf.length; i++) {
    lo |= BigInt(buf[byteOff + i]) << BigInt(i * 8);
  }
  const mask = (1n << BigInt(bitWidth)) - 1n;
  return Number((lo >> BigInt(bitShift)) & mask);
}

export function signExtend(val, bits) {
  if (bits <= 0 || bits >= 32) return val | 0;
  const signBit = 1 << (bits - 1);
  return (val & signBit) ? (val | (~0 << bits)) : val;
}

// Reads a WDC5 table's header, side tables (pallets + common data), locked-id
// lists, and every section's rows (sparse or fixed-size). Copy-table entries
// are materialized as rows pointing to their source row's bytes with the new id.
export function readTable(buffer, { label = 'table' } = {}) {
  if (buffer.length < 204) throw new Error(`${label}: ${buffer.length} bytes is shorter than a WDC5 header`);
  if (buffer.toString('latin1', 0, 4) !== 'WDC5') {
    throw new Error(`${label}: not a WDC5 table (starts ${JSON.stringify(buffer.toString('latin1', 0, 4))})`);
  }
  const c = new Cursor(buffer, 4);
  const t = { label, buffer };

  t.schemaVersion = c.u32();
  t.schema = buffer.toString('latin1', 8, 136).replace(/\x00+$/, '');
  c.need(128);

  t.recordCount = c.i32();
  t.fieldCount = c.i32();
  t.recordSize = c.i32();
  t.stringTableSize = c.i32();
  t.tableHash = c.u32();
  t.layoutHash = c.u32();
  t.minId = c.i32();
  t.maxId = c.i32();
  t.locale = c.i32();
  t.flags = c.u16();
  t.idFieldIndex = c.u16();
  t.totalFieldCount = c.i32();
  t.packedDataOffset = c.i32();
  t.lookupColumnCount = c.i32();
  const columnMetaDataSize = c.i32();
  const commonDataSize = c.i32();
  const palletDataSize = c.i32();
  const sectionsCount = c.i32();

  if (columnMetaDataSize !== t.fieldCount * 24) {
    throw new Error(`${label}: column metadata says ${columnMetaDataSize} bytes for ${t.fieldCount} columns, which is not ${t.fieldCount * 24}`);
  }

  t.sections = [];
  for (let i = 0; i < sectionsCount; i++) {
    t.sections.push({
      index: i,
      tactKeyLookup: c.u64(),
      fileOffset: c.i32(),
      numRecords: c.i32(),
      stringTableSize: c.i32(),
      offsetRecordsEndOffset: c.i32(),
      indexDataSize: c.i32(),
      parentLookupDataSize: c.i32(),
      offsetMapIdCount: c.i32(),
      copyTableCount: c.i32(),
    });
  }

  t.meta = [];
  for (let i = 0; i < t.fieldCount; i++) t.meta.push({ bits: c.i16(), offset: c.i16() });

  t.columnMeta = [];
  for (let i = 0; i < t.fieldCount; i++) {
    t.columnMeta.push({
      recordOffset: c.u16(),
      size: c.u16(),
      additionalDataSize: c.u32(),
      compressionType: c.u32(),
      a: c.i32(),
      b: c.i32(),
      cc: c.i32(),
      pallet: null,
      common: null,
    });
  }

  // Pallet tables (compressionType 3 & 4): u32 arrays in column order.
  let palletBytesRead = 0;
  for (const cm of t.columnMeta) {
    if (cm.compressionType === COMP_PALLET || cm.compressionType === COMP_PALLET_ARRAY) {
      const raw = c.need(cm.additionalDataSize);
      palletBytesRead += cm.additionalDataSize;
      const arr = new Uint32Array(cm.additionalDataSize >>> 2);
      for (let i = 0; i < arr.length; i++) arr[i] = raw.readUInt32LE(i * 4);
      cm.pallet = arr;
    }
  }
  if (palletBytesRead !== palletDataSize && palletDataSize > 0) {
    throw new Error(`${label}: pallet data size mismatch (${palletBytesRead} vs ${palletDataSize})`);
  }

  // Common data tables (compressionType 2): (id: u32, val: u32) pairs per column.
  let commonBytesRead = 0;
  for (const cm of t.columnMeta) {
    if (cm.compressionType === COMP_COMMON) {
      const raw = c.need(cm.additionalDataSize);
      commonBytesRead += cm.additionalDataSize;
      const map = new Map();
      for (let i = 0; i + 8 <= raw.length; i += 8) {
        map.set(raw.readUInt32LE(i), raw.readUInt32LE(i + 4));
      }
      cm.common = map;
    }
  }
  if (commonBytesRead !== commonDataSize && commonDataSize > 0) {
    throw new Error(`${label}: common data size mismatch (${commonBytesRead} vs ${commonDataSize})`);
  }

  // Locked section id lists.
  t.lockedIds = [];
  for (const s of t.sections) {
    if (s.tactKeyLookup === 0n) continue;
    const n = c.i32();
    const ids = [];
    for (let i = 0; i < n; i++) ids.push(c.i32());
    t.lockedIds.push(ids);
  }

  t.sparse = (t.flags & FLAG_SPARSE) !== 0;
  t.secondaryKey = (t.flags & FLAG_SECONDARY_KEY) !== 0;
  t.hasIndex = (t.flags & FLAG_INDEX) !== 0;

  if (!t.sparse && t.recordSize <= 0 && t.recordCount > 0) {
    throw new Error(`${label}: flags 0x${t.flags.toString(16)}: not a sparse table and recordSize is ${t.recordSize}`);
  }

  if (t.sparse) {
    readSparseSections(t);
  } else {
    readFixedSections(t);
  }

  if (t.baseRowsRead + t.lockedRecords !== t.recordCount) {
    throw new Error(`${label}: ${t.recordCount} rows declared, ${t.baseRowsRead} read and ${t.lockedRecords} locked behind a key the client does not have`);
  }
  return t;
}

function readSparseSections(t) {
  const { buffer } = t;
  t.rows = [];
  t.lockedSections = 0;
  t.lockedRecords = 0;
  t.baseRowsRead = 0;
  let previousRecordCount = 0;

  for (const s of t.sections) {
    if (s.fileOffset < 0 || s.offsetRecordsEndOffset < s.fileOffset || s.offsetRecordsEndOffset > buffer.length) {
      throw new Error(`${t.label}: section ${s.index} claims bytes ${s.fileOffset}..${s.offsetRecordsEndOffset} of a ${buffer.length}-byte file`);
    }
    const data = Buffer.alloc(s.offsetRecordsEndOffset - s.fileOffset + 8);
    buffer.copy(data, 0, s.fileOffset, s.offsetRecordsEndOffset);
    s.data = data;

    if (s.tactKeyLookup !== 0n && isZeroBytes(data)) {
      let completelyZero = true;
      if (s.indexDataSize > 0 || s.copyTableCount > 0) {
        completelyZero = s.offsetRecordsEndOffset + 4 <= buffer.length && buffer.readUInt32LE(s.offsetRecordsEndOffset) === 0;
      } else if (s.offsetMapIdCount > 0) {
        completelyZero = s.offsetRecordsEndOffset + 6 <= buffer.length && buffer.readUInt16LE(s.offsetRecordsEndOffset + 4) === 0;
      }
      if (completelyZero) {
        t.lockedSections++;
        t.lockedRecords += s.numRecords;
        previousRecordCount += s.numRecords;
        continue;
      }
    }

    let pos = s.offsetRecordsEndOffset;
    const need = (n) => {
      if (pos + n > buffer.length) throw new Error(`${t.label}: section ${s.index} runs past the end of the file at ${pos}`);
      const b = buffer.subarray(pos, pos + n);
      pos += n;
      return b;
    };
    const i32 = () => need(4).readInt32LE(0);

    let indexData = [];
    for (let i = 0; i < s.indexDataSize / 4; i++) indexData.push(i32());
    const synthesised = indexData.length > 0 && isZeroInts(indexData);
    if (synthesised) indexData = indexData.map((_, i) => t.minId + previousRecordCount + i);

    const copies = [];
    for (let i = 0; i < s.copyTableCount; i++) copies.push([i32(), i32()]);

    const sparseEntries = [];
    for (let i = 0; i < s.offsetMapIdCount; i++) {
      const at = need(6);
      sparseEntries.push({ offset: at.readUInt32LE(0), size: at.readUInt16LE(4) });
    }

    const readIds = () => {
      const ids = [];
      for (let i = 0; i < s.offsetMapIdCount; i++) ids.push(i32());
      return ids;
    };
    if (s.offsetMapIdCount > 0 && t.secondaryKey) indexData = readIds();

    const refEntries = new Map();
    if (s.parentLookupDataSize > 0) {
      const n = i32();
      pos += 8;
      for (let i = 0; i < n; i++) {
        const id = i32();
        const index = i32();
        refEntries.set(index, id);
      }
    }
    if (s.offsetMapIdCount > 0 && !t.secondaryKey) indexData = readIds();

    let at = 0;
    const byId = new Map();
    for (let i = 0; i < s.numRecords; i++) {
      const entry = sparseEntries[i];
      if (!entry) throw new Error(`${t.label}: section ${s.index} declares ${s.numRecords} rows but its offset map holds ${sparseEntries.length}`);
      const from = at;
      at += entry.size;
      if (at > data.length - 8) throw new Error(`${t.label}: section ${s.index} row ${i} ends at ${at}, past its ${data.length - 8} bytes of data`);
      const id = indexData.length ? indexData[i] ?? -1 : -1;
      const row = {
        id,
        from,
        to: at,
        refId: t.secondaryKey ? (refEntries.get(id) ?? null) : (refEntries.get(i) ?? null),
        recordIndex: i + previousRecordCount,
        section: s.index,
        synthesisedId: synthesised,
      };
      t.rows.push(row);
      byId.set(id, row);
    }
    t.baseRowsRead += s.numRecords;
    for (const [newId, srcId] of copies) {
      const src = byId.get(srcId);
      if (src) t.rows.push({ ...src, id: newId, copiedFrom: srcId });
    }
    previousRecordCount += s.numRecords;
  }
  t.recordCountRead = t.rows.length;
}

function readFixedSections(t) {
  const { buffer } = t;
  t.rows = [];
  t.lockedSections = 0;
  t.lockedRecords = 0;
  t.baseRowsRead = 0;
  const allById = new Map();
  let previousRecordCount = 0;
  let previousStringSize = 0;

  for (const s of t.sections) {
    const recBytes = s.numRecords * t.recordSize;
    const strStart = s.fileOffset + recBytes;
    const strEnd = strStart + s.stringTableSize;
    if (s.fileOffset < 0 || strEnd > buffer.length) {
      throw new Error(`${t.label}: section ${s.index} runs past EOF (${strEnd} > ${buffer.length})`);
    }
    const data = Buffer.alloc(recBytes + 8);
    buffer.copy(data, 0, s.fileOffset, strStart);
    s.data = data;
    s.stringTable = buffer.subarray(strStart, strEnd);
    s.stringTableFileOffset = strStart;
    s.globalStrStart = previousStringSize;
    previousStringSize += s.stringTableSize;

    if (s.tactKeyLookup !== 0n && recBytes > 0 && isZeroBytes(data)) {
      let completelyZero = true;
      if (s.indexDataSize > 0) completelyZero = strEnd + 4 <= buffer.length && buffer.readUInt32LE(strEnd) === 0;
      else if (s.stringTableSize > 0) completelyZero = isZeroBytes(s.stringTable);
      if (completelyZero) {
        t.lockedSections++;
        t.lockedRecords += s.numRecords;
        previousRecordCount += s.numRecords;
        continue;
      }
    }

    let pos = strEnd;
    const need = (n) => {
      if (pos + n > buffer.length) throw new Error(`${t.label}: section ${s.index} trailing tables past EOF at ${pos}`);
      const b = buffer.subarray(pos, pos + n);
      pos += n;
      return b;
    };
    const i32 = () => need(4).readInt32LE(0);

    let indexData = [];
    for (let i = 0; i < s.indexDataSize / 4; i++) indexData.push(i32());
    const synthesised = indexData.length > 0 && isZeroInts(indexData);
    if (synthesised) indexData = indexData.map((_, i) => t.minId + previousRecordCount + i);

    const copies = [];
    for (let i = 0; i < s.copyTableCount; i++) copies.push([i32(), i32()]);

    // Offset map (normally 0 for non-sparse)
    if (s.offsetMapIdCount > 0) need(s.offsetMapIdCount * 6);

    const refEntries = new Map();
    if (s.parentLookupDataSize > 0) {
      const n = i32();
      pos += 8; // minId, maxId
      for (let i = 0; i < n; i++) {
        const parentId = i32();
        const recIdx = i32();
        refEntries.set(recIdx, parentId);
      }
    }

    for (let i = 0; i < s.numRecords; i++) {
      const from = i * t.recordSize;
      const to = from + t.recordSize;
      let id;
      if (indexData.length) {
        id = indexData[i] ?? -1;
      } else {
        id = readFixedColumnScalar(t, s, from, -1, t.idFieldIndex, false);
      }
      const row = {
        id,
        from,
        to,
        refId: refEntries.get(i) ?? null,
        recordIndex: i + previousRecordCount,
        localIndex: i,
        section: s.index,
        synthesisedId: synthesised,
      };
      t.rows.push(row);
      allById.set(id, row);
    }
    t.baseRowsRead += s.numRecords;
    s.copies = copies;
    previousRecordCount += s.numRecords;
  }

  // Copy entries can reference rows from earlier sections too.
  for (const s of t.sections) {
    for (const [newId, srcId] of s.copies || []) {
      const src = allById.get(srcId);
      if (src) {
        const copy = { ...src, id: newId, copiedFrom: srcId };
        t.rows.push(copy);
        allById.set(newId, copy);
      }
    }
  }
  t.recordCountRead = t.rows.length;
}

// The bytes of one row, exactly as much as the table says belongs to it.
export function rowBytes(t, row) {
  const s = t.sections[row.section];
  if (!s?.data || row.from < 0 || row.to > s.data.length || row.to < row.from) return null;
  return s.data.subarray(row.from, row.to);
}

// --- Column decoding for fixed-size WDC5 tables -----------------------------------------------

function readCString(buf, offset) {
  if (offset < 0 || offset >= buf.length) return '';
  const end = buf.indexOf(0, offset);
  return buf.toString('utf8', offset, end < 0 ? buf.length : end);
}

// Reads a single scalar integer/float from column `colIndex` of a fixed-size row.
function readFixedColumnScalar(t, s, rowFrom, rowId, colIndex, signed = false, isFloat = false) {
  const cm = t.columnMeta[colIndex];
  const fm = t.meta[colIndex];
  const rec = s.data;
  if (cm.compressionType === COMP_NONE) {
    const off = rowFrom + (cm.recordOffset >>> 3);
    if (isFloat) return rec.readFloatLE(off);
    const byteWidth = Math.max(1, (32 - fm.bits) >>> 3);
    if (byteWidth === 1) return signed ? rec.readInt8(off) : rec.readUInt8(off);
    if (byteWidth === 2) return signed ? rec.readInt16LE(off) : rec.readUInt16LE(off);
    if (byteWidth === 4) return signed ? rec.readInt32LE(off) : rec.readUInt32LE(off);
    return rec.readUInt32LE(off);
  }
  if (cm.compressionType === COMP_BITPACKED) {
    // COMP_BITPACKED (mode 1) is always unsigned; signed bitpacking is mode 5 (COMP_BITPACKED_SIGNED).
    const val = readBitsU32(rec, rowFrom * 8 + cm.recordOffset, cm.b);
    if (isFloat) {
      const b = Buffer.allocUnsafe(4);
      b.writeUInt32LE(val >>> 0, 0);
      return b.readFloatLE(0);
    }
    return val;
  }
  if (cm.compressionType === COMP_BITPACKED_SIGNED) {
    return signExtend(readBitsU32(rec, rowFrom * 8 + cm.recordOffset, cm.b), cm.b);
  }
  if (cm.compressionType === COMP_COMMON) {
    const hit = cm.common?.get(rowId >>> 0);
    const val = hit !== undefined ? hit : (cm.a >>> 0);
    if (isFloat) {
      const b = Buffer.allocUnsafe(4);
      b.writeUInt32LE(val, 0);
      return b.readFloatLE(0);
    }
    return signed ? (val | 0) : val;
  }
  if (cm.compressionType === COMP_PALLET) {
    const idx = readBitsU32(rec, rowFrom * 8 + cm.recordOffset, cm.b);
    const val = cm.pallet?.[idx] ?? 0;
    if (isFloat) {
      const b = Buffer.allocUnsafe(4);
      b.writeUInt32LE(val, 0);
      return b.readFloatLE(0);
    }
    return signed ? (val | 0) : val;
  }
  return 0;
}

function readFixedColumnArray(t, s, rowFrom, colIndex, count, signed = false, isFloat = false) {
  const cm = t.columnMeta[colIndex];
  const fm = t.meta[colIndex];
  const rec = s.data;
  const out = [];
  if (cm.compressionType === COMP_PALLET_ARRAY) {
    const idx = readBitsU32(rec, rowFrom * 8 + cm.recordOffset, cm.b);
    const stride = cm.cc || count;
    const base = idx * stride;
    for (let k = 0; k < count; k++) {
      const val = cm.pallet?.[base + k] ?? 0;
      if (isFloat) {
        const b = Buffer.allocUnsafe(4);
        b.writeUInt32LE(val, 0);
        out.push(b.readFloatLE(0));
      } else {
        out.push(signed ? (val | 0) : val);
      }
    }
    return out;
  }
  if (cm.compressionType === COMP_NONE) {
    const elemBytes = Math.max(1, (32 - fm.bits) >>> 3);
    const base = rowFrom + (cm.recordOffset >>> 3);
    for (let k = 0; k < count; k++) {
      const off = base + k * elemBytes;
      if (isFloat) out.push(rec.readFloatLE(off));
      else if (elemBytes === 1) out.push(signed ? rec.readInt8(off) : rec.readUInt8(off));
      else if (elemBytes === 2) out.push(signed ? rec.readInt16LE(off) : rec.readUInt16LE(off));
      else out.push(signed ? rec.readInt32LE(off) : rec.readUInt32LE(off));
    }
    return out;
  }
  throw new Error(`${t.label}: unsupported array compressionType ${cm.compressionType} on column ${colIndex}`);
}

// String offset in a fixed-size WDC5 table: relative to the field's position
// in a virtual layout where all sections' records come first (`recordCount *
// recordSize`), followed by all sections' string tables in section order.
function readFixedString(t, s, row, colIndex) {
  const cm = t.columnMeta[colIndex];
  const rel = readFixedColumnScalar(t, s, row.from, row.id, colIndex, true, false);
  if (!rel) return '';
  const fieldByteOffset = cm.recordOffset >>> 3;
  const globalStrOff = (row.recordIndex * t.recordSize + fieldByteOffset + rel) - t.recordCount * t.recordSize;
  if (globalStrOff >= 0) {
    const localOff = globalStrOff - s.globalStrStart;
    if (localOff >= 0 && localOff < s.stringTable.length) return readCString(s.stringTable, localOff);
    for (const sec of t.sections) {
      const off = globalStrOff - sec.globalStrStart;
      if (off >= 0 && off < sec.stringTable.length) return readCString(sec.stringTable, off);
    }
  }
  return '';
}

// --- Schema-driven row decoding ---------------------------------------------------------------
//
// A schema is an ordered array of field descriptors matching the DBD layout:
//   { name, type: 'str'|'u8'|'i8'|'u16'|'i16'|'u32'|'i32'|'f32', count?: N, noninline?: 'id'|'relation' }
//
// Non-inline fields do NOT occupy a column in the WDC5 header (id comes from
// `row.id`, relation comes from `row.refId`). In inline/hotfix payloads:
//   - `$noninline,id$` is omitted (the recordId is in the hotfix header);
//   - `$noninline,relation$` IS present at the end of the hotfix payload as u32!

function narrowInt(v, type) {
  if (type === 'u8') return v & 0xff;
  if (type === 'i8') return (v << 24) >> 24;
  if (type === 'u16') return v & 0xffff;
  if (type === 'i16') return (v << 16) >> 16;
  return v;
}

export function decodeFixedRow(t, row, schema) {
  const s = t.sections[row.section];
  const out = { id: row.id };
  let colIndex = 0;
  for (const f of schema) {
    if (f.noninline === 'id') {
      out[f.name] = row.id;
      continue;
    }
    if (f.noninline === 'relation') {
      out[f.name] = row.refId;
      continue;
    }
    const ci = colIndex++;
    if (f.skip) continue;
    const isFloat = f.type === 'f32';
    const signed = f.type === 'i8' || f.type === 'i16' || f.type === 'i32';
    if (f.type === 'str') {
      out[f.name] = readFixedString(t, s, row, ci);
    } else if (f.count && f.count > 1) {
      const arr = readFixedColumnArray(t, s, row.from, ci, f.count, signed, isFloat);
      out[f.name] = isFloat ? arr : arr.map((v) => narrowInt(v, f.type));
    } else {
      const v = readFixedColumnScalar(t, s, row.from, row.id, ci, signed, isFloat);
      out[f.name] = isFloat ? v : narrowInt(v, f.type);
    }
  }
  return out;
}

// Decodes a sequential uncompressed row: used for both sparse WDC5 rows
// (ItemSparse, Spell) AND `DBCache.bin` hotfix payloads for any table.
export function decodeInlineRow(buf, id, schema, { isHotfix = false } = {}) {
  if (!buf) return null;
  let pos = 0;
  const out = { id };
  const readOne = (type) => {
    if (type === 'str') {
      if (pos > buf.length) throw new Error('inline string past EOF');
      const end = buf.indexOf(0, pos);
      if (end < 0) throw new Error('unterminated inline string');
      const val = buf.toString('utf8', pos, end);
      pos = end + 1;
      return val;
    }
    if (type === 'u8') { const v = buf.readUInt8(pos); pos += 1; return v; }
    if (type === 'i8') { const v = buf.readInt8(pos); pos += 1; return v; }
    if (type === 'u16') { const v = buf.readUInt16LE(pos); pos += 2; return v; }
    if (type === 'i16') { const v = buf.readInt16LE(pos); pos += 2; return v; }
    if (type === 'u32') { const v = buf.readUInt32LE(pos); pos += 4; return v; }
    if (type === 'i32') { const v = buf.readInt32LE(pos); pos += 4; return v; }
    if (type === 'f32') { const v = buf.readFloatLE(pos); pos += 4; return v; }
    throw new Error(`unknown field type ${type}`);
  };

  for (const f of schema) {
    if (f.noninline === 'id') {
      out[f.name] = id;
      continue;
    }
    if (f.noninline === 'relation') {
      if (!isHotfix) {
        out[f.name] = null;
        continue;
      }
      // In DBCache.bin hotfix payloads, non-inline relation sits at the end.
      const v = readOne(f.type);
      if (!f.skip) out[f.name] = v;
      continue;
    }
    if (f.count && f.count > 1) {
      const arr = [];
      for (let k = 0; k < f.count; k++) arr.push(readOne(f.type));
      if (!f.skip) out[f.name] = arr;
    } else {
      const v = readOne(f.type);
      if (!f.skip) out[f.name] = v;
    }
  }
  return out;
}

export function decodeRow(t, row, schema) {
  if (t.sparse) {
    const decoded = decodeInlineRow(rowBytes(t, row), row.id, schema, { isHotfix: false });
    if (decoded && row.refId !== null) {
      for (const f of schema) if (f.noninline === 'relation') decoded[f.name] = row.refId;
    }
    return decoded;
  }
  return decodeFixedRow(t, row, schema);
}
