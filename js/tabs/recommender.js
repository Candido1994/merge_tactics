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
const RECOMMENDER_TOP_K = 500;
const RECOMMENDER_PAGE_SIZE = 20;
const RECOMMENDER_CACHE_LIMIT = 30;
const REC_SUGGEST_COUNT = 8;
const REC_SUGGEST_TIER = "s"; // "s" | "sa"
const REC_AUTO_SEARCH_DEBOUNCE_MS = 150;
const REC_TAP_FEEDBACK_MS = 260;
const REC_UNDO_MAX = 15;

const REC_ALL_TRAITS = [...ORIGINS, ...CLASSES];
const REC_TRAIT_IDX = {};
REC_ALL_TRAITS.forEach((t, i) => { REC_TRAIT_IDX[t.id] = i; });
const REC_TROOP_IDX = {};
TROOPS.forEach((t, i) => { REC_TROOP_IDX[t.id] = i; });

const recommenderCache = new Map();
let recommenderWorker = null;
let recommenderWorkerUrl = null;
let recommenderJobId = 0;

let recommenderSuggWorker = null;
let recommenderSuggWorkerUrl = null;
let recommenderSuggJobId = 0;

let recommenderAutoTimer = null;
let recommenderTapTimer = null;
let lastCompactViewport = isCompactViewport();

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
  const bonusVec = computeRecommenderBonusVector();
  const levelsKey = RECOMMENDER_LEVELS.map(l => `${l.min}:${l.pts}`).join(",");
  return JSON.stringify(["v5_ruler_dummy_emblems", r.teamSize, ownedSorted, mode, traitsSorted, r.traitMin, r.traitLogic, levelsKey, REC_SUGGEST_TIER, bonusVec]);
}

function getRecommenderSuggCacheKey() {
  const r = state.recommender;
  const suggMode = r.ownedIds.length >= r.teamSize ? "pool_sugg" : "include";
  return `sugg|${getRecommenderCacheKey(suggMode)}`;
}

function canAutoRunRecommender() {
  const r = state.recommender;
  return r.ownedIds.length >= 1 || r.teamSize <= 6;
}

function setRecommenderCache(key, entry) {
  if (recommenderCache.has(key)) recommenderCache.delete(key);
  else if (recommenderCache.size >= RECOMMENDER_CACHE_LIMIT) {
    const oldestKey = recommenderCache.keys().next().value;
    recommenderCache.delete(oldestKey);
  }
  recommenderCache.set(key, entry);
}

function computeSuggestionsFromStats(suggestStats, ownedIds, isLocalEstimate = false) {
  if (!suggestStats || !suggestStats.eliteTotal || suggestStats.bestS < 0 || !Array.isArray(suggestStats.heroCount)) {
    return null;
  }
  const eliteTotal = suggestStats.eliteTotal;
  const heroCount = suggestStats.heroCount;
  const ownedIdxSet = new Set();
  for (let i = 0; i < ownedIds.length; i++) {
    const idx = REC_TROOP_IDX[ownedIds[i]];
    if (idx !== undefined) ownedIdxSet.add(idx);
  }

  const items = [];
  for (let idx = 0; idx < TROOPS.length; idx++) {
    if (ownedIdxSet.has(idx)) continue;
    const count = heroCount[idx] || 0;
    if (count > 0) {
      const pct = Math.round((count / eliteTotal) * 100);
      items.push({
        idx,
        id: TROOPS[idx].id,
        count,
        eliteTotal,
        pct,
        pctLabel: pct === 0 ? "<1%" : `${pct}%`
      });
    }
  }

  items.sort((a, b) => {
    const mA = TROOPS[a.idx].mission ? 1 : 0;
    const mB = TROOPS[b.idx].mission ? 1 : 0;
    if (mA !== mB) return mA - mB;
    if (b.count !== a.count) return b.count - a.count;
    return TROOPS[a.idx].name.localeCompare(TROOPS[b.idx].name, "pt-BR");
  });

  // Se houver heróis liberados nas melhores comps, ocultar os bloqueados por missão para focar apenas nas melhores opções imediatas
  const unlockedItems = items.filter(it => !TROOPS[it.idx].mission);
  const bestItems = unlockedItems.length > 0 ? unlockedItems : items;

  return {
    bestS: suggestStats.bestS,
    bestA: suggestStats.bestA,
    eliteTotal,
    items: bestItems.slice(0, REC_SUGGEST_COUNT),
    isLocalEstimate
  };
}

function captureRecommenderSnapshot() {
  const r = state.recommender;
  const prevData = getCurrentSuggestionData() || r.lastDisplayedSuggestions;
  return {
    ownedIds: [...r.ownedIds],
    mode: r.mode,
    teamSize: r.teamSize,
    teamSizeManual: r.teamSizeManual,
    desiredTraits: [...r.desiredTraits],
    traitMin: r.traitMin,
    traitLogic: r.traitLogic,
    emblemTraits: [...(r.emblemTraits || [])],
    dummyEnabled: !!r.dummyEnabled,
    dummyOrigin: r.dummyOrigin,
    dummyClass: r.dummyClass,
    prevData: prevData
      ? {
          bestS: prevData.bestS,
          bestA: prevData.bestA,
          eliteTotal: prevData.eliteTotal,
          items: (prevData.items || []).map(s => ({ ...s })),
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

  r.ownedIds = snap.ownedIds;
  r.mode = snap.mode;
  r.teamSize = snap.teamSize;
  r.teamSizeManual = snap.teamSizeManual;
  r.desiredTraits = snap.desiredTraits;
  r.traitMin = snap.traitMin;
  r.traitLogic = snap.traitLogic;
  r.emblemTraits = snap.emblemTraits;
  r.dummyEnabled = snap.dummyEnabled;
  r.dummyOrigin = snap.dummyOrigin;
  r.dummyClass = snap.dummyClass;

  const ownedSet = new Set(r.ownedIds);
  if (snap.prevData && Array.isArray(snap.prevData.items)) {
    const restoredItems = snap.prevData.items.filter(s => !ownedSet.has(s.id));
    r.localSuggestions = restoredItems.length > 0
      ? { ...snap.prevData, items: restoredItems, isLocalEstimate: true }
      : null;
  } else {
    r.localSuggestions = null;
  }

  markRecommenderDirty({ preserveLocal: true, preserveUndo: true });
  updateUndoBtn();
  announceRecommender("Última ação no Recomendador desfeita.");
}

function getCurrentSuggestionData() {
  const r = state.recommender;
  const ownedSet = new Set(r.ownedIds);

  if (r.localSuggestions && typeof r.localSuggestions === "object") {
    return {
      ...r.localSuggestions,
      items: (r.localSuggestions.items || []).filter(item => !ownedSet.has(item.id))
    };
  }

  const src = r.mode === "include"
    ? (r.lastResult && r.lastResult.mode === "include" ? r.lastResult : null)
    : r.suggResult;

  if (src && src.suggestStats) {
    return computeSuggestionsFromStats(src.suggestStats, r.ownedIds, false);
  }
  return null;
}

function computeInstantLocalSuggestions() {
  const r = state.recommender;
  const src = r.mode === "include"
    ? (r.lastResult && r.lastResult.mode === "include" ? r.lastResult : null)
    : (r.suggResult && r.suggResult.mode === "include" ? r.suggResult : null);
  if (!src || !Array.isArray(src.top) || !src.top.length) return null;
  if (src.teamSize !== r.teamSize) return null;
  if (src.traitMin !== r.traitMin || src.traitLogic !== r.traitLogic) return null;
  const curBonus = computeRecommenderBonusVector();
  const srcBonus = src.bonusCountsSnapshot || new Array(12).fill(0);
  for (let i = 0; i < 12; i++) {
    if (curBonus[i] !== srcBonus[i]) return null;
  }
  if ((src.desiredTraitsSnapshot || []).length !== r.desiredTraits.length) return null;
  const srcTraitSet = new Set(src.desiredTraitsSnapshot || []);
  for (let i = 0; i < r.desiredTraits.length; i++) {
    if (!srcTraitSet.has(r.desiredTraits[i])) return null;
  }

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
  const tierSa = REC_SUGGEST_TIER === "sa";
  let localBestM = 999;
  let localBestS = -1;
  let localBestA = -1;
  const comboM = new Int8Array(filtered.length);
  for (let i = 0; i < filtered.length; i++) {
    const c = filtered[i];
    let mCnt = 0;
    for (let j = 0; j < c.ids.length; j++) {
      const hIdx = c.ids[j];
      if (!ownedIdxSet.has(hIdx) && TROOPS[hIdx].mission) mCnt++;
    }
    comboM[i] = mCnt;
    if (tierSa) {
      if (mCnt < localBestM || (mCnt === localBestM && (c.s > localBestS || (c.s === localBestS && c.a > localBestA)))) {
        localBestM = mCnt;
        localBestS = c.s;
        localBestA = c.a;
      }
    } else {
      if (mCnt < localBestM || (mCnt === localBestM && c.s > localBestS)) {
        localBestM = mCnt;
        localBestS = c.s;
        localBestA = c.a;
      } else if (mCnt === localBestM && c.s === localBestS && c.a > localBestA) {
        localBestA = c.a;
      }
    }
  }

  const heroCount = new Array(TROOPS.length).fill(0);
  let eliteTotal = 0;
  for (let i = 0; i < filtered.length; i++) {
    const c = filtered[i];
    if (comboM[i] === localBestM && c.s === localBestS && (!tierSa || c.a === localBestA)) {
      eliteTotal++;
      const ids = c.ids;
      for (let j = 0; j < ids.length; j++) {
        heroCount[ids[j]]++;
      }
    }
  }

  return computeSuggestionsFromStats(
    { bestS: localBestS, bestA: localBestA, eliteTotal, heroCount },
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
  const bestNewS = bestTarget.newS;
  const showAll = !!state.recommender.showAllBlockers;
  const visibleBlockers = showAll ? blockers : blockers.slice(0, 2);
  const hiddenCount = blockers.length - visibleBlockers.length;

  const rowsHtml = visibleBlockers.map(b => {
    const h = b.hero;
    const rep = b.replacement;
    const gainTxt = b.unlocksValid
      ? `libera Score ${b.newS}`
      : (b.improvesScore ? `+${b.newS - oldS} Score` : `sem missão (S${b.newS})`);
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

  const moreBtnHtml = blockers.length > 2
    ? `<button type="button" class="rec-blocker-more-btn" id="btnRecBlockerMore">${showAll ? "▴ Mostrar principais" : `▾ Ver +${hiddenCount} opções`}</button>`
    : "";

  banner.innerHTML = `
    <div class="rec-blocker-head">
      <span>⚠️ Score ${oldS} → ${bestNewS} vendendo ou trocando 1 peça</span>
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
  if (r.mode === "include" && n > r.teamSize) {
    return {
      title: `Você marcou ${n} heróis para um time de ${r.teamSize}.`,
      msg: `No modo "Incluir obrigatoriamente" todos os heróis marcados precisam caber no time. Troque para "Usar só os que tenho", aumente o tamanho do time ou desmarque ${n - r.teamSize} herói(s).`,
      fixLabel: 'Trocar para "Usar só os que tenho"',
      fixAction: () => {
        state.recommender.mode = "pool";
        markRecommenderDirty();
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
        state.recommender.mode = "include";
        markRecommenderDirty();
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
}

function terminateRecommenderSuggWorker() {
  if (recommenderSuggWorker) {
    try { recommenderSuggWorker.terminate(); } catch (_) {}
    recommenderSuggWorker = null;
  }
  if (recommenderSuggWorkerUrl) {
    try { URL.revokeObjectURL(recommenderSuggWorkerUrl); } catch (_) {}
    recommenderSuggWorkerUrl = null;
  }
}

function scheduleRecommenderAutoSearch() {
  clearTimeout(recommenderAutoTimer);
  recommenderAutoTimer = null;

  if (state.recommender.isSearching || recommenderWorker) {
    recommenderJobId++;
    terminateRecommenderWorker();
    state.recommender.isSearching = false;
  }
  if (state.recommender.isSuggSearching || recommenderSuggWorker) {
    recommenderSuggJobId++;
    terminateRecommenderSuggWorker();
    state.recommender.isSuggSearching = false;
  }

  if (!canAutoRunRecommender()) return;

  recommenderAutoTimer = setTimeout(() => {
    recommenderAutoTimer = null;
    runRecommenderSearch({ auto: true });
  }, REC_AUTO_SEARCH_DEBOUNCE_MS);
}

export function markRecommenderDirty(opts = {}) {
  const r = state.recommender;
  if (r.lastResult) r.stale = true;
  if (r.suggResult) r.suggStale = true;
  if (!opts.preserveLocal) r.localSuggestions = null;

  saveRecommenderStorage();
  scheduleRecommenderAutoSearch();
  updateUndoBtn();
  renderRecommenderControls();
  renderRecommenderResults({ skipSuggestions: !!opts.deferSuggestionsRender });
  if (!opts.deferSuggestionsRender) {
    renderRecommenderSuggestions();
  }
}

function toggleRecommenderHero(troopId, opts = {}) {
  if (!TROOP_MAP[troopId]) return;
  const r = state.recommender;
  const troop = TROOP_MAP[troopId];
  const fromSuggestion = !!opts.fromSuggestion;
  const fromCompactOwned = !!opts.fromCompactOwned;
  const existingIdx = r.ownedIds.indexOf(troopId);

  if (fromSuggestion && existingIdx >= 0) return;

  if (recommenderTapTimer) {
    clearTimeout(recommenderTapTimer);
    recommenderTapTimer = null;
  }

  pushRecommenderHistory(existingIdx >= 0 ? `Remover ${troop.name}` : `Adicionar ${troop.name}`);

  if (existingIdx >= 0) {
    r.ownedIds.splice(existingIdx, 1);
    markRecommenderDirty({ preserveLocal: false, preserveUndo: true });
    if (fromCompactOwned) {
      showToast(`${troop.icon} ${troop.name} removido.`, "Desfazer", undoRecommender);
    }
    announceRecommender(`${troop.name} removido.`);
    return;
  }

  r.ownedIds.push(troopId);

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
      deferSuggestionsRender: true
    });
    announceRecommender(`${troop.name} adicionado.`);
    recommenderTapTimer = setTimeout(() => {
      recommenderTapTimer = null;
      renderRecommenderSuggestions();
    }, REC_TAP_FEEDBACK_MS);
  } else {
    markRecommenderDirty({
      preserveLocal: true,
      preserveUndo: true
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
      const troopMission = d.troopMission || new Array(troops.length).fill(0);
      const teamSize = d.teamSize;
      const ownedIdxs = d.ownedIdxs;
      const mode = d.mode;
      const desiredTraits = d.desiredTraits;
      const desiredMin = d.desiredMin;
      const desiredLogic = d.desiredLogic;
      const levels = d.levels;
      const topK = d.topK;
      const suggestTier = d.suggestTier === "sa" ? "sa" : "s";
      const tierSa = suggestTier === "sa";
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

      const ownedSet = new Set(ownedIdxs);
      const counts = new Int8Array(12);
      const heap = [];
      let totalValid = 0;
      let bestM = 999;
      let bestS = -1;
      let bestA = -1;
      let topTies = 0;
      let seq = 0;

      let eliteBestM = 999;
      let eliteBestS = -1;
      let eliteBestA = -1;
      let eliteTotal = 0;
      const heroCount = new Int32Array(troops.length);

      const hasFilter = desiredTraits.length > 0;
      const isAnd = desiredLogic === "AND";
      const nDes = desiredTraits.length;

      function isBetter(a, b) {
        if (a.m !== b.m) return a.m < b.m;
        if (a.s !== b.s) return a.s > b.s;
        if (a.a !== b.a) return a.a > b.a;
        if (a.owned !== b.owned) return a.owned > b.owned;
        return a.seq < b.seq;
      }

      function siftUp(i) {
        while (i > 0) {
          const p = (i - 1) >> 1;
          if (isBetter(heap[p], heap[i])) {
            const tmp = heap[i]; heap[i] = heap[p]; heap[p] = tmp;
            i = p;
          } else break;
        }
      }

      function siftDown(i) {
        const n = heap.length;
        while (true) {
          const l = (i << 1) + 1;
          const r = l + 1;
          let worst = i;
          if (l < n && isBetter(heap[worst], heap[l])) worst = l;
          if (r < n && isBetter(heap[worst], heap[r])) worst = r;
          if (worst !== i) {
            const tmp = heap[i]; heap[i] = heap[worst]; heap[worst] = tmp;
            i = worst;
          } else break;
        }
      }

      function pushLeaf(idsBuilder, ownedInCombo, unownedMissionCnt, addEliteHeroes) {
        totalValid++;
        const m = unownedMissionCnt;
        let s = 0, a = 0;
        for (let t = 0; t < 12; t++) {
          const ct = counts[t];
          s += ptsByCount[ct];
          a += activeByCount[ct];
        }
        if (m < bestM || (m === bestM && (s > bestS || (s === bestS && a > bestA)))) {
          bestM = m;
          bestS = s;
          bestA = a;
          topTies = 1;
        } else if (m === bestM && s === bestS && a === bestA) {
          topTies++;
        }

        if (tierSa) {
          if (m < eliteBestM || (m === eliteBestM && (s > eliteBestS || (s === eliteBestS && a > eliteBestA)))) {
            eliteBestM = m;
            eliteBestS = s;
            eliteBestA = a;
            eliteTotal = 1;
            heroCount.fill(0);
            addEliteHeroes();
          } else if (m === eliteBestM && s === eliteBestS && a === eliteBestA) {
            eliteTotal++;
            addEliteHeroes();
          }
        } else {
          if (m < eliteBestM || (m === eliteBestM && s > eliteBestS)) {
            eliteBestM = m;
            eliteBestS = s;
            eliteBestA = a;
            eliteTotal = 1;
            heroCount.fill(0);
            addEliteHeroes();
          } else if (m === eliteBestM && s === eliteBestS) {
            eliteTotal++;
            if (a > eliteBestA) eliteBestA = a;
            addEliteHeroes();
          }
        }

        if (heap.length < topK) {
          heap.push({ m, s, a, owned: ownedInCombo, seq, ids: idsBuilder() });
          siftUp(heap.length - 1);
        } else {
          const w = heap[0];
          if (m < w.m || (m === w.m && (s > w.s || (s === w.s && (a > w.a || (a === w.a && ownedInCombo > w.owned)))))) {
            heap[0] = { m, s, a, owned: ownedInCombo, seq, ids: idsBuilder() };
            siftDown(0);
          }
        }
        seq++;
      }

      function canSatisfyWith(remAvailArr, pos, left) {
        const avail = remAvailArr[pos];
        if (isAnd) {
          let needO = 0, needC = 0;
          for (let j = 0; j < nDes; j++) {
            const t = desiredTraits[j];
            const need = desiredMin - counts[t];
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
            const need = desiredMin - counts[t];
            if (need <= 0) return true;
            if (need <= left && need <= avail[t]) return true;
          }
          return false;
        }
      }

      function runStandard(fixed, free, ownedInCombo) {
        const slotsLeft = teamSize - fixed.length;
        const M = free.length;
        if (slotsLeft < 0 || slotsLeft > M) return;

        counts.set(bonusCounts);
        const nf = fixed.length;
        for (let i = 0; i < nf; i++) {
          const pair = troops[fixed[i]];
          counts[pair[0]]++;
          counts[pair[1]]++;
        }

        const remAvail = new Array(M + 1);
        remAvail[M] = new Int8Array(12);
        for (let pos = M - 1; pos >= 0; pos--) {
          const prev = remAvail[pos + 1];
          const cur = new Int8Array(prev);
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
          freeM[i] = ownedSet.has(fIdx) ? 0 : troopMission[fIdx];
        }

        const chosen = new Int16Array(slotsLeft);

        function buildSortedIds() {
          const res = new Array(teamSize);
          let i = 0, j = 0, k = 0;
          while (i < nf && j < slotsLeft) {
            res[k++] = fixed[i] < chosen[j] ? fixed[i++] : chosen[j++];
          }
          while (i < nf) res[k++] = fixed[i++];
          while (j < slotsLeft) res[k++] = chosen[j++];
          return res;
        }

        function addEliteStandard() {
          for (let i = 0; i < nf; i++) heroCount[fixed[i]]++;
          for (let i = 0; i < slotsLeft; i++) heroCount[chosen[i]]++;
        }

        function dfsNoFilter(pos, left, depth, mCnt) {
          if (left === 0) { pushLeaf(buildSortedIds, ownedInCombo, mCnt, addEliteStandard); return; }
          const limit = M - left + 1;
          for (let i = pos; i < limit; i++) {
            const o = freeO[i], c = freeC[i];
            counts[o]++; counts[c]++;
            chosen[depth] = free[i];
            dfsNoFilter(i + 1, left - 1, depth + 1, mCnt + freeM[i]);
            counts[o]--; counts[c]--;
          }
        }

        function dfsFiltered(pos, left, depth, mCnt) {
          if (!canSatisfyWith(remAvail, pos, left)) return;
          if (left === 0) { pushLeaf(buildSortedIds, ownedInCombo, mCnt, addEliteStandard); return; }
          const limit = M - left + 1;
          for (let i = pos; i < limit; i++) {
            const o = freeO[i], c = freeC[i];
            counts[o]++; counts[c]++;
            chosen[depth] = free[i];
            dfsFiltered(i + 1, left - 1, depth + 1, mCnt + freeM[i]);
            counts[o]--; counts[c]--;
          }
        }

        if (hasFilter) dfsFiltered(0, slotsLeft, 0, 0);
        else dfsNoFilter(0, slotsLeft, 0, 0);
      }

      if (mode === "pool") {
        const free = ownedIdxs.slice().sort((a, b) => a - b);
        runStandard([], free, teamSize);
      } else if (mode === "pool_sugg") {
        const pool = ownedIdxs.slice().sort((a, b) => a - b);
        const outside = [];
        for (let i = 0; i < troops.length; i++) {
          if (!ownedSet.has(i)) outside.push(i);
        }
        const P = pool.length;
        const pickPool = teamSize - 1;

        if (P >= teamSize) {
          runStandard([], pool, teamSize);
        }

        if (outside.length > 0 && pickPool >= 0 && pickPool <= P) {
          const poolRemAvail = new Array(P + 1);
          poolRemAvail[P] = new Int8Array(12);
          for (let pos = P - 1; pos >= 0; pos--) {
            const prev = poolRemAvail[pos + 1];
            const cur = new Int8Array(prev);
            const pair = troops[pool[pos]];
            cur[pair[0]]++;
            cur[pair[1]]++;
            poolRemAvail[pos] = cur;
          }
          const poolO = new Int8Array(P);
          const poolC = new Int8Array(P);
          for (let i = 0; i < P; i++) {
            poolO[i] = troops[pool[i]][0];
            poolC[i] = troops[pool[i]][1];
          }

          const pChosen = new Int16Array(pickPool);
          let curOut = -1;
          let curOutM = 0;

          function buildPoolSuggIds() {
            const res = new Array(teamSize);
            let j = 0, k = 0, inserted = false;
            while (j < pickPool) {
              if (!inserted && curOut < pChosen[j]) {
                res[k++] = curOut;
                inserted = true;
              } else {
                res[k++] = pChosen[j++];
              }
            }
            if (!inserted) res[k++] = curOut;
            return res;
          }

          function addElitePoolSugg() {
            heroCount[curOut]++;
            for (let i = 0; i < pickPool; i++) heroCount[pChosen[i]]++;
          }

          function dfsPoolNoFilter(pos, left, depth) {
            if (left === 0) { pushLeaf(buildPoolSuggIds, pickPool, curOutM, addElitePoolSugg); return; }
            const limit = P - left + 1;
            for (let i = pos; i < limit; i++) {
              const o = poolO[i], c = poolC[i];
              counts[o]++; counts[c]++;
              pChosen[depth] = pool[i];
              dfsPoolNoFilter(i + 1, left - 1, depth + 1);
              counts[o]--; counts[c]--;
            }
          }

          function dfsPoolFiltered(pos, left, depth) {
            if (!canSatisfyWith(poolRemAvail, pos, left)) return;
            if (left === 0) { pushLeaf(buildPoolSuggIds, pickPool, curOutM, addElitePoolSugg); return; }
            const limit = P - left + 1;
            for (let i = pos; i < limit; i++) {
              const o = poolO[i], c = poolC[i];
              counts[o]++; counts[c]++;
              pChosen[depth] = pool[i];
              dfsPoolFiltered(i + 1, left - 1, depth + 1);
              counts[o]--; counts[c]--;
            }
          }

          counts.set(bonusCounts);
          for (let oi = 0; oi < outside.length; oi++) {
            curOut = outside[oi];
            curOutM = troopMission[curOut];
            const pair = troops[curOut];
            counts[pair[0]]++; counts[pair[1]]++;
            if (hasFilter) dfsPoolFiltered(0, pickPool, 0);
            else dfsPoolNoFilter(0, pickPool, 0);
            counts[pair[0]]--; counts[pair[1]]--;
          }
        }

        if (totalValid === 0 && outside.length > 0 && hasFilter) {
          const allIdxs = [];
          for (let i = 0; i < troops.length; i++) allIdxs.push(i);
          runStandard([], allIdxs, 0);
        }
      } else {
        const fixed = ownedIdxs.slice().sort((a, b) => a - b);
        const free = [];
        for (let i = 0; i < troops.length; i++) {
          if (!ownedSet.has(i)) free.push(i);
        }
        runStandard(fixed, free, fixed.length);
      }

      heap.sort((a, b) => (isBetter(a, b) ? -1 : (isBetter(b, a) ? 1 : 0)));

      // Filtrar SOMENTE as melhores combinações (máximo score / prioridade)
      const bestOnly = heap.filter(item => item.m === bestM && item.s === bestS && item.a === bestA);

      // Análise de peças marcadas que estão atrapalhando atingir um score/prioridade melhor
      let blockers = [];
      if (d.analyzeBlockers && ownedIdxs.length > 0 && mode === "include") {
        const curBestM = totalValid > 0 ? bestM : 999;
        const curBestS = totalValid > 0 ? bestS : -1;
        const curBestA = totalValid > 0 ? bestA : -1;

        function evalWithout(dropIdx) {
          const subOwned = ownedIdxs.filter(x => x !== dropIdx);
          const subOwnedSet = new Set(subOwned);
          const fixed = subOwned.slice().sort((a, b) => a - b);
          const free = [];
          for (let i = 0; i < troops.length; i++) {
            if (!subOwnedSet.has(i)) free.push(i);
          }
          const slotsLeft = teamSize - fixed.length;
          const M = free.length;
          if (slotsLeft < 0 || slotsLeft > M) return { valid: 0, m: 999, s: -1, a: -1, heroCount: null };

          const lCounts = new Int8Array(bonusCounts);
          const nf = fixed.length;
          for (let i = 0; i < nf; i++) {
            const pair = troops[fixed[i]];
            lCounts[pair[0]]++;
            lCounts[pair[1]]++;
          }

          const remAvail = new Array(M + 1);
          remAvail[M] = new Int8Array(12);
          for (let pos = M - 1; pos >= 0; pos--) {
            const prev = remAvail[pos + 1];
            const cur = new Int8Array(prev);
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
            freeM[i] = troopMission[fIdx];
          }

          function canSat(pos, left) {
            const avail = remAvail[pos];
            if (isAnd) {
              let needO = 0, needC = 0;
              for (let j = 0; j < nDes; j++) {
                const t = desiredTraits[j];
                const need = desiredMin - lCounts[t];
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
                const need = desiredMin - lCounts[t];
                if (need <= 0) return true;
                if (need <= left && need <= avail[t]) return true;
              }
              return false;
            }
          }

          let bValid = 0, bM = 999, bS = -1, bA = -1;
          const bHeroCount = new Int32Array(troops.length);
          const chosen = new Int16Array(slotsLeft);

          function recordLeaf(mCnt) {
            bValid++;
            let s = 0, a = 0;
            for (let t = 0; t < 12; t++) {
              const ct = lCounts[t];
              s += ptsByCount[ct];
              a += activeByCount[ct];
            }
            if (mCnt < bM || (mCnt === bM && (s > bS || (s === bS && a > bA)))) {
              bM = mCnt; bS = s; bA = a;
              bHeroCount.fill(0);
              for (let i = 0; i < nf; i++) bHeroCount[fixed[i]]++;
              for (let i = 0; i < slotsLeft; i++) bHeroCount[chosen[i]]++;
            } else if (mCnt === bM && s === bS && a === bA) {
              for (let i = 0; i < nf; i++) bHeroCount[fixed[i]]++;
              for (let i = 0; i < slotsLeft; i++) bHeroCount[chosen[i]]++;
            }
          }

          function dfs(pos, left, depth, mCnt) {
            if (hasFilter && !canSat(pos, left)) return;
            if (left === 0) { recordLeaf(mCnt); return; }
            const limit = M - left + 1;
            for (let i = pos; i < limit; i++) {
              const o = freeO[i], c = freeC[i];
              lCounts[o]++; lCounts[c]++;
              chosen[depth] = free[i];
              dfs(i + 1, left - 1, depth + 1, mCnt + freeM[i]);
              lCounts[o]--; lCounts[c]--;
            }
          }

          dfs(0, slotsLeft, 0, 0);
          return { valid: bValid, m: bM, s: bS, a: bA, heroCount: bHeroCount, subOwnedSet };
        }

        for (let oi = 0; oi < ownedIdxs.length; oi++) {
          const candidateIdx = ownedIdxs[oi];
          const alt = evalWithout(candidateIdx);
          if (alt.valid === 0) continue;

          // Verifica se remover essa tropa melhora a viabilidade, o score (s) ou o desempate (a / missões)
          const unlocksValid = (totalValid === 0 && alt.valid > 0);
          const improvesScore = (totalValid > 0 && (alt.s > curBestS || (alt.s === curBestS && alt.a > curBestA)));
          const avoidsMission = (totalValid > 0 && alt.m < curBestM && alt.s >= curBestS);

          if (unlocksValid || improvesScore || avoidsMission) {
            // Encontrar o melhor substituto sugerido
            let bestRepIdx = -1;
            let bestRepCount = -1;
            for (let ti = 0; ti < troops.length; ti++) {
              if (ti === candidateIdx || alt.subOwnedSet.has(ti)) continue;
              const cnt = alt.heroCount[ti] || 0;
              if (cnt > 0) {
                const curM = bestRepIdx >= 0 ? troopMission[bestRepIdx] : 1;
                const candM = troopMission[ti];
                if (candM < curM || (candM === curM && cnt > bestRepCount)) {
                  bestRepIdx = ti;
                  bestRepCount = cnt;
                }
              }
            }

            blockers.push({
              heroIdx: candidateIdx,
              newM: alt.m,
              newS: alt.s,
              newA: alt.a,
              oldS: curBestS,
              oldA: curBestA,
              unlocksValid,
              improvesScore,
              avoidsMission,
              replacementIdx: bestRepIdx
            });
          }
        }

        blockers.sort((x, y) => {
          if (y.newS !== x.newS) return y.newS - x.newS;
          if (y.newA !== x.newA) return y.newA - x.newA;
          return x.newM - y.newM;
        });
      }

      const elapsedMs = Math.round(performance.now() - t0);
      self.postMessage({
        jobId: d.jobId,
        totalValid,
        bestM,
        bestS,
        bestA,
        topTies,
        top: bestOnly,
        blockers,
        suggestStats: {
          bestS: eliteBestS,
          bestA: eliteBestA,
          eliteTotal,
          heroCount: Array.from(heroCount)
        },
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
  recommenderSuggJobId++;
  terminateRecommenderSuggWorker();
  state.recommender.isSearching = false;
  state.recommender.isSuggSearching = false;
  renderRecommenderControls();
  renderRecommenderResults();
  showToast("Busca cancelada.");
}

function buildRecommenderPayload(jobId, mode, extra = {}) {
  const r = state.recommender;
  return {
    jobId,
    troops: TROOPS.map(t => [REC_TRAIT_IDX[t.origin], REC_TRAIT_IDX[t.cls]]),
    troopMission: TROOPS.map(t => t.mission ? 1 : 0),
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
    traitMin: r.traitMin,
    traitLogic: r.traitLogic,
    bonusCountsSnapshot: computeRecommenderBonusVector(),
    bonusBadgesSnapshot: getRecommenderBonusBadges()
  };
}

function runRecommenderSuggestionsSearch() {
  const r = state.recommender;
  if (r.mode !== "pool") return;

  if (r.ownedIds.length >= TROOPS.length) {
    recommenderSuggJobId++;
    terminateRecommenderSuggWorker();
    r.isSuggSearching = false;
    r.suggStale = false;
    r.suggResult = null;
    r.localSuggestions = null;
    renderRecommenderSuggestions();
    return;
  }

  const suggKey = getRecommenderSuggCacheKey();
  if (recommenderCache.has(suggKey)) {
    terminateRecommenderSuggWorker();
    recommenderSuggJobId++;
    const cached = recommenderCache.get(suggKey);
    setRecommenderCache(suggKey, cached);

    r.isSuggSearching = false;
    r.suggStale = false;
    r.localSuggestions = null;
    r.suggResult = { ...cached, fromCache: true };
    if (!recommenderTapTimer) renderRecommenderSuggestions();
    return;
  }

  terminateRecommenderSuggWorker();
  const myJobId = ++recommenderSuggJobId;
  r.isSuggSearching = true;
  if (!recommenderTapTimer) renderRecommenderSuggestions();

  const suggMode = r.ownedIds.length >= r.teamSize ? "pool_sugg" : "include";
  const payload = buildRecommenderPayload(myJobId, suggMode);
  const snapshotMeta = buildRecommenderSnapshotMeta(suggMode);

  try {
    const blob = new Blob([createRecommenderWorkerSource()], { type: "application/javascript" });
    recommenderSuggWorkerUrl = URL.createObjectURL(blob);
    recommenderSuggWorker = new Worker(recommenderSuggWorkerUrl);

    recommenderSuggWorker.onmessage = (ev) => {
      const res = ev.data;
      if (!res || res.jobId !== recommenderSuggJobId) return;
      terminateRecommenderSuggWorker();

      const suggData = computeSuggestionsFromStats(res.suggestStats, snapshotMeta.ownedSnapshot, false);
      const entry = {
        ...res,
        ...snapshotMeta,
        suggestStats: res.suggestStats,
        suggestions: suggData ? suggData.items : [],
        fromCache: false
      };
      setRecommenderCache(suggKey, entry);

      r.isSuggSearching = false;
      r.suggStale = false;
      r.localSuggestions = null;
      r.suggResult = entry;
      if (!recommenderTapTimer) renderRecommenderSuggestions();
    };

    recommenderSuggWorker.onerror = () => {
      if (myJobId !== recommenderSuggJobId) return;
      terminateRecommenderSuggWorker();
      r.isSuggSearching = false;
      if (!recommenderTapTimer) renderRecommenderSuggestions();
    };

    recommenderSuggWorker.postMessage(payload);
  } catch (_) {
    terminateRecommenderSuggWorker();
    r.isSuggSearching = false;
    if (!recommenderTapTimer) renderRecommenderSuggestions();
  }
}

export function runRecommenderSearch(opts = {}) {
  clearTimeout(recommenderAutoTimer);
  recommenderAutoTimer = null;

  const r = state.recommender;
  const isAuto = !!(opts && opts.auto);
  const validation = getRecommenderValidation();

  if (r.mode === "include") {
    recommenderSuggJobId++;
    terminateRecommenderSuggWorker();
    r.isSuggSearching = false;
    r.suggStale = false;
  } else {
    runRecommenderSuggestionsSearch();
  }

  if (validation) {
    terminateRecommenderWorker();
    r.isSearching = false;
    renderRecommenderControls();
    renderRecommenderResults();
    if (!isAuto) showToast(validation.title);
    return;
  }

  const cacheKey = getRecommenderCacheKey();
  if (recommenderCache.has(cacheKey)) {
    terminateRecommenderWorker();
    recommenderJobId++;
    const cached = recommenderCache.get(cacheKey);
    setRecommenderCache(cacheKey, cached);

    r.isSearching = false;
    r.hasSearched = true;
    r.stale = false;
    if (r.mode === "include") r.localSuggestions = null;
    r.visibleCount = RECOMMENDER_PAGE_SIZE;
    r.lastResult = { ...cached, fromCache: true };
    renderRecommenderControls();
    renderRecommenderResults();
    return;
  }

  terminateRecommenderWorker();
  const myJobId = ++recommenderJobId;
  r.isSearching = true;
  r.hasSearched = true;
  renderRecommenderControls();
  renderRecommenderResults();

  const payload = buildRecommenderPayload(myJobId, r.mode, { analyzeBlockers: true });
  const snapshotMeta = buildRecommenderSnapshotMeta(r.mode);

  try {
    const blob = new Blob([createRecommenderWorkerSource()], { type: "application/javascript" });
    recommenderWorkerUrl = URL.createObjectURL(blob);
    recommenderWorker = new Worker(recommenderWorkerUrl);

    recommenderWorker.onmessage = (ev) => {
      const res = ev.data;
      if (!res || res.jobId !== recommenderJobId) return;
      terminateRecommenderWorker();

      const suggData = snapshotMeta.mode === "include"
        ? computeSuggestionsFromStats(res.suggestStats, snapshotMeta.ownedSnapshot, false)
        : null;
      const entry = {
        ...res,
        ...snapshotMeta,
        suggestStats: res.suggestStats,
        suggestions: suggData ? suggData.items : [],
        fromCache: false
      };
      setRecommenderCache(cacheKey, entry);

      r.isSearching = false;
      r.stale = false;
      if (r.mode === "include") r.localSuggestions = null;
      r.visibleCount = RECOMMENDER_PAGE_SIZE;
      r.lastResult = entry;
      renderRecommenderControls();
      renderRecommenderResults();
    };

    recommenderWorker.onerror = () => {
      if (myJobId !== recommenderJobId) return;
      terminateRecommenderWorker();
      r.isSearching = false;
      renderRecommenderControls();
      renderRecommenderResults();
      showToast("Erro ao calcular combinações.");
    };

    recommenderWorker.postMessage(payload);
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

// Equipa, na ordem, os emblemas configurados no recomendador nas unidades dadas.
function equipEmblems(units) {
  const queue = [...(state.recommender.emblemTraits || [])];
  for (const u of units) {
    if (!queue.length) break;
    const grantTrait = queue.shift();
    const eqObj = EQUIPMENT.find(e => e.tier === 2 && e.traitGrant === grantTrait);
    if (eqObj) u.equip = eqObj.id;
  }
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
  const dummyTxt = r.dummyEnabled
    ? ` + Dummy (${TRAIT_MAP[r.dummyOrigin]?.name || ""}/${TRAIT_MAP[r.dummyClass]?.name || ""})`
    : "";
  copyBuildText(boardObj, `Recomendação #${rankNum} (s=${s}, a=${a})${dummyTxt}`, state.rulerId, state.modifierId);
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

function renderRecommenderCompactUI() {
  const r = state.recommender;
  const infoEl = document.getElementById("recCompactInfo");
  const undoEl = document.getElementById("btnRecCompactUndo");
  const exitEl = document.getElementById("btnRecExitCompact");
  const ownedEl = document.getElementById("recCompactOwned");
  const btnHeroes = document.getElementById("btnRecAccHeroes");
  const btnContext = document.getElementById("btnRecAccContext");
  const btnComps = document.getElementById("btnRecAccComps");
  const btnToggleTraits = document.getElementById("btnRecToggleTraits");

  if (infoEl) {
    const suggData = getCurrentSuggestionData();
    let scoreVal = -1;
    if (suggData && typeof suggData.bestS === "number" && suggData.bestS >= 0) {
      scoreVal = suggData.bestS;
    } else if (r.lastResult && r.lastResult.totalValid > 0 && typeof r.lastResult.bestS === "number") {
      scoreVal = r.lastResult.bestS;
    }
    const scoreTxt = scoreVal >= 0 ? String(scoreVal) : "—";
    const poolSuffix = r.mode === "pool" ? " • Pool" : "";
    infoEl.textContent = `Score ${scoreTxt} • ${r.ownedIds.length}/${r.teamSize}${poolSuffix}`;
  }

  if (undoEl) {
    const canUndo = r.undoStack.length > 0;
    undoEl.disabled = !canUndo;
    undoEl.setAttribute("aria-label", canUndo ? `Desfazer (${r.undoStack.length})` : "Nada para desfazer");
  }

  if (exitEl) {
    exitEl.textContent = window.innerWidth >= 300 ? "⤡ Normal" : "⤡";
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

  if (btnHeroes) {
    btnHeroes.classList.toggle("open", !!r.compactShowHeroes);
    btnHeroes.setAttribute("aria-expanded", r.compactShowHeroes ? "true" : "false");
    btnHeroes.textContent = r.compactShowHeroes ? "▴ Heróis" : "＋ Heróis";
  }

  if (btnContext) {
    const ruler = state.rulerId ? RULER_MAP[state.rulerId] : null;
    const embCount = (r.emblemTraits || []).length;
    const parts = [`T${r.teamSize}`];
    if (ruler && ruler.traitBonus) parts.push(ruler.icon);
    if (r.dummyEnabled) parts.push("🪆");
    if (embCount > 0) parts.push(`+${embCount}E`);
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
  const hasOwned = r.ownedIds.length > 0;
  const isInclude = r.mode === "include";
  const isPendingAuto = !!recommenderAutoTimer;
  const isLoading = (isInclude ? r.isSearching : r.isSuggSearching) || isPendingAuto;
  const isStale = isInclude ? r.stale : r.suggStale;
  const useTwoColCompact = r.compact || window.innerWidth < 360;
  const maxChips = r.compact ? (r.suggestLimit === 4 ? 4 : 8) : REC_SUGGEST_COUNT;
  const fmt = (n) => n.toLocaleString("pt-BR");

  const undoBtnHtml = (!r.compact && r.undoStack.length > 0)
    ? `<button type="button" class="mini-btn rec-sugg-undo" id="btnRecSuggUndo">↩ Desfazer</button>`
    : "";

  const bindHeaderActions = () => {
    const undoBtn = document.getElementById("btnRecSuggUndo");
    if (undoBtn) undoBtn.addEventListener("click", undoRecommender);
    const toggleLimBtn = document.getElementById("btnRecToggleSuggestLimit");
    if (toggleLimBtn) {
      toggleLimBtn.addEventListener("click", () => {
        state.recommender.suggestLimit = state.recommender.suggestLimit === 4 ? 8 : 4;
        saveRecommenderStorage();
        renderRecommenderSuggestions();
      });
    }
    const manualCalcBtn = document.getElementById("btnRecSuggManualCalc");
    if (manualCalcBtn) {
      manualCalcBtn.addEventListener("click", () => runRecommenderSearch({ auto: false }));
    }
    const fixExcessBtn = document.getElementById("btnRecSuggFixExcess");
    if (fixExcessBtn) {
      fixExcessBtn.addEventListener("click", () => {
        pushRecommenderHistory("Trocar modo para Pool");
        state.recommender.mode = "pool";
        markRecommenderDirty({ preserveUndo: true });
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

  if (isInclude && r.ownedIds.length > r.teamSize) {
    const diff = r.ownedIds.length - r.teamSize;
    renderStatusMessage(
      `⚠ Excesso (${r.ownedIds.length}/${r.teamSize}) — remova ${diff} ou use Só os que tenho`,
      "is-warning",
      `<button type="button" class="mini-btn" id="btnRecSuggFixExcess">Usar Pool</button>`
    );
    return;
  }

  if (!canAutoRunRecommender() && isStale && !isLoading) {
    renderStatusMessage(
      `Time ${r.teamSize} sem heróis marcados — marque o 1º em ＋ Heróis ou calcule`,
      "has-blockers",
      `<button type="button" class="mini-btn btn-gold" id="btnRecSuggManualCalc">🔍 Calcular</button>`
    );
    return;
  }

  if (!isInclude && r.ownedIds.length >= TROOPS.length) {
    const bestPoolS = r.lastResult && r.lastResult.totalValid > 0 ? r.lastResult.bestS : -1;
    renderStatusMessage(
      bestPoolS >= 0
        ? `✓ Melhor score possível (${bestPoolS})`
        : "✓ Time completo"
    );
    return;
  }

  let data = getCurrentSuggestionData();
  const hasLocal = !!(r.localSuggestions && r.localSuggestions.eliteTotal > 0);
  const blockers = getActiveBlockers();

  if (data && data.eliteTotal > 0 && data.items.length === 0 && (!isLoading || data.isLocalEstimate)) {
    if (blockers.length) {
      renderStatusMessage(
        `⚠ Score ${data.bestS} travado — venda ou troque abaixo`,
        "has-blockers"
      );
    } else {
      renderStatusMessage(`✓ Você já está no melhor score possível (${data.bestS})`);
    }
    return;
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
      renderStatusMessage(
        `⚠ Score ${blockers[0].oldS} travado — veja trocas abaixo`,
        "has-blockers"
      );
    } else {
      renderStatusMessage("✓ Time completo");
    }
    return;
  }

  if (isLoading && (!data || !data.items.length)) {
    const prev = r.lastDisplayedSuggestions;
    const prevItems = prev && Array.isArray(prev.items)
      ? prev.items.filter(item => !ownedSet.has(item.id))
      : [];
    if (prevItems.length > 0) {
      data = { ...prev, items: prevItems };
    } else {
      strip.style.display = "block";
      strip.classList.add("is-loading");
      strip.classList.remove("is-stale");
      let skels = "";
      for (let i = 0; i < maxChips; i++) {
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

  const fullItems = data.items.slice(0, REC_SUGGEST_COUNT);
  r.lastDisplayedSuggestions = {
    bestS: data.bestS,
    bestA: data.bestA,
    eliteTotal: data.eliteTotal,
    items: fullItems
  };
  const shown = fullItems.slice(0, maxChips);

  strip.style.display = "block";
  strip.classList.toggle("is-loading", isLoading && !hasLocal);
  strip.classList.toggle("is-stale", !isLoading && isStale && !hasLocal);

  const distinctPcts = [...new Set(shown.map(it => it.pctLabel))];
  const isAllTied = distinctPcts.length === 1 && shown.length > 1;
  const titleText = formatSuggestStripTitle(hasOwned, data.eliteTotal, isAllTied);
  const eliteFmt = fmt(data.eliteTotal);
  const loadingIndicator = isLoading ? `<span class="rec-sugg-loading-dot" aria-label="Atualizando">↻</span>` : "";

  const chipsHtml = shown.map(item => {
    const t = TROOPS[item.idx];
    const orig = TRAIT_MAP[t.origin];
    const cls = TRAIT_MAP[t.cls];
    const tier = isAllTied ? 0 : (distinctPcts.indexOf(item.pctLabel) + 1);
    const rankClass = isAllTied
      ? " is-tied-all"
      : (tier === 1 ? " rank-1" : (tier === 2 ? " rank-2" : (tier === 3 ? " rank-3" : "")));
    const rankBadge = tier >= 1 && tier <= 3
      ? `<span class="rec-sugg-rank">#${tier}</span>`
      : "";
    const missionClass = t.mission ? " is-mission" : "";
    const missionSuffix = t.mission ? " • Bloqueada (Missão)" : "";
    const displayName = useTwoColCompact ? t.name : t.short;
    const tooltip = `Presente em ${fmt(item.count)} de ${eliteFmt} comps prioritárias${missionSuffix}`;
    return `
      <button type="button" class="rec-sugg-chip${rankClass}${missionClass}" data-sugg-tid="${t.id}" aria-label="${escapeHtml(t.name)} (${item.pctLabel}) — ${escapeHtml(tooltip)}">
        <span class="rec-sugg-top">
          <span class="rec-sugg-top-left">
            <span class="rec-sugg-ico" aria-hidden="true">${t.icon}</span>
            ${rankBadge}
          </span>
          <span class="rec-sugg-pct">${t.mission ? "🔒 " : ""}${item.pctLabel}</span>
        </span>
        <span class="rec-sugg-bot">
          <span class="rec-sugg-name">${escapeHtml(displayName)}</span>
          <span class="rec-sugg-traits" aria-hidden="true">${orig.icon}${cls.icon}</span>
        </span>
      </button>
    `;
  }).join("");

  const moreBtnHtml = (r.compact && fullItems.length > 4)
    ? `<button type="button" class="rec-sugg-more-btn" id="btnRecToggleSuggestLimit">${r.suggestLimit === 4 ? `▾ Ver outros ${fullItems.length - 4} (Top ${fullItems.length})` : "▴ Mostrar só Top 4"}</button>`
    : "";

  strip.innerHTML = `
    <div class="rec-sugg-head">
      <span class="rec-sugg-title">${titleText}</span>
      <span class="rec-sugg-head-right">${loadingIndicator}${undoBtnHtml}</span>
    </div>
    <div class="rec-sugg-grid">${chipsHtml}</div>
    ${moreBtnHtml}
  `;

  strip.querySelectorAll("[data-sugg-tid]").forEach(btn => {
    btn.addEventListener("click", () => {
      toggleRecommenderHero(btn.dataset.suggTid, { fromSuggestion: true, chipEl: btn });
    });
  });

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
            state.recommender.teamSize = suggestedSz;
            state.recommender.teamSizeManual = false;
            markRecommenderDirty();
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

  renderRecommenderHeroPicker();

  document.getElementById("recTraitCount").textContent = traitN;
  document.querySelectorAll("#recTraitMinBar .rec-seg-btn").forEach(b => {
    b.classList.toggle("active", Number(b.dataset.recMin) === r.traitMin);
  });
  document.querySelectorAll("#recTraitLogicBar .rec-seg-btn").forEach(b => {
    b.classList.toggle("active", b.dataset.recLogic === r.traitLogic);
  });

  const desiredSet = new Set(r.desiredTraits);
  const chipsWrap = document.getElementById("recTraitChips");
  chipsWrap.innerHTML = REC_ALL_TRAITS.map(t => {
    const active = desiredSet.has(t.id);
    return `<button type="button" class="chip${active ? " active" : ""}" data-rec-trait="${t.id}" aria-pressed="${active}">${t.icon} ${t.name}</button>`;
  }).join("");

  chipsWrap.querySelectorAll("[data-rec-trait]").forEach(btn => {
    btn.addEventListener("click", () => {
      const tid = btn.dataset.recTrait;
      const idx = state.recommender.desiredTraits.indexOf(tid);
      if (idx >= 0) state.recommender.desiredTraits.splice(idx, 1);
      else state.recommender.desiredTraits.push(tid);
      markRecommenderDirty();
    });
  });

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

  listEl.innerHTML = slice.map((item, i) => {
    const rank = i + 1;
    const isTopTie = (item.m || 0) === (res.bestM || 0) && item.s === res.bestS && item.a === res.bestA;
    const missingCount = item.ids.reduce((acc, idx) => acc + (ownedSet.has(TROOPS[idx].id) ? 0 : 1), 0);
    const counts = computeComboTraitCounts(item.ids, bonusVec);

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
      const isLockedMission = !has && t.mission;
      const tagLabel = isBlk ? "💸 Vender" : (has ? "Tenho" : (t.mission ? "🔒 Missão" : "Falta"));
      const pillState = isBlk ? "blocker" : (has ? "owned" : "missing");
      return `
        <span class="rec-hero-pill ${pillState}${isLockedMission ? " is-mission" : ""}">
          <span aria-hidden="true">${t.icon}</span>
          <span>${escapeHtml(t.short)}</span>
          <span class="rec-hero-tag">${tagLabel}</span>
        </span>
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
      <article class="rec-result-card${isTopTie ? " is-top-tie" : ""}">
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
          <button type="button" class="btn btn-primary" data-rec-apply="${i}">⬡ Jogar no Tabuleiro</button>
          <button type="button" class="btn" data-rec-copy="${i}" aria-label="Copiar combinação #${rank}">📋 Copiar</button>
        </div>
      </article>
    `;
  }).join("");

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

    const q = normalizeHeroQuery(r.heroSearch);
    const quickGrid = document.getElementById("recHeroQuickGrid");
    if (quickGrid) {
      const filtered = TROOPS
        .filter(t => {
          if (r.heroOriginFilter !== "all" && t.origin !== r.heroOriginFilter) return false;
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
          const mark = isBlk ? "⚠" : (isOwned ? "✓" : (t.mission ? "🔒" : ""));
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
            toggleRecommenderHero(btn.dataset.recTid, { fromSuggestion: false });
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
        gridHtml += `
          <button type="button" class="mx-cell filled${isOwned ? " rec-owned" : ""}${isBlocker ? " is-blocker" : ""}" data-rec-tid="${troop.id}" aria-pressed="${isOwned}" aria-label="${escapeHtml(troop.name)}${troop.mission ? " (Missão)" : ""}${isBlocker ? " — atrapalhando melhor score" : ""}">
            ${troop.mission ? `<span class="mx-mission-badge" aria-hidden="true">🔒</span>` : ""}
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
      toggleRecommenderHero(cell.dataset.recTid, { fromSuggestion: false });
    });
  });
}

export function renderRecommender() {
  syncRecommenderCompactShell();
  renderRecommenderControls();
  renderRecommenderResults();
  renderRecommenderSuggestions();
  renderRecommenderCompactUI();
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
    renderRecommenderCompactUI();
    if (next) scrollTargetIntoView(document.querySelector("#tab-recommender .rec-results-col"));
  });

  const btnToggleTraits = document.getElementById("btnRecToggleTraits");
  if (btnToggleTraits) {
    btnToggleTraits.addEventListener("click", () => {
      state.recommender.compactShowTraits = !state.recommender.compactShowTraits;
      syncRecommenderCompactShell();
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
