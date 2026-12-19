import {
  ORIGINS,
  CLASSES,
  TRAIT_MAP,
  TROOP_MAP,
  RULER_MAP,
  MODIFIER_MAP,
  EQUIP_MAP
} from "./data.js";

/* =========================================================
   3. APP STATE & LOCALSTORAGE
========================================================= */
export const STORAGE_KEY_BOARD = "mt_s12_board_v1";
export const STORAGE_KEY_META_SETUP = "mt_s12_setup_v2";
export const STORAGE_KEY_RECOMMENDER = "mt_s12_recommender_v1";

export function isCompactViewport() {
  return window.matchMedia("(max-height: 560px), (max-width: 340px)").matches;
}

export const state = {
  activeTab: "recommender",
  rulerId: "dragao_elixir",
  modifierId: null,
  board: {},             // key "r-c" -> { id, stars, equip }
  history: [],
  selectedKey: null,
  armedTroopId: null,
  armedEmptyKey: null,
  catalogFilter: "all",
  catalogSearch: "",
  pickerMode: null,      // "ruler" | "modifier" | "equipment"
  pickerFilter: "all",
  pickerSearch: "",
  recommender: {
    teamSize: 7,
    teamSizeManual: false,
    mode: "include",      // "include" | "pool"
    ownedIds: [],
    desiredTraits: [],
    traitMin: 2,          // 2 | 4
    traitLogic: "AND",    // "AND" | "OR"
    emblemTraits: [],     // array de traitIds extras (ex: ["cla", "guerreiro"])
    unlockedMissionIds: [], // tropas com mission: true liberadas nesta partida
    pinnedCompIds: null,  // string[] | null — comp-alvo fixada (Plano A)
    lastUpdatedAt: null,  // epoch ms da última alteração salva
    isStaleSession: false,
    dummyEnabled: false,
    dummyOrigin: "cla",
    dummyClass: "guerreiro",
    hasSearched: false,
    isSearching: false,
    stale: false,
    visibleCount: 20,
    lastResult: null,
    localSuggestions: null,
    lastDisplayedSuggestions: null,
    showAllSuggestions: false,
    undoStack: [],
    compact: false,
    compactOverride: null,
    suggestLimit: 4,      // 4 | 8 (modo compacto)
    compactShowHeroes: false,
    compactShowContext: false,
    compactShowComps: false,
    compactShowTraits: false,
    heroPickerView: "list", // "list" | "matrix"
    heroSearch: "",
    heroOriginFilter: "all",
    heroClassFilter: "all",
    showAllBlockers: false
  }
};

export function loadStorage() {
  try {
    const rawBoard = localStorage.getItem(STORAGE_KEY_BOARD);
    if (rawBoard) {
      const parsed = JSON.parse(rawBoard);
      if (parsed && typeof parsed === "object") {
        Object.keys(parsed).forEach(k => {
          const rawId = parsed[k] && parsed[k].id === "goblin_gigante" ? "goblin_demolidor" : (parsed[k] && parsed[k].id);
          if (rawId && TROOP_MAP[rawId]) {
            state.board[k] = {
              id: rawId,
              stars: parsed[k].stars || 1,
              equip: (parsed[k].equip && EQUIP_MAP[parsed[k].equip]) ? parsed[k].equip : null
            };
          }
        });
      }
    }
  } catch (_) {}

  try {
    const rawSetup = localStorage.getItem(STORAGE_KEY_META_SETUP);
    if (rawSetup) {
      const parsed = JSON.parse(rawSetup);
      if (parsed.rulerId === null || RULER_MAP[parsed.rulerId]) state.rulerId = parsed.rulerId;
      if (parsed.modifierId === null || MODIFIER_MAP[parsed.modifierId]) state.modifierId = parsed.modifierId;
    }
  } catch (_) {}
}

export function saveBoardStorage() {
  try {
    localStorage.setItem(STORAGE_KEY_BOARD, JSON.stringify(state.board));
    localStorage.setItem(STORAGE_KEY_META_SETUP, JSON.stringify({
      rulerId: state.rulerId,
      modifierId: state.modifierId
    }));
  } catch (_) {}
}

export function pushHistory() {
  state.history.push(JSON.parse(JSON.stringify({
    board: state.board,
    rulerId: state.rulerId,
    modifierId: state.modifierId
  })));
  if (state.history.length > 25) state.history.shift();
  updateUndoBtn();
}

export function teamCap() {
  const ruler = state.rulerId ? RULER_MAP[state.rulerId] : null;
  return 6 + (ruler ? ruler.teamSizeDelta : 0);
}

export function updateUndoBtn() {
  const btn = document.getElementById("btnUndo");
  if (!btn) return;
  const canUndo = state.activeTab === "recommender"
    ? state.recommender.undoStack.length > 0
    : state.history.length > 0;
  btn.disabled = !canUndo;
}

export function loadRecommenderStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_RECOMMENDER);
    if (raw) {
      const p = JSON.parse(raw);
      if (p && typeof p === "object") {
        const rec = state.recommender;
        if ([5, 6, 7, 8].includes(Number(p.teamSize))) rec.teamSize = Number(p.teamSize);
        if (typeof p.teamSizeManual === "boolean") rec.teamSizeManual = p.teamSizeManual;
        if (p.mode === "include" || p.mode === "pool") rec.mode = p.mode;
        if (Array.isArray(p.emblemTraits)) {
          rec.emblemTraits = p.emblemTraits.filter(id => TRAIT_MAP[id]);
        }
        if (Array.isArray(p.unlockedMissionIds)) {
          rec.unlockedMissionIds = [...new Set(p.unlockedMissionIds.filter(id => TROOP_MAP[id] && TROOP_MAP[id].mission))];
        }
        if (Array.isArray(p.pinnedCompIds)) {
          const validPinned = [...new Set(p.pinnedCompIds.map(id => id === "goblin_gigante" ? "goblin_demolidor" : id).filter(id => TROOP_MAP[id]))];
          rec.pinnedCompIds = validPinned.length > 0 ? validPinned : null;
        } else if (p.pinnedCompIds === null) {
          rec.pinnedCompIds = null;
        }
        if (typeof p.dummyEnabled === "boolean") rec.dummyEnabled = p.dummyEnabled;
        if (p.dummyOrigin && ORIGINS.some(o => o.id === p.dummyOrigin)) rec.dummyOrigin = p.dummyOrigin;
        if (p.dummyClass && CLASSES.some(c => c.id === p.dummyClass)) rec.dummyClass = p.dummyClass;
        if (Array.isArray(p.ownedIds)) {
          rec.ownedIds = [...new Set(p.ownedIds.map(id => id === "goblin_gigante" ? "goblin_demolidor" : id).filter(id => TROOP_MAP[id]))];
        }
        if (Array.isArray(p.desiredTraits)) {
          rec.desiredTraits = [...new Set(p.desiredTraits.filter(id => TRAIT_MAP[id]))];
        }
        if (p.traitMin === 2 || p.traitMin === 4) rec.traitMin = p.traitMin;
        if (p.traitLogic === "AND" || p.traitLogic === "OR") rec.traitLogic = p.traitLogic;
        if (p.suggestLimit === 4 || p.suggestLimit === 8) rec.suggestLimit = p.suggestLimit;
        if (p.heroPickerView === "list" || p.heroPickerView === "matrix") rec.heroPickerView = p.heroPickerView;
        if (typeof p.compactOverride === "boolean" || p.compactOverride === null) rec.compactOverride = p.compactOverride;
        if (typeof p.lastUpdatedAt === "number" && Number.isFinite(p.lastUpdatedAt)) rec.lastUpdatedAt = p.lastUpdatedAt;
      }
    }
  } catch (_) {}

  const rec = state.recommender;
  rec.compact = rec.compactOverride !== null ? rec.compactOverride : isCompactViewport();
  const hasActiveMatch = Boolean(
    rec.ownedIds.length ||
    rec.emblemTraits.length ||
    rec.dummyEnabled ||
    rec.desiredTraits.length ||
    rec.unlockedMissionIds.length ||
    rec.pinnedCompIds ||
    state.modifierId
  );
  rec.isStaleSession = Boolean(
    rec.lastUpdatedAt &&
    (Date.now() - rec.lastUpdatedAt > 30 * 60 * 1000) &&
    hasActiveMatch
  );
}

export function saveRecommenderStorage(opts = {}) {
  try {
    const r = state.recommender;
    if (opts.touchTimestamp !== false) {
      r.lastUpdatedAt = Date.now();
      r.isStaleSession = false;
    }
    const payload = {
      teamSize: r.teamSize,
      teamSizeManual: r.teamSizeManual,
      mode: r.mode,
      ownedIds: r.ownedIds,
      desiredTraits: r.desiredTraits,
      traitMin: r.traitMin,
      traitLogic: r.traitLogic,
      emblemTraits: r.emblemTraits,
      unlockedMissionIds: r.unlockedMissionIds,
      pinnedCompIds: r.pinnedCompIds,
      dummyEnabled: r.dummyEnabled,
      dummyOrigin: r.dummyOrigin,
      dummyClass: r.dummyClass,
      suggestLimit: r.suggestLimit,
      heroPickerView: r.heroPickerView,
      compactOverride: r.compactOverride,
      lastUpdatedAt: r.lastUpdatedAt
    };
    localStorage.setItem(STORAGE_KEY_RECOMMENDER, JSON.stringify(payload));
  } catch (_) {}
}
