import {
  state,
  loadStorage,
  saveBoardStorage,
  loadRecommenderStorage,
  updateUndoBtn
} from "./state.js";
import { showToast } from "./utils.js";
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
  renderRecommender,
  initRecommenderEvents
} from "./tabs/recommender.js";

export function undo() {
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

export function switchTab(tabName) {
  state.activeTab = tabName;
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
  if (tabName === "recommender" && !state.recommender.compactManual) {
    state.recommender.compact = window.matchMedia("(max-height: 560px)").matches;
  }
  syncRecommenderCompactShell();
  if (tabName === "matrix") renderMatrix();
  if (tabName === "recommender") {
    renderRecommender();
    if (!state.recommender.hasSearched && !state.recommender.isSearching) {
      runRecommenderSearch();
    }
  }
}

export function renderAll() {
  renderMatchSetup();
  renderSynergies();
  renderBoard();
  renderContextBars();
  renderCatalog();
  if (state.activeTab === "matrix") renderMatrix();
  updateUndoBtn();
}

// Dependency injection across modules
initPicker({ setRuler, setModifier, setUnitEquip, markRecommenderDirty });
initBuilder({ renderAll, syncBuilderContextToRecommender, undo });
initMatrix({ autoPlaceTroop });
initRecommender({ autoPlaceTroop, switchTab, renderAll, undo });

// Global navigation & keyboard listeners
document.querySelectorAll(".nav-btn").forEach(btn => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

document.getElementById("btnUndo").addEventListener("click", undo);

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
renderCatalogFilters();
renderAll();
