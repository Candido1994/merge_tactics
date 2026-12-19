import {
  state,
  isCompactViewport,
  loadStorage,
  saveBoardStorage,
  loadRecommenderStorage,
  updateUndoBtn
} from "./state.js";
import { showToast, debounce } from "./utils.js";
import { initPicker, closePicker } from "./picker.js";
import {
  initBuilder,
  autoPlaceTroop,
  setRuler,
  setModifier,
  setUnitEquip,
  renderMatchSetup,
  renderSynergies,
  renderBoard,
  renderContextBars,
  renderCatalogFilters,
  renderCatalog
} from "./tabs/builder.js";
import { initMatrix, renderMatrix } from "./tabs/matrix.js";
import {
  initRecommender,
  getRecommendedTeamSizeFromRuler,
  syncBuilderContextToRecommender,
  markRecommenderDirty,
  runRecommenderSearch,
  toggleRecommenderCompactNav,
  syncRecommenderCompactShell,
  setRecommenderCompact,
  handleViewportResize,
  pushRecommenderHistory,
  undoRecommender,
  renderRecommender,
  initRecommenderEvents
} from "./tabs/recommender.js";

export function undo() {
  if (state.activeTab === "recommender") {
    undoRecommender();
    return;
  }
  if (!state.history.length) return;
  const snap = state.history.pop();
  state.board = snap.board;
  state.rulerId = snap.rulerId;
  state.modifierId = snap.modifierId;
  state.selectedKey = null;
  state.armedEmptyKey = null;
  saveBoardStorage();
  syncBuilderContextToRecommender({ alwaysMarkDirty: true });
  renderAll();
  showToast("Ação desfeita.");
}

let builderRendered = false;

export function switchTab(tabName) {
  state.activeTab = tabName;
  const shell = document.querySelector(".app-shell");
  if (shell) shell.dataset.activeTab = tabName;
  document.querySelectorAll(".tab-panel").forEach(p => {
    p.classList.toggle("active", p.id === `tab-${tabName}`);
  });
  document.querySelectorAll(".nav-btn").forEach(b => {
    const isActive = b.dataset.tab === tabName;
    b.classList.toggle("active", isActive);
    b.setAttribute("aria-current", isActive ? "page" : "false");
  });
  document.getElementById("appMain").scrollTop = 0;
  toggleRecommenderCompactNav(false);
  if (tabName === "recommender" && state.recommender.compactOverride === null) {
    state.recommender.compact = isCompactViewport();
  }
  syncRecommenderCompactShell();
  updateUndoBtn();
  if (tabName === "builder" && !builderRendered) {
    builderRendered = true;
    renderCatalogFilters();
    renderAll();
  }
  if (tabName === "matrix") renderMatrix();
  if (tabName === "recommender") {
    renderRecommender();
    if (!state.recommender.hasSearched && !state.recommender.isSearching) {
      runRecommenderSearch({ auto: true });
    }
  }
}

export function renderAll() {
  if (state.activeTab === "builder" || builderRendered) {
    builderRendered = true;
    renderMatchSetup();
    renderSynergies();
    renderBoard();
    renderContextBars();
    renderCatalog();
  }
  if (state.activeTab === "matrix") renderMatrix();
  updateUndoBtn();
}

// Dependency injection across modules
initPicker({ setRuler, setModifier, setUnitEquip, markRecommenderDirty, pushRecommenderHistory });
initBuilder({ renderAll, syncBuilderContextToRecommender, undo });
initMatrix({ autoPlaceTroop });
initRecommender({ autoPlaceTroop, switchTab, renderAll, undo });

// Global navigation & keyboard listeners
document.querySelectorAll(".nav-btn").forEach(btn => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

document.getElementById("btnUndo").addEventListener("click", undo);

const btnHeaderCompact = document.getElementById("btnHeaderCompact");
if (btnHeaderCompact) {
  btnHeaderCompact.addEventListener("click", () => {
    switchTab("recommender");
    setRecommenderCompact(true, true);
  });
}

const mqCompact = window.matchMedia("(max-height: 560px), (max-width: 340px)");
if (mqCompact.addEventListener) mqCompact.addEventListener("change", handleViewportResize);
else if (mqCompact.addListener) mqCompact.addListener(handleViewportResize);
window.addEventListener("resize", debounce(handleViewportResize, 120));

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    toggleRecommenderCompactNav(false);
    closePicker();
    state.armedTroopId = null;
    state.armedEmptyKey = null;
    renderAll();
  }
});

// Init
loadStorage();
loadRecommenderStorage();
if (!state.recommender.teamSizeManual) {
  state.recommender.teamSize = getRecommendedTeamSizeFromRuler(state.rulerId);
}
if (state.modifierId === "trait_dummy" && !state.recommender.dummyEnabled) {
  state.recommender.dummyEnabled = true;
}
initRecommenderEvents();
updateUndoBtn();
switchTab("recommender");
