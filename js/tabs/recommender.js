import {
  ORIGINS,
  CLASSES,
  TRAIT_MAP,
  TROOPS,
  TROOP_MAP,
  RULER_MAP,
  MODIFIER_MAP,
  EQUIPMENT,
  EQUIP_MAP
} from "../data.js";
import {
  state,
  isCompactViewport,
  saveBoardStorage,
  saveRecommenderStorage,
  pushHistory,
  updateUndoBtn,
  teamCap
} from "../state.js";
import {
  unitsArrayToBoard,
  copyBuildText,
  showToast,
  escapeHtml,
  debounce
} from "../utils.js";
import { openPicker } from "../picker.js";

let deps = {};

export function initRecommender(injectedDeps) {
  deps = injectedDeps || {};
}

/* =========================================================
   13. RECOMENDADOR DE COMBINAÇÕES (WEB WORKER + CACHE)
========================================================= */
const RECOMMENDER_LEVELS = [
  { min: 2, pts: 1 },
  { min: 4, pts: 2 }
];
const RECOMMENDER_TOP_K = 100;
const RECOMMENDER_PAGE_SIZE = 20;
const RECOMMENDER_CACHE_LIMIT = 40;
const REC_SUGGEST_COUNT = 8;
const REC_SUGGEST_TIER = "sa"; // "s" | "sa" (desempate por maior número de atributos ativos)
const REC_AUTO_SEARCH_DEBOUNCE_MS = 40;
const REC_TAP_FEEDBACK_MS = 100;
const REC_UNDO_MAX = 15;
const REC_WORKER_PREEMPT_MS = 120;

const REC_ALL_TRAITS = [...ORIGINS, ...CLASSES];
const REC_TRAIT_IDX = {};
REC_ALL_TRAITS.forEach((t, i) => { REC_TRAIT_IDX[t.id] = i; });
const REC_TROOP_IDX = {};
TROOPS.forEach((t, i) => { REC_TROOP_IDX[t.id] = i; });

const recommenderCache = new Map();
let recommenderWorker = null;
let recommenderWorkerUrl = null;
let recommenderJobId = 0;
let workerBusySince = 0;
let activeJobMeta = null;

let recommenderAutoTimer = null;
let recommenderTapTimer = null;
let lastCompactViewport = isCompactViewport();

function getUnlockedMissionSet() {
  const list = state.recommender.unlockedMissionIds || [];
  return new Set(list);
}

function isTroopMissionLocked(troop, unlockedSet = null) {
  if (!troop || !troop.mission) return false;
  const set = unlockedSet || getUnlockedMissionSet();
  return !set.has(troop.id);
}

export function getRecommendedTeamSizeFromRuler(rulerId = state.rulerId) {
  const ruler = rulerId ? RULER_MAP[rulerId] : null;
  const delta = ruler ? (ruler.teamSizeDelta || 0) : 0;
  return Math.max(5, Math.min(8, 6 + delta));
}

export function computeRecommenderBonusVector() {
  const vec = new Array(12).fill(0);
  const r = state.recommender;

  // 1. Bônus nativo do Líder ativo (Rei Bárbaro +1 Clã, Rainha Goblin +1 Goblin, Rainha da Tumba +1 Morto-vivo)
  const ruler = state.rulerId ? RULER_MAP[state.rulerId] : null;
  if (ruler && ruler.traitBonus && REC_TRAIT_IDX[ruler.traitBonus] !== undefined) {
    vec[REC_TRAIT_IDX[ruler.traitBonus]] += 1;
  }

  // 2. Bônus do Boneco (Dummy) de Origem e Classe (0 vagas no time)
  if (r.dummyEnabled) {
    if (r.dummyOrigin && REC_TRAIT_IDX[r.dummyOrigin] !== undefined) {
      vec[REC_TRAIT_IDX[r.dummyOrigin]] += 1;
    }
    if (r.dummyClass && REC_TRAIT_IDX[r.dummyClass] !== undefined) {
      vec[REC_TRAIT_IDX[r.dummyClass]] += 1;
    }
  }

  // 3. Bônus de Emblemas de Atributo configurados no Otimizador
  if (Array.isArray(r.emblemTraits)) {
    r.emblemTraits.forEach(tid => {
      if (REC_TRAIT_IDX[tid] !== undefined) {
        vec[REC_TRAIT_IDX[tid]] += 1;
      }
    });
  }

  return vec;
}

export function getRecommenderBonusBadges() {
  const badges = [];
  const r = state.recommender;
  const ruler = state.rulerId ? RULER_MAP[state.rulerId] : null;
  if (ruler && ruler.traitBonus && TRAIT_MAP[ruler.traitBonus]) {
    const tr = TRAIT_MAP[ruler.traitBonus];
    badges.push({ type: "ruler", label: `${ruler.icon} ${ruler.name}: +1 ${tr.name}` });
  }
  if (r.dummyEnabled) {
    const o = TRAIT_MAP[r.dummyOrigin];
    const c = TRAIT_MAP[r.dummyClass];
    const parts = [o ? `+1 ${o.name}` : "", c ? `+1 ${c.name}` : ""].filter(Boolean);
    if (parts.length) {
      badges.push({ type: "dummy", label: `🪆 Dummy: ${parts.join(" • ")}` });
    }
  }
  if (Array.isArray(r.emblemTraits) && r.emblemTraits.length) {
    const grouped = {};
    r.emblemTraits.forEach(tid => { grouped[tid] = (grouped[tid] || 0) + 1; });
    Object.entries(grouped).forEach(([tid, cnt]) => {
      const tr = TRAIT_MAP[tid];
      if (tr) {
        badges.push({ type: "emblem", label: `🎒 Emblema: +${cnt} ${tr.name}` });
      }
    });
  }
  return badges;
}

export function syncBuilderContextToRecommender(opts = {}) {
  const r = state.recommender;
  let changed = false;

  // Sincronizar tamanho do time automaticamente se não tiver sido travado manualmente (ou se forçado)
  const suggestedSize = getRecommendedTeamSizeFromRuler(state.rulerId);
  if (opts.forceSize || !r.teamSizeManual) {
    if (r.teamSize !== suggestedSize) {
      r.teamSize = suggestedSize;
      changed = true;
    }
    if (opts.forceSize) r.teamSizeManual = false;
  }

  // Sincronizar modificador Boneco de Atributo (trait_dummy)
  if (opts.fromModifierChange) {
    if (state.modifierId === "trait_dummy" && !r.dummyEnabled) {
      r.dummyEnabled = true;
      changed = true;
    }
  }

  // Sincronizar emblemas equipados no Builder (quando solicitado)
  if (opts.syncEmblems) {
    const boardEmblems = [];
    Object.values(state.board).forEach(u => {
      if (u && u.equip && EQUIP_MAP[u.equip] && EQUIP_MAP[u.equip].traitGrant) {
        boardEmblems.push(EQUIP_MAP[u.equip].traitGrant);
      }
    });
    r.emblemTraits = boardEmblems;
    changed = true;
  }

  if (changed || opts.alwaysMarkDirty) {
    markRecommenderDirty();
  } else if (state.activeTab === "recommender") {
    renderRecommenderControls();
  }
}

function getRecommenderCacheKey(modeOverride = null) {
  const r = state.recommender;
  const mode = modeOverride || r.mode;
  const ownedSorted = [...r.ownedIds].sort();
  const traitsSorted = [...r.desiredTraits].sort();
  const unlockedSorted = [...(r.unlockedMissionIds || [])].sort();
  const emblemsSorted = [...(r.emblemTraits || [])].sort();
  const bonusVec = computeRecommenderBonusVector();
  const levelsKey = RECOMMENDER_LEVELS.map(l => `${l.min}:${l.pts}`).join(",");
  return JSON.stringify([
    "v6_sa_missions_emblems",
    r.teamSize,
    ownedSorted,
    mode,
    traitsSorted,
    r.traitMin,
    r.traitLogic,
    levelsKey,
    REC_SUGGEST_TIER,
    bonusVec,
    unlockedSorted,
    emblemsSorted
  ]);
}

function canAutoRunRecommender() {
  return true;
}

function setRecommenderCache(key, entry) {
  if (recommenderCache.has(key)) recommenderCache.delete(key);
  else if (recommenderCache.size >= RECOMMENDER_CACHE_LIMIT) {
    const oldestKey = recommenderCache.keys().next().value;
    recommenderCache.delete(oldestKey);
  }
  recommenderCache.set(key, entry);
}

function computeTraitPts(c) {
  let pts = 0;
  for (let j = 0; j < RECOMMENDER_LEVELS.length; j++) {
    if (c >= RECOMMENDER_LEVELS[j].min) pts = RECOMMENDER_LEVELS[j].pts;
  }
  return pts;
}

function computeHeroImmediateImpact(troopIdx, curCounts) {
  const t = TROOPS[troopIdx];
  const oIdx = REC_TRAIT_IDX[t.origin];
  const cIdx = REC_TRAIT_IDX[t.cls];
  const oldO = curCounts[oIdx] || 0;
  const newO = oldO + 1;
  const oldC = curCounts[cIdx] || 0;
  const newC = oldC + 1;

  const deltaS = (computeTraitPts(newO) - computeTraitPts(oldO)) + (computeTraitPts(newC) - computeTraitPts(oldC));
  const deltaA = ((oldO < 2 && newO >= 2) ? 1 : 0) + ((oldC < 2 && newC >= 2) ? 1 : 0);
  const prog = ((oldO === 2 && newO === 3) ? 1 : 0) + ((oldC === 2 && newC === 3) ? 1 : 0);

  const buildTag = (meta, oldCnt, newCnt) => {
    if (oldCnt < 4 && newCnt >= 4) {
      return { prio: 4, html: `<span class="rec-sugg-tag is-lv4">${meta.icon}4✓</span>`, text: `fecha ${meta.name} Nv.4` };
    }
    if (oldCnt < 2 && newCnt >= 2) {
      return { prio: 3, html: `<span class="rec-sugg-tag is-lv2">${meta.icon}2✓</span>`, text: `ativa ${meta.name} Nv.2` };
    }
    if (newCnt === 3) {
      return { prio: 2, html: `<span class="rec-sugg-tag is-near">${meta.icon}3/4</span>`, text: `${meta.name} 3/4` };
    }
    if (newCnt === 1) {
      return { prio: 0, html: `<span class="rec-sugg-tag">${meta.icon}1/2</span>`, text: `${meta.name} 1/2` };
    }
    return { prio: 1, html: `<span class="rec-sugg-tag">${meta.icon}${newCnt}</span>`, text: `${meta.name} ${newCnt}` };
  };

  const tO = buildTag(TRAIT_MAP[t.origin], oldO, newO);
  const tC = buildTag(TRAIT_MAP[t.cls], oldC, newC);
  const tags = [tO, tC].sort((x, y) => y.prio - x.prio);

  const bothFresh = tO.prio === 0 && tC.prio === 0;
  const reasonHtml = bothFresh
    ? `<span class="rec-sugg-tag">${TRAIT_MAP[t.origin].icon}${TRAIT_MAP[t.cls].icon}</span>`
    : tags.map(tg => tg.html).join("");
  const reasonText = bothFresh
    ? `${TRAIT_MAP[t.origin].name} • ${TRAIT_MAP[t.cls].name}`
    : tags.filter(tg => tg.prio >= 2 || bothFresh).map(tg => tg.text).join("; ") || tags.map(tg => tg.text).join("; ");

  return { deltaS, deltaA, prog, reasonHtml, reasonText };
}

function computeSuggestionsFromStats(suggestStats, ownedIds, isLocalEstimate = false) {
  if (!suggestStats || !suggestStats.eliteTotal || suggestStats.bestS < 0 || !Array.isArray(suggestStats.heroCount)) {
    return null;
  }
  const eliteTotal = suggestStats.eliteTotal;
  const heroCount = suggestStats.heroCount;
  const eliteBestM = typeof suggestStats.bestM === "number" ? suggestStats.bestM : 0;
  const ownedIdxSet = new Set();
  const ownedIdxs = [];
  for (let i = 0; i < ownedIds.length; i++) {
    const idx = REC_TROOP_IDX[ownedIds[i]];
    if (idx !== undefined && !ownedIdxSet.has(idx)) {
      ownedIdxSet.add(idx);
      ownedIdxs.push(idx);
    }
  }

  const bonusVec = computeRecommenderBonusVector();
  const curCounts = computeComboTraitCounts(ownedIdxs, bonusVec);
  const unlockedSet = getUnlockedMissionSet();

  const prevOrderMap = new Map();
  const prevDisplayed = state.recommender.lastDisplayedSuggestions;
  if (prevDisplayed && Array.isArray(prevDisplayed.allItems || prevDisplayed.items)) {
    const prevList = prevDisplayed.allItems || prevDisplayed.items;
    prevList.forEach((it, pos) => { prevOrderMap.set(it.id, pos); });
  }

  const items = [];
  for (let idx = 0; idx < TROOPS.length; idx++) {
    if (ownedIdxSet.has(idx)) continue;
    const count = heroCount[idx] || 0;
    if (count > 0) {
      const pct = Math.round((count / eliteTotal) * 100);
      const isLockedMission = isTroopMissionLocked(TROOPS[idx], unlockedSet);
      const impact = computeHeroImmediateImpact(idx, curCounts);
      items.push({
        idx,
        id: TROOPS[idx].id,
        count,
        eliteTotal,
        pct,
        pctLabel: pct === 0 ? "<1%" : `${pct}%`,
        isLockedMission,
        impact
      });
    }
  }

  items.sort((a, b) => {
    const mA = a.isLockedMission ? 1 : 0;
    const mB = b.isLockedMission ? 1 : 0;
    if (mA !== mB) return mA - mB;
    if (b.count !== a.count) return b.count - a.count;
    if (b.impact.deltaS !== a.impact.deltaS) return b.impact.deltaS - a.impact.deltaS;
    if (b.impact.deltaA !== a.impact.deltaA) return b.impact.deltaA - a.impact.deltaA;
    if (b.impact.prog !== a.impact.prog) return b.impact.prog - a.impact.prog;
    const pA = prevOrderMap.has(a.id) ? prevOrderMap.get(a.id) : 9999;
    const pB = prevOrderMap.has(b.id) ? prevOrderMap.get(b.id) : 9999;
    if (pA !== pB) return pA - pB;
    return TROOPS[a.idx].name.localeCompare(TROOPS[b.idx].name, "pt-BR");
  });

  // Se houver comps sem missão bloqueada (bestM === 0), ocultar bloqueados;
  // se TODAS as comps válidas exigem missão (bestM > 0), nunca ocultar a peça obrigatória!
  const bestItems = eliteBestM === 0
    ? (() => {
        const unlockedItems = items.filter(it => !it.isLockedMission);
        return unlockedItems.length > 0 ? unlockedItems : items;
      })()
    : items;

  return {
    bestM: eliteBestM,
    bestS: suggestStats.bestS,
    bestA: suggestStats.bestA,
    poolBestS: typeof suggestStats.poolBestS === "number" ? suggestStats.poolBestS : undefined,
    poolBestA: typeof suggestStats.poolBestA === "number" ? suggestStats.poolBestA : undefined,
    eliteTotal,
    items: bestItems,
    allItems: bestItems,
    isLocalEstimate
  };
}

function captureRecommenderSnapshot() {
  const r = state.recommender;
  const prevData = getCurrentSuggestionData() || r.lastDisplayedSuggestions;
  const prevList = prevData ? (prevData.allItems || prevData.items || []) : [];
  return {
    rulerId: state.rulerId,
    modifierId: state.modifierId,
    ownedIds: [...r.ownedIds],
    mode: r.mode,
    teamSize: r.teamSize,
    teamSizeManual: r.teamSizeManual,
    desiredTraits: [...r.desiredTraits],
    traitMin: r.traitMin,
    traitLogic: r.traitLogic,
    emblemTraits: [...(r.emblemTraits || [])],
    unlockedMissionIds: [...(r.unlockedMissionIds || [])],
    pinnedCompIds: Array.isArray(r.pinnedCompIds) ? [...r.pinnedCompIds] : null,
    dummyEnabled: !!r.dummyEnabled,
    dummyOrigin: r.dummyOrigin,
    dummyClass: r.dummyClass,
    prevData: prevData
      ? {
          bestM: typeof prevData.bestM === "number" ? prevData.bestM : 0,
          bestS: prevData.bestS,
          bestA: prevData.bestA,
          eliteTotal: prevData.eliteTotal,
          items: prevList.map(s => ({ ...s })),
          allItems: prevList.map(s => ({ ...s })),
          isLocalEstimate: true
        }
      : null
  };
}

export function pushRecommenderHistory(label = "") {
  const r = state.recommender;
  const snap = captureRecommenderSnapshot();
  snap.label = label;
  r.undoStack.push(snap);
  if (r.undoStack.length > REC_UNDO_MAX) r.undoStack.shift();
  updateUndoBtn();
}

function announceRecommender(msg) {
  const el = document.getElementById("recLiveRegion");
  if (!el) return;
  el.textContent = "";
  setTimeout(() => { el.textContent = msg; }, 20);
}

export function undoRecommender() {
  const r = state.recommender;
  if (!r.undoStack || !r.undoStack.length) return;
  const snap = r.undoStack.pop();

  if (recommenderTapTimer) {
    clearTimeout(recommenderTapTimer);
    recommenderTapTimer = null;
  }

  let boardChanged = false;
  if (state.rulerId !== snap.rulerId || state.modifierId !== snap.modifierId) {
    state.rulerId = snap.rulerId;
    state.modifierId = snap.modifierId;
    boardChanged = true;
  }

  r.ownedIds = snap.ownedIds;
  r.mode = snap.mode;
  r.teamSize = snap.teamSize;
  r.teamSizeManual = snap.teamSizeManual;
  r.desiredTraits = snap.desiredTraits;
  r.traitMin = snap.traitMin;
  r.traitLogic = snap.traitLogic;
  r.emblemTraits = snap.emblemTraits;
  r.unlockedMissionIds = Array.isArray(snap.unlockedMissionIds) ? snap.unlockedMissionIds : [];
  r.pinnedCompIds = Array.isArray(snap.pinnedCompIds) ? snap.pinnedCompIds : null;
  r.dummyEnabled = snap.dummyEnabled;
  r.dummyOrigin = snap.dummyOrigin;
  r.dummyClass = snap.dummyClass;

  const ownedSet = new Set(r.ownedIds);
  if (snap.prevData && Array.isArray(snap.prevData.items)) {
    const restoredItems = snap.prevData.items.filter(s => !ownedSet.has(s.id));
    r.localSuggestions = restoredItems.length > 0
      ? { ...snap.prevData, items: restoredItems, allItems: restoredItems, isLocalEstimate: true }
      : null;
  } else {
    r.localSuggestions = null;
  }

  if (boardChanged) {
    saveBoardStorage();
    if (deps.renderAll) deps.renderAll();
  }

  markRecommenderDirty({ preserveLocal: true, preserveUndo: true });
  updateUndoBtn();
  const msg = snap.label ? `↩ Desfeito: ${snap.label}` : "↩ Última ação desfeita.";
  showToast(msg);
  announceRecommender(msg);
}

function hasActiveMatchState() {
  const r = state.recommender;
  return Boolean(
    r.ownedIds.length ||
    (r.emblemTraits && r.emblemTraits.length) ||
    r.dummyEnabled ||
    r.desiredTraits.length ||
    (r.unlockedMissionIds && r.unlockedMissionIds.length) ||
    r.pinnedCompIds ||
    state.modifierId ||
    r.mode !== "include" ||
    r.teamSizeManual
  );
}

export function resetRecommenderMatch() {
  const r = state.recommender;
  if (!hasActiveMatchState()) {
    showToast("Partida já está limpa.");
    return;
  }
  pushRecommenderHistory("Nova Partida");
  r.ownedIds = [];
  r.emblemTraits = [];
  r.dummyEnabled = false;
  r.desiredTraits = [];
  r.unlockedMissionIds = [];
  r.pinnedCompIds = null;
  r.mode = "include";
  r.teamSizeManual = false;
  r.teamSize = getRecommendedTeamSizeFromRuler(state.rulerId);
  r.heroSearch = "";
  r.heroOriginFilter = "all";
  r.heroClassFilter = "all";
  r.showAllSuggestions = false;
  r.isStaleSession = false;
  r.showAllBlockers = false;
  state.modifierId = null;

  const searchEl = document.getElementById("recHeroSearch");
  if (searchEl) searchEl.value = "";

  saveBoardStorage();
  if (deps.renderAll) deps.renderAll();
  markRecommenderDirty({ preserveUndo: true });
  showToast("🔄 Nova partida pronta (Líder mantido)", "Desfazer", undoRecommender);
  announceRecommender("Nova partida iniciada. Líder mantido.");
}

function getCurrentSuggestionData() {
  const r = state.recommender;
  const ownedSet = new Set(r.ownedIds);

  if (r.localSuggestions && typeof r.localSuggestions === "object") {
    const srcList = r.localSuggestions.allItems || r.localSuggestions.items || [];
    const filtered = srcList.filter(item => !ownedSet.has(item.id));
    return {
      ...r.localSuggestions,
      items: filtered,
      allItems: filtered
    };
  }

  const res = r.lastResult;
  if (!res) return null;

  if (r.mode === "include" && res.mode === "include" && res.suggestStats) {
    return computeSuggestionsFromStats(res.suggestStats, r.ownedIds, false);
  }
  if (r.mode === "pool" && res.mode === "pool" && res.poolSuggStats) {
    return computeSuggestionsFromStats(res.poolSuggStats, r.ownedIds, false);
  }
  return null;
}

function arraysEqualSorted(a, b) {
  const sa = [...(a || [])].sort();
  const sb = [...(b || [])].sort();
  if (sa.length !== sb.length) return false;
  for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) return false;
  return true;
}

function computeInstantLocalSuggestions() {
  const r = state.recommender;
  if (r.mode !== "include") return null;
  const src = r.lastResult && r.lastResult.mode === "include" ? r.lastResult : null;
  if (!src || !Array.isArray(src.top) || !src.top.length) return null;
  // Só usar estimativa local quando a amostra é COMPLETA (evita viés lexicográfico de truncamento!)
  if (typeof src.topTies !== "number" || src.topTies > src.top.length) return null;
  if (src.teamSize !== r.teamSize) return null;
  if (src.traitMin !== r.traitMin || src.traitLogic !== r.traitLogic) return null;
  const curBonus = computeRecommenderBonusVector();
  const srcBonus = src.bonusCountsSnapshot || new Array(12).fill(0);
  for (let i = 0; i < 12; i++) {
    if (curBonus[i] !== srcBonus[i]) return null;
  }
  if (!arraysEqualSorted(src.desiredTraitsSnapshot, r.desiredTraits)) return null;
  if (!arraysEqualSorted(src.unlockedMissionSnapshot, r.unlockedMissionIds)) return null;
  if (!arraysEqualSorted(src.emblemTraitsSnapshot, r.emblemTraits)) return null;

  const ownedIdxs = r.ownedIds.map(id => REC_TROOP_IDX[id]).filter(i => i !== undefined);
  if (ownedIdxs.length > r.teamSize) return null;

  const filtered = [];
  for (let i = 0; i < src.top.length; i++) {
    const combo = src.top[i];
    const ids = combo.ids;
    let ok = true;
    for (let j = 0; j < ownedIdxs.length; j++) {
      if (!ids.includes(ownedIdxs[j])) { ok = false; break; }
    }
    if (ok) filtered.push(combo);
  }
  if (!filtered.length) return null;

  const ownedIdxSet = new Set(ownedIdxs);
  const unlockedSet = getUnlockedMissionSet();
  let localBestM = 999;
  let localBestS = -1;
  let localBestA = -1;
  const comboM = new Int8Array(filtered.length);
  for (let i = 0; i < filtered.length; i++) {
    const c = filtered[i];
    let mCnt = 0;
    for (let j = 0; j < c.ids.length; j++) {
      const hIdx = c.ids[j];
      if (!ownedIdxSet.has(hIdx) && isTroopMissionLocked(TROOPS[hIdx], unlockedSet)) mCnt++;
    }
    comboM[i] = mCnt;
    if (mCnt < localBestM || (mCnt === localBestM && (c.s > localBestS || (c.s === localBestS && c.a > localBestA)))) {
      localBestM = mCnt;
      localBestS = c.s;
      localBestA = c.a;
    }
  }

  const heroCount = new Array(TROOPS.length).fill(0);
  let eliteTotal = 0;
  for (let i = 0; i < filtered.length; i++) {
    const c = filtered[i];
    if (comboM[i] === localBestM && c.s === localBestS && c.a === localBestA) {
      eliteTotal++;
      const ids = c.ids;
      for (let j = 0; j < ids.length; j++) {
        heroCount[ids[j]]++;
      }
    }
  }

  return computeSuggestionsFromStats(
    { bestM: localBestM, bestS: localBestS, bestA: localBestA, eliteTotal, heroCount },
    r.ownedIds,
    true
  );
}

function getActiveBlockers() {
  const r = state.recommender;
  if (r.mode !== "include" || !r.ownedIds.length) return [];
  const res = r.lastResult;
  if (!res || res.mode !== "include" || !Array.isArray(res.blockers)) return [];
  const ownedSet = new Set(r.ownedIds);
  return res.blockers
    .map(b => ({
      ...b,
      hero: TROOPS[b.heroIdx],
      replacement: (b.replacementIdx >= 0 && TROOPS[b.replacementIdx]) ? TROOPS[b.replacementIdx] : null
    }))
    .filter(b => b.hero && ownedSet.has(b.hero.id));
}

function sellBlockerHero(heroId) {
  const idx = state.recommender.ownedIds.indexOf(heroId);
  if (idx < 0) return;
  const name = TROOP_MAP[heroId] ? TROOP_MAP[heroId].name : "Tropa";
  pushRecommenderHistory(`Vender ${name}`);
  state.recommender.ownedIds.splice(idx, 1);
  markRecommenderDirty({ preserveUndo: true });
  showToast(`💸 ${name} vendida!`, "Desfazer", undoRecommender);
  announceRecommender(`${name} vendida.`);
}

function swapBlockerHero(heroId, replacementId) {
  const r = state.recommender;
  const oldName = TROOP_MAP[heroId] ? TROOP_MAP[heroId].name : "Tropa";
  const newName = TROOP_MAP[replacementId] ? TROOP_MAP[replacementId].name : "nova tropa";
  pushRecommenderHistory(`Trocar ${oldName}`);
  const idx = r.ownedIds.indexOf(heroId);
  if (idx >= 0) r.ownedIds.splice(idx, 1);
  if (replacementId && TROOP_MAP[replacementId] && !r.ownedIds.includes(replacementId)) {
    r.ownedIds.push(replacementId);
  }
  markRecommenderDirty({ preserveUndo: true });
  showToast(`🔄 ${oldName} → ${newName}!`, "Desfazer", undoRecommender);
  announceRecommender(`${oldName} trocada por ${newName}.`);
}

function renderBlockerBanner() {
  const banner = document.getElementById("recBlockerBanner");
  if (!banner) return;
  const blockers = getActiveBlockers();
  if (!blockers.length) {
    banner.classList.remove("show");
    banner.innerHTML = "";
    state.recommender.showAllBlockers = false;
    return;
  }

  const bestTarget = blockers[0];
  const oldS = bestTarget.oldS >= 0 ? bestTarget.oldS : 0;
  const oldA = bestTarget.oldA >= 0 ? bestTarget.oldA : 0;
  const bestNewS = bestTarget.newS;
  const bestNewA = bestTarget.newA;
  const showAll = !!state.recommender.showAllBlockers;
  const defaultLimit = state.recommender.compact ? 1 : 2;
  const visibleBlockers = showAll ? blockers : blockers.slice(0, defaultLimit);
  const hiddenCount = blockers.length - visibleBlockers.length;

  let headText = "";
  if (bestTarget.unlocksValid) {
    headText = `⚠️ Libera comp válida (Score ${bestNewS}) vendendo/trocando 1 peça`;
  } else if (bestNewS > oldS) {
    headText = `⚠️ Score ${oldS} → ${bestNewS} vendendo ou trocando 1 peça`;
  } else if (bestNewA > oldA) {
    const dA = bestNewA - oldA;
    headText = `⚠️ +${dA} sinergia${dA > 1 ? "s" : ""} ativa${dA > 1 ? "s" : ""} (a: ${oldA} → ${bestNewA}) trocando 1 peça`;
  } else {
    headText = `⚠️ Evita tropa bloqueada (Score ${bestNewS}) trocando 1 peça`;
  }

  const rowsHtml = visibleBlockers.map(b => {
    const h = b.hero;
    const rep = b.replacement;
    let gainTxt = "";
    if (b.unlocksValid) {
      gainTxt = `libera S${b.newS}`;
    } else if (b.newS > oldS && b.newA > oldA) {
      gainTxt = `+${b.newS - oldS} Score • +${b.newA - oldA} atv.`;
    } else if (b.newS > oldS) {
      gainTxt = `+${b.newS - oldS} Score`;
    } else if (b.newA > oldA) {
      const dA = b.newA - oldA;
      gainTxt = `+${dA} ativo${dA > 1 ? "s" : ""} (a=${b.newA})`;
    } else {
      gainTxt = `sem missão (S${b.newS})`;
    }
    const swapLabel = rep ? `⇄ ${rep.icon} ${escapeHtml(rep.short)}` : "";
    const swapBtn = rep
      ? `<button type="button" class="rec-swap-btn" data-swap-from="${h.id}" data-swap-to="${rep.id}" aria-label="Trocar ${escapeHtml(h.name)} por ${escapeHtml(rep.name)}">${swapLabel}</button>`
      : "";
    return `
      <div class="rec-blocker-row">
        <span class="rec-blocker-desc">${h.icon} <strong>${escapeHtml(h.name)}</strong> · ${gainTxt}</span>
        <span class="rec-blocker-actions">
          <button type="button" class="rec-sell-btn" data-sell-hero="${h.id}" aria-label="Vender ${escapeHtml(h.name)}">💸 Vender</button>
          ${swapBtn}
        </span>
      </div>
    `;
  }).join("");

  const moreBtnHtml = blockers.length > defaultLimit
    ? `<button type="button" class="rec-blocker-more-btn" id="btnRecBlockerMore">${showAll ? "▴ Mostrar principais" : `▾ Ver +${hiddenCount} opções`}</button>`
    : "";

  banner.innerHTML = `
    <div class="rec-blocker-head">
      <span>${headText}</span>
    </div>
    <div class="rec-blocker-list">${rowsHtml}</div>
    ${moreBtnHtml}
  `;
  banner.classList.add("show");

  banner.querySelectorAll("[data-sell-hero]").forEach(btn => {
    btn.addEventListener("click", () => sellBlockerHero(btn.dataset.sellHero));
  });
  banner.querySelectorAll("[data-swap-from]").forEach(btn => {
    btn.addEventListener("click", () => swapBlockerHero(btn.dataset.swapFrom, btn.dataset.swapTo));
  });
  const moreBtn = document.getElementById("btnRecBlockerMore");
  if (moreBtn) {
    moreBtn.addEventListener("click", () => {
      state.recommender.showAllBlockers = !state.recommender.showAllBlockers;
      renderBlockerBanner();
    });
  }
}

function getRecommenderValidation() {
  const r = state.recommender;
  const n = r.ownedIds.length;
  if (Array.isArray(r.emblemTraits) && r.emblemTraits.length > r.teamSize) {
    return {
      title: `Você adicionou ${r.emblemTraits.length} emblemas para um time de ${r.teamSize}.`,
      msg: `Cada herói em campo suporta apenas 1 emblema. Remova ${r.emblemTraits.length - r.teamSize} emblema(s) ou aumente o tamanho do time.`,
      fixLabel: `Ajustar emblemas para ${r.teamSize}`,
      fixAction: () => {
        pushRecommenderHistory("Ajustar emblemas");
        state.recommender.emblemTraits = state.recommender.emblemTraits.slice(0, r.teamSize);
        markRecommenderDirty({ preserveUndo: true });
      }
    };
  }
  if (r.mode === "include" && n > r.teamSize) {
    return {
      title: `Você marcou ${n} heróis para um time de ${r.teamSize}.`,
      msg: `No modo "Incluir obrigatoriamente" todos os heróis marcados precisam caber no time. Troque para "Usar só os que tenho", aumente o tamanho do time ou desmarque ${n - r.teamSize} herói(s).`,
      fixLabel: 'Trocar para "Usar só os que tenho"',
      fixAction: () => {
        pushRecommenderHistory("Trocar modo para Pool");
        state.recommender.mode = "pool";
        markRecommenderDirty({ preserveUndo: true });
      }
    };
  }
  if (r.mode === "pool" && n < r.teamSize) {
    const faltam = r.teamSize - n;
    return {
      title: `Faltam ${faltam} herói(s) para montar um time de ${r.teamSize}.`,
      msg: `No modo "Usar só os que tenho" você marcou ${n} de ${r.teamSize} heróis necessários. Marque mais ${faltam} herói(s) na grade ou volte para "Incluir obrigatoriamente".`,
      fixLabel: 'Trocar para "Incluir obrigatoriamente"',
      fixAction: () => {
        pushRecommenderHistory("Trocar modo para Incluir");
        state.recommender.mode = "include";
        markRecommenderDirty({ preserveUndo: true });
      }
    };
  }
  return null;
}

function terminateRecommenderWorker() {
  if (recommenderWorker) {
    try { recommenderWorker.terminate(); } catch (_) {}
    recommenderWorker = null;
  }
  if (recommenderWorkerUrl) {
    try { URL.revokeObjectURL(recommenderWorkerUrl); } catch (_) {}
    recommenderWorkerUrl = null;
  }
  workerBusySince = 0;
  activeJobMeta = null;
}

function getOrCreateRecommenderWorker() {
  if (recommenderWorker) return recommenderWorker;
  const blob = new Blob([createRecommenderWorkerSource()], { type: "application/javascript" });
  recommenderWorkerUrl = URL.createObjectURL(blob);
  recommenderWorker = new Worker(recommenderWorkerUrl);

  recommenderWorker.onmessage = (ev) => {
    const res = ev.data;
    workerBusySince = 0;
    if (!res || res.jobId !== recommenderJobId) return;
    const meta = activeJobMeta;
    activeJobMeta = null;
    if (!meta) return;

    const r = state.recommender;
    const suggData = meta.snapshotMeta.mode === "include" && res.suggestStats
      ? computeSuggestionsFromStats(res.suggestStats, meta.snapshotMeta.ownedSnapshot, false)
      : (meta.snapshotMeta.mode === "pool" && res.poolSuggStats
          ? computeSuggestionsFromStats(res.poolSuggStats, meta.snapshotMeta.ownedSnapshot, false)
          : null);
    const entry = {
      ...res,
      ...meta.snapshotMeta,
      suggestStats: res.suggestStats,
      poolSuggStats: res.poolSuggStats || null,
      suggestions: suggData ? suggData.items : [],
      fromCache: false
    };
    setRecommenderCache(meta.cacheKey, entry);

    r.isSearching = false;
    r.stale = false;
    r.localSuggestions = null;
    r.visibleCount = RECOMMENDER_PAGE_SIZE;
    r.lastResult = entry;
    renderRecommenderControls();
    renderRecommenderResults();
    if (recommenderTapTimer) {
      clearTimeout(recommenderTapTimer);
      recommenderTapTimer = null;
      renderRecommenderSuggestions();
    }
  };

  recommenderWorker.onerror = () => {
    workerBusySince = 0;
    activeJobMeta = null;
    terminateRecommenderWorker();
    state.recommender.isSearching = false;
    renderRecommenderControls();
    renderRecommenderResults();
    showToast("Erro ao calcular combinações.");
  };

  return recommenderWorker;
}

function scheduleRecommenderAutoSearch(opts = {}) {
  clearTimeout(recommenderAutoTimer);
  recommenderAutoTimer = null;

  if (state.recommender.isSearching && workerBusySince && (Date.now() - workerBusySince > REC_WORKER_PREEMPT_MS)) {
    recommenderJobId++;
    terminateRecommenderWorker();
    state.recommender.isSearching = false;
  }

  if (!canAutoRunRecommender()) return;

  const delay = opts.immediate ? 0 : REC_AUTO_SEARCH_DEBOUNCE_MS;
  if (delay === 0) {
    runRecommenderSearch({ auto: true });
    return;
  }

  recommenderAutoTimer = setTimeout(() => {
    recommenderAutoTimer = null;
    runRecommenderSearch({ auto: true });
  }, delay);
}

export function markRecommenderDirty(opts = {}) {
  const r = state.recommender;
  if (r.lastResult) r.stale = true;
  if (!opts.preserveLocal) r.localSuggestions = null;

  saveRecommenderStorage();
  scheduleRecommenderAutoSearch({ immediate: !!opts.immediate });
  updateUndoBtn();
  renderRecommenderControls();
  renderRecommenderResults({ skipSuggestions: !!opts.deferSuggestionsRender });
}

function toggleRecommenderHero(troopId, opts = {}) {
  if (!TROOP_MAP[troopId]) return;
  const r = state.recommender;
  const troop = TROOP_MAP[troopId];
  const fromSuggestion = !!opts.fromSuggestion;
  const fromCompactOwned = !!opts.fromCompactOwned;
  const fromHeroCard = !!opts.fromHeroCard;
  const existingIdx = r.ownedIds.indexOf(troopId);

  if (fromSuggestion && existingIdx >= 0) return;

  if (recommenderTapTimer) {
    clearTimeout(recommenderTapTimer);
    recommenderTapTimer = null;
  }

  pushRecommenderHistory(existingIdx >= 0 ? `Remover ${troop.name}` : `Adicionar ${troop.name}`);

  if (existingIdx >= 0) {
    r.ownedIds.splice(existingIdx, 1);
    markRecommenderDirty({ preserveLocal: false, preserveUndo: true, immediate: true });
    if (fromCompactOwned) {
      showToast(`${troop.icon} ${troop.name} removido.`, "Desfazer", undoRecommender);
    }
    announceRecommender(`${troop.name} removido.`);
    return;
  }

  r.ownedIds.push(troopId);

  // No modo compacto, marcar herói via busca em ＋ Heróis limpa a busca e volta para as sugestões
  if (fromHeroCard && r.compact && r.heroSearch && r.heroSearch.trim().length > 0) {
    r.heroSearch = "";
    const searchEl = document.getElementById("recHeroSearch");
    if (searchEl) searchEl.value = "";
    r.compactShowHeroes = false;
    syncRecommenderCompactShell();
  }

  const instant = computeInstantLocalSuggestions();
  r.localSuggestions = instant || null;

  if (fromSuggestion && opts.chipEl) {
    opts.chipEl.classList.add("just-tapped");
    opts.chipEl.disabled = true;
    const pctEl = opts.chipEl.querySelector(".rec-sugg-pct");
    if (pctEl) pctEl.textContent = "✓";

    markRecommenderDirty({
      preserveLocal: true,
      preserveUndo: true,
      deferSuggestionsRender: true,
      immediate: true
    });
    announceRecommender(`${troop.name} adicionado.`);
    recommenderTapTimer = setTimeout(() => {
      recommenderTapTimer = null;
      renderRecommenderSuggestions();
    }, REC_TAP_FEEDBACK_MS);
  } else {
    markRecommenderDirty({
      preserveLocal: true,
      preserveUndo: true,
      immediate: true
    });
    announceRecommender(`${troop.name} adicionado.`);
  }
}

function createRecommenderWorkerSource() {
  return `
    self.onmessage = function(ev) {
      const d = ev.data;
      const t0 = performance.now();
      const troops = d.troops;
      const nTroops = troops.length;
      const troopMission = d.troopMission || new Array(nTroops).fill(0);
      const teamSize = d.teamSize;
      const ownedIdxs = d.ownedIdxs;
      const mode = d.mode;
      const includePoolSugg = !!d.includePoolSugg;
      const desiredTraits = d.desiredTraits;
      const desiredMin = d.desiredMin;
      const desiredLogic = d.desiredLogic;
      const levels = d.levels;
      const topK = d.topK;
      const suggestTier = d.suggestTier === "sa" ? "sa" : "s";
      const tierSa = suggestTier === "sa";

      const emblemTraitIdxs = Array.isArray(d.emblemTraitIdxs) ? d.emblemTraitIdxs : [];
      const E = emblemTraitIdxs.length;
      const embMult = new Int8Array(12);
      const uniqueEmbTraits = [];
      for (let i = 0; i < E; i++) {
        const et = emblemTraitIdxs[i] | 0;
        if (embMult[et] === 0) uniqueEmbTraits.push(et);
        embMult[et]++;
      }

      const bonusCounts = new Int8Array(12);
      let maxBonus = 0;
      if (Array.isArray(d.bonusCounts)) {
        for (let i = 0; i < 12; i++) {
          const bv = d.bonusCounts[i] | 0;
          bonusCounts[i] = bv;
          if (bv > maxBonus) maxBonus = bv;
        }
      }

      const maxPossibleCount = teamSize + maxBonus;
      const ptsByCount = new Int8Array(maxPossibleCount + 1);
      const activeByCount = new Int8Array(maxPossibleCount + 1);
      for (let c = 0; c <= maxPossibleCount; c++) {
        let pts = 0;
        for (let j = 0; j < levels.length; j++) {
          if (c >= levels[j].min) pts = levels[j].pts;
        }
        ptsByCount[c] = pts;
        activeByCount[c] = pts > 0 ? 1 : 0;
      }

      const hasFilter = desiredTraits.length > 0;
      const isAnd = desiredLogic === "AND";
      const nDes = desiredTraits.length;

      function nCr(n, k) {
        if (k < 0 || k > n) return 0;
        if (k === 0 || k === n) return 1;
        if (k > n - k) k = n - k;
        let res = 1;
        for (let i = 1; i <= k; i++) {
          res = (res * (n - k + i)) / i;
        }
        return Math.round(res);
      }

      // Validação exata de emblemas:
      // 1 emblema por herói em campo, e um emblema de atributo X só pode ir em herói que NÃO possui X.
      function canAssignEmblems(comboIds, curCounts) {
        if (E === 0) return true;
        if (E > teamSize) return false;
        if (E === 1) {
          const t = emblemTraitIdxs[0];
          return (curCounts[t] - bonusCounts[t]) < teamSize;
        }
        for (let u = 0; u < uniqueEmbTraits.length; u++) {
          const t = uniqueEmbTraits[u];
          if (teamSize - (curCounts[t] - bonusCounts[t]) < embMult[t]) return false;
        }
        const nC = comboIds.length;
        function match(ei, usedMask) {
          if (ei === E) return true;
          const emb = emblemTraitIdxs[ei];
          for (let hi = 0; hi < nC; hi++) {
            const bit = 1 << hi;
            if (usedMask & bit) continue;
            const pair = troops[comboIds[hi]];
            if (pair[0] !== emb && pair[1] !== emb) {
              if (match(ei + 1, usedMask | bit)) return true;
            }
          }
          return false;
        }
        return match(0, 0);
      }

      // Upper bound admissível (O(6) por grupo) para score s e ativos a com 'left' vagas restantes.
      // Assume níveis [2:1, 4:2] (máx Nv.4). Para outros níveis cai em bound conservador seguro.
      const isStandardLevels = levels.length === 2 && levels[0].min === 2 && levels[0].pts === 1 && levels[1].min === 4 && levels[1].pts === 2;
      function upperBoundGroup(arrCounts, start, avail, left) {
        let curS = 0, curA = 0;
        let s1 = 0, s2 = 0;
        let a1 = 0, a2 = 0;
        for (let t = start; t < start + 6; t++) {
          const c = arrCounts[t];
          const av = avail[t];
          if (c >= 4) { curS += 2; curA += 1; continue; }
          if (c === 3) {
            curS += 1; curA += 1;
            if (av >= 1) s1++;
          } else if (c === 2) {
            curS += 1; curA += 1;
            if (av >= 2) s2++;
          } else if (c === 1) {
            if (av >= 1) {
              s1++; a1++;
              if (av >= 3) s2++;
            }
          } else {
            if (av >= 2) {
              s2++; a2++;
              if (av >= 4) s2++;
            }
          }
        }
        const takeS1 = s1 < left ? s1 : left;
        const takeS2 = s2 < ((left - takeS1) >> 1) ? s2 : ((left - takeS1) >> 1);
        const maxS = curS + takeS1 + takeS2;

        const takeA1 = a1 < left ? a1 : left;
        const takeA2 = a2 < ((left - takeA1) >> 1) ? a2 : ((left - takeA1) >> 1);
        const maxA = curA + takeA1 + takeA2;
        return (maxS << 8) | maxA;
      }

      function canSatisfyWith(arrCounts, avail, left) {
        if (isAnd) {
          let needO = 0, needC = 0;
          for (let j = 0; j < nDes; j++) {
            const t = desiredTraits[j];
            const need = desiredMin - arrCounts[t];
            if (need > 0) {
              if (need > left || need > avail[t]) return false;
              if (t < 6) needO += need;
              else needC += need;
            }
          }
          if (needO > left || needC > left) return false;
          return true;
        } else {
          for (let j = 0; j < nDes; j++) {
            const t = desiredTraits[j];
            const need = desiredMin - arrCounts[t];
            if (need <= 0) return true;
            if (need <= left && need <= avail[t]) return true;
          }
          return false;
        }
      }

      function sortFreeByMission(list, ownedSetRef) {
        const free0 = [];
        const free1 = [];
        for (let i = 0; i < list.length; i++) {
          const idx = list[i];
          const isM = ownedSetRef && ownedSetRef.has(idx) ? 0 : troopMission[idx];
          if (isM) free1.push(idx);
          else free0.push(idx);
        }
        return free0.concat(free1);
      }

      function buildSortedCombo(fixed, chosen, nf, slotsLeft) {
        const res = new Array(nf + slotsLeft);
        let k = 0;
        for (let i = 0; i < nf; i++) res[k++] = fixed[i];
        for (let i = 0; i < slotsLeft; i++) res[k++] = chosen[i];
        res.sort((x, y) => x - y);
        return res;
      }

      const ownedSet = new Set(ownedIdxs);

      // Solver genérico Branch-and-Bound exato
      function runBnB(fixed, freeRaw, ownedInCombo, ownedSetRef, collectTop, pruneFloor) {
        const nf = fixed.length;
        const slotsLeft = teamSize - nf;
        const M = freeRaw.length;
        if (slotsLeft < 0 || slotsLeft > M) {
          return { totalValid: 0, bestM: 999, bestS: -1, bestA: -1, topTies: 0, bestTop: [], heroCount: new Int32Array(nTroops) };
        }

        const free = sortFreeByMission(freeRaw, ownedSetRef);
        const lCounts = new Int8Array(bonusCounts);
        for (let i = 0; i < nf; i++) {
          const pair = troops[fixed[i]];
          lCounts[pair[0]]++;
          lCounts[pair[1]]++;
        }

        const remAvail = new Array(M + 1);
        remAvail[M] = new Int8Array(12);
        for (let pos = M - 1; pos >= 0; pos--) {
          const cur = new Int8Array(remAvail[pos + 1]);
          const pair = troops[free[pos]];
          cur[pair[0]]++;
          cur[pair[1]]++;
          remAvail[pos] = cur;
        }

        const freeO = new Int8Array(M);
        const freeC = new Int8Array(M);
        const freeM = new Int8Array(M);
        for (let i = 0; i < M; i++) {
          const fIdx = free[i];
          freeO[i] = troops[fIdx][0];
          freeC[i] = troops[fIdx][1];
          freeM[i] = ownedSetRef && ownedSetRef.has(fIdx) ? 0 : troopMission[fIdx];
        }

        const chosen = new Int16Array(slotsLeft);
        const tmpCombo = E > 0 ? new Int16Array(teamSize) : null;
        const hasFloor = !!pruneFloor;
        const strictAboveFloor = !!(pruneFloor && pruneFloor.strict);

        let bestM = hasFloor ? pruneFloor.m : 999;
        let bestS = hasFloor ? pruneFloor.s : -1;
        let bestA = hasFloor ? pruneFloor.a : -1;
        let foundImproved = !hasFloor;
        let evaluatedValid = 0;
        let topTies = 0;
        const bestTop = [];
        const heroCount = new Int32Array(nTroops);

        function dfs(pos, left, depth, mCnt) {
          if (mCnt > bestM) return;
          if (hasFilter && !canSatisfyWith(lCounts, remAvail[pos], left)) return;
          if (left === 0) {
            if (E > 0) {
              let k = 0;
              for (let i = 0; i < nf; i++) tmpCombo[k++] = fixed[i];
              for (let i = 0; i < slotsLeft; i++) tmpCombo[k++] = chosen[i];
              if (!canAssignEmblems(tmpCombo, lCounts)) return;
            }
            evaluatedValid++;
            let s = 0, a = 0;
            for (let t = 0; t < 12; t++) {
              const ct = lCounts[t];
              s += ptsByCount[ct];
              a += activeByCount[ct];
            }
            const isBetterLeaf = mCnt < bestM || (mCnt === bestM && (s > bestS || (s === bestS && a > bestA)));
            const isMatchFloor = hasFloor && !strictAboveFloor && !foundImproved && mCnt === bestM && s === bestS && a === bestA;
            if (isBetterLeaf || isMatchFloor) {
              foundImproved = true;
              bestM = mCnt;
              bestS = s;
              bestA = a;
              topTies = 1;
              heroCount.fill(0);
              for (let i = 0; i < nf; i++) heroCount[fixed[i]]++;
              for (let i = 0; i < slotsLeft; i++) heroCount[chosen[i]]++;
              if (collectTop) {
                bestTop.length = 0;
                bestTop.push({ m: mCnt, s, a, owned: ownedInCombo, ids: buildSortedCombo(fixed, chosen, nf, slotsLeft) });
              }
            } else if (foundImproved && mCnt === bestM && s === bestS && a === bestA) {
              topTies++;
              for (let i = 0; i < nf; i++) heroCount[fixed[i]]++;
              for (let i = 0; i < slotsLeft; i++) heroCount[chosen[i]]++;
              if (collectTop && bestTop.length < topK) {
                bestTop.push({ m: mCnt, s, a, owned: ownedInCombo, ids: buildSortedCombo(fixed, chosen, nf, slotsLeft) });
              }
            }
            return;
          }

          if (isStandardLevels && mCnt === bestM && bestS >= 0) {
            const av = remAvail[pos];
            const g0 = upperBoundGroup(lCounts, 0, av, left);
            const g1 = upperBoundGroup(lCounts, 6, av, left);
            const ubS = (g0 >> 8) + (g1 >> 8);
            if (ubS < bestS) return;
            if (tierSa && ubS === bestS) {
              const ubA = (g0 & 255) + (g1 & 255);
              if (strictAboveFloor && !foundImproved) {
                if (ubA <= bestA) return;
              } else {
                if (ubA < bestA) return;
              }
            }
          }

          const limit = M - left + 1;
          for (let i = pos; i < limit; i++) {
            const nm = mCnt + freeM[i];
            if (nm > bestM) break; // free está ordenado: 0...0, 1...1
            const o = freeO[i], c = freeC[i];
            lCounts[o]++; lCounts[c]++;
            chosen[depth] = free[i];
            dfs(i + 1, left - 1, depth + 1, nm);
            lCounts[o]--; lCounts[c]--;
          }
        }

        dfs(0, slotsLeft, 0, 0);

        const totalValid = (!hasFilter && E === 0)
          ? nCr(M, slotsLeft)
          : (foundImproved && topTies > 0 ? Math.max(evaluatedValid, topTies) : 0);

        return {
          totalValid,
          foundImproved,
          bestM: foundImproved ? bestM : 999,
          bestS: foundImproved ? bestS : -1,
          bestA: foundImproved ? bestA : -1,
          topTies: foundImproved ? topTies : 0,
          bestTop: foundImproved ? bestTop : [],
          heroCount
        };
      }

      let mainRes;
      let poolSuggStats = null;

      if (mode === "pool") {
        const pool = ownedIdxs.slice().sort((a, b) => a - b);
        mainRes = runBnB([], pool, teamSize, ownedSet, true, null);

        if (includePoolSugg && ownedIdxs.length < nTroops) {
          if (ownedIdxs.length < teamSize) {
            const free = [];
            for (let i = 0; i < nTroops; i++) if (!ownedSet.has(i)) free.push(i);
            const incRes = runBnB(pool, free, pool.length, ownedSet, false, null);
            poolSuggStats = {
              bestM: incRes.bestM,
              bestS: incRes.bestS,
              bestA: incRes.bestA,
              eliteTotal: incRes.topTies,
              heroCount: Array.from(incRes.heroCount),
              poolBestS: mainRes.bestS,
              poolBestA: mainRes.bestA
            };
          } else {
            // Somente sugerir heróis externos que MELHOREM ESTRITAMENTE o melhor time já formável com o pool!
            const outside = [];
            for (let i = 0; i < nTroops; i++) if (!ownedSet.has(i)) outside.push(i);
            const sortedOutside = sortFreeByMission(outside, null);
            const psHeroCount = new Int32Array(nTroops);
            let psBestM = mainRes.totalValid > 0 ? mainRes.bestM : 999;
            let psBestS = mainRes.totalValid > 0 ? mainRes.bestS : -1;
            let psBestA = mainRes.totalValid > 0 ? mainRes.bestA : -1;
            let psEliteTotal = 0;
            let psFoundAny = false;

            const curFloor = mainRes.totalValid > 0
              ? { m: psBestM, s: psBestS, a: psBestA, strict: true }
              : null;

            for (let oi = 0; oi < sortedOutside.length; oi++) {
              const outIdx = sortedOutside[oi];
              const outM = troopMission[outIdx];
              if (curFloor && outM > curFloor.m) continue;
              // Como runBnB calcula mCnt apenas em free, passamos fixed=[outIdx] e subtraímos outM do piso
              const subFloor = curFloor
                ? { m: psBestM - outM, s: psBestS, a: psBestA, strict: !psFoundAny }
                : null;
              if (subFloor && subFloor.m < 0) continue;

              const candRes = runBnB([outIdx], pool, teamSize - 1, ownedSet, false, subFloor);
              if (!candRes.foundImproved || candRes.topTies === 0) continue;

              const realM = candRes.bestM + outM;
              const isBetter = !psFoundAny
                || realM < psBestM
                || (realM === psBestM && (candRes.bestS > psBestS || (candRes.bestS === psBestS && candRes.bestA > psBestA)));

              if (isBetter) {
                psFoundAny = true;
                psBestM = realM;
                psBestS = candRes.bestS;
                psBestA = candRes.bestA;
                psEliteTotal = candRes.topTies;
                psHeroCount.fill(0);
                for (let hi = 0; hi < nTroops; hi++) psHeroCount[hi] = candRes.heroCount[hi];
              } else if (psFoundAny && realM === psBestM && candRes.bestS === psBestS && candRes.bestA === psBestA) {
                psEliteTotal += candRes.topTies;
                for (let hi = 0; hi < nTroops; hi++) psHeroCount[hi] += candRes.heroCount[hi];
              }
            }

            poolSuggStats = {
              bestM: psFoundAny ? psBestM : (mainRes.totalValid > 0 ? mainRes.bestM : 999),
              bestS: psFoundAny ? psBestS : mainRes.bestS,
              bestA: psFoundAny ? psBestA : mainRes.bestA,
              eliteTotal: psFoundAny ? psEliteTotal : 0,
              heroCount: Array.from(psHeroCount),
              poolBestS: mainRes.bestS,
              poolBestA: mainRes.bestA
            };
          }
        }
      } else {
        const fixed = ownedIdxs.slice().sort((a, b) => a - b);
        const free = [];
        for (let i = 0; i < nTroops; i++) if (!ownedSet.has(i)) free.push(i);
        mainRes = runBnB(fixed, free, fixed.length, ownedSet, true, null);
      }

      // Análise de peças marcadas que estão atrapalhando atingir condição estritamente melhor
      let blockers = [];
      if (d.analyzeBlockers && ownedIdxs.length > 0 && mode === "include") {
        const curBestM = mainRes.totalValid > 0 ? mainRes.bestM : 999;
        const curBestS = mainRes.totalValid > 0 ? mainRes.bestS : -1;
        const curBestA = mainRes.totalValid > 0 ? mainRes.bestA : -1;

        for (let oi = 0; oi < ownedIdxs.length; oi++) {
          const candidateIdx = ownedIdxs[oi];
          const subOwned = ownedIdxs.filter(x => x !== candidateIdx).sort((a, b) => a - b);
          const subOwnedSet = new Set(subOwned);
          const free = [];
          for (let i = 0; i < nTroops; i++) {
            // Exclui candidateIdx de free: mantê-lo nunca poderia superar o DFS principal
            if (!subOwnedSet.has(i) && i !== candidateIdx) free.push(i);
          }

          const floor = mainRes.totalValid > 0
            ? { m: curBestM, s: curBestS, a: curBestA, strict: true }
            : null;
          const alt = runBnB(subOwned, free, subOwned.length, subOwnedSet, false, floor);
          if (!alt.foundImproved || alt.topTies === 0) continue;

          const unlocksValid = (mainRes.totalValid === 0 && alt.totalValid > 0);
          const avoidsMission = (mainRes.totalValid > 0 && alt.bestM < curBestM && alt.bestS >= curBestS);
          const improvesScore = (mainRes.totalValid > 0 && alt.bestM === curBestM && alt.bestS > curBestS);
          const improvesActives = (mainRes.totalValid > 0 && alt.bestM === curBestM && alt.bestS === curBestS && alt.bestA > curBestA);

          if (unlocksValid || avoidsMission || improvesScore || improvesActives) {
            let bestRepIdx = -1;
            let bestRepCount = -1;
            for (let ti = 0; ti < nTroops; ti++) {
              if (ti === candidateIdx || subOwnedSet.has(ti)) continue;
              const cnt = alt.heroCount[ti] || 0;
              if (cnt > 0) {
                const curM = bestRepIdx >= 0 ? troopMission[bestRepIdx] : 1;
                const candM = troopMission[ti];
                if (cnt > bestRepCount || (cnt === bestRepCount && candM < curM)) {
                  bestRepIdx = ti;
                  bestRepCount = cnt;
                }
              }
            }

            blockers.push({
              heroIdx: candidateIdx,
              newM: alt.bestM,
              newS: alt.bestS,
              newA: alt.bestA,
              oldS: curBestS,
              oldA: curBestA,
              unlocksValid,
              improvesScore,
              improvesActives,
              avoidsMission,
              replacementIdx: bestRepIdx
            });
          }
        }

        // Mesmo comparador oficial (m ASC, s DESC, a DESC)
        blockers.sort((x, y) => {
          if (x.newM !== y.newM) return x.newM - y.newM;
          if (y.newS !== x.newS) return y.newS - x.newS;
          return y.newA - x.newA;
        });
      }

      const elapsedMs = Math.round(performance.now() - t0);
      self.postMessage({
        jobId: d.jobId,
        totalValid: mainRes.totalValid,
        bestM: mainRes.bestM,
        bestS: mainRes.bestS,
        bestA: mainRes.bestA,
        topTies: mainRes.topTies,
        top: mainRes.bestTop,
        blockers,
        suggestStats: {
          bestM: mainRes.bestM,
          bestS: mainRes.bestS,
          bestA: mainRes.bestA,
          eliteTotal: mainRes.topTies,
          heroCount: Array.from(mainRes.heroCount)
        },
        poolSuggStats,
        elapsedMs
      });
    };
  `;
}

function cancelRecommenderSearch() {
  clearTimeout(recommenderAutoTimer);
  recommenderAutoTimer = null;
  recommenderJobId++;
  terminateRecommenderWorker();
  state.recommender.isSearching = false;
  renderRecommenderControls();
  renderRecommenderResults();
  showToast("Busca cancelada.");
}

function buildRecommenderPayload(jobId, mode, extra = {}) {
  const r = state.recommender;
  const unlockedSet = getUnlockedMissionSet();
  return {
    jobId,
    troops: TROOPS.map(t => [REC_TRAIT_IDX[t.origin], REC_TRAIT_IDX[t.cls]]),
    troopMission: TROOPS.map(t => isTroopMissionLocked(t, unlockedSet) ? 1 : 0),
    emblemTraitIdxs: (r.emblemTraits || []).map(tid => REC_TRAIT_IDX[tid]).filter(i => i !== undefined),
    teamSize: r.teamSize,
    ownedIdxs: r.ownedIds.map(id => REC_TROOP_IDX[id]).filter(i => i !== undefined),
    mode,
    desiredTraits: r.desiredTraits.map(id => REC_TRAIT_IDX[id]).filter(i => i !== undefined),
    desiredMin: r.traitMin,
    desiredLogic: r.traitLogic,
    levels: RECOMMENDER_LEVELS,
    topK: RECOMMENDER_TOP_K,
    suggestTier: REC_SUGGEST_TIER,
    bonusCounts: computeRecommenderBonusVector(),
    ...extra
  };
}

function buildRecommenderSnapshotMeta(mode) {
  const r = state.recommender;
  return {
    teamSize: r.teamSize,
    mode,
    ownedSnapshot: [...r.ownedIds],
    desiredTraitsSnapshot: [...r.desiredTraits],
    unlockedMissionSnapshot: [...(r.unlockedMissionIds || [])],
    emblemTraitsSnapshot: [...(r.emblemTraits || [])],
    traitMin: r.traitMin,
    traitLogic: r.traitLogic,
    bonusCountsSnapshot: computeRecommenderBonusVector(),
    bonusBadgesSnapshot: getRecommenderBonusBadges()
  };
}

export function runRecommenderSearch(opts = {}) {
  clearTimeout(recommenderAutoTimer);
  recommenderAutoTimer = null;

  const r = state.recommender;
  const isAuto = !!(opts && opts.auto);
  const validation = getRecommenderValidation();

  if (validation) {
    if (workerBusySince) terminateRecommenderWorker();
    r.isSearching = false;
    renderRecommenderControls();
    renderRecommenderResults();
    if (!isAuto) showToast(validation.title);
    return;
  }

  const cacheKey = getRecommenderCacheKey();
  if (recommenderCache.has(cacheKey)) {
    recommenderJobId++;
    activeJobMeta = null;
    const cached = recommenderCache.get(cacheKey);
    setRecommenderCache(cacheKey, cached);

    r.isSearching = false;
    r.hasSearched = true;
    r.stale = false;
    r.localSuggestions = null;
    r.visibleCount = RECOMMENDER_PAGE_SIZE;
    r.lastResult = { ...cached, fromCache: true };
    renderRecommenderControls();
    renderRecommenderResults();
    if (recommenderTapTimer) {
      clearTimeout(recommenderTapTimer);
      recommenderTapTimer = null;
      renderRecommenderSuggestions();
    }
    return;
  }

  if (workerBusySince && (Date.now() - workerBusySince > REC_WORKER_PREEMPT_MS)) {
    terminateRecommenderWorker();
  }
  const myJobId = ++recommenderJobId;
  r.isSearching = true;
  r.hasSearched = true;
  renderRecommenderControls();
  renderRecommenderResults();

  const payload = buildRecommenderPayload(myJobId, r.mode, {
    analyzeBlockers: r.mode === "include",
    includePoolSugg: r.mode === "pool"
  });
  const snapshotMeta = buildRecommenderSnapshotMeta(r.mode);

  try {
    const worker = getOrCreateRecommenderWorker();
    activeJobMeta = { cacheKey, snapshotMeta };
    workerBusySince = Date.now();
    worker.postMessage(payload);
  } catch (_) {
    terminateRecommenderWorker();
    r.isSearching = false;
    renderRecommenderControls();
    renderRecommenderResults();
    showToast("Web Worker indisponível neste navegador.");
  }
}

function computeComboTraitCounts(ids, bonusCountsOverride = null) {
  const counts = Array.isArray(bonusCountsOverride)
    ? bonusCountsOverride.slice(0, 12)
    : computeRecommenderBonusVector();
  ids.forEach(idx => {
    const t = TROOPS[idx];
    if (!t) return;
    counts[REC_TRAIT_IDX[t.origin]]++;
    counts[REC_TRAIT_IDX[t.cls]]++;
  });
  return counts;
}

function getTraitLevelInfo(count) {
  let minReached = 0;
  for (const lv of RECOMMENDER_LEVELS) {
    if (count >= lv.min) minReached = lv.min;
  }
  return minReached;
}

function buildAutoPositionedUnits(ids) {
  const used = new Set();
  const units = [];
  ids.forEach(idx => {
    const t = TROOPS[idx];
    if (!t) return;
    const rowOrder = t.pref === "front" ? [0, 1, 2, 3] : [3, 2, 1, 0];
    const colOrder = [2, 1, 3, 0, 4];
    for (const r of rowOrder) {
      for (const c of colOrder) {
        const k = `${r}-${c}`;
        if (!used.has(k)) {
          used.add(k);
          units.push({ r, c, id: t.id, stars: 1, equip: null });
          return;
        }
      }
    }
  });
  return units;
}

// Equipa os emblemas configurados apenas em tropas que ainda NÃO possuem aquele atributo (1 por tropa).
function equipEmblems(units) {
  const embTraits = (state.recommender.emblemTraits || []).filter(tid => TRAIT_MAP[tid]);
  if (!embTraits.length || !units.length) return;
  const used = new Array(units.length).fill(false);

  function assign(ei) {
    if (ei === embTraits.length) return true;
    const grantTrait = embTraits[ei];
    for (let ui = 0; ui < units.length; ui++) {
      if (used[ui]) continue;
      const u = units[ui];
      const t = TROOP_MAP[u.id];
      if (!t || u.equip) continue;
      if (t.origin !== grantTrait && t.cls !== grantTrait) {
        used[ui] = true;
        if (assign(ei + 1)) {
          const eqObj = EQUIPMENT.find(e => e.tier === 2 && e.traitGrant === grantTrait);
          if (eqObj) u.equip = eqObj.id;
          return true;
        }
        used[ui] = false;
      }
    }
    return false;
  }

  assign(0);
}

function applyRecommendationToBoard(ids, rankNum) {
  if (!ids || !ids.length) return;
  const cap = teamCap();

  if (ids.length <= cap) {
    const prevSnap = JSON.parse(JSON.stringify({
      board: state.board,
      rulerId: state.rulerId,
      modifierId: state.modifierId
    }));
    const prevHistory = state.history.slice();
    state.board = {};
    state.selectedKey = null;
    state.armedEmptyKey = null;
    state.armedTroopId = null;

    ids.forEach(idx => {
      const t = TROOPS[idx];
      if (t) deps.autoPlaceTroop(t.id);
    });
    // Equipar automaticamente os emblemas configurados nas tropas posicionadas
    equipEmblems(Object.values(state.board));

    state.history = prevHistory;
    state.history.push(prevSnap);
    if (state.history.length > 25) state.history.shift();
    saveBoardStorage();
    deps.switchTab("builder");
    deps.renderAll();
    showToast(`Combinação #${rankNum} aplicada no Builder!`, "Desfazer", deps.undo);
  } else {
    pushHistory();
    const units = buildAutoPositionedUnits(ids);
    equipEmblems(units);
    state.board = unitsArrayToBoard(units);
    state.selectedKey = null;
    state.armedEmptyKey = null;
    state.armedTroopId = null;
    saveBoardStorage();
    deps.switchTab("builder");
    deps.renderAll();
    showToast(`Recomendação #${rankNum} carregada no Builder!`, "Desfazer", deps.undo);
  }
}

function copyRecommendation(ids, rankNum, s, a) {
  const units = buildAutoPositionedUnits(ids);
  equipEmblems(units);
  const boardObj = unitsArrayToBoard(units);
  const r = state.recommender;
  const extraTraits = r.dummyEnabled ? [r.dummyOrigin, r.dummyClass].filter(Boolean) : null;
  const dummyTxt = r.dummyEnabled
    ? ` + Dummy (${TRAIT_MAP[r.dummyOrigin]?.name || ""}/${TRAIT_MAP[r.dummyClass]?.name || ""})`
    : "";
  copyBuildText(boardObj, `Recomendação #${rankNum} (s=${s}, a=${a})${dummyTxt}`, state.rulerId, state.modifierId, extraTraits);
}

function formatSuggestStripTitle(hasOwned, eliteTotal, isAllTied = false) {
  const countTxt = typeof eliteTotal === "number" && eliteTotal > 0
    ? `${eliteTotal.toLocaleString("pt-BR")} comps`
    : "comps";
  const prefix = hasOwned ? "Próx." : "1º";
  const tiePart = isAllTied ? " (Empate)" : "";
  return `${prefix} • % em ${countTxt}${tiePart}`;
}

export function toggleRecommenderCompactNav(forceState = null) {
  const shell = document.querySelector(".app-shell");
  const navBtn = document.getElementById("btnRecCompactNav");
  if (!shell || !navBtn) return;
  const canOpen = shell.classList.contains("rec-compact-active");
  const nextOpen = canOpen
    ? (typeof forceState === "boolean" ? forceState : !shell.classList.contains("nav-open"))
    : false;
  shell.classList.toggle("nav-open", nextOpen);
  navBtn.textContent = nextOpen ? "✕" : "☰";
  navBtn.classList.toggle("is-open", nextOpen);
  navBtn.setAttribute("aria-expanded", nextOpen ? "true" : "false");
  navBtn.setAttribute("aria-label", nextOpen ? "Fechar navegação" : "Abrir navegação");
  navBtn.setAttribute("title", nextOpen ? "Fechar navegação" : "Trocar aba");
}

export function syncRecommenderCompactShell() {
  const shell = document.querySelector(".app-shell");
  const panel = document.getElementById("tab-recommender");
  const r = state.recommender;
  const isRecCompact = state.activeTab === "recommender" && !!r.compact;

  if (shell) {
    shell.classList.toggle("rec-compact-active", isRecCompact);
    if (!isRecCompact) toggleRecommenderCompactNav(false);
  }
  if (panel) {
    panel.classList.toggle("rec-compact", !!r.compact);
    panel.classList.toggle("rec-show-heroes", !!r.compact && !!r.compactShowHeroes);
    panel.classList.toggle("rec-show-context", !!r.compact && !!r.compactShowContext);
    panel.classList.toggle("rec-show-comps", !!r.compact && !!r.compactShowComps);
    panel.classList.toggle("rec-show-traits", !!r.compact && !!r.compactShowTraits);
  }
  syncRecSuggestStripPlacement();
}

export function setRecommenderCompact(enabled, isManual = true) {
  const r = state.recommender;
  const next = !!enabled;
  if (isManual) {
    r.compactOverride = next;
  }
  r.compact = next;
  if (next) {
    r.compactShowHeroes = false;
    r.compactShowContext = false;
    r.compactShowComps = false;
    r.compactShowTraits = false;
  }
  toggleRecommenderCompactNav(false);
  saveRecommenderStorage();
  syncRecommenderCompactShell();
  renderRecommender();
}

export function handleViewportResize() {
  const nowCompact = isCompactViewport();
  const r = state.recommender;
  if (nowCompact !== lastCompactViewport) {
    lastCompactViewport = nowCompact;
    r.compactOverride = null;
    if (r.compact !== nowCompact) {
      setRecommenderCompact(nowCompact, false);
      return;
    }
  }
  syncRecSuggestStripPlacement();
  if (state.activeTab === "recommender") {
    renderRecommenderSuggestions();
  }
}

function renderRecommenderCurrentSynergies() {
  const wrap = document.getElementById("recCurrentSynergies");
  if (!wrap) return;
  const r = state.recommender;
  const ownedIdxs = r.ownedIds.map(id => REC_TROOP_IDX[id]).filter(i => i !== undefined);
  const bonusVec = computeRecommenderBonusVector();
  const hasBonus = bonusVec.some(v => v > 0);
  if (!ownedIdxs.length && !hasBonus) {
    wrap.classList.add("is-empty");
    wrap.innerHTML = "";
    return;
  }

  const counts = computeComboTraitCounts(ownedIdxs, bonusVec);
  const entries = [];
  for (let ti = 0; ti < 12; ti++) {
    const cnt = counts[ti] || 0;
    if (cnt <= 0) continue;
    const meta = REC_ALL_TRAITS[ti];
    const hasExt = (bonusVec[ti] || 0) > 0;
    let status = "prog";
    let prio = 4;
    let label = `${cnt}/2`;
    if (cnt === 3) {
      status = "near";
      prio = 1;
      label = "3/4";
    } else if (cnt === 1) {
      status = "near";
      prio = 2;
      label = "1/2";
    } else if (cnt >= 4) {
      status = "lv4";
      prio = 3;
      label = `${cnt}✓`;
    } else if (cnt === 2) {
      status = "lv2";
      prio = 4;
      label = "2/4";
    }
    entries.push({ meta, cnt, hasExt, status, prio, label });
  }

  if (!entries.length) {
    wrap.classList.add("is-empty");
    wrap.innerHTML = "";
    return;
  }

  entries.sort((a, b) => (a.prio - b.prio) || (b.cnt - a.cnt) || a.meta.name.localeCompare(b.meta.name, "pt-BR"));
  wrap.classList.remove("is-empty");
  wrap.innerHTML = entries.map(e =>
    `<span class="rec-csyn-pill is-${e.status}" title="${escapeHtml(e.meta.name)}: ${e.cnt}${e.hasExt ? " (inclui bônus)" : ""}">${e.meta.icon} ${escapeHtml(e.meta.name)}${e.hasExt ? "⁺" : ""} <strong>${e.label}</strong></span>`
  ).join("");
}

function pinRecommenderComp(ids) {
  if (!Array.isArray(ids) || !ids.length) return;
  const r = state.recommender;
  const troopIds = ids.map(idx => (typeof idx === "number" ? TROOPS[idx]?.id : idx)).filter(id => TROOP_MAP[id]);
  if (!troopIds.length) return;
  const same = Array.isArray(r.pinnedCompIds)
    && r.pinnedCompIds.length === troopIds.length
    && r.pinnedCompIds.every(id => troopIds.includes(id));

  pushRecommenderHistory(same ? "Soltar Plano A" : "Fixar Plano A");
  r.pinnedCompIds = same ? null : troopIds;
  if (!same && r.compact) {
    r.compactShowComps = false;
    syncRecommenderCompactShell();
  }
  saveRecommenderStorage();
  renderRecommenderSuggestions();
  if (r.compactShowComps || !r.compact) renderRecommenderResults({ skipSuggestions: true });
  showToast(same ? "Modo livre ativado." : "📌 Plano A fixado na faixa superior!", "Desfazer", undoRecommender);
}

function cyclePinnedComp() {
  const r = state.recommender;
  const res = r.lastResult;
  if (!res || !Array.isArray(res.top) || !res.top.length) {
    showToast("Sem outras comps no topo para alternar.");
    return;
  }
  const ownedSet = new Set(r.ownedIds);
  const candidates = res.top
    .map(c => c.ids.map(idx => TROOPS[idx]?.id).filter(Boolean))
    .filter(ids => r.mode !== "include" || r.ownedIds.every(oid => ids.includes(oid)));

  if (!candidates.length) {
    showToast("Nenhuma comp alternativa compatível.");
    return;
  }

  const curKey = Array.isArray(r.pinnedCompIds) ? [...r.pinnedCompIds].sort().join(",") : "";
  const curIdx = candidates.findIndex(ids => [...ids].sort().join(",") === curKey);
  const nextIds = candidates[(curIdx + 1) % candidates.length];
  if ([...nextIds].sort().join(",") === curKey) {
    showToast("Só há esta comp no topo.");
    return;
  }

  pushRecommenderHistory("Alternar plano");
  r.pinnedCompIds = nextIds;
  saveRecommenderStorage();
  renderRecommenderSuggestions();
  if (r.compactShowComps || !r.compact) renderRecommenderResults({ skipSuggestions: true });
  const miss = nextIds.filter(id => !ownedSet.has(id)).length;
  showToast(`⇄ Plano alterado (${miss ? `faltam ${miss}` : "completo"})`, "Desfazer", undoRecommender);
}

function renderRecommenderCompactUI() {
  const r = state.recommender;
  const infoEl = document.getElementById("recCompactInfo");
  const undoEl = document.getElementById("btnRecCompactUndo");
  const newMatchCompactEl = document.getElementById("btnRecCompactNewMatch");
  const newMatchEl = document.getElementById("btnRecNewMatch");
  const exitEl = document.getElementById("btnRecExitCompact");
  const ownedEl = document.getElementById("recCompactOwned");
  const btnHeroes = document.getElementById("btnRecAccHeroes");
  const btnContext = document.getElementById("btnRecAccContext");
  const btnComps = document.getElementById("btnRecAccComps");
  const btnToggleTraits = document.getElementById("btnRecToggleTraits");

  if (infoEl) {
    const suggData = getCurrentSuggestionData();
    let scoreVal = -1;
    if (r.lastResult && r.lastResult.totalValid > 0 && typeof r.lastResult.bestS === "number") {
      scoreVal = r.lastResult.bestS;
    } else if (suggData && typeof suggData.bestS === "number" && suggData.bestS >= 0) {
      scoreVal = suggData.bestS;
    }
    const scoreTxt = scoreVal >= 0 ? String(scoreVal) : "—";
    const ctxExtras = [];
    const ruler = state.rulerId ? RULER_MAP[state.rulerId] : null;
    if (ruler && ruler.traitBonus && TRAIT_MAP[ruler.traitBonus]) ctxExtras.push(`+${TRAIT_MAP[ruler.traitBonus].icon}`);
    if (r.dummyEnabled) ctxExtras.push("🪆");
    if (r.emblemTraits && r.emblemTraits.length) ctxExtras.push(`+${r.emblemTraits.length}E`);
    if (r.unlockedMissionIds && r.unlockedMissionIds.length) ctxExtras.push(`🔓${r.unlockedMissionIds.length}`);
    if (r.mode === "pool") ctxExtras.push("Pool");
    const extraSuffix = ctxExtras.length ? ` • ${ctxExtras.join(" ")}` : "";
    infoEl.textContent = `S${scoreTxt} • ${r.ownedIds.length}/${r.teamSize}${extraSuffix}`;
  }

  const canNewMatch = hasActiveMatchState();
  if (newMatchCompactEl) {
    newMatchCompactEl.disabled = !canNewMatch;
    newMatchCompactEl.classList.toggle("is-stale-session", !!r.isStaleSession && canNewMatch);
  }
  if (newMatchEl) {
    newMatchEl.disabled = !canNewMatch;
    newMatchEl.classList.toggle("is-stale-session", !!r.isStaleSession && canNewMatch);
  }

  if (undoEl) {
    const canUndo = r.undoStack.length > 0;
    undoEl.disabled = !canUndo;
    undoEl.setAttribute("aria-label", canUndo ? `Desfazer (${r.undoStack.length})` : "Nada para desfazer");
  }

  if (exitEl) {
    exitEl.textContent = window.innerWidth >= 360 ? "⤡ Normal" : "⤡";
  }

  const compactSearchBtn = document.getElementById("btnRecCompactSearch");
  if (compactSearchBtn) {
    const needsManual = !canAutoRunRecommender() && r.stale && !r.isSearching && !recommenderAutoTimer;
    compactSearchBtn.style.display = needsManual ? "inline-flex" : "none";
  }

  if (ownedEl) {
    if (!r.ownedIds.length) {
      ownedEl.classList.add("is-empty");
      ownedEl.innerHTML = "";
    } else {
      ownedEl.classList.remove("is-empty");
      const blockerSet = new Set(getActiveBlockers().map(b => b.hero.id));
      ownedEl.innerHTML = r.ownedIds.map(id => {
        const t = TROOP_MAP[id];
        if (!t) return "";
        const isBlk = blockerSet.has(id);
        const label = isBlk
          ? `Remover ${t.name} (atrapalhando o melhor score)`
          : `Remover ${t.name}`;
        return `
          <button type="button" class="rec-owned-chip${isBlk ? " is-blocker" : ""}" data-rec-owned-rm="${t.id}" aria-label="${escapeHtml(label)}">
            <span aria-hidden="true">${t.icon}</span>
            <span>${escapeHtml(t.short)}</span>
            <span class="rec-owned-chip-rm" aria-hidden="true">${isBlk ? "⚠" : "×"}</span>
          </button>
        `;
      }).join("");
      ownedEl.querySelectorAll("[data-rec-owned-rm]").forEach(btn => {
        btn.addEventListener("click", () => {
          toggleRecommenderHero(btn.dataset.recOwnedRm, { fromSuggestion: false, fromCompactOwned: true });
        });
      });
    }
  }

  renderRecommenderCurrentSynergies();

  if (btnHeroes) {
    btnHeroes.classList.toggle("open", !!r.compactShowHeroes);
    btnHeroes.setAttribute("aria-expanded", r.compactShowHeroes ? "true" : "false");
    btnHeroes.textContent = r.compactShowHeroes ? "▴ Heróis" : "＋ Heróis";
  }

  if (btnContext) {
    const ruler = state.rulerId ? RULER_MAP[state.rulerId] : null;
    const embCount = (r.emblemTraits || []).length;
    const misCount = (r.unlockedMissionIds || []).length;
    const parts = [`T${r.teamSize}`];
    if (ruler && ruler.traitBonus) parts.push(ruler.icon);
    if (r.dummyEnabled) parts.push("🪆");
    if (embCount > 0) parts.push(`+${embCount}E`);
    if (misCount > 0) parts.push(`🔓${misCount}`);
    btnContext.classList.toggle("open", !!r.compactShowContext);
    btnContext.setAttribute("aria-expanded", r.compactShowContext ? "true" : "false");
    btnContext.textContent = r.compactShowContext ? "▴ Setup" : `⚙ ${parts.join("•")}`;
  }

  if (btnComps) {
    btnComps.classList.toggle("open", !!r.compactShowComps);
    btnComps.setAttribute("aria-expanded", r.compactShowComps ? "true" : "false");
    btnComps.textContent = r.compactShowComps ? "▴ Comps" : "📋 Comps";
  }

  if (btnToggleTraits) {
    const tCount = r.desiredTraits.length;
    btnToggleTraits.classList.toggle("open", !!r.compactShowTraits);
    btnToggleTraits.setAttribute("aria-expanded", r.compactShowTraits ? "true" : "false");
    btnToggleTraits.textContent = r.compactShowTraits
      ? `▴ Ocultar atributos (${tCount})`
      : `⚙ Filtrar atributos (${tCount})`;
  }
}

function renderRecommenderSuggestions() {
  const strip = document.getElementById("recSuggestStrip");
  if (!strip) return;

  renderBlockerBanner();

  const r = state.recommender;
  const ownedSet = new Set(r.ownedIds);
  const unlockedSet = getUnlockedMissionSet();
  const hasOwned = r.ownedIds.length > 0;
  const isInclude = r.mode === "include";
  const isPendingAuto = !!recommenderAutoTimer;
  const isLoading = r.isSearching || isPendingAuto;
  const isStale = r.stale;
  const useTwoColCompact = r.compact || window.innerWidth < 360;
  const fmt = (n) => n.toLocaleString("pt-BR");

  const undoBtnHtml = (!r.compact && r.undoStack.length > 0)
    ? `<button type="button" class="mini-btn rec-sugg-undo" id="btnRecSuggUndo">↩ Desfazer</button>`
    : "";

  const bindHeaderActions = () => {
    const undoBtn = document.getElementById("btnRecSuggUndo");
    if (undoBtn) undoBtn.addEventListener("click", undoRecommender);
    const toggleAllBtn = document.getElementById("btnRecToggleSuggestAll");
    if (toggleAllBtn) {
      toggleAllBtn.addEventListener("click", () => {
        state.recommender.showAllSuggestions = !state.recommender.showAllSuggestions;
        renderRecommenderSuggestions();
      });
    }
    const fixExcessBtn = document.getElementById("btnRecSuggFixExcess");
    if (fixExcessBtn) {
      fixExcessBtn.addEventListener("click", () => {
        pushRecommenderHistory("Trocar modo para Pool");
        state.recommender.mode = "pool";
        markRecommenderDirty({ preserveUndo: true });
      });
    }
    const unpinBtn = document.getElementById("btnRecUnpinComp");
    if (unpinBtn) {
      unpinBtn.addEventListener("click", () => {
        pushRecommenderHistory("Soltar Plano A");
        state.recommender.pinnedCompIds = null;
        saveRecommenderStorage();
        renderRecommenderSuggestions();
        if (r.compactShowComps || !r.compact) renderRecommenderResults({ skipSuggestions: true });
      });
    }
    const cycleBtn = document.getElementById("btnRecCyclePinned");
    if (cycleBtn) cycleBtn.addEventListener("click", cyclePinnedComp);
    const pinTopBtn = document.getElementById("btnRecPinTopResult");
    if (pinTopBtn) {
      pinTopBtn.addEventListener("click", () => {
        const topItem = r.lastResult && r.lastResult.top && r.lastResult.top[0];
        if (topItem) pinRecommenderComp(topItem.ids);
      });
    }
  };

  const renderStatusMessage = (text, extraClass = "", actionHtml = "") => {
    strip.style.display = "block";
    strip.classList.remove("is-loading", "is-stale");
    strip.innerHTML = `
      <div class="rec-sugg-complete${extraClass ? ` ${extraClass}` : ""}">
        <span>${text}</span>
        <span style="display:inline-flex;gap:6px;align-items:center;">${actionHtml}${undoBtnHtml}</span>
      </div>
    `;
    bindHeaderActions();
    renderRecommenderCompactUI();
  };

  // MODO PLANO A FIXADO (FEAT-04)
  if (Array.isArray(r.pinnedCompIds) && r.pinnedCompIds.length > 0) {
    const pinnedIdxs = r.pinnedCompIds.map(id => REC_TROOP_IDX[id]).filter(i => i !== undefined);
    const bonusVec = computeRecommenderBonusVector();
    const pinnedCounts = computeComboTraitCounts(pinnedIdxs, bonusVec);
    let pinnedScore = 0;
    let pinnedActives = 0;
    for (let ti = 0; ti < 12; ti++) {
      const p = computeTraitPts(pinnedCounts[ti]);
      pinnedScore += p;
      if (p > 0) pinnedActives++;
    }
    const missingIds = r.pinnedCompIds.filter(id => !ownedSet.has(id));
    const diverged = isInclude && r.ownedIds.some(id => !r.pinnedCompIds.includes(id));
    const betterAvailable = Boolean(
      r.lastResult && !r.stale && r.lastResult.totalValid > 0 &&
      (r.lastResult.bestS > pinnedScore || (r.lastResult.bestS === pinnedScore && r.lastResult.bestA > pinnedActives))
    );
    const ownedIdxs = r.ownedIds.map(id => REC_TROOP_IDX[id]).filter(i => i !== undefined);
    const curCounts = computeComboTraitCounts(ownedIdxs, bonusVec);
    const betterBtnHtml = betterAvailable
      ? `<button type="button" class="mini-btn rec-pin-better-btn" id="btnRecPinTopResult" title="Mudar para melhor score">↑ S${r.lastResult.bestS}</button>`
      : "";
    const statusTxt = missingIds.length ? `faltam ${missingIds.length}` : "✓ Completo";

    strip.style.display = "block";
    strip.classList.remove("is-loading", "is-stale");

    if (diverged) {
      strip.innerHTML = `
        <div class="rec-sugg-head">
          <span class="rec-sugg-title">📌 Plano A (S${pinnedScore}•${pinnedActives}a) · ⚠ Divergiu</span>
          <span class="rec-sugg-head-right">
            <button type="button" class="mini-btn rec-sugg-ctrl" id="btnRecUnpinComp">Livre</button>
            ${r.lastResult && r.lastResult.top && r.lastResult.top[0] ? `<button type="button" class="mini-btn rec-sugg-ctrl" id="btnRecPinTopResult">Novo #1</button>` : ""}
          </span>
        </div>
        <div class="rec-sugg-complete has-blockers"><span>Você comprou um herói fora do Plano A.</span></div>
      `;
      bindHeaderActions();
      renderRecommenderCompactUI();
      return;
    }

    const chipsHtml = missingIds.map(id => {
      const idx = REC_TROOP_IDX[id];
      const t = TROOPS[idx];
      if (!t) return "";
      const impact = computeHeroImmediateImpact(idx, curCounts);
      const isLocked = isTroopMissionLocked(t, unlockedSet);
      const displayName = useTwoColCompact ? t.name : t.short;
      return `
        <button type="button" class="rec-sugg-chip is-pinned-chip${isLocked ? " is-mission" : ""}" data-sugg-tid="${t.id}" aria-label="${escapeHtml(t.name)} — ${escapeHtml(impact.reasonText)}${isLocked ? " (Missão bloqueada)" : ""}">
          <span class="rec-sugg-top">
            <span class="rec-sugg-top-left">
              <span class="rec-sugg-ico" aria-hidden="true">${t.icon}</span>
            </span>
            <span class="rec-sugg-pct">${isLocked ? "🔒" : "📌"}</span>
          </span>
          <span class="rec-sugg-bot">
            <span class="rec-sugg-name">${escapeHtml(displayName)}</span>
            <span class="rec-sugg-traits">${impact.reasonHtml}</span>
          </span>
        </button>
      `;
    }).join("");

    strip.innerHTML = `
      <div class="rec-sugg-head">
        <span class="rec-sugg-title">📌 Plano A (S${pinnedScore}•${pinnedActives}a) · ${statusTxt}</span>
        <span class="rec-sugg-head-right">
          ${betterBtnHtml}
          <button type="button" class="mini-btn rec-sugg-ctrl" id="btnRecCyclePinned" title="Próxima comp alternativa (Plano B)">⇄</button>
          <button type="button" class="mini-btn rec-sugg-ctrl" id="btnRecUnpinComp" title="Voltar ao modo livre">✕</button>
          ${undoBtnHtml}
        </span>
      </div>
      ${missingIds.length ? `<div class="rec-sugg-grid">${chipsHtml}</div>` : `<div class="rec-sugg-complete"><span>✓ Plano A completo! (Score ${pinnedScore})</span></div>`}
    `;

    strip.querySelectorAll("[data-sugg-tid]").forEach(btn => {
      btn.addEventListener("click", () => {
        toggleRecommenderHero(btn.dataset.suggTid, { fromSuggestion: true, chipEl: btn });
      });
    });
    bindHeaderActions();
    renderRecommenderCompactUI();
    return;
  }

  if (isInclude && r.ownedIds.length > r.teamSize) {
    const diff = r.ownedIds.length - r.teamSize;
    renderStatusMessage(
      `⚠ Excesso (${r.ownedIds.length}/${r.teamSize}) — remova ${diff} ou use Só os que tenho`,
      "is-warning",
      `<button type="button" class="mini-btn" id="btnRecSuggFixExcess">Usar Pool</button>`
    );
    return;
  }

  if (!isInclude && r.ownedIds.length >= TROOPS.length) {
    const bestPoolS = r.lastResult && r.lastResult.totalValid > 0 ? r.lastResult.bestS : -1;
    renderStatusMessage(
      bestPoolS >= 0
        ? `✓ Score ${bestPoolS} (todos os heróis marcados)`
        : "✓ Time completo"
    );
    return;
  }

  let data = getCurrentSuggestionData();
  const hasLocal = !!(r.localSuggestions && r.localSuggestions.eliteTotal > 0);
  const blockers = getActiveBlockers();
  let isFallbackDisabled = false;

  if (data && data.items.length === 0 && (!isLoading || data.isLocalEstimate)) {
    if (!isInclude && r.ownedIds.length >= r.teamSize && data.eliteTotal === 0) {
      const pBestS = typeof data.poolBestS === "number" ? data.poolBestS : (r.lastResult && r.lastResult.bestS >= 0 ? r.lastResult.bestS : 0);
      renderStatusMessage(`✓ Score ${pBestS} (nenhuma compra única aumenta)`);
      return;
    }
    if (data.eliteTotal > 0) {
      if (blockers.length) {
        renderStatusMessage(
          `⚠ Score ${data.bestS} travado — venda ou troque abaixo`,
          "has-blockers"
        );
      } else if (isInclude && r.ownedIds.length === r.teamSize) {
        renderStatusMessage(`✓ Time completo (Score ${data.bestS} • sem ganho com 1 troca)`);
      } else {
        renderStatusMessage(`✓ Time completo (Score ${data.bestS})`);
      }
      return;
    }
  }

  if (isInclude && r.ownedIds.length === r.teamSize) {
    if (!isLoading && !isStale && r.lastResult && r.lastResult.totalValid === 0) {
      r.lastDisplayedSuggestions = null;
      strip.style.display = "none";
      strip.classList.remove("is-loading", "is-stale");
      strip.innerHTML = "";
      renderRecommenderCompactUI();
      return;
    }
    if (blockers.length) {
      const b0 = blockers[0];
      const msg = b0.newS > b0.oldS
        ? `⚠ Score ${b0.oldS} → ${b0.newS} possível — veja troca abaixo`
        : (b0.newA > b0.oldA
            ? `⚠ +${b0.newA - b0.oldA} ativo(s) possível — veja troca abaixo`
            : `⚠ Troca disponível abaixo`);
      renderStatusMessage(msg, "has-blockers");
    } else if (r.lastResult && r.lastResult.totalValid > 0) {
      renderStatusMessage(`✓ Time completo (Score ${r.lastResult.bestS} • sem ganho com 1 troca)`);
    } else {
      renderStatusMessage("✓ Time completo");
    }
    return;
  }

  if (isLoading && (!data || !data.items.length)) {
    const prev = r.lastDisplayedSuggestions;
    const prevList = prev ? (prev.allItems || prev.items || []) : [];
    const prevItems = prevList.filter(item => !ownedSet.has(item.id));
    if (prevItems.length > 0) {
      data = { ...prev, items: prevItems, allItems: prevItems };
      isFallbackDisabled = true; // BUG-08: nunca aceitar clique em fallback obsoleto!
    } else {
      strip.style.display = "block";
      strip.classList.add("is-loading");
      strip.classList.remove("is-stale");
      const skelCount = r.compact ? 4 : 8;
      let skels = "";
      for (let i = 0; i < skelCount; i++) {
        skels += `<div class="rec-sugg-skel" aria-hidden="true"></div>`;
      }
      const skelTitle = formatSuggestStripTitle(hasOwned, -1, false);
      strip.innerHTML = `
        <div class="rec-sugg-head">
          <span class="rec-sugg-title">${skelTitle}</span>
          <span class="rec-sugg-head-right"><span class="rec-sugg-loading-dot" aria-label="Calculando">↻</span>${undoBtnHtml}</span>
        </div>
        <div class="rec-sugg-grid">${skels}</div>
      `;
      bindHeaderActions();
      renderRecommenderCompactUI();
      return;
    }
  }

  if (!data || !data.items.length) {
    if (!isLoading && !isStale) r.lastDisplayedSuggestions = null;
    strip.style.display = "none";
    strip.classList.remove("is-loading", "is-stale");
    strip.innerHTML = "";
    renderRecommenderCompactUI();
    return;
  }

  const allItems = data.allItems || data.items;
  if (!isFallbackDisabled) {
    r.lastDisplayedSuggestions = {
      bestM: typeof data.bestM === "number" ? data.bestM : 0,
      bestS: data.bestS,
      bestA: data.bestA,
      eliteTotal: data.eliteTotal,
      items: allItems,
      allItems
    };
  }

  // Q7: manter TODOS os candidatos ótimos acessíveis independente da %
  const defaultCap = r.compact ? (r.suggestLimit === 8 ? 8 : 4) : REC_SUGGEST_COUNT;
  const shown = r.showAllSuggestions ? allItems : allItems.slice(0, defaultCap);

  strip.style.display = "block";
  strip.classList.toggle("is-loading", isLoading && !hasLocal);
  strip.classList.toggle("is-stale", !isLoading && isStale && !hasLocal);

  // BUG-07: calcular rank e empate pela contagem REAL sobre TODOS os candidatos (allItems)
  const distinctCounts = [...new Set(allItems.map(it => it.count))];
  const isAllTied = distinctCounts.length === 1 && allItems.length > 1;
  const isUpgradePool = !isInclude && r.ownedIds.length >= r.teamSize && typeof data.poolBestS === "number";
  const baseTitle = isUpgradePool
    ? `Upgrade S${data.poolBestS}→S${data.bestS} • ${fmt(data.eliteTotal)} comps`
    : formatSuggestStripTitle(hasOwned, data.eliteTotal, isAllTied);
  const blockerTag = blockers.length > 0 ? ` • ⚠` : "";
  const titleText = `${baseTitle}${blockerTag}`;
  const eliteFmt = fmt(data.eliteTotal);
  const loadingIndicator = isLoading ? `<span class="rec-sugg-loading-dot" aria-label="Atualizando">↻</span>` : "";

  const ownedIdxs = r.ownedIds.map(id => REC_TROOP_IDX[id]).filter(i => i !== undefined);
  const curCounts = computeComboTraitCounts(ownedIdxs, computeRecommenderBonusVector());

  const chipsHtml = shown.map(item => {
    const t = TROOPS[item.idx];
    const tier = isAllTied ? 0 : (distinctCounts.indexOf(item.count) + 1);
    const rankClass = isAllTied
      ? " is-tied-all"
      : (tier === 1 ? " rank-1" : (tier === 2 ? " rank-2" : (tier === 3 ? " rank-3" : "")));
    const rankBadge = tier >= 1 && tier <= 3
      ? `<span class="rec-sugg-rank">#${tier}</span>`
      : "";
    const isLocked = isTroopMissionLocked(t, unlockedSet);
    const missionClass = isLocked ? " is-mission" : "";
    const missionSuffix = isLocked ? " • Bloqueada (Missão)" : "";
    const impact = item.impact || computeHeroImmediateImpact(item.idx, curCounts);
    const displayName = useTwoColCompact ? t.name : t.short;
    const tooltip = `${impact.reasonText} • ${fmt(item.count)}/${eliteFmt} comps ótimas${missionSuffix}`;
    return `
      <button type="button" class="rec-sugg-chip${rankClass}${missionClass}${isFallbackDisabled ? " is-stale-chip" : ""}" data-sugg-tid="${t.id}"${isFallbackDisabled ? " disabled" : ""} aria-label="${escapeHtml(t.name)} (${item.pctLabel}) — ${escapeHtml(tooltip)}">
        <span class="rec-sugg-top">
          <span class="rec-sugg-top-left">
            <span class="rec-sugg-ico" aria-hidden="true">${t.icon}</span>
            ${rankBadge}
          </span>
          <span class="rec-sugg-pct">${isLocked ? "🔒 " : ""}${item.pctLabel}</span>
        </span>
        <span class="rec-sugg-bot">
          <span class="rec-sugg-name">${escapeHtml(displayName)}</span>
          <span class="rec-sugg-traits">${impact.reasonHtml}</span>
        </span>
      </button>
    `;
  }).join("");

  const hasHidden = allItems.length > defaultCap;
  const moreBtnHtml = hasHidden
    ? `<button type="button" class="rec-sugg-more-btn" id="btnRecToggleSuggestAll">${r.showAllSuggestions ? `▴ Mostrar só Top ${defaultCap}` : `▾ Ver todos os ${allItems.length} candidatos`}</button>`
    : "";

  strip.innerHTML = `
    <div class="rec-sugg-head">
      <span class="rec-sugg-title">${titleText}</span>
      <span class="rec-sugg-head-right">${loadingIndicator}${undoBtnHtml}</span>
    </div>
    <div class="rec-sugg-grid">${chipsHtml}</div>
    ${moreBtnHtml}
  `;

  if (!isFallbackDisabled) {
    strip.querySelectorAll("[data-sugg-tid]").forEach(btn => {
      btn.addEventListener("click", () => {
        toggleRecommenderHero(btn.dataset.suggTid, { fromSuggestion: true, chipEl: btn });
      });
    });
  }

  bindHeaderActions();
  renderRecommenderCompactUI();
}

function syncRecSuggestStripPlacement() {
  const strip = document.getElementById("recSuggestStrip");
  const dock = document.getElementById("recStickyDock");
  const resultsCol = document.querySelector("#tab-recommender .rec-results-col");
  if (!strip || !dock || !resultsCol) return;

  const isDesktopNormal = !state.recommender.compact && window.matchMedia("(min-width: 1024px)").matches;
  if (isDesktopNormal) {
    if (strip.parentElement !== resultsCol) {
      resultsCol.insertBefore(strip, resultsCol.firstChild);
    }
  } else {
    if (strip.parentElement !== dock) {
      dock.appendChild(strip);
    }
  }
}

function renderRecommenderControls() {
  const r = state.recommender;
  const validation = getRecommenderValidation();

  // Renderizar Card de Contexto (Líder, Modificador, Emblemas, Dummy)
  const ruler = state.rulerId ? RULER_MAP[state.rulerId] : null;
  const mod = state.modifierId ? MODIFIER_MAP[state.modifierId] : null;

  const btnRecRuler = document.getElementById("btnRecPickRuler");
  if (btnRecRuler) {
    btnRecRuler.classList.toggle("active-ruler", !!ruler);
    document.getElementById("recRulerIco").textContent = ruler ? ruler.icon : "👑";
    document.getElementById("recRulerName").textContent = ruler ? ruler.name : "Sem Líder";
    document.getElementById("recRulerBonus").textContent = ruler ? ruler.bonusLabel : "Toque para escolher";
  }

  const btnRecMod = document.getElementById("btnRecPickModifier");
  if (btnRecMod) {
    btnRecMod.classList.toggle("active-mod", !!mod);
    document.getElementById("recModIco").textContent = mod ? mod.icon : "🎲";
    document.getElementById("recModName").textContent = mod ? mod.name : "Sem Modificador";
    document.getElementById("recModSub").textContent = mod ? mod.league : "Toque para definir";
  }

  // Emblemas extras no Otimizador
  const emblemsBar = document.getElementById("recEmblemsBar");
  if (emblemsBar) {
    const embList = r.emblemTraits || [];
    const embHtml = embList.map((tid, idx) => {
      const tr = TRAIT_MAP[tid];
      if (!tr) return "";
      return `<span class="rec-emblem-pill">${tr.icon} +1 ${tr.name} <button type="button" data-rm-emblem="${idx}" title="Remover emblema">✕</button></span>`;
    }).join("");
    emblemsBar.innerHTML = `
      ${embHtml}
      <button type="button" class="mini-btn" id="btnRecAddEmblem">＋ Emblema</button>
    `;
    emblemsBar.querySelectorAll("[data-rm-emblem]").forEach(btn => {
      btn.addEventListener("click", () => {
        const i = Number(btn.dataset.rmEmblem);
        pushRecommenderHistory("Remover emblema");
        state.recommender.emblemTraits.splice(i, 1);
        markRecommenderDirty({ preserveUndo: true });
      });
    });
    const addEmbBtn = document.getElementById("btnRecAddEmblem");
    if (addEmbBtn) {
      addEmbBtn.addEventListener("click", () => openPicker("rec_emblem"));
    }
  }

  // Boneco de Atributo (Dummy)
  const dummyBox = document.getElementById("recDummyBox");
  const dummyToggleBtn = document.getElementById("btnRecToggleDummy");
  const dummySelectors = document.getElementById("recDummySelectors");
  const dummyHint = document.getElementById("recDummyHint");
  const selDummyOrigin = document.getElementById("selRecDummyOrigin");
  const selDummyClass = document.getElementById("selRecDummyClass");

  if (dummyBox && dummyToggleBtn && dummySelectors && selDummyOrigin && selDummyClass) {
    dummyBox.classList.toggle("enabled", !!r.dummyEnabled);
    dummyToggleBtn.textContent = r.dummyEnabled ? "✓ Ativo" : "Ativar";
    dummyToggleBtn.classList.toggle("btn-gold", !!r.dummyEnabled);
    dummySelectors.style.display = r.dummyEnabled ? "grid" : "none";

    if (selDummyOrigin.options.length === 0) {
      selDummyOrigin.innerHTML = ORIGINS.map(o => `<option value="${o.id}">${o.icon} ${o.name} (+1)</option>`).join("");
    }
    if (selDummyClass.options.length === 0) {
      selDummyClass.innerHTML = CLASSES.map(c => `<option value="${c.id}">${c.icon} ${c.name} (+1)</option>`).join("");
    }
    selDummyOrigin.value = r.dummyOrigin || "cla";
    selDummyClass.value = r.dummyClass || "guerreiro";

    if (r.dummyEnabled) {
      const oObj = TRAIT_MAP[r.dummyOrigin];
      const cObj = TRAIT_MAP[r.dummyClass];
      dummyHint.innerHTML = `Somando <strong>+1 ${oObj ? oObj.name : ""}</strong> e <strong>+1 ${cObj ? cObj.name : ""}</strong> sem ocupar vaga no time.`;
    } else {
      dummyHint.textContent = "Não ocupa vaga no time e soma +1 Origem e +1 Classe (Missão / Boneco de Atributo).";
    }
  }

  // Tropas de Missão desbloqueadas nesta partida (FEAT-07)
  const missionsBox = document.getElementById("recMissionsBox");
  if (missionsBox) {
    const missionTroops = TROOPS.filter(t => t.mission);
    const unlockedSet = getUnlockedMissionSet();
    const allUnlocked = missionTroops.every(t => unlockedSet.has(t.id));
    const chipsHtml = missionTroops.map(t => {
      const isUnl = unlockedSet.has(t.id);
      return `<button type="button" class="rec-mission-chip${isUnl ? " unlocked" : ""}" data-rec-mission="${t.id}" aria-pressed="${isUnl}" title="${escapeHtml(t.name)} (${isUnl ? "desbloqueada nesta partida" : "bloqueada"})">${isUnl ? "🔓" : "🔒"} ${t.icon} ${escapeHtml(t.short)}</button>`;
    }).join("");
    missionsBox.innerHTML = `
      <div class="rec-missions-head">
        <span class="rec-missions-title">🔓 Missões desta partida <span class="pill-s12">${unlockedSet.size}/${missionTroops.length}</span></span>
        <button type="button" class="mini-btn" id="btnRecToggleAllMissions" style="min-height:28px;padding:3px 7px;font-size:11px;">${allUnlocked ? "Bloquear todas" : "Liberar todas"}</button>
      </div>
      <div class="rec-missions-grid">${chipsHtml}</div>
    `;
    missionsBox.querySelectorAll("[data-rec-mission]").forEach(btn => {
      btn.addEventListener("click", () => {
        const tid = btn.dataset.recMission;
        const t = TROOP_MAP[tid];
        if (!t) return;
        pushRecommenderHistory(`Missão ${t.name}`);
        const idx = state.recommender.unlockedMissionIds.indexOf(tid);
        if (idx >= 0) state.recommender.unlockedMissionIds.splice(idx, 1);
        else state.recommender.unlockedMissionIds.push(tid);
        markRecommenderDirty({ preserveUndo: true, immediate: true });
      });
    });
    const toggleAllBtn = document.getElementById("btnRecToggleAllMissions");
    if (toggleAllBtn) {
      toggleAllBtn.addEventListener("click", () => {
        pushRecommenderHistory(allUnlocked ? "Bloquear missões" : "Liberar missões");
        state.recommender.unlockedMissionIds = allUnlocked ? [] : missionTroops.map(t => t.id);
        markRecommenderDirty({ preserveUndo: true, immediate: true });
      });
    }
  }

  // Nota de ajuste automático do tamanho do time pelo Líder
  const sizeNote = document.getElementById("recSizeAutoNote");
  if (sizeNote) {
    const suggestedSz = getRecommendedTeamSizeFromRuler(state.rulerId);
    if (ruler && ruler.teamSizeDelta !== 0) {
      if (r.teamSize === suggestedSz && !r.teamSizeManual) {
        sizeNote.style.display = "flex";
        sizeNote.innerHTML = `<span>${ruler.icon} <strong>${ruler.name}</strong> ajustou o time para <strong>${suggestedSz} vagas</strong> (${ruler.teamSizeDelta > 0 ? "+1" : "-1"} Equipe).</span>`;
      } else if (r.teamSize !== suggestedSz) {
        sizeNote.style.display = "flex";
        sizeNote.innerHTML = `
          <span>${ruler.icon} <strong>${ruler.name}</strong> sugere <strong>${suggestedSz} vagas</strong>.</span>
          <button type="button" class="mini-btn" id="btnRecApplySuggestedSize" style="padding:2px 6px;font-size:9.5px;">Ajustar para ${suggestedSz}</button>
        `;
        const applySzBtn = document.getElementById("btnRecApplySuggestedSize");
        if (applySzBtn) {
          applySzBtn.addEventListener("click", () => {
            pushRecommenderHistory(`Tamanho ${suggestedSz}`);
            state.recommender.teamSize = suggestedSz;
            state.recommender.teamSizeManual = false;
            markRecommenderDirty({ preserveUndo: true });
          });
        }
      } else {
        sizeNote.style.display = "none";
      }
    } else {
      sizeNote.style.display = "none";
    }
  }

  const ownedN = r.ownedIds.length;
  const traitN = r.desiredTraits.length;
  const modeTxt = r.mode === "include" ? "Obrigatório" : "Só os que tenho";
  const traitTxt = traitN
    ? `${traitN} atrib. (${r.traitMin}+, ${r.traitLogic})`
    : "Sem filtro";
  const ctxParts = [];
  if (ruler && ruler.traitBonus && TRAIT_MAP[ruler.traitBonus]) ctxParts.push(`+1 ${TRAIT_MAP[ruler.traitBonus].name}`);
  if (r.dummyEnabled) ctxParts.push("🪆 Dummy");
  if (r.emblemTraits && r.emblemTraits.length) ctxParts.push(`+${r.emblemTraits.length} Emb.`);
  const ctxSuffix = ctxParts.length ? ` • ${ctxParts.join(" ")}` : "";

  document.getElementById("recFilterSummaryTitle").textContent =
    `Time ${r.teamSize} • ${ownedN ? `${ownedN} herói(s)` : "Todos os 29"}${ctxSuffix}`;
  document.getElementById("recFilterSummaryMeta").textContent = `${modeTxt} • ${traitTxt}`;

  const stickyBar = document.getElementById("recStickyBar");
  stickyBar.classList.toggle("stale", r.stale && !r.isSearching);

  const btnSearch = document.getElementById("btnRecSearch");
  const btnCancel = document.getElementById("btnRecCancel");
  btnSearch.disabled = !!validation;
  btnSearch.classList.toggle("btn-gold", !!r.stale && !r.isSearching);
  btnSearch.textContent = r.isSearching ? "⏳ Calculando…" : (r.stale ? "🔍 Atualizar" : "🔍 Buscar");
  btnCancel.style.display = r.isSearching ? "inline-flex" : "none";

  const alertEl = document.getElementById("recValidationAlert");
  if (validation) {
    alertEl.innerHTML = `
      <div><strong>⚠️ ${escapeHtml(validation.title)}</strong></div>
      <div>${escapeHtml(validation.msg)}</div>
      <div><button type="button" class="btn btn-gold" id="btnRecQuickFix" style="padding:5px 10px;font-size:11px;">${escapeHtml(validation.fixLabel)}</button></div>
    `;
    alertEl.classList.add("show");
    const fixBtn = document.getElementById("btnRecQuickFix");
    if (fixBtn) fixBtn.addEventListener("click", validation.fixAction);
  } else {
    alertEl.classList.remove("show");
    alertEl.innerHTML = "";
  }

  document.getElementById("recSizeBadge").textContent = `${r.teamSize} heróis em campo`;
  document.querySelectorAll("#recSizeBar .subtab-btn").forEach(b => {
    b.classList.toggle("active", Number(b.dataset.recSize) === r.teamSize);
  });

  document.getElementById("recOwnedCount").textContent = `${ownedN} ${ownedN === 1 ? "marcado" : "marcados"}`;
  document.querySelectorAll("#recModeBar .rec-seg-btn").forEach(b => {
    b.classList.toggle("active", b.dataset.recMode === r.mode);
  });

  if (!r.compact || r.compactShowHeroes) {
    renderRecommenderHeroPicker();
  }

  document.getElementById("recTraitCount").textContent = traitN;
  document.querySelectorAll("#recTraitMinBar .rec-seg-btn").forEach(b => {
    b.classList.toggle("active", Number(b.dataset.recMin) === r.traitMin);
  });
  document.querySelectorAll("#recTraitLogicBar .rec-seg-btn").forEach(b => {
    b.classList.toggle("active", b.dataset.recLogic === r.traitLogic);
  });

  if (!r.compact || r.compactShowTraits) {
    const desiredSet = new Set(r.desiredTraits);
    const chipsWrap = document.getElementById("recTraitChips");
    chipsWrap.innerHTML = REC_ALL_TRAITS.map(t => {
      const active = desiredSet.has(t.id);
      return `<button type="button" class="chip${active ? " active" : ""}" data-rec-trait="${t.id}" aria-pressed="${active}">${t.icon} ${t.name}</button>`;
    }).join("");

    chipsWrap.querySelectorAll("[data-rec-trait]").forEach(btn => {
      btn.addEventListener("click", () => {
        const tid = btn.dataset.recTrait;
        const trName = TRAIT_MAP[tid] ? TRAIT_MAP[tid].name : tid;
        pushRecommenderHistory(`Filtro ${trName}`);
        const idx = state.recommender.desiredTraits.indexOf(tid);
        if (idx >= 0) state.recommender.desiredTraits.splice(idx, 1);
        else state.recommender.desiredTraits.push(tid);
        markRecommenderDirty({ preserveUndo: true });
      });
    });
  }

  renderRecommenderCompactUI();
}

function renderRecommenderResults(opts = {}) {
  const r = state.recommender;
  const staleBanner = document.getElementById("recStaleBanner");
  const loadingBox = document.getElementById("recLoadingBox");
  const summaryBar = document.getElementById("recSummaryBar");
  const listEl = document.getElementById("recResultsList");
  const loadMoreWrap = document.getElementById("recLoadMoreWrap");

  const globalBonusBar = document.getElementById("recGlobalBonusBar");
  if (globalBonusBar) globalBonusBar.style.display = "none";

  staleBanner.classList.toggle("show", r.stale && !r.isSearching && !!r.lastResult && !recommenderAutoTimer);
  loadingBox.classList.toggle("show", r.isSearching);
  listEl.classList.toggle("rec-results-stale", r.stale && !r.isSearching);

  if (!opts.skipSuggestions && !recommenderTapTimer) {
    renderRecommenderSuggestions();
  }

  // Lazy rendering: no modo compacto com acordeão Comps fechado, pula reconstrução dos cards
  if (r.compact && !r.compactShowComps) {
    return;
  }

  const res = r.lastResult;
  if (!res) {
    summaryBar.style.display = "none";
    loadMoreWrap.style.display = "none";
    if (!r.isSearching) {
      listEl.innerHTML = `
        <div class="empty-state">
          <div class="es-ico">🎯</div>
          <h3>Pronto para buscar</h3>
          <p>Configure o tamanho do time, seus heróis e atributos desejados acima e toque em <strong>Buscar</strong>.</p>
        </div>
      `;
    } else {
      listEl.innerHTML = "";
    }
    return;
  }

  if (res.totalValid === 0) {
    summaryBar.style.display = "none";
    loadMoreWrap.style.display = "none";
    const tips = [];
    if (res.desiredTraitsSnapshot.length > 1 && res.traitLogic === "AND") {
      tips.push('Trocar a lógica dos atributos de <strong>AND</strong> para <strong>OR</strong>');
    }
    if (res.desiredTraitsSnapshot.length > 0 && res.traitMin === 4) {
      tips.push('Reduzir o nível exigido de <strong>Nível 4 (4+)</strong> para <strong>Ativo (2+)</strong>');
    }
    if (res.mode === "pool") {
      tips.push('Marcar mais heróis na grade ou mudar para <strong>Incluir obrigatoriamente</strong>');
    }
    if (res.teamSize < 8) {
      tips.push(`Aumentar o tamanho do time para <strong>${res.teamSize + 1} heróis</strong>`);
    }
    if (!tips.length) tips.push("Remover alguns filtros de atributos ou heróis marcados");

    listEl.innerHTML = `
      <div class="empty-state">
        <div class="es-ico">🔎</div>
        <h3>Nenhuma combinação válida encontrada</h3>
        <p>Os filtros atuais não possuem nenhuma combinação possível (ex.: soma de origens ou classes excede as vagas do time).</p>
        <div style="text-align:left;background:rgba(0,0,0,0.22);border-radius:10px;padding:8px 10px;font-size:11px;color:#cbd5e1;">
          <strong>Sugestões para relaxar:</strong>
          <ul style="margin:5px 0 0;padding-left:16px;display:flex;flex-direction:column;gap:3px;">
            ${tips.map(t => `<li>${t}</li>`).join("")}
          </ul>
        </div>
      </div>
    `;
    return;
  }

  const fmt = (n) => n.toLocaleString("pt-BR");
  summaryBar.style.display = "grid";
  summaryBar.innerHTML = `
    <div class="rec-stat">
      <span class="rec-stat-lbl">Válidas</span>
      <span class="rec-stat-val">${fmt(res.totalValid)}</span>
      <span class="rec-stat-sub">${res.fromCache ? "⚡ Do cache" : `${res.elapsedMs} ms`}</span>
    </div>
    <div class="rec-stat">
      <span class="rec-stat-lbl">Melhor Score</span>
      <span class="rec-stat-val gold">s=${res.bestS} • a=${res.bestA}</span>
      <span class="rec-stat-sub">Somente melhores opções</span>
    </div>
    <div class="rec-stat">
      <span class="rec-stat-lbl">Melhores Comps</span>
      <span class="rec-stat-val">${fmt(res.top.length)}</span>
      <span class="rec-stat-sub">de ${fmt(res.topTies)} no topo</span>
    </div>
  `;

  const ownedSet = new Set(res.ownedSnapshot);
  const blockerSet = new Set(getActiveBlockers().map(b => b.hero.id));
  const slice = res.top.slice(0, r.visibleCount);
  const bonusVec = res.bonusCountsSnapshot || computeRecommenderBonusVector();
  const bonusBadges = res.bonusBadgesSnapshot || getRecommenderBonusBadges();
  if (globalBonusBar) {
    if (bonusBadges.length) {
      globalBonusBar.innerHTML = `<div class="rec-bonus-badges">${bonusBadges.map(b => `<span class="rec-bonus-chip ${b.type}">${escapeHtml(b.label)}</span>`).join("")}</div>`;
      globalBonusBar.style.display = "block";
    } else {
      globalBonusBar.style.display = "none";
      globalBonusBar.innerHTML = "";
    }
  }

  const unlockedSet = getUnlockedMissionSet();
  const pinnedKey = Array.isArray(r.pinnedCompIds) ? [...r.pinnedCompIds].sort().join(",") : "";

  listEl.innerHTML = slice.map((item, i) => {
    const rank = i + 1;
    const isTopTie = (item.m || 0) === (res.bestM || 0) && item.s === res.bestS && item.a === res.bestA;
    const missingCount = item.ids.reduce((acc, idx) => acc + (ownedSet.has(TROOPS[idx].id) ? 0 : 1), 0);
    const counts = computeComboTraitCounts(item.ids, bonusVec);
    const itemKey = item.ids.map(idx => TROOPS[idx]?.id).filter(Boolean).sort().join(",");
    const isPinned = Boolean(pinnedKey && itemKey === pinnedKey);

    const sortedHeroIds = [...item.ids].sort((aIdx, bIdx) => {
      const aOwned = ownedSet.has(TROOPS[aIdx].id) ? 1 : 0;
      const bOwned = ownedSet.has(TROOPS[bIdx].id) ? 1 : 0;
      if (aOwned !== bOwned) return aOwned - bOwned; // Falta primeiro, depois Tenho
      return 0;
    });

    const heroesHtml = sortedHeroIds.map(idx => {
      const t = TROOPS[idx];
      const has = ownedSet.has(t.id);
      const isBlk = has && blockerSet.has(t.id);
      const isLockedMission = !has && isTroopMissionLocked(t, unlockedSet);
      const tagLabel = isBlk ? "💸 Vender" : (has ? "Tenho" : (isLockedMission ? "🔒 Missão" : "Falta"));
      const pillState = isBlk ? "blocker" : (has ? "owned" : "missing");
      const ariaLbl = has ? `Remover ${t.name}` : `Marcar ${t.name} como comprada`;
      return `
        <button type="button" class="rec-hero-pill ${pillState}${isLockedMission ? " is-mission" : ""}" data-rec-card-tid="${t.id}" aria-label="${escapeHtml(ariaLbl)}">
          <span aria-hidden="true">${t.icon}</span>
          <span>${escapeHtml(t.short)}</span>
          <span class="rec-hero-tag">${tagLabel}</span>
        </button>
      `;
    }).join("");

    const presentTraits = [];
    for (let ti = 0; ti < 12; ti++) {
      const lv = getTraitLevelInfo(counts[ti]);
      if (lv >= 2) {
        presentTraits.push({
          meta: REC_ALL_TRAITS[ti],
          count: counts[ti],
          lv
        });
      }
    }
    presentTraits.sort((x, y) => (y.lv - x.lv) || (y.count - x.count) || x.meta.name.localeCompare(y.meta.name, "pt-BR"));

    const traitsHtml = presentTraits.map(pt => {
      const bAdd = bonusVec[REC_TRAIT_IDX[pt.meta.id]] || 0;
      return `
        <span class="rec-trait-badge lv-${pt.lv}">
          <span aria-hidden="true">${pt.meta.icon}</span> ${pt.meta.name}${bAdd > 0 ? "⁺" : ""} ${pt.count} (Nv.${pt.lv})
        </span>
      `;
    }).join("");

    return `
      <article class="rec-result-card${isTopTie ? " is-top-tie" : ""}${isPinned ? " is-pinned-comp" : ""}">
        <div class="rec-res-head">
          <div class="rec-rank-group">
            <span class="rec-rank-badge">#${rank}</span>
            <span class="rec-score-pill">Score ${item.s} • ${item.a} ativos</span>
          </div>
          <span class="rec-missing-pill${missingCount === 0 ? " complete" : ""}">
            ${missingCount === 0 ? "✓ Time completo" : `Falta${missingCount > 1 ? "m" : ""} ${missingCount}`}
          </span>
        </div>
        <div class="rec-heroes-grid">${heroesHtml}</div>
        <div class="rec-traits-row">${traitsHtml}</div>
        <div class="comp-actions">
          <button type="button" class="btn rec-pin-btn${isPinned ? " is-pinned" : ""}" data-rec-pin="${i}" aria-pressed="${isPinned}">📌 ${isPinned ? "Fixada" : "Fixar"}</button>
          <button type="button" class="btn btn-primary" data-rec-apply="${i}">⬡ Tabuleiro</button>
          <button type="button" class="btn" data-rec-copy="${i}" aria-label="Copiar combinação #${rank}">📋</button>
        </div>
      </article>
    `;
  }).join("");

  listEl.querySelectorAll("[data-rec-card-tid]").forEach(btn => {
    btn.addEventListener("click", () => {
      const tid = btn.dataset.recCardTid;
      toggleRecommenderHero(tid, { fromSuggestion: false, fromCompactOwned: ownedSet.has(tid) });
    });
  });

  listEl.querySelectorAll("[data-rec-pin]").forEach(btn => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.recPin);
      const item = res.top[idx];
      if (item) pinRecommenderComp(item.ids);
    });
  });

  listEl.querySelectorAll("[data-rec-apply]").forEach(btn => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.recApply);
      const item = res.top[idx];
      if (item) applyRecommendationToBoard(item.ids, idx + 1);
    });
  });

  listEl.querySelectorAll("[data-rec-copy]").forEach(btn => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.recCopy);
      const item = res.top[idx];
      if (item) copyRecommendation(item.ids, idx + 1, item.s, item.a);
    });
  });

  const remaining = res.top.length - r.visibleCount;
  if (remaining > 0) {
    loadMoreWrap.style.display = "block";
    const nextStep = Math.min(RECOMMENDER_PAGE_SIZE, remaining);
    document.getElementById("btnRecLoadMore").textContent =
      `Ver mais (+${nextStep}) — mostrando ${slice.length} de ${res.top.length}`;
  } else {
    loadMoreWrap.style.display = "none";
  }
}

function normalizeHeroQuery(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function renderRecommenderHeroPicker() {
  const r = state.recommender;
  const ownedSet = new Set(r.ownedIds);
  const unlockedSet = getUnlockedMissionSet();
  const blockerSet = new Set(getActiveBlockers().map(b => b.hero.id));

  document.querySelectorAll("#recHeroViewBar .rec-seg-btn").forEach(b => {
    b.classList.toggle("active", b.dataset.recHeroView === r.heroPickerView);
  });

  const listWrap = document.getElementById("recHeroListWrap");
  const matrixWrap = document.getElementById("recHeroMatrixWrap");
  const isList = r.heroPickerView !== "matrix";
  if (listWrap) listWrap.style.display = isList ? "flex" : "none";
  if (matrixWrap) matrixWrap.style.display = isList ? "none" : "block";

  if (isList) {
    const filterWrap = document.getElementById("recHeroOriginFilters");
    if (filterWrap) {
      const originChips = [
        { id: "all", label: "Todas" },
        ...ORIGINS.map(o => ({ id: o.id, label: `${o.icon} ${o.name}` }))
      ];
      filterWrap.innerHTML = originChips.map(ch =>
        `<button type="button" class="chip${r.heroOriginFilter === ch.id ? " active" : ""}" data-rec-hof="${ch.id}">${ch.label}</button>`
      ).join("");
      filterWrap.querySelectorAll("[data-rec-hof]").forEach(btn => {
        btn.addEventListener("click", () => {
          state.recommender.heroOriginFilter = btn.dataset.recHof;
          renderRecommenderHeroPicker();
        });
      });
    }

    const classFilterWrap = document.getElementById("recHeroClassFilters");
    if (classFilterWrap) {
      const classChips = [
        { id: "all", label: "Classes" },
        ...CLASSES.map(c => ({ id: c.id, label: `${c.icon} ${c.name}` }))
      ];
      classFilterWrap.innerHTML = classChips.map(ch =>
        `<button type="button" class="chip${r.heroClassFilter === ch.id ? " active" : ""}" data-rec-hcf="${ch.id}">${ch.label}</button>`
      ).join("");
      classFilterWrap.querySelectorAll("[data-rec-hcf]").forEach(btn => {
        btn.addEventListener("click", () => {
          state.recommender.heroClassFilter = btn.dataset.recHcf;
          renderRecommenderHeroPicker();
        });
      });
    }

    const q = normalizeHeroQuery(r.heroSearch);
    const quickGrid = document.getElementById("recHeroQuickGrid");
    if (quickGrid) {
      const filtered = TROOPS
        .filter(t => {
          if (r.heroOriginFilter !== "all" && t.origin !== r.heroOriginFilter) return false;
          if (r.heroClassFilter !== "all" && t.cls !== r.heroClassFilter) return false;
          if (!q) return true;
          const origName = normalizeHeroQuery(TRAIT_MAP[t.origin]?.name);
          const clsName = normalizeHeroQuery(TRAIT_MAP[t.cls]?.name);
          return normalizeHeroQuery(t.name).includes(q)
            || normalizeHeroQuery(t.short).includes(q)
            || origName.includes(q)
            || clsName.includes(q);
        })
        .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));

      if (!filtered.length) {
        quickGrid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:12px;color:var(--text-muted);font-size:12px;">Nenhum herói encontrado.</div>`;
      } else {
        quickGrid.innerHTML = filtered.map(t => {
          const isOwned = ownedSet.has(t.id);
          const isBlk = isOwned && blockerSet.has(t.id);
          const isLocked = isTroopMissionLocked(t, unlockedSet);
          const mark = isBlk ? "⚠" : (isOwned ? "✓" : (isLocked ? "🔒" : ""));
          return `
            <button type="button" class="rec-qhero-btn${isOwned ? " rec-owned" : ""}${isBlk ? " is-blocker" : ""}" data-rec-tid="${t.id}" aria-pressed="${isOwned}" aria-label="${escapeHtml(t.name)}${isOwned ? " (marcado)" : ""}">
              <span class="rec-qhero-ico" aria-hidden="true">${t.icon}</span>
              <span class="rec-qhero-name">${escapeHtml(t.name)}</span>
              ${mark ? `<span class="rec-qhero-mark" aria-hidden="true">${mark}</span>` : ""}
            </button>
          `;
        }).join("");
        quickGrid.querySelectorAll("[data-rec-tid]").forEach(btn => {
          btn.addEventListener("click", () => {
            toggleRecommenderHero(btn.dataset.recTid, { fromSuggestion: false, fromHeroCard: true });
          });
        });
      }
    }
    return;
  }

  const heroGrid = document.getElementById("recHeroGrid");
  if (!heroGrid) return;
  let gridHtml = `<div class="mx-corner">ORIGEM<br>×<br>CLASSE</div>`;
  CLASSES.forEach(c => {
    gridHtml += `<div class="mx-col-head"><span class="mx-ico" aria-hidden="true">${c.icon}</span><span class="mx-lbl">${c.name}</span></div>`;
  });
  ORIGINS.forEach(o => {
    gridHtml += `<div class="mx-row-head"><span class="mx-ico" aria-hidden="true">${o.icon}</span><span class="mx-lbl">${o.name}</span></div>`;
    CLASSES.forEach(c => {
      const troop = TROOPS.find(t => t.origin === o.id && t.cls === c.id);
      if (!troop) {
        gridHtml += `<div class="mx-cell empty" aria-hidden="true"></div>`;
      } else {
        const isOwned = ownedSet.has(troop.id);
        const isBlocker = isOwned && blockerSet.has(troop.id);
        const isLocked = isTroopMissionLocked(troop, unlockedSet);
        gridHtml += `
          <button type="button" class="mx-cell filled${isOwned ? " rec-owned" : ""}${isBlocker ? " is-blocker" : ""}" data-rec-tid="${troop.id}" aria-pressed="${isOwned}" aria-label="${escapeHtml(troop.name)}${isLocked ? " (Missão)" : ""}${isBlocker ? " — atrapalhando melhor score" : ""}">
            ${isLocked ? `<span class="mx-mission-badge" aria-hidden="true">🔒</span>` : ""}
            <span class="mx-unit-ico" aria-hidden="true">${troop.icon}</span>
            <span class="mx-unit-name">${troop.short}</span>
          </button>
        `;
      }
    });
  });
  heroGrid.innerHTML = gridHtml;

  heroGrid.querySelectorAll("[data-rec-tid]").forEach(cell => {
    cell.addEventListener("click", () => {
      toggleRecommenderHero(cell.dataset.recTid, { fromSuggestion: false, fromHeroCard: true });
    });
  });
}

export function renderRecommender() {
  syncRecommenderCompactShell();
  renderRecommenderControls();
  renderRecommenderResults();
  updateUndoBtn();
}

export function initRecommenderEvents() {
  syncRecommenderCompactShell();
  const mqDesktop = window.matchMedia("(min-width: 1024px)");
  if (mqDesktop.addEventListener) mqDesktop.addEventListener("change", syncRecSuggestStripPlacement);
  else if (mqDesktop.addListener) mqDesktop.addListener(syncRecSuggestStripPlacement);

  document.getElementById("btnRecEnterCompact").addEventListener("click", () => {
    setRecommenderCompact(true, true);
  });
  document.getElementById("btnRecExitCompact").addEventListener("click", () => {
    setRecommenderCompact(false, true);
  });
  document.getElementById("btnRecCompactUndo").addEventListener("click", undoRecommender);
  document.getElementById("btnRecCompactSearch").addEventListener("click", () => runRecommenderSearch({ auto: false }));
  const btnCompactNew = document.getElementById("btnRecCompactNewMatch");
  if (btnCompactNew) btnCompactNew.addEventListener("click", resetRecommenderMatch);
  const btnNew = document.getElementById("btnRecNewMatch");
  if (btnNew) btnNew.addEventListener("click", resetRecommenderMatch);
  const btnCloseHeroes = document.getElementById("btnRecCloseHeroes");
  if (btnCloseHeroes) {
    btnCloseHeroes.addEventListener("click", () => {
      state.recommender.compactShowHeroes = false;
      syncRecommenderCompactShell();
      renderRecommenderCompactUI();
    });
  }
  document.getElementById("btnRecCompactNav").addEventListener("click", (e) => {
    e.stopPropagation();
    toggleRecommenderCompactNav();
  });
  document.getElementById("appMain").addEventListener("click", () => {
    const shell = document.querySelector(".app-shell");
    if (shell && shell.classList.contains("nav-open")) {
      toggleRecommenderCompactNav(false);
    }
  });

  const scrollTargetIntoView = (el) => {
    if (!el) return;
    requestAnimationFrame(() => {
      try { el.scrollIntoView({ block: "nearest", behavior: "smooth" }); } catch (_) {}
    });
  };

  document.getElementById("btnRecAccHeroes").addEventListener("click", () => {
    const r = state.recommender;
    const next = !r.compactShowHeroes;
    r.compactShowHeroes = next;
    if (next) {
      r.compactShowContext = false;
      r.compactShowComps = false;
      r.compactShowTraits = false;
    }
    syncRecommenderCompactShell();
    if (next) renderRecommenderHeroPicker();
    renderRecommenderCompactUI();
    if (next) scrollTargetIntoView(document.getElementById("recHeroCard"));
  });
  document.getElementById("btnRecAccContext").addEventListener("click", () => {
    const r = state.recommender;
    const next = !r.compactShowContext;
    r.compactShowContext = next;
    if (next) {
      r.compactShowHeroes = false;
      r.compactShowComps = false;
      r.compactShowTraits = false;
    }
    syncRecommenderCompactShell();
    renderRecommenderCompactUI();
    if (next) scrollTargetIntoView(document.querySelector(".rec-context-card"));
  });
  document.getElementById("btnRecAccComps").addEventListener("click", () => {
    const r = state.recommender;
    const next = !r.compactShowComps;
    r.compactShowComps = next;
    if (next) {
      r.compactShowHeroes = false;
      r.compactShowContext = false;
    } else {
      r.compactShowTraits = false;
    }
    syncRecommenderCompactShell();
    if (next) renderRecommenderResults({ skipSuggestions: true });
    renderRecommenderCompactUI();
    if (next) scrollTargetIntoView(document.querySelector("#tab-recommender .rec-results-col"));
  });

  const btnToggleTraits = document.getElementById("btnRecToggleTraits");
  if (btnToggleTraits) {
    btnToggleTraits.addEventListener("click", () => {
      state.recommender.compactShowTraits = !state.recommender.compactShowTraits;
      syncRecommenderCompactShell();
      if (state.recommender.compactShowTraits) renderRecommenderControls();
      renderRecommenderCompactUI();
    });
  }

  document.querySelectorAll("#recHeroViewBar .rec-seg-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const view = btn.dataset.recHeroView === "matrix" ? "matrix" : "list";
      if (state.recommender.heroPickerView === view) return;
      state.recommender.heroPickerView = view;
      saveRecommenderStorage();
      renderRecommenderHeroPicker();
    });
  });

  const heroSearchInput = document.getElementById("recHeroSearch");
  if (heroSearchInput) {
    heroSearchInput.addEventListener("input", debounce((e) => {
      state.recommender.heroSearch = e.target.value;
      renderRecommenderHeroPicker();
    }, 100));
  }

  document.getElementById("btnRecPickRuler").addEventListener("click", () => openPicker("ruler"));
  document.getElementById("btnRecPickModifier").addEventListener("click", () => openPicker("modifier"));
  document.getElementById("btnRecSyncBuilder").addEventListener("click", () => {
    pushRecommenderHistory("Sincronizar Builder");
    syncBuilderContextToRecommender({ forceSize: true, syncEmblems: true, fromModifierChange: true, alwaysMarkDirty: true });
    showToast("Contexto do Builder sincronizado no Otimizador!", "Desfazer", undoRecommender);
  });

  document.getElementById("btnRecToggleDummy").addEventListener("click", () => {
    pushRecommenderHistory("Alternar Dummy");
    state.recommender.dummyEnabled = !state.recommender.dummyEnabled;
    markRecommenderDirty({ preserveUndo: true });
  });
  document.getElementById("selRecDummyOrigin").addEventListener("change", (e) => {
    pushRecommenderHistory("Mudar origem Dummy");
    state.recommender.dummyOrigin = e.target.value;
    if (state.recommender.dummyEnabled) markRecommenderDirty({ preserveUndo: true });
  });
  document.getElementById("selRecDummyClass").addEventListener("change", (e) => {
    pushRecommenderHistory("Mudar classe Dummy");
    state.recommender.dummyClass = e.target.value;
    if (state.recommender.dummyEnabled) markRecommenderDirty({ preserveUndo: true });
  });

  document.querySelectorAll("#recSizeBar .subtab-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const sz = Number(btn.dataset.recSize);
      if (state.recommender.teamSize === sz) return;
      pushRecommenderHistory(`Tamanho ${sz}`);
      state.recommender.teamSize = sz;
      state.recommender.teamSizeManual = true;
      markRecommenderDirty({ preserveUndo: true });
    });
  });

  document.querySelectorAll("#recModeBar .rec-seg-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.recMode;
      if (state.recommender.mode === mode) return;
      pushRecommenderHistory(`Modo ${mode}`);
      state.recommender.mode = mode;
      markRecommenderDirty({ preserveUndo: true });
    });
  });

  document.querySelectorAll("#recTraitMinBar .rec-seg-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const val = Number(btn.dataset.recMin);
      if (state.recommender.traitMin === val) return;
      pushRecommenderHistory(`Nível ${val}+`);
      state.recommender.traitMin = val;
      markRecommenderDirty({ preserveUndo: true });
    });
  });

  document.querySelectorAll("#recTraitLogicBar .rec-seg-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const val = btn.dataset.recLogic;
      if (state.recommender.traitLogic === val) return;
      pushRecommenderHistory(`Lógica ${val}`);
      state.recommender.traitLogic = val;
      markRecommenderDirty({ preserveUndo: true });
    });
  });

  document.getElementById("btnRecClearHeroes").addEventListener("click", () => {
    if (!state.recommender.ownedIds.length) return;
    pushRecommenderHistory("Limpar heróis");
    state.recommender.ownedIds = [];
    markRecommenderDirty({ preserveUndo: true });
    showToast("Heróis limpos.", "Desfazer", undoRecommender);
  });

  document.getElementById("btnRecClearTraits").addEventListener("click", () => {
    if (!state.recommender.desiredTraits.length) return;
    pushRecommenderHistory("Limpar atributos");
    state.recommender.desiredTraits = [];
    markRecommenderDirty({ preserveUndo: true });
    showToast("Atributos limpos.", "Desfazer", undoRecommender);
  });

  document.getElementById("btnRecSearch").addEventListener("click", () => runRecommenderSearch({ auto: false }));
  document.getElementById("btnRecRefreshInline").addEventListener("click", () => runRecommenderSearch({ auto: false }));
  document.getElementById("btnRecCancel").addEventListener("click", cancelRecommenderSearch);
  document.getElementById("btnRecCancelBox").addEventListener("click", cancelRecommenderSearch);

  document.getElementById("btnRecLoadMore").addEventListener("click", () => {
    state.recommender.visibleCount += RECOMMENDER_PAGE_SIZE;
    renderRecommenderResults({ skipSuggestions: true });
  });
}
