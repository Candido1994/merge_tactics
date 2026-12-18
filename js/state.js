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
  rulerId: "rei_barbaro",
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
    teamSize: 6,
    teamSizeManual: false,
    mode: "include",      // "include" | "pool"
    ownedIds: [],
    desiredTraits: [],
    traitMin: 2,          // 2 | 4
    traitLogic: "AND",    // "AND" | "OR"
    emblemTraits: [],     // array de traitIds extras (ex: ["cla", "guerreiro"])
    dummyEnabled: false,
    dummyOrigin: "cla",
    dummyClass: "guerreiro",
    hasSearched: false,
    isSearching: false,
    isSuggSearching: false,
    stale: false,
    suggStale: false,
    visibleCount: 20,
    lastResult: null,
    suggResult: null,
    localSuggestions: null,
    lastDisplayedSuggestions: null,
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
      }
    }
  } catch (_) {}

  state.recommender.compact = isCompactViewport();
  state.recommender.compactOverride = null;
}

export function saveRecommenderStorage() {
  try {
    const r = state.recommender;
    const payload = {
      teamSize: r.teamSize,
      teamSizeManual: r.teamSizeManual,
      mode: r.mode,
      ownedIds: r.ownedIds,
      desiredTraits: r.desiredTraits,
      traitMin: r.traitMin,
      traitLogic: r.traitLogic,
      emblemTraits: r.emblemTraits,
      dummyEnabled: r.dummyEnabled,
      dummyOrigin: r.dummyOrigin,
      dummyClass: r.dummyClass,
      suggestLimit: r.suggestLimit,
      heroPickerView: r.heroPickerView
    };
    localStorage.setItem(STORAGE_KEY_RECOMMENDER, JSON.stringify(payload));
  } catch (_) {}
}
