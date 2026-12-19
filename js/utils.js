import {
  TRAIT_MAP,
  TROOP_MAP,
  RULER_MAP,
  MODIFIER_MAP,
  EQUIP_MAP,
  ROWS,
  COLS
} from "./data.js";
import { state } from "./state.js";

/* =========================================================
   4. SYNERGY CALCULATION (TROOPS + RULER BONUS + EMBLEMS)
========================================================= */
export function computeSynergies(boardObj, rulerId = null, extraTraits = null) {
  const uniqueIds = new Set();
  const counts = {};
  const sources = {};

  Object.values(boardObj).forEach(u => {
    const troop = u && TROOP_MAP[u.id] ? TROOP_MAP[u.id] : null;
    if (troop) {
      uniqueIds.add(u.id);
      if (u.equip && EQUIP_MAP[u.equip] && EQUIP_MAP[u.equip].traitGrant) {
        const grant = EQUIP_MAP[u.equip].traitGrant;
        // Emblema só pode ser equipado em herói que ainda não possui esse atributo
        if (grant !== troop.origin && grant !== troop.cls) {
          counts[grant] = (counts[grant] || 0) + 1;
          sources[grant] = (sources[grant] || 0) + 1;
        }
      }
    }
  });

  uniqueIds.forEach(id => {
    const t = TROOP_MAP[id];
    counts[t.origin] = (counts[t.origin] || 0) + 1;
    counts[t.cls] = (counts[t.cls] || 0) + 1;
  });

  if (rulerId && RULER_MAP[rulerId] && RULER_MAP[rulerId].traitBonus) {
    const rb = RULER_MAP[rulerId].traitBonus;
    counts[rb] = (counts[rb] || 0) + 1;
    sources[rb] = (sources[rb] || 0) + 1;
  }

  if (Array.isArray(extraTraits)) {
    extraTraits.forEach(tid => {
      if (tid && TRAIT_MAP[tid]) {
        counts[tid] = (counts[tid] || 0) + 1;
        sources[tid] = (sources[tid] || 0) + 1;
      }
    });
  }

  const list = Object.entries(counts).map(([traitId, count]) => {
    const meta = TRAIT_MAP[traitId];
    let tier = "none";
    if (count >= 6) tier = "prismatic";
    else if (count >= 4) tier = "gold";
    else if (count >= 2) tier = "bronze";
    return { ...meta, count, tier, hasBonus: !!sources[traitId] };
  });

  list.sort((a, b) => {
    const rank = { prismatic: 4, gold: 3, bronze: 2, none: 1 };
    if (rank[b.tier] !== rank[a.tier]) return rank[b.tier] - rank[a.tier];
    if (b.count !== a.count) return b.count - a.count;
    return a.name.localeCompare(b.name, "pt-BR");
  });
  return list;
}

export function unitsArrayToBoard(units) {
  const b = {};
  (units || []).forEach(u => {
    if (u && TROOP_MAP[u.id] && u.r >= 0 && u.r < ROWS && u.c >= 0 && u.c < COLS) {
      b[`${u.r}-${u.c}`] = {
        id: u.id,
        stars: u.stars || 1,
        equip: (u.equip && EQUIP_MAP[u.equip]) ? u.equip : null
      };
    }
  });
  return b;
}

export function boardToUnitsArray(boardObj) {
  return Object.entries(boardObj).map(([key, u]) => {
    const [r, c] = key.split("-").map(Number);
    return { r, c, id: u.id, stars: u.stars || 1, equip: u.equip || null };
  });
}

/* =========================================================
   11. CLIPBOARD, TOAST & HELPERS
========================================================= */
export function copyBuildText(boardObj, title = "Minha Build S12", rulerId = state.rulerId, modifierId = state.modifierId, extraTraits = null) {
  const units = boardToUnitsArray(boardObj);
  if (!units.length) { showToast("Tabuleiro vazio para copiar."); return; }
  const syns = computeSynergies(boardObj, rulerId, extraTraits).filter(s => s.tier !== "none");
  const ruler = rulerId ? RULER_MAP[rulerId] : null;
  const mod = modifierId ? MODIFIER_MAP[modifierId] : null;

  const lines = [
    `⚔️ MergeTactics.gg — ${title} (Temp. 12)`,
    ...(ruler ? [`👑 Líder: ${ruler.name} (${ruler.abilityName})`] : []),
    ...(mod ? [`🎲 Modificador: ${mod.name} (${mod.league})`] : []),
    `✨ Sinergias: ${syns.length ? syns.map(s => `${s.name} (${s.count})`).join(", ") : "Nenhuma ativa"}`,
    `🛡️ Tropas (${units.length}):`,
    ...units
      .sort((a, b) => a.r - b.r || a.c - b.c)
      .map(u => {
        const t = TROOP_MAP[u.id];
        const eq = u.equip ? EQUIP_MAP[u.equip] : null;
        const zona = u.r < 2 ? "Frente" : "Fundo";
        return `• ${t.name} ${"★".repeat(u.stars)}${eq ? ` + ${eq.name}` : ""} [${zona} L${u.r + 1}C${u.c + 1}]`;
      })
  ];
  const text = lines.join("\n");

  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text)
      .then(() => showToast("Build completa copiada!"))
      .catch(() => fallbackCopy(text));
  } else {
    fallbackCopy(text);
  }
}

export function fallbackCopy(text) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand("copy"); showToast("Build copiada!"); }
  catch (_) { showToast("Não foi possível copiar automaticamente."); }
  document.body.removeChild(ta);
}

let toastTimer = null;
export function showToast(message, actionLabel = null, actionCb = null) {
  const toastEl = document.getElementById("toastEl");
  const toastText = document.getElementById("toastText");
  const toastBtn = document.getElementById("toastActionBtn");
  const hasAction = Boolean(actionLabel && actionCb);

  toastText.textContent = message;
  if (hasAction) {
    toastBtn.textContent = actionLabel;
    toastBtn.style.display = "inline-block";
    toastBtn.onclick = () => { toastEl.classList.remove("show"); actionCb(); };
  } else {
    toastBtn.style.display = "none";
    toastBtn.onclick = null;
  }

  toastEl.onclick = (e) => {
    if (e.target !== toastBtn) toastEl.classList.remove("show");
  };
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  const isCompact = Boolean(document.querySelector(".app-shell.rec-compact-active"));
  const duration = isCompact ? (hasAction ? 4000 : 2500) : (hasAction ? 6000 : 3500);
  toastTimer = setTimeout(() => toastEl.classList.remove("show"), duration);
}

export function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, m => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[m]);
}

export function debounce(fn, ms = 150) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}
