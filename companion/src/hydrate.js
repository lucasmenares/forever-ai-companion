// Hydrates compact Wire v3 sections (and decodes delta-encoded completedQuests)
// using the local `game-data.sqlite` database.
//
// Wire v2 payloads pass through untouched (still decoding completedQuests if
// present), so older addons and tests with no CASC database work seamlessly.

const DIFF_NAME = ['orange', 'yellow', 'green', 'grey'];

// Tracks decoded completedQuests arrays by reference so double-hydration stays
// idempotent even across shallow object copies (`{ ...ctx }`).
const decodedCompletedArrays = new WeakSet();

// Decodes a delta-encoded ascending quest-ID array `[7, 1, 2]` -> `[7, 8, 10]`.
export function decodeCompletedQuests(deltas) {
  if (!Array.isArray(deltas) || !deltas.length) return [];
  const out = [];
  let acc = 0;
  for (const d of deltas) {
    const n = Number(d);
    if (!Number.isFinite(n) || n <= 0) continue;
    acc += n;
    out.push(acc);
  }
  return out;
}

// Builds a live `itemId -> totalCount` map from the player's bags (and optionally bank).
export function inventoryCounts(ctx, { includeBank = false } = {}) {
  const counts = new Map();
  const add = (itemId, count) => {
    const id = Number(itemId);
    const n = Number(count) || 1;
    if (id > 0 && n > 0) counts.set(id, (counts.get(id) || 0) + n);
  };
  const scan = (list) => {
    if (!Array.isArray(list)) return;
    for (const entry of list) {
      if (Array.isArray(entry)) add(entry[0], entry[1]);
      else if (entry && typeof entry === 'object' && entry.itemId) add(entry.itemId, entry.count);
    }
  };
  scan(ctx?.stacks);
  scan(ctx?.gearInBags);
  scan(ctx?.inventory);
  if (includeBank) scan(ctx?.bank?.items);
  return counts;
}

function hydrateItemTuple(entry, db, { isStack = false, includeEffects = false } = {}) {
  if (!Array.isArray(entry)) return entry;
  const itemId = Number(entry[0]);
  const count = Number(entry[1]) || 1;
  const info = db?.getItem(itemId);
  if (isStack) {
    const out = {
      itemId,
      name: info?.name || `Item #${itemId}`,
      count,
      ...(info?.quality ? { quality: info.quality } : {}),
      ...(info?.type ? { type: info.type } : {}),
    };
    const qid = Number(entry[2]) || 0;
    const qFlag = Number(entry[3]) || 0;
    if (qid > 0) out.questId = qid;
    if (qFlag === 1) { out.isQuestItem = true; out.questActive = true; }
    else if (qFlag === 2) { out.isQuestItem = true; }
    else if (info?.bonding === 'quest_item' || info?.classId === 12) { out.isQuestItem = true; }
    return out;
  }
  const enchId = Number(entry[2]) || 0;
  const out = {
    itemId,
    name: info?.name || `Item #${itemId}`,
    count,
    ...(info?.quality ? { quality: info.quality } : {}),
    ...(info?.type ? { type: info.type } : {}),
    ...(info?.equipSlot ? { equipSlot: info.equipSlot } : {}),
    ...(info?.itemLevel ? { itemLevel: info.itemLevel } : {}),
    ...(info?.reqLevel ? { reqLevel: info.reqLevel } : {}),
    ...(info?.stats ? { stats: info.stats } : {}),
    ...(info?.armor ? { armor: info.armor } : {}),
    ...(info?.weaponSpeed ? { weaponSpeed: info.weaponSpeed } : {}),
    ...(info?.weaponDamage ? { weaponDamage: info.weaponDamage, weaponMinDmg: info.weaponMinDmg, weaponMaxDmg: info.weaponMaxDmg } : {}),
    ...(info?.weaponDps ? { weaponDps: info.weaponDps } : {}),
    ...(info?.itemSet ? { itemSet: info.itemSet } : {}),
  };
  if (includeEffects && db) {
    const effects = db.getItemEffects(itemId);
    const lines = effects
      .map((e) => (e.description ? `${e.trigger}: ${e.description}` : e.spellName ? `${e.trigger}: ${e.spellName}` : null))
      .filter(Boolean);
    if (lines.length) out.effects = lines;
  }
  if (enchId > 0) {
    out.enchantId = enchId;
    const ench = db?.getEnchant(enchId);
    if (ench?.name) out.enchant = ench.name;
  }
  return out;
}

function hydrateRecipeEntry(prof, db, bagCounts) {
  if (!prof || !Array.isArray(prof.compactRecipes)) return prof;
  const recipes = [];
  for (const row of prof.compactRecipes) {
    const spellId = Array.isArray(row) ? Number(row[0]) : Number(row);
    const diffCode = Array.isArray(row) ? Number(row[1]) : 3;
    const rec = db?.getRecipe(spellId);
    const spell = !rec?.name ? db?.getSpell(spellId) : null;
    const name = rec?.name || spell?.name || `Recipe #${spellId}`;
    const difficulty = DIFF_NAME[diffCode] || 'grey';
    const entry = { spellId, name, difficulty };
    if (rec?.reagents?.length) {
      let canMake = Infinity;
      const parts = [];
      for (const [rid, need] of rec.reagents) {
        const have = bagCounts.get(rid) || 0;
        canMake = Math.min(canMake, Math.floor(have / need));
        const rName = db?.getItem(rid)?.name || `Item #${rid}`;
        parts.push(`${need}x ${rName}`);
      }
      if (Number.isFinite(canMake) && canMake > 0) entry.canMake = canMake;
      if (difficulty !== 'grey') entry.reagents = parts.join(', ');
    }
    recipes.push(entry);
  }
  return {
    profession: prof.profession,
    rank: prof.rank,
    max: prof.max,
    seenAt: prof.seenAt,
    recipes,
  };
}

// Hydrates `ctx` into a new shallow object so cached raw wire values in
// `context-cache.js` are never mutated. Idempotent across repeated calls.
export function hydrateContext(ctx, db) {
  if (!ctx || typeof ctx !== 'object') return ctx;
  const out = { ...ctx };

  if (Array.isArray(out.completedQuests) && out.completedQuests.length && !decodedCompletedArrays.has(out.completedQuests)) {
    const decoded = decodeCompletedQuests(out.completedQuests);
    decodedCompletedArrays.add(decoded);
    out.completedQuests = decoded;
  }

  if (!db) return out;

  if (Array.isArray(out.gear)) {
    out.gear = out.gear.map((item) => {
      if (!item || typeof item !== 'object') return item;
      let next = item;
      if (item.enchantId && !item.enchant) {
        const ench = db.getEnchant(item.enchantId);
        if (ench?.name) {
          next = { ...next, enchant: ench.name };
        }
      }
      if (item.itemId && !item.itemSet) {
        const info = db.getItem(item.itemId);
        if (info?.itemSet) {
          next = next === item ? { ...next, itemSet: info.itemSet } : { ...next, itemSet: info.itemSet };
        }
      }
      return next;
    });
  }
  if (out.stats && typeof out.stats === 'object' && out.stats.weaponEnchants && typeof out.stats.weaponEnchants === 'object') {
    const we = out.stats.weaponEnchants;
    const hydrateWe = (entry) => {
      if (!entry || typeof entry !== 'object' || !entry.enchantId || entry.name) return entry;
      const ench = db.getEnchant(entry.enchantId);
      return ench?.name ? { ...entry, name: ench.name } : entry;
    };
    const nextMh = hydrateWe(we.mainHand);
    const nextOh = hydrateWe(we.offHand);
    if (nextMh !== we.mainHand || nextOh !== we.offHand) {
      out.stats = { ...out.stats, weaponEnchants: { ...we, ...(nextMh ? { mainHand: nextMh } : {}), ...(nextOh ? { offHand: nextOh } : {}) } };
    }
  }
  if (Array.isArray(out.stacks)) {
    out.stacks = out.stacks.map((e) => hydrateItemTuple(e, db, { isStack: true }));
  }
  if (Array.isArray(out.gearInBags)) {
    out.gearInBags = out.gearInBags.map((e) => hydrateItemTuple(e, db, { isStack: false, includeEffects: true }));
  }
  if (out.bank && Array.isArray(out.bank.items)) {
    out.bank = {
      ...out.bank,
      items: out.bank.items.map((e) => hydrateItemTuple(e, db, { isStack: false })),
    };
  }
  if (Array.isArray(out.questRewards)) {
    out.questRewards = out.questRewards.map((rw) => {
      if (!rw || typeof rw !== 'object') return rw;
      return {
        ...rw,
        ...(Array.isArray(rw.items) ? { items: rw.items.map((e) => hydrateItemTuple(e, db, { isStack: false, includeEffects: true })) } : {}),
        ...(Array.isArray(rw.choices) ? { choices: rw.choices.map((e) => hydrateItemTuple(e, db, { isStack: false, includeEffects: true })) } : {}),
      };
    });
  }
  if (Array.isArray(out.knownRecipes)) {
    const bagCounts = inventoryCounts(out, { includeBank: false });
    out.knownRecipes = out.knownRecipes.map((p) => hydrateRecipeEntry(p, db, bagCounts));
  }
  return out;
}
