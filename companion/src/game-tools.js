// Deterministic joined query tools backed by `game-data.sqlite` + the player's
// live snapshot + Auctionator prices.
//
// Eligibility math, escort/boss-order heuristics, and quest-chain traversal
// live in `quest-eligibility.js`.
import { contextNames, money, summarizePrices } from './ah-store.js';
import { normalizeText } from './guide.js';
import {
  analyzeQuestMechanics, buildPlayerProfile, evaluateQuestEligibility, formatNpcSummary, walkQuestChain,
} from './quest-eligibility.js';

export { buildPlayerProfile, evaluateQuestEligibility };

const MAX_BULK_ITEMS = 120;

// Localized profession names (EN / ES / DE) -> WoW Classic/Forever SkillLine IDs
// so `find_recipes({ profession: "Alchemy" })` works on Spanish/German clients too.
const PROFESSION_SKILL_IDS = {
  alchemy: 171, alquimia: 171, alchemie: 171,
  blacksmithing: 164, herreria: 164, schmiedekunst: 164,
  cooking: 185, cocina: 185, kochkunst: 185,
  enchanting: 333, encantamiento: 333, verzauberkunst: 333,
  engineering: 202, ingenieria: 202, ingenieurskunst: 202,
  'first aid': 129, 'primeros auxilios': 129, 'erste hilfe': 129,
  fishing: 356, pesca: 356, angeln: 356,
  herbalism: 182, botanica: 182, herboristeria: 182, krauterkunde: 182,
  leatherworking: 165, peleteria: 165, lederverarbeitung: 165,
  mining: 186, mineria: 186, bergbau: 186,
  skinning: 393, desuello: 393, kurschnerei: 393,
  tailoring: 197, sastreria: 197, schneiderei: 197,
};

// Resolves a localized quest title from the player's own snapshot (quest log,
// recently completed, or open NPC window) to its numeric questId, so non-English
// queries still hit English QuestieDB records.
function resolveQuestIdFromSections(sections, query) {
  const nq = normalizeText(query).trim();
  if (!nq) return 0;
  const entries = [];
  for (const q of sections?.quests || []) {
    if (q?.id && q?.title) entries.push({ id: Number(q.id), title: q.title, active: true });
  }
  for (const q of sections?.recentlyCompletedQuests || []) {
    if (q?.id && q?.title) entries.push({ id: Number(q.id), title: q.title, active: false });
  }
  const scr = sections?.screen || {};
  for (const w of [scr.questOffer, scr.questProgress, scr.questReward]) {
    if (w?.questId && w?.title) entries.push({ id: Number(w.questId), title: w.title, active: true });
  }
  for (const w of [scr.gossip, scr.questGreeting]) {
    for (const list of [w?.availableQuests, w?.activeQuests]) {
      for (const q of list || []) {
        if (q?.questId && q?.title) entries.push({ id: Number(q.questId), title: q.title, active: true });
      }
    }
  }
  const exact = entries.find((e) => normalizeText(e.title).trim() === nq);
  if (exact) return exact.id;
  const partial = entries.find((e) => normalizeText(e.title).trim().includes(nq));
  return partial ? partial.id : 0;
}

// Resolves a localized NPC name from the player's target or open screen window to its npcId.
function resolveNpcIdFromSections(sections, npcName) {
  const nq = normalizeText(npcName).trim();
  if (!nq) return 0;
  const candidates = [];
  if (sections?.target?.npcId && sections?.target?.name) {
    candidates.push({ id: Number(sections.target.npcId), name: sections.target.name });
  }
  const scr = sections?.screen || {};
  for (const w of [scr.gossip, scr.questGreeting, scr.questOffer, scr.questProgress, scr.questReward, scr.merchant, scr.trainer]) {
    if (w?.npcId && w?.npc) candidates.push({ id: Number(w.npcId), name: w.npc });
  }
  const exact = candidates.find((c) => normalizeText(c.name).trim() === nq);
  if (exact) return exact.id;
  const partial = candidates.find((c) => normalizeText(c.name).trim().includes(nq));
  return partial ? partial.id : 0;
}

function equippedBySlot(sections) {
  const map = new Map();
  if (!Array.isArray(sections?.gear)) return map;
  for (const g of sections.gear) {
    if (g && g.slot) map.set(g.slot, g);
  }
  return map;
}

function compareVsEquipped(item, eqMap) {
  if (!item?.slots?.length || !eqMap.size) return undefined;
  const comparisons = [];
  for (const slot of item.slots) {
    const eq = eqMap.get(slot);
    if (!eq) {
      comparisons.push(`${slot}: empty`);
    } else if (eq.itemLevel && item.itemLevel) {
      const diff = item.itemLevel - eq.itemLevel;
      const sign = diff > 0 ? `+${diff}` : String(diff);
      comparisons.push(`${slot}: ilvl ${item.itemLevel} vs ${eq.itemLevel} (${sign}, ${eq.name})`);
    } else {
      comparisons.push(`${slot}: wearing ${eq.name}`);
    }
  }
  return comparisons.length ? comparisons.join('; ') : undefined;
}

// Batch-loads AH price summaries once via summarizePrices (no 20-item display cap),
// preserving suffix distinctions rather than collapsing a random suffix onto the base item.
function batchAhSummaries(prices, itemIds) {
  return summarizePrices(prices, itemIds);
}

// Collects live bag quest flags from the player's snapshot (`stacks`, `gearInBags`, `inventory`).
function collectLiveBagQuestMeta(sections) {
  const map = new Map();
  const bagItems = [
    ...(Array.isArray(sections?.stacks) ? sections.stacks : []),
    ...(Array.isArray(sections?.gearInBags) ? sections.gearInBags : []),
    ...(Array.isArray(sections?.inventory) ? sections.inventory : []),
  ];
  for (const entry of bagItems) {
    if (!entry) continue;
    let id = 0;
    let isQuestItem = false;
    let questId = 0;
    let questActive = false;
    if (Array.isArray(entry)) {
      id = Number(entry[0]) || 0;
      questId = Number(entry[2]) || 0;
      const flag = Number(entry[3]) || 0;
      questActive = flag === 1;
      isQuestItem = flag === 1 || flag === 2 || questId > 0;
    } else if (typeof entry === 'object') {
      id = Number(entry.itemId) || 0;
      isQuestItem = Boolean(entry.isQuestItem);
      questId = Number(entry.questId) || 0;
      questActive = Boolean(entry.questActive);
    }
    if (id > 0 && (isQuestItem || questId > 0 || questActive)) {
      const prev = map.get(id) || { isQuestItem: false, questId: 0, questActive: false };
      map.set(id, {
        isQuestItem: prev.isQuestItem || isQuestItem,
        questId: prev.questId || questId,
        questActive: prev.questActive || questActive,
      });
    }
  }
  return { bagItems, meta: map };
}

// --- Tool 1: inspect_items ---------------------------------------------------------------------

export function toolInspectItems(args, { sections, db, prices }) {
  if (!db) return 'game database: not yet indexed from the local game files.';
  const player = buildPlayerProfile(sections, db);
  const hasBagGroup = typeof args?.bagGroup === 'string' && args.bagGroup.trim().length > 0;
  const hasItemIds = Array.isArray(args?.itemIds) && args.itemIds.length > 0;
  const defaultLimit = hasBagGroup ? MAX_BULK_ITEMS : hasItemIds ? Math.min(args.itemIds.length, MAX_BULK_ITEMS) : 12;
  const limit = Math.min(Math.max(Number(args?.limit) || defaultLimit, 1), MAX_BULK_ITEMS);

  const { bagItems, meta: liveQuestMeta } = collectLiveBagQuestMeta(sections);
  const ids = [];
  const seen = new Set();
  const addId = (id) => {
    const n = Number(id);
    if (n > 0 && !seen.has(n) && ids.length < limit) { seen.add(n); ids.push(n); }
  };

  if (hasItemIds) {
    for (const id of args.itemIds) addId(id);
  }

  if (typeof args?.query === 'string' && args.query.trim()) {
    const q = args.query.trim();
    const dbHits = db.findItems(q, limit);
    for (const it of dbHits) addId(it.itemId);
    // Fallback: match localized / suffixed item names carried in this snapshot (bags, gear, linkedItems, screen).
    if (!dbHits.length) {
      const nq = normalizeText(q).trim();
      for (const [id, name] of contextNames(sections)) {
        const nn = normalizeText(name).trim();
        if (nn && (nn.includes(nq) || (nn.length >= 4 && nq.includes(nn)))) addId(id);
      }
    }
  }

  if (hasBagGroup) {
    const group = args.bagGroup.toLowerCase().trim();
    for (const entry of bagItems) {
      const id = Array.isArray(entry) ? Number(entry[0]) : Number(entry?.itemId);
      if (!id || seen.has(id)) continue;
      const info = db.getItem(id);
      const liveQ = liveQuestMeta.get(id);
      const isQuest = Boolean(liveQ?.isQuestItem || liveQ?.questId || info?.bonding === 'quest_item' || info?.classId === 12 || info?.startQuestId);
      const isBoe = info?.bonding === 'bind_on_equip';
      const isReagent = info?.classId === 7 || db.getRecipesForReagent(id).length > 0;
      if (group === 'all' || (group === 'quest' && isQuest) || (group === 'boe' && isBoe) || (group === 'reagents' && isReagent)) {
        addId(id);
      }
    }
  }

  if (!ids.length) {
    return 'inspect_items: no matching items found. Pass bagGroup ("all", "quest", "reagents", "boe"), itemIds (array), or query.';
  }

  const hasQuestDb = db.hasQuestData();
  const warnings = [];
  if (!hasQuestDb) warnings.push('QuestieDB is not installed, so quest relationships only reflect live in-game quest flags.');
  if (!player.hasCompletedList) warnings.push('Completed quest history was not received in this snapshot; quest discard verdicts may be conservative.');

  const eqMap = equippedBySlot(sections);
  const ahMap = batchAhSummaries(prices, ids);
  const compactTriage = args?.detailed !== true && (hasBagGroup || ids.length > 10);
  const results = [];
  const buckets = {
    safeToDiscard: [],
    vendorJunk: [],
    sellOnAh: [],
    keepQuest: [],
    keepProfession: [],
    gearInBags: [],
    other: [],
  };

  for (const id of ids) {
    const item = db.getItem(id);
    if (!item) {
      const miss = { itemId: id, missing: true, locked: db.isLocked('ItemSparse', id) };
      if (compactTriage) buckets.other.push(miss);
      else results.push(miss);
      continue;
    }

    const liveQ = liveQuestMeta.get(id) || null;
    const effects = compactTriage ? [] : db.getItemEffects(id);
    const questLinks = db.getQuestsForItem(id);
    const startsQuestId = item.startQuestId || questLinks.find((q) => q.relation === 'starts')?.quest_id || 0;

    // Merge DB quest links with live container quest info from the game client.
    const byQuest = new Map();
    if (startsQuestId > 0) byQuest.set(startsQuestId, new Set(['starts']));
    for (const ql of questLinks) {
      if (!byQuest.has(ql.quest_id)) byQuest.set(ql.quest_id, new Set());
      byQuest.get(ql.quest_id).add(ql.relation);
    }
    if (liveQ?.questId > 0) {
      if (!byQuest.has(liveQ.questId)) byQuest.set(liveQ.questId, new Set(['in_game_quest']));
      else byQuest.get(liveQ.questId).add('in_game_quest');
    }

    const quests = [];
    for (const [qid, rels] of byQuest) {
      const q = db.getQuest(qid);
      const elig = q
        ? evaluateQuestEligibility(q, player, db)
        : { status: (liveQ?.questId === qid && liveQ?.questActive) || player.active.has(qid) ? 'active' : player.completed.has(qid) ? 'completed' : 'unknown' };
      quests.push({
        questId: qid,
        name: q?.name || `Quest #${qid}`,
        level: q?.questLevel || undefined,
        relations: [...rels],
        status: elig.status,
      });
    }

    // Recipes using this item as a reagent
    const recipes = db.getRecipesForReagent(id);
    const yourProfRecipes = [];
    let otherProfCount = 0;
    for (const r of recipes) {
      const known = player.skillById.has(r.skillLineId) || (r.skillName && player.skillByName.has(normalizeText(r.skillName).trim()));
      if (known) {
        yourProfRecipes.push({
          spellId: r.spellId, name: r.name, profession: r.skillName,
          minSkill: r.minSkill, reagentCount: r.reagentCount,
          ...(r.createdItemId ? { creates: { itemId: r.createdItemId, name: r.createdItemName } } : {}),
        });
      } else {
        otherProfCount++;
      }
    }

    const ahPrice = ahMap.get(id) || null;
    const isQuestBonded = Boolean(liveQ?.isQuestItem || item.bonding === 'quest_item' || item.classId === 12);

    // Deterministic discard verdict (never vacuously true for reward-only links)
    const neededQuests = quests.filter((q) => !q.relations.every((r) => r === 'reward'));
    const activeQuests = neededQuests.filter((q) => q.status === 'active');
    const uncompletedStarter = quests.find((q) => q.relations.includes('starts') && q.status !== 'completed' && q.status !== 'inaccessible');
    const futureNeeded = neededQuests.filter((q) => q.status === 'available' || q.status === 'likely_available' || q.status === 'locked' || q.status === 'unknown');
    const allNeededCompleted = neededQuests.length > 0 && neededQuests.every((q) => q.status === 'completed' || q.status === 'inaccessible');

    let discardVerdict;
    if (liveQ?.questActive || activeQuests.length) {
      const label = activeQuests.length ? activeQuests.map((q) => q.name).join(', ') : `Quest #${liveQ.questId || 'active'}`;
      discardVerdict = { verdict: 'keep_active_quest', reason: `Needed for active quest(s): ${label}.` };
    } else if (uncompletedStarter) {
      discardVerdict = { verdict: 'keep_starts_quest', reason: `Starts uncompleted quest "${uncompletedStarter.name}" (#${uncompletedStarter.questId}, status: ${uncompletedStarter.status}).` };
    } else if (futureNeeded.length) {
      discardVerdict = { verdict: 'keep_future_quest', reason: `Needed for uncompleted quest(s): ${futureNeeded.slice(0, 3).map((q) => `${q.name} (${q.status})`).join(', ')}.` };
    } else if (allNeededCompleted && isQuestBonded) {
      discardVerdict = { verdict: 'safe_to_discard', reason: 'All quests using this quest item are already completed (or not available to your faction/class).' };
    } else if (isQuestBonded && neededQuests.length === 0) {
      discardVerdict = {
        verdict: 'keep_quest_unverified',
        reason: hasQuestDb
          ? 'Marked as a quest item in game, but no matching quest record is in the local quest DB; check your quest log before discarding.'
          : 'Marked as a quest item in game (QuestieDB not installed to verify completion).',
      };
    } else if (yourProfRecipes.length) {
      discardVerdict = { verdict: 'keep_profession_reagent', reason: `Used in ${yourProfRecipes.length} recipe(s) for your profession(s) (e.g. ${yourProfRecipes.slice(0, 3).map((r) => r.name).join(', ')}).` };
    } else if (ahPrice && item.bonding !== 'bind_on_pickup') {
      const pLabel = ahPrice.price || `from ${ahPrice.cheapestSuffix} (${ahPrice.suffixVariants} variants)`;
      discardVerdict = { verdict: 'sell_on_ah', reason: `No uncompleted quests require it; listed on AH (${ahPrice.realm}) at ${pLabel}.` };
    } else if (otherProfCount > 0 && item.bonding !== 'bind_on_pickup') {
      discardVerdict = { verdict: 'tradeable_reagent', reason: `Used in ${otherProfCount} recipe(s) for other professions; consider selling on AH rather than vendoring.` };
    } else if (item.quality === 'poor') {
      discardVerdict = { verdict: 'vendor_junk', reason: `Poor quality junk item; vendor for ${money(item.sellPrice) || '0c'}.` };
    } else {
      discardVerdict = { verdict: 'no_quest_requirement', reason: 'Not required for any known quest or your professions.' };
    }

    const vsEquipped = item.equipSlot ? compareVsEquipped(item, eqMap) : undefined;
    const inBags = player.bagCounts.get(id) || 0;
    const vendorSell = money(item.sellPrice) || '0c';

    if (compactTriage) {
      const slim = {
        itemId: item.itemId,
        name: item.name,
        ...(inBags ? { count: inBags } : {}),
        ...(item.quality && item.quality !== 'common' ? { quality: item.quality } : {}),
        ...(item.equipSlot && item.type ? { type: item.type } : {}),
        ...(item.equipSlot && item.stats ? { stats: item.stats } : {}),
        ...(item.bonding !== 'none' ? { bonding: item.bonding } : {}),
        ...(item.sellPrice ? { vendorSell } : {}),
        ...(ahPrice ? { ahPrice: ahPrice.price || `${ahPrice.cheapestSuffix} (${ahPrice.suffixVariants} variants)` } : {}),
        ...(vsEquipped ? { vsEquipped } : {}),
        verdict: discardVerdict.verdict,
        reason: discardVerdict.reason,
      };
      const v = discardVerdict.verdict;
      if (v === 'safe_to_discard') buckets.safeToDiscard.push(slim);
      else if (v === 'vendor_junk') buckets.vendorJunk.push(slim);
      else if (v === 'keep_active_quest' || v === 'keep_starts_quest' || v === 'keep_future_quest' || v === 'keep_quest_unverified') buckets.keepQuest.push(slim);
      else if (v === 'keep_profession_reagent') buckets.keepProfession.push(slim);
      else if (item.equipSlot) buckets.gearInBags.push(slim);
      else if (v === 'sell_on_ah' || v === 'tradeable_reagent') buckets.sellOnAh.push(slim);
      else buckets.other.push(slim);
      continue;
    }

    const sources = db.getItemSources(id);
    results.push({
      itemId: item.itemId,
      name: item.name,
      quality: item.quality,
      type: item.type,
      bonding: item.bonding,
      ...(item.itemLevel ? { itemLevel: item.itemLevel } : {}),
      ...(item.reqLevel ? { reqLevel: item.reqLevel } : {}),
      ...(item.equipSlot ? { equipSlot: item.equipSlot, slots: item.slots } : {}),
      ...(vsEquipped ? { vsEquipped } : {}),
      ...(item.stats ? { stats: item.stats } : {}),
      ...(item.weaponSpeed ? { weaponSpeed: item.weaponSpeed } : {}),
      ...(item.description ? { description: item.description } : {}),
      ...(effects.length ? { effects: effects.map((e) => ({ trigger: e.trigger, spell: e.spellName, description: e.description })) } : {}),
      vendorSell,
      ...(ahPrice ? { ahPrice } : {}),
      inBags,
      inBank: Math.max(0, (player.totalCounts.get(id) || 0) - inBags),
      ...(quests.length ? { quests } : {}),
      ...(yourProfRecipes.length ? { usedInYourRecipes: yourProfRecipes.slice(0, 8) } : {}),
      ...(otherProfCount ? { usedInOtherProfessionRecipesCount: otherProfCount } : {}),
      ...(sources?.npcDrops?.length ? { droppedByNpcs: sources.npcDrops.slice(0, 5).map((nid) => formatNpcSummary(nid, db)) } : {}),
      ...(sources?.vendors?.length ? { soldByVendors: sources.vendors.slice(0, 5).map((nid) => formatNpcSummary(nid, db)) } : {}),
      discardVerdict,
    });
  }

  if (compactTriage) {
    const nonEmpty = Object.fromEntries(Object.entries(buckets).filter(([, arr]) => arr.length > 0));
    return `inspect_items triage (${ids.length} items scanned in one call)\n${JSON.stringify({
      mode: 'triage',
      scannedCount: ids.length,
      ...(warnings.length ? { warnings } : {}),
      ...nonEmpty,
    })}`;
  }

  return `inspect_items (${results.length} item${results.length === 1 ? '' : 's'})\n${JSON.stringify({
    ...(warnings.length ? { warnings } : {}),
    items: results,
  })}`;
}

// --- Tool 2: inspect_quest ---------------------------------------------------------------------

export function toolInspectQuest(args, { sections, db }) {
  if (!db) return 'game database: not yet indexed.';
  if (!db.hasQuestData()) return 'inspect_quest: no quest database indexed (install QuestieDB to enable quest lookups).';
  const player = buildPlayerProfile(sections, db);

  let q = null;
  let candidates = [];
  if (args?.questId) {
    q = db.getQuest(Number(args.questId));
  } else if (typeof args?.query === 'string' && args.query.trim()) {
    const resolvedId = resolveQuestIdFromSections(sections, args.query);
    if (resolvedId) q = db.getQuest(resolvedId);
    if (!q) {
      const normQuery = normalizeText(args.query).trim();
      const raw = db.findQuests(args.query.trim(), 10);
      // Precompute sort scores once instead of querying SQLite inside sort().
      const scored = raw.map((x) => {
        let s = 0;
        if (player.active.has(x.id)) s += 100;
        if (evaluateQuestEligibility(x, player, db).status !== 'inaccessible') s += 20;
        if (normalizeText(x.name).trim() === normQuery) s += 50;
        return { x, s };
      });
      scored.sort((a, b) => b.s - a.s);
      candidates = scored.map((e) => e.x);
      q = candidates[0] || null;
    }
  }

  if (!q) {
    return `inspect_quest: no quest found for ${args?.questId ? `#${args.questId}` : JSON.stringify(args?.query || '')}.`;
  }

  const eligibility = evaluateQuestEligibility(q, player, db);
  const mechanics = analyzeQuestMechanics(q, db);
  const area = q.zoneOrSort > 0 ? db.getArea(q.zoneOrSort) : null;
  const rewards = db.getItemsForQuest(q.id)
    .filter((r) => r.relation === 'reward')
    .map((r) => ({ itemId: r.item_id, name: r.item_name || `Item #${r.item_id}` }));
  const chain = args?.includeChain === false ? null : walkQuestChain(q.id, db, player);

  const out = {
    questId: q.id,
    name: q.name,
    level: q.questLevel,
    reqLevel: q.reqLevel,
    ...(q.xp ? { xp: q.xp } : {}),
    ...(area ? { zone: area.name } : {}),
    ...(q.objectivesText?.length ? { objectivesText: q.objectivesText } : {}),
    eligibility,
    ...(q.startedBy?.npcs?.length ? { startedByNpcs: q.startedBy.npcs.slice(0, 5).map((id) => formatNpcSummary(id, db)) } : {}),
    ...(q.startedBy?.items?.length ? { startedByItems: q.startedBy.items.map((id) => ({ itemId: id, name: db.getItem(id)?.name || `Item #${id}` })) } : {}),
    ...(q.finishedBy?.npcs?.length ? { finishedByNpcs: q.finishedBy.npcs.slice(0, 5).map((id) => formatNpcSummary(id, db)) } : {}),
    ...(rewards.length ? { rewardItems: rewards } : {}),
    ...(q.exclusiveTo?.length ? { exclusiveTo: q.exclusiveTo.map((id) => ({ questId: id, name: db.getQuest(id)?.name || `Quest #${id}`, completed: player.completed.has(id) })) } : {}),
    mechanics,
    ...(chain ? { chain } : {}),
    ...(candidates.length > 1 ? { otherMatches: candidates.slice(1, 5).map((c) => ({ questId: c.id, name: c.name, level: c.questLevel })) } : {}),
  };

  return `inspect_quest (#${q.id} ${q.name})\n${JSON.stringify(out)}`;
}

// --- Tool 3: check_quest_eligibility -----------------------------------------------------------

export function toolCheckQuestEligibility(args, { sections, db }) {
  if (!db) return 'game database: not yet indexed.';
  if (!db.hasQuestData()) return 'check_quest_eligibility: no quest database indexed (install QuestieDB to enable quest eligibility checks).';
  const player = buildPlayerProfile(sections, db);

  // Mode 1: Check a specific quest
  if (args?.questId || (typeof args?.query === 'string' && args.query.trim() && !args?.npcId)) {
    let q = args?.questId ? db.getQuest(Number(args.questId)) : null;
    let matches = [];
    if (!q && args?.query) {
      const resolvedId = resolveQuestIdFromSections(sections, args.query);
      if (resolvedId) q = db.getQuest(resolvedId);
      if (!q) {
        matches = db.findQuests(args.query.trim(), 8);
        q = matches.find((c) => evaluateQuestEligibility(c, player, db).status !== 'inaccessible') || matches[0] || null;
      }
    }
    if (!q) {
      return `check_quest_eligibility: quest not found for ${args?.questId ? `#${args.questId}` : JSON.stringify(args?.query || '')}.`;
    }
    const check = evaluateQuestEligibility(q, player, db);
    const out = {
      questId: q.id,
      name: q.name,
      level: q.questLevel,
      reqLevel: q.reqLevel,
      ...check,
      ...(q.startedBy?.npcs?.length ? { startedByNpcs: q.startedBy.npcs.slice(0, 5).map((id) => formatNpcSummary(id, db)) } : {}),
      ...(q.startedBy?.items?.length ? { startedByItems: q.startedBy.items.map((id) => ({ itemId: id, name: db.getItem(id)?.name || `Item #${id}` })) } : {}),
      ...(matches.length > 1 ? { otherMatches: matches.slice(1, 5).map((m) => ({ questId: m.id, name: m.name, level: m.questLevel })) } : {}),
    };
    return `check_quest_eligibility (#${q.id} ${q.name})\n${JSON.stringify(out)}`;
  }

  // Mode 2: Check all quests offered by an NPC (by npcId, npcName, or current target/open window)
  let npc = null;
  const npcId = Number(args?.npcId)
    || (typeof args?.npcName === 'string' && args.npcName.trim() ? resolveNpcIdFromSections(sections, args.npcName) : 0)
    || sections.screen?.gossip?.npcId || sections.screen?.questGreeting?.npcId || sections.target?.npcId || 0;
  if (npcId > 0) npc = db.getNpc(npcId);
  if (!npc && typeof args?.npcName === 'string' && args.npcName.trim()) {
    npc = db.findNpcs(args.npcName.trim(), 5)[0] || null;
  }
  if (!npc) {
    return 'check_quest_eligibility: provide questId, query, npcId, or npcName (or target/open an NPC in game).';
  }

  const offered = [];
  const blocked = [];
  const completed = [];
  const active = [];
  for (const qid of npc.questStarts || []) {
    const q = db.getQuest(qid);
    if (!q) continue;
    const res = evaluateQuestEligibility(q, player, db);
    const entry = { questId: q.id, name: q.name, level: q.questLevel, status: res.status, ...(res.reasons ? { reasons: res.reasons } : {}), ...(res.warnings ? { warnings: res.warnings } : {}) };
    if (res.status === 'completed') completed.push(entry);
    else if (res.status === 'active') active.push(entry);
    else if (res.eligible) offered.push(entry);
    else blocked.push(entry);
  }

  return `check_quest_eligibility (NPC #${npc.id} ${npc.name})\n${JSON.stringify({
    npc: formatNpcSummary(npc.id, db),
    shouldOfferNow: offered,
    blocked,
    active,
    completedCount: completed.length,
    completed: completed.slice(0, 15),
  })}`;
}

// --- Tool 4: find_recipes ----------------------------------------------------------------------

function matchSkillLine(skillLines, query) {
  const q = normalizeText(query).trim();
  const valid = skillLines.filter((s) => s.name && !/\[DNT\]/i.test(s.name));
  const exact = valid.find((s) => normalizeText(s.name).trim() === q);
  if (exact) return exact;
  const mappedId = PROFESSION_SKILL_IDS[q];
  if (mappedId) {
    const byId = valid.find((s) => s.id === mappedId);
    if (byId) return byId;
  }
  const prefix = valid.filter((s) => normalizeText(s.name).trim().startsWith(q)).sort((a, b) => a.name.length - b.name.length);
  if (prefix.length) return prefix[0];
  const contains = valid.filter((s) => normalizeText(s.name).trim().includes(q)).sort((a, b) => a.name.length - b.name.length);
  return contains[0] || null;
}

export function toolFindRecipes(args, { sections, db, prices }) {
  if (!db) return 'game database: not yet indexed.';
  const player = buildPlayerProfile(sections, db);
  const bagCounts = args?.includeBank ? player.totalCounts : player.bagCounts;
  const limit = Math.min(Math.max(Number(args?.limit) || 20, 1), 40);

  let recipes = [];
  if (args?.reagentItemId || (typeof args?.reagentQuery === 'string' && args.reagentQuery.trim())) {
    const rid = Number(args?.reagentItemId) || db.findItems(args.reagentQuery.trim(), 1)[0]?.itemId;
    if (!rid) return `find_recipes: no reagent item found for ${JSON.stringify(args?.reagentQuery || args?.reagentItemId)}.`;
    recipes = db.getRecipesForReagent(rid);
  } else if (typeof args?.profession === 'string' && args.profession.trim()) {
    const sl = matchSkillLine(db.getSkillLines(), args.profession);
    if (!sl) return `find_recipes: no skill line matches "${args.profession}".`;
    recipes = db.getRecipesBySkill(sl.id);
  } else {
    for (const [slId] of player.skillById) {
      recipes.push(...db.getRecipesBySkill(slId));
    }
  }

  if (typeof args?.profession === 'string' && args.profession.trim() && (args?.reagentItemId || args?.reagentQuery)) {
    const sl = matchSkillLine(db.getSkillLines(), args.profession);
    const q = normalizeText(args.profession).trim();
    recipes = recipes.filter((r) => (sl ? r.skillLineId === sl.id : normalizeText(r.skillName || '').includes(q)));
  }

  const createdIds = [...new Set(recipes.map((r) => r.createdItemId).filter((id) => id > 0))];
  const ahMap = batchAhSummaries(prices, createdIds);

  const enriched = [];
  let hasUnopenedProfessions = false;
  for (const r of recipes) {
    const normProf = r.skillName ? normalizeText(r.skillName).trim() : '';
    const prof = player.skillById.get(r.skillLineId) || (normProf ? player.skillByName.get(normProf) : null);
    const rank = prof?.rank ?? null;
    let color = null;
    if (rank !== null) {
      if (rank < r.minSkill) color = 'too_low';
      else if (r.greySkill === 0 && r.yellowSkill === 0) color = 'grey';
      else if (r.greySkill > 0 && rank >= r.greySkill) color = 'grey';
      else if (r.yellowSkill > 0 && rank >= r.yellowSkill) color = r.greySkill > r.yellowSkill && rank >= Math.floor((r.yellowSkill + r.greySkill) / 2) ? 'green' : 'yellow';
      else color = 'orange';
    }
    if (args?.skillUpOnly && (color === 'grey' || color === 'too_low')) continue;

    // Cross-reference against the player's actually learned recipes when available.
    const knownRecs = normProf ? player.knownRecipesByProf.get(normProf) : null;
    let known = null; // null = profession window not opened yet so learned list is unknown
    if (knownRecs) {
      known = knownRecs.spellIds.has(r.spellId) || (r.name ? knownRecs.names.has(normalizeText(r.name).trim()) : false);
    } else if (prof) {
      hasUnopenedProfessions = true;
    }

    // When asking what can be crafted right now and we HAVE the player's learned list
    // for that profession, exclude unlearned recipes unless explicitly requested.
    if (args?.craftableNow && known === false && args?.includeUnlearned !== true) continue;

    let canMake = r.reagents?.length ? Infinity : 0;
    const reagentList = [];
    for (const [rid, need] of r.reagents || []) {
      const have = bagCounts.get(rid) || 0;
      canMake = Math.min(canMake, Math.floor(have / need));
      reagentList.push({ itemId: rid, name: db.getItem(rid)?.name || `Item #${rid}`, need, have });
    }
    if (!Number.isFinite(canMake)) canMake = 0;
    if (args?.craftableNow && canMake <= 0) continue;

    const ah = r.createdItemId ? ahMap.get(r.createdItemId) : null;
    const outputAh = ah ? (ah.price || `${ah.cheapestSuffix} (${ah.suffixVariants} variants)`) : null;

    enriched.push({
      spellId: r.spellId,
      name: r.name,
      profession: r.skillName,
      known: known !== null ? known : 'unknown',
      minSkill: r.minSkill,
      yellowSkill: r.yellowSkill || undefined,
      greySkill: r.greySkill || undefined,
      ...(color ? { difficulty: color } : {}),
      canMake,
      ...(r.createdItemId ? { creates: { itemId: r.createdItemId, name: r.createdItemName, count: r.createdCount || 1, ...(outputAh ? { ahPrice: outputAh } : {}) } } : {}),
      reagents: reagentList,
    });
  }

  // Sort known + craftable + skill-up recipes first
  const diffOrder = { orange: 0, yellow: 1, green: 2, grey: 3, too_low: 4 };
  enriched.sort((a, b) => (b.known === true ? 1 : 0) - (a.known === true ? 1 : 0)
    || (b.canMake > 0 ? 1 : 0) - (a.canMake > 0 ? 1 : 0)
    || (diffOrder[a.difficulty] ?? 5) - (diffOrder[b.difficulty] ?? 5)
    || a.minSkill - b.minSkill);

  return `find_recipes (${Math.min(enriched.length, limit)} of ${enriched.length} matching)\n${JSON.stringify({
    ...(hasUnopenedProfessions ? { note: 'Profession window not opened yet for at least one profession; results include all DB recipes (learned status unknown).' } : {}),
    recipes: enriched.slice(0, limit),
    totalMatched: enriched.length,
  })}`;
}
