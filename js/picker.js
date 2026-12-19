import {
  ORIGINS,
  TRAIT_MAP,
  TROOP_MAP,
  RULERS,
  RULER_MAP,
  MODIFIERS,
  MODIFIER_MAP,
  EQUIPMENT,
  EQUIP_MAP
} from "./data.js";
import { state } from "./state.js";
import { showToast } from "./utils.js";

/* =========================================================
   10. UNIVERSAL PICKER MODAL (RULER / MODIFIER / EQUIPMENT)
========================================================= */
let deps = {};
let lastFocusedEl = null;

const pickerModal = document.getElementById("pickerModal");
const pickerTitle = document.getElementById("pickerTitle");
const pickerSearch = document.getElementById("pickerSearch");
const pickerChips = document.getElementById("pickerChips");
const pickerList = document.getElementById("pickerList");

export function initPicker(injectedDeps) {
  deps = injectedDeps || {};
  document.getElementById("btnClosePicker").addEventListener("click", closePicker);
  pickerModal.addEventListener("click", (e) => { if (e.target === pickerModal) closePicker(); });
  pickerSearch.addEventListener("input", (e) => {
    state.pickerSearch = e.target.value;
    renderPickerContent();
  });
}

export function openPicker(mode) {
  lastFocusedEl = document.activeElement;
  state.pickerMode = mode;
  state.pickerFilter = "all";
  state.pickerSearch = "";
  pickerSearch.value = "";

  if (mode === "ruler") {
    pickerTitle.textContent = "👑 Escolher Líder (Ruler)";
    pickerSearch.placeholder = "Buscar Líder...";
  } else if (mode === "modifier") {
    pickerTitle.textContent = "🎲 Escolher Modificador S12";
    pickerSearch.placeholder = "Buscar modificador ou liga...";

  } else if (mode === "equipment") {
    const u = state.selectedKey ? state.board[state.selectedKey] : null;
    const tName = u && TROOP_MAP[u.id] ? TROOP_MAP[u.id].name : "Tropa";
    pickerTitle.textContent = `🎒 Equipar em ${tName}`;
    pickerSearch.placeholder = "Buscar equipamento ou emblema...";
  } else if (mode === "rec_emblem") {
    pickerTitle.textContent = "🎒 Adicionar Emblema no Otimizador";
    pickerSearch.placeholder = "Buscar emblema de origem ou classe...";
  }

  renderPickerContent();
  pickerModal.classList.add("show");
  setTimeout(() => { try { pickerSearch.focus(); } catch (_) {} }, 20);
}

export function closePicker() {
  pickerModal.classList.remove("show");
  state.pickerMode = null;
  if (lastFocusedEl && typeof lastFocusedEl.focus === "function") {
    try { lastFocusedEl.focus(); } catch (_) {}
  }
  lastFocusedEl = null;
}

export function renderPickerContent() {
  const mode = state.pickerMode;
  const q = state.pickerSearch.trim().toLowerCase();

  if (mode === "ruler") {
    pickerChips.innerHTML = "";
    const items = RULERS.filter(r => !q || `${r.name} ${r.abilityName} ${r.abilityDesc}`.toLowerCase().includes(q));
    pickerList.innerHTML = `
      <button type="button" class="picker-item${!state.rulerId ? " selected" : ""}" data-pick-val="">
        <div class="pi-ico">🚫</div>
        <div class="pi-main"><div class="pi-name">Sem Líder</div><div class="pi-desc">Remover bônus de Líder do tabuleiro.</div></div>
      </button>
      ${items.map(r => `
        <button type="button" class="picker-item${state.rulerId === r.id ? " selected" : ""}" data-pick-val="${r.id}">
          <div class="pi-ico" style="background:${r.color};">${r.icon}</div>
          <div class="pi-main">
            <div class="pi-name">${r.name} ${r.badge ? `<span class="${r.badgeType === "new" ? "pill-new" : "pill-chg"}">${r.badge}</span>` : ""}</div>
            <div class="pi-desc">${r.bonusLabel} — ${r.abilityDesc}</div>
          </div>
        </button>
      `).join("")}
    `;
  } else if (mode === "modifier") {
    const chips = [
      { id: "all", label: "Todos" },
      { id: "bronze", label: "Bronze" },
      { id: "prata", label: "Prata" },
      { id: "ouro", label: "Ouro" },
      { id: "diamante", label: "Diamante" }
    ];
    pickerChips.innerHTML = chips.map(ch => `<button class="chip${state.pickerFilter === ch.id ? " active" : ""}" data-pf="${ch.id}">${ch.label}</button>`).join("");

    const items = MODIFIERS.filter(m => {
      if (state.pickerFilter !== "all" && m.tier !== state.pickerFilter) return false;
      if (q && !`${m.name} ${m.en} ${m.league} ${m.desc}`.toLowerCase().includes(q)) return false;
      return true;
    });

    pickerList.innerHTML = `
      <button type="button" class="picker-item${!state.modifierId ? " selected" : ""}" data-pick-val="">
        <div class="pi-ico">🚫</div>
        <div class="pi-main"><div class="pi-name">Sem Modificador</div><div class="pi-desc">Partida padrão sem modificador definido.</div></div>
      </button>
      ${items.map(m => `
        <button type="button" class="picker-item${state.modifierId === m.id ? " selected" : ""}" data-pick-val="${m.id}">
          <div class="pi-ico">${m.icon}</div>
          <div class="pi-main">
            <div class="pi-name">${m.name} <span class="league-badge lg-${m.tier}">${m.league}</span></div>
            <div class="pi-desc">${m.desc}</div>
          </div>
        </button>
      `).join("")}
    `;
  } else if (mode === "equipment") {
    const chips = [
      { id: "all", label: "Todos (24)" },
      { id: "1", label: "🔹 T1 Base" },
      { id: "2", label: "🟣 T2 Emblemas" },
      { id: "3", label: "👑 T3 Lendários" }
    ];
    pickerChips.innerHTML = chips.map(ch => `<button class="chip${state.pickerFilter === ch.id ? " active" : ""}" data-pf="${ch.id}">${ch.label}</button>`).join("");

    const currentEq = (state.selectedKey && state.board[state.selectedKey]) ? state.board[state.selectedKey].equip : null;
    const selectedTroop = (state.selectedKey && state.board[state.selectedKey]) ? TROOP_MAP[state.board[state.selectedKey].id] : null;
    const items = EQUIPMENT.filter(eq => {
      if (state.pickerFilter !== "all" && String(eq.tier) !== state.pickerFilter) return false;
      if (q && !`${eq.name} ${eq.desc}`.toLowerCase().includes(q)) return false;
      return true;
    });

    pickerList.innerHTML = `
      <button type="button" class="picker-item${!currentEq ? " selected" : ""}" data-pick-val="">
        <div class="pi-ico">🚫</div>
        <div class="pi-main"><div class="pi-name">Remover Equipamento</div><div class="pi-desc">Deixar tropa sem item equipado.</div></div>
      </button>
      ${items.map(eq => {
        const isIncompatible = Boolean(
          selectedTroop &&
          eq.tier === 2 &&
          eq.traitGrant &&
          (selectedTroop.origin === eq.traitGrant || selectedTroop.cls === eq.traitGrant)
        );
        return `
          <button type="button" class="picker-item${currentEq === eq.id ? " selected" : ""}${isIncompatible ? " is-disabled" : ""}" data-pick-val="${eq.id}"${isIncompatible ? " disabled" : ""}>
            <div class="pi-ico">${eq.icon}</div>
            <div class="pi-main">
              <div class="pi-name">${eq.name} <span class="style-tag">T${eq.tier}</span> ${eq.badge ? `<span class="pill-chg">${eq.badge}</span>` : ""} ${isIncompatible ? `<span class="style-tag" style="color:#fca5a5;">Já possui</span>` : ""}</div>
              <div class="pi-desc">${eq.desc}</div>
            </div>
          </button>
        `;
      }).join("")}
    `;
  } else if (mode === "rec_emblem") {
    const originIds = new Set(ORIGINS.map(o => o.id));
    const chips = [
      { id: "all", label: "Todos (12)" },
      { id: "origin", label: "Origens (6)" },
      { id: "class", label: "Classes (6)" }
    ];
    pickerChips.innerHTML = chips.map(ch => `<button class="chip${state.pickerFilter === ch.id ? " active" : ""}" data-pf="${ch.id}">${ch.label}</button>`).join("");

    const emblemCounts = {};
    (state.recommender.emblemTraits || []).forEach(tid => {
      emblemCounts[tid] = (emblemCounts[tid] || 0) + 1;
    });

    const items = EQUIPMENT.filter(eq => {
      if (eq.tier !== 2 || !eq.traitGrant || !TRAIT_MAP[eq.traitGrant]) return false;
      const isOrigin = originIds.has(eq.traitGrant);
      if (state.pickerFilter === "origin" && !isOrigin) return false;
      if (state.pickerFilter === "class" && isOrigin) return false;
      const trait = TRAIT_MAP[eq.traitGrant];
      const kindLabel = isOrigin ? "origem" : "classe";
      if (q && !`${eq.name} ${trait.name} ${kindLabel} ${eq.desc}`.toLowerCase().includes(q)) return false;
      return true;
    });

    pickerList.innerHTML = items.length
      ? items.map(eq => {
          const trait = TRAIT_MAP[eq.traitGrant];
          const isOrigin = originIds.has(eq.traitGrant);
          const cnt = emblemCounts[eq.traitGrant] || 0;
          return `
            <button type="button" class="picker-item${cnt ? " selected" : ""}" data-pick-val="${eq.traitGrant}">
              <div class="pi-ico">${eq.icon}</div>
              <div class="pi-main">
                <div class="pi-name">
                  ${eq.name}
                  <span class="style-tag" style="color:${trait.color};">${isOrigin ? "Origem" : "Classe"}</span>
                  ${cnt ? `<span class="pill-new">×${cnt}</span>` : ""}
                </div>
                <div class="pi-desc">${trait.icon} +1 ${trait.name} — ${eq.desc}</div>
              </div>
            </button>
          `;
        }).join("")
      : `<div style="text-align:center;padding:18px;color:var(--text-muted);font-size:12px;">Nenhum emblema encontrado.</div>`;
  }

  pickerChips.querySelectorAll(".chip").forEach(b => {
    b.addEventListener("click", () => {
      state.pickerFilter = b.dataset.pf;
      renderPickerContent();
    });
  });

  pickerList.querySelectorAll(".picker-item").forEach(btn => {
    btn.addEventListener("click", () => {
      const val = btn.dataset.pickVal || null;
      if (mode === "ruler") {
        if (state.activeTab === "recommender" && deps.pushRecommenderHistory) {
          deps.pushRecommenderHistory("Trocar Líder");
        }
        deps.setRuler(val);
        showToast(val ? `Líder: ${RULER_MAP[val].name}` : "Líder removido.");
      } else if (mode === "modifier") {
        if (state.activeTab === "recommender" && deps.pushRecommenderHistory) {
          deps.pushRecommenderHistory("Trocar Modificador");
        }
        deps.setModifier(val);
        showToast(val ? `Modificador: ${MODIFIER_MAP[val].name}` : "Modificador removido.");
      } else if (mode === "equipment" && state.selectedKey) {
        deps.setUnitEquip(state.selectedKey, val);
        if (val) showToast(`Equipado: ${EQUIP_MAP[val].name}`);
        else showToast("Equipamento removido.");
      } else if (mode === "rec_emblem" && val && TRAIT_MAP[val]) {
        if (state.recommender.emblemTraits.length >= state.recommender.teamSize) {
          showToast(`Limite de ${state.recommender.teamSize} emblema(s) (1 por herói em campo).`);
          closePicker();
          return;
        }
        if (deps.pushRecommenderHistory) deps.pushRecommenderHistory("Adicionar emblema");
        state.recommender.emblemTraits.push(val);
        deps.markRecommenderDirty({ preserveUndo: true });
        showToast(`Emblema +1 ${TRAIT_MAP[val].name} adicionado ao Otimizador!`);
      }
      closePicker();
    });
  });
}
