import {
  ORIGINS,
  CLASSES,
  TRAIT_MAP,
  TROOPS,
  TROOP_MAP,
  RULER_MAP,
  MODIFIER_MAP,
  EQUIP_MAP,
  HEX_R,
  HEX_CELLS,
  hexPoints
} from "../data.js";
import { state, saveBoardStorage, pushHistory, teamCap } from "../state.js";
import { computeSynergies, copyBuildText, showToast, debounce } from "../utils.js";
import { openPicker } from "../picker.js";

let deps = {};

export function placeTroopAt(key, troopId, stars = 1, equip = null) {
  const cap = teamCap();
  if (!state.board[key] && Object.keys(state.board).length >= cap) {
    showToast(`Limite de ${cap} tropas atingido. Remova uma ou troque de posição.`);
    return false;
  }
  pushHistory();
  state.board[key] = { id: troopId, stars, equip };
  state.selectedKey = key;
  state.armedTroopId = null;
  state.armedEmptyKey = null;
  saveBoardStorage();
  deps.renderAll();
  return true;
}

export function autoPlaceTroop(troopId) {
  const troop = TROOP_MAP[troopId];
  if (!troop) return;
  const rowOrder = troop.pref === "front" ? [0, 1, 2, 3] : [3, 2, 1, 0];
  const colOrder = [2, 1, 3, 0, 4];

  for (const r of rowOrder) {
    for (const c of colOrder) {
      const k = `${r}-${c}`;
      if (!state.board[k]) {
        if (placeTroopAt(k, troopId, 1, null)) {
          showToast(`${troop.name} posicionado (${r < 2 ? "Frente" : "Fundo"}).`);
        }
        return;
      }
    }
  }
  showToast("Tabuleiro cheio! Remova uma tropa primeiro.");
}

export function moveOrSwap(fromKey, toKey) {
  if (fromKey === toKey) return;
  const src = state.board[fromKey];
  if (!src) return;
  pushHistory();
  const dst = state.board[toKey] || null;
  state.board[toKey] = src;
  if (dst) {
    state.board[fromKey] = dst;
  } else {
    delete state.board[fromKey];
  }
  state.selectedKey = toKey;
  saveBoardStorage();
  deps.renderAll();
}

export function removeUnit(key, withUndoToast = true) {
  const unit = state.board[key];
  if (!unit) return;
  const name = TROOP_MAP[unit.id]?.name || "Tropa";
  pushHistory();
  delete state.board[key];
  if (state.selectedKey === key) state.selectedKey = null;
  saveBoardStorage();
  deps.renderAll();
  if (withUndoToast) {
    showToast(`${name} removido.`, "Desfazer", deps.undo);
  }
}

export function setUnitStars(key, stars) {
  if (!state.board[key]) return;
  pushHistory();
  state.board[key].stars = stars;
  saveBoardStorage();
  deps.renderAll();
}

export function setUnitEquip(key, equipId) {
  const unit = state.board[key];
  if (!unit) return;
  if (equipId && EQUIP_MAP[equipId]) {
    const eq = EQUIP_MAP[equipId];
    const troop = TROOP_MAP[unit.id];
    if (troop && eq.tier === 2 && eq.traitGrant && (troop.origin === eq.traitGrant || troop.cls === eq.traitGrant)) {
      showToast(`${troop.name} já possui ${TRAIT_MAP[eq.traitGrant].name}.`);
      return;
    }
  }
  pushHistory();
  unit.equip = equipId || null;
  saveBoardStorage();
  deps.renderAll();
}

export function setRuler(rulerId) {
  pushHistory();
  state.rulerId = rulerId || null;
  saveBoardStorage();
  deps.syncBuilderContextToRecommender({ alwaysMarkDirty: true });
  deps.renderAll();
}

export function setModifier(modId) {
  pushHistory();
  state.modifierId = modId || null;
  saveBoardStorage();
  deps.syncBuilderContextToRecommender({ fromModifierChange: true, alwaysMarkDirty: true });
  deps.renderAll();
}

export function clearBoard() {
  if (!Object.keys(state.board).length) return;
  pushHistory();
  state.board = {};
  state.selectedKey = null;
  state.armedEmptyKey = null;
  state.armedTroopId = null;
  saveBoardStorage();
  deps.renderAll();
  showToast("Tabuleiro limpo.", "Desfazer", deps.undo);
}

/* =========================================================
   6. RENDERING — SVG BOARD
========================================================= */
const hexBoardSvg = document.getElementById("hexBoardSvg");

export function renderBoard(dragHoverKey = null, dragSourceKey = null) {
  const svgNS = "http://www.w3.org/2000/svg";
  hexBoardSvg.innerHTML = "";

  const zoneFront = document.createElementNS(svgNS, "rect");
  zoneFront.setAttribute("x", "8");
  zoneFront.setAttribute("y", "10");
  zoneFront.setAttribute("width", "364");
  zoneFront.setAttribute("height", "104");
  zoneFront.setAttribute("rx", "12");
  zoneFront.setAttribute("fill", "rgba(59, 130, 246, 0.05)");
  zoneFront.setAttribute("stroke", "rgba(59, 130, 246, 0.14)");
  zoneFront.setAttribute("stroke-dasharray", "4 4");
  hexBoardSvg.appendChild(zoneFront);

  const zoneBack = document.createElementNS(svgNS, "rect");
  zoneBack.setAttribute("x", "8");
  zoneBack.setAttribute("y", "120");
  zoneBack.setAttribute("width", "364");
  zoneBack.setAttribute("height", "108");
  zoneBack.setAttribute("rx", "12");
  zoneBack.setAttribute("fill", "rgba(168, 85, 247, 0.05)");
  zoneBack.setAttribute("stroke", "rgba(168, 85, 247, 0.14)");
  zoneBack.setAttribute("stroke-dasharray", "4 4");
  hexBoardSvg.appendChild(zoneBack);

  const lblFront = document.createElementNS(svgNS, "text");
  lblFront.setAttribute("x", "16");
  lblFront.setAttribute("y", "24");
  lblFront.setAttribute("fill", "rgba(191, 219, 254, 0.85)");
  lblFront.setAttribute("font-size", "8.5");
  lblFront.setAttribute("font-weight", "800");
  lblFront.setAttribute("letter-spacing", "1");
  lblFront.textContent = "FRENTE";
  hexBoardSvg.appendChild(lblFront);

  const lblBack = document.createElementNS(svgNS, "text");
  lblBack.setAttribute("x", "16");
  lblBack.setAttribute("y", "221");
  lblBack.setAttribute("fill", "rgba(233, 213, 255, 0.85)");
  lblBack.setAttribute("font-size", "8.5");
  lblBack.setAttribute("font-weight", "800");
  lblBack.setAttribute("letter-spacing", "1");
  lblBack.textContent = "FUNDO";
  hexBoardSvg.appendChild(lblBack);

  HEX_CELLS.forEach(cell => {
    const unit = state.board[cell.key];
    const troop = unit ? TROOP_MAP[unit.id] : null;
    const equip = (unit && unit.equip) ? EQUIP_MAP[unit.equip] : null;
    const isSelected = state.selectedKey === cell.key;
    const isArmedEmpty = state.armedEmptyKey === cell.key;
    const isDragSource = dragSourceKey === cell.key;
    const isHover = dragHoverKey === cell.key && cell.key !== dragSourceKey;

    const g = document.createElementNS(svgNS, "g");
    g.setAttribute("class", `hex-cell${isSelected ? " hex-selected" : ""}`);
    g.setAttribute("role", "button");
    g.setAttribute("tabindex", "0");
    g.setAttribute("aria-label", troop
      ? `${troop.name} ${unit.stars || 1} estrela(s), linha ${cell.r + 1} coluna ${cell.c + 1}`
      : `Casa vazia, linha ${cell.r + 1} coluna ${cell.c + 1}`);
    g.dataset.key = cell.key;

    let fill = cell.r < 2 ? "#182442" : "#151e38";
    let stroke = "rgba(148, 163, 184, 0.28)";
    let strokeW = "1.5";

    if (troop) {
      fill = troop.color;
      stroke = troop.mission ? "#f5b82e" : "rgba(255,255,255,0.45)";
      strokeW = troop.mission ? "2.6" : "1.8";
    }

    if (isSelected) { stroke = "#fde047"; strokeW = "3.2"; }
    if (isArmedEmpty) { fill = "rgba(59, 130, 246, 0.28)"; stroke = "#60a5fa"; strokeW = "2.6"; }

    if (isHover) {
      if (troop) { stroke = "#f5b82e"; strokeW = "3.4"; }
      else { fill = "rgba(34, 197, 94, 0.28)"; stroke = "#22c55e"; strokeW = "3"; }
    }

    const poly = document.createElementNS(svgNS, "polygon");
    poly.setAttribute("class", "hex-poly");
    poly.setAttribute("points", hexPoints(cell.cx, cell.cy, HEX_R - 1.5));
    poly.setAttribute("fill", fill);
    poly.setAttribute("fill-opacity", isDragSource ? "0.35" : (troop ? "0.92" : "0.9"));
    poly.setAttribute("stroke", stroke);
    poly.setAttribute("stroke-width", strokeW);
    g.appendChild(poly);

    if (troop) {
      const inner = document.createElementNS(svgNS, "polygon");
      inner.setAttribute("points", hexPoints(cell.cx, cell.cy, HEX_R - 4.5));
      inner.setAttribute("fill", "rgba(9, 13, 28, 0.36)");
      inner.setAttribute("pointer-events", "none");
      g.appendChild(inner);

      const ico = document.createElementNS(svgNS, "text");
      ico.setAttribute("x", cell.cx);
      ico.setAttribute("y", cell.cy - 2);
      ico.setAttribute("text-anchor", "middle");
      ico.setAttribute("dominant-baseline", "central");
      ico.setAttribute("font-size", "17");
      ico.setAttribute("opacity", isDragSource ? "0.35" : "1");
      ico.setAttribute("pointer-events", "none");
      ico.textContent = troop.icon;
      g.appendChild(ico);

      const lbl = document.createElementNS(svgNS, "text");
      lbl.setAttribute("x", cell.cx);
      lbl.setAttribute("y", cell.cy + 14);
      lbl.setAttribute("text-anchor", "middle");
      lbl.setAttribute("fill", "#ffffff");
      lbl.setAttribute("font-size", "8.2");
      lbl.setAttribute("font-weight", "800");
      lbl.setAttribute("opacity", isDragSource ? "0.35" : "1");
      lbl.setAttribute("pointer-events", "none");
      lbl.textContent = troop.short;
      g.appendChild(lbl);

      const stars = unit.stars || 1;
      const st = document.createElementNS(svgNS, "text");
      st.setAttribute("x", cell.cx);
      st.setAttribute("y", cell.cy - 17);
      st.setAttribute("text-anchor", "middle");
      st.setAttribute("fill", stars >= 3 ? "#fef08a" : "#fbbf24");
      st.setAttribute("font-size", stars === 4 ? "7.5" : "8.5");
      st.setAttribute("font-weight", "900");
      st.setAttribute("stroke", "#0b1020");
      st.setAttribute("stroke-width", "2");
      st.setAttribute("paint-order", "stroke");
      st.setAttribute("pointer-events", "none");
      st.textContent = "★".repeat(stars);
      g.appendChild(st);

      if (equip && !isDragSource) {
        const eqStroke = equip.tier === 3 ? "#f5b82e" : (equip.tier === 2 ? "#c084fc" : "#22d3ee");
        const eqCircle = document.createElementNS(svgNS, "circle");
        eqCircle.setAttribute("cx", cell.cx + 16);
        eqCircle.setAttribute("cy", cell.cy + 11);
        eqCircle.setAttribute("r", "8.5");
        eqCircle.setAttribute("fill", "#0b1020");
        eqCircle.setAttribute("stroke", eqStroke);
        eqCircle.setAttribute("stroke-width", "1.6");
        eqCircle.setAttribute("pointer-events", "none");
        g.appendChild(eqCircle);

        const eqTxt = document.createElementNS(svgNS, "text");
        eqTxt.setAttribute("x", cell.cx + 16);
        eqTxt.setAttribute("y", cell.cy + 11.5);
        eqTxt.setAttribute("text-anchor", "middle");
        eqTxt.setAttribute("dominant-baseline", "central");
        eqTxt.setAttribute("font-size", "9.5");
        eqTxt.setAttribute("pointer-events", "none");
        eqTxt.textContent = equip.icon;
        g.appendChild(eqTxt);
      }
    }

    if (isHover) {
      const badgeBg = document.createElementNS(svgNS, "rect");
      badgeBg.setAttribute("x", cell.cx - 21);
      badgeBg.setAttribute("y", cell.cy - 8);
      badgeBg.setAttribute("width", "42");
      badgeBg.setAttribute("height", "16");
      badgeBg.setAttribute("rx", "5");
      badgeBg.setAttribute("fill", troop ? "#f5b82e" : "#22c55e");
      badgeBg.setAttribute("pointer-events", "none");
      g.appendChild(badgeBg);

      const badgeTxt = document.createElementNS(svgNS, "text");
      badgeTxt.setAttribute("x", cell.cx);
      badgeTxt.setAttribute("y", cell.cy + 3);
      badgeTxt.setAttribute("text-anchor", "middle");
      badgeTxt.setAttribute("fill", "#0b1020");
      badgeTxt.setAttribute("font-size", "8.2");
      badgeTxt.setAttribute("font-weight", "900");
      badgeTxt.setAttribute("pointer-events", "none");
      badgeTxt.textContent = troop ? "⇄ Trocar" : "Mover";
      g.appendChild(badgeTxt);
    }

    hexBoardSvg.appendChild(g);
  });

  const total = Object.keys(state.board).length;
  const cap = teamCap();
  document.getElementById("unitCountLabel").textContent = total;
  document.getElementById("teamCapLabel").textContent = `/${cap}`;
  document.querySelector(".unit-counter").classList.toggle("over", total > cap);
}

/* =========================================================
   7. HYBRID POINTER EVENTS ENGINE (MOUSE + TOUCH)
========================================================= */
const dragGhost = document.getElementById("dragGhost");
const dragGhostIco = document.getElementById("dragGhostIco");
const dragGhostName = document.getElementById("dragGhostName");
const dragTrashZone = document.getElementById("dragTrashZone");

const drag = {
  active: false,
  dragging: false,
  pointerId: null,
  sourceType: null,
  sourceKey: null,
  troopId: null,
  startX: 0,
  startY: 0,
  hoverKey: null,
  overOutside: false
};

export function clientToSvgPoint(clientX, clientY) {
  const rect = hexBoardSvg.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const x = ((clientX - rect.left) / rect.width) * 380;
  const y = ((clientY - rect.top) / rect.height) * 236;
  return { x, y };
}

export function findNearestHexKey(clientX, clientY) {
  const pt = clientToSvgPoint(clientX, clientY);
  if (!pt) return null;
  let best = null;
  let bestDist = Infinity;
  for (const cell of HEX_CELLS) {
    const dist = Math.hypot(pt.x - cell.cx, pt.y - cell.cy);
    if (dist < HEX_R * 1.05 && dist < bestDist) {
      bestDist = dist;
      best = cell.key;
    }
  }
  return best;
}

export function startCatalogDrag(e, troopId) {
  drag.active = true;
  drag.dragging = false;
  drag.pointerId = e.pointerId;
  drag.sourceType = "catalog";
  drag.sourceKey = null;
  drag.troopId = troopId;
  drag.startX = e.clientX;
  drag.startY = e.clientY;
  drag.hoverKey = null;
  drag.overOutside = false;
}

export function finishDrag(e) {
  if (!drag.active || e.pointerId !== drag.pointerId) return;
  const wasDragging = drag.dragging;
  const srcType = drag.sourceType;
  const srcKey = drag.sourceKey;
  const troopId = drag.troopId;
  const hoverKey = drag.hoverKey;
  const overOutside = drag.overOutside;

  drag.active = false;
  drag.dragging = false;
  drag.pointerId = null;
  dragGhost.style.display = "none";
  dragTrashZone.classList.remove("show", "hot");

  if (wasDragging) {
    if (srcType === "board") {
      if (overOutside || !hoverKey) removeUnit(srcKey, true);
      else if (hoverKey !== srcKey) moveOrSwap(srcKey, hoverKey);
      else renderBoard();
    } else if (srcType === "catalog") {
      if (hoverKey) {
        if (!placeTroopAt(hoverKey, troopId, 1, null)) renderBoard();
      } else renderBoard();
    }
  } else if (srcType === "board") {
    handleBoardTap(srcKey);
  }
}

export function handleBoardTap(key) {
  const targetUnit = state.board[key];

  if (state.armedTroopId) {
    placeTroopAt(key, state.armedTroopId, 1, null);
    return;
  }

  if (state.selectedKey) {
    if (state.selectedKey === key) {
      state.selectedKey = null;
      deps.renderAll();
      return;
    }
    moveOrSwap(state.selectedKey, key);
    return;
  }

  if (targetUnit) {
    state.selectedKey = key;
    state.armedEmptyKey = null;
    deps.renderAll();
  } else {
    state.armedEmptyKey = (state.armedEmptyKey === key) ? null : key;
    deps.renderAll();
  }
}

/* =========================================================
   8. RENDERING — MATCH SETUP, SYNERGIES, CONTEXT BARS, CATALOG
========================================================= */
export function renderMatchSetup() {
  const rBtn = document.getElementById("btnPickRuler");
  const ruler = state.rulerId ? RULER_MAP[state.rulerId] : null;
  rBtn.classList.toggle("has-ruler", !!ruler);
  document.getElementById("rulerPillIco").textContent = ruler ? ruler.icon : "👑";
  document.getElementById("rulerPillName").textContent = ruler ? ruler.name : "Sem Líder";
  document.getElementById("rulerPillBonus").textContent = ruler ? ruler.bonusLabel : "Toque para escolher";

  const mBtn = document.getElementById("btnPickModifier");
  const mod = state.modifierId ? MODIFIER_MAP[state.modifierId] : null;
  mBtn.classList.toggle("has-mod", !!mod);
  document.getElementById("modPillIco").textContent = mod ? mod.icon : "🎲";
  document.getElementById("modPillName").textContent = mod ? mod.name : "Sem Modificador";
  document.getElementById("modPillLeague").textContent = mod ? mod.league : "20 da Temp. 12";
}

export function renderSynergies() {
  const strip = document.getElementById("synergiesStrip");
  const syns = computeSynergies(state.board, state.rulerId);
  if (!syns.length) {
    strip.innerHTML = `<div class="syn-empty">✨ Adicione tropas, Líder ou Emblemas (2 Bronze • 4 Ouro • 6 Máx)</div>`;
    return;
  }
  strip.innerHTML = syns.map(s => {
    const nextBp = s.count >= 4 ? 6 : (s.count >= 2 ? 4 : 2);
    const lvLabel = s.count >= 6 ? " • Nv.6" : (s.count >= 4 ? " • Nv.4" : (s.count >= 2 ? " • Nv.2" : ""));
    return `
      <button type="button" class="syn-pill tier-${s.tier}" data-filter-trait="${s.id}" title="${s.desc}">
        <span aria-hidden="true">${s.icon}</span>
        <span>${s.name}${s.hasBonus ? "⁺" : ""}${lvLabel}</span>
        <span class="syn-count">${s.count}/${nextBp}</span>
      </button>
    `;
  }).join("");

  strip.querySelectorAll(".syn-pill").forEach(btn => {
    btn.addEventListener("click", () => {
      const tid = btn.dataset.filterTrait;
      const trait = TRAIT_MAP[tid];
      state.catalogFilter = (state.catalogFilter === tid) ? "all" : tid;
      renderCatalogFilters();
      renderCatalog();
      if (trait) showToast(`${trait.icon} ${trait.name}: ${trait.desc}`);
    });
  });
}

export function renderContextBars() {
  const selBar = document.getElementById("selectedUnitBar");
  const unit = state.selectedKey ? state.board[state.selectedKey] : null;
  if (unit && TROOP_MAP[unit.id]) {
    const t = TROOP_MAP[unit.id];
    const orig = TRAIT_MAP[t.origin];
    const cls = TRAIT_MAP[t.cls];
    const eq = unit.equip ? EQUIP_MAP[unit.equip] : null;

    document.getElementById("selUnitName").innerHTML = `${t.icon} ${t.name}${t.mission ? ' <span style="color:var(--gold);font-size:10px;">★ Missão</span>' : ''}`;
    document.getElementById("selUnitTraits").textContent = `${orig.icon} ${orig.name} • ${cls.icon} ${cls.name}`;
    selBar.querySelectorAll(".star-btn").forEach(b => {
      b.classList.toggle("active", Number(b.dataset.star) === (unit.stars || 1));
    });

    const eqBtn = document.getElementById("btnUnitEquip");
    const unEqBtn = document.getElementById("btnUnequipSelected");
    eqBtn.className = "equip-slot-btn" + (eq ? ` equipped tier-${eq.tier}` : "");
    document.getElementById("selEquipIcon").textContent = eq ? eq.icon : "🎒";
    document.getElementById("selEquipLabel").textContent = eq
      ? `T${eq.tier} • ${eq.name}${eq.traitGrant ? ` (+1 ${TRAIT_MAP[eq.traitGrant].name})` : ""}`
      : "Equipar item ou Emblema de Atributo...";
    unEqBtn.style.display = eq ? "inline-flex" : "none";

    selBar.classList.add("show");
  } else {
    selBar.classList.remove("show");
  }

  const modeBanner = document.getElementById("modeBanner");
  const modeText = document.getElementById("modeBannerText");
  const hint = document.getElementById("boardHint");

  if (state.armedTroopId && TROOP_MAP[state.armedTroopId]) {
    const t = TROOP_MAP[state.armedTroopId];
    modeText.innerHTML = `📍 Toque em um hexágono para posicionar <strong>${t.name}</strong>`;
    modeBanner.classList.add("show");
    hint.innerHTML = `Posicionar <strong>${t.name}</strong>: toque no hexágono`;
  } else if (state.armedEmptyKey) {
    modeText.innerHTML = `⬡ Hexágono selecionado — escolha uma tropa abaixo`;
    modeBanner.classList.add("show");
    hint.innerHTML = `Escolha uma tropa no catálogo para este hexágono`;
  } else if (unit) {
    modeBanner.classList.remove("show");
    hint.innerHTML = `Toque em outro hexágono para <strong>mover/trocar</strong>`;
  } else {
    modeBanner.classList.remove("show");
    hint.innerHTML = `Arraste tropas ou toque para mover/equipar`;
  }
}

export function renderCatalogFilters() {
  const wrap = document.getElementById("catalogFilters");
  const chips = [
    { id: "all", label: "Todas (29)" },
    { id: "mission", label: "⭐ Missão (5)" },
    ...ORIGINS.map(o => ({ id: o.id, label: `${o.icon} ${o.name}` })),
    ...CLASSES.map(c => ({ id: c.id, label: `${c.icon} ${c.name}` }))
  ];
  wrap.innerHTML = chips.map(ch => `
    <button class="chip${state.catalogFilter === ch.id ? " active" : ""}" data-cf="${ch.id}">${ch.label}</button>
  `).join("");

  wrap.querySelectorAll(".chip").forEach(btn => {
    btn.addEventListener("click", () => {
      state.catalogFilter = btn.dataset.cf;
      renderCatalogFilters();
      renderCatalog();
    });
  });
}

let lastCatalogTap = { id: null, time: 0 };

export function renderCatalog() {
  const grid = document.getElementById("catalogGrid");
  const q = state.catalogSearch.trim().toLowerCase();

  const onBoardCounts = {};
  Object.values(state.board).forEach(u => {
    onBoardCounts[u.id] = (onBoardCounts[u.id] || 0) + 1;
  });

  const filtered = TROOPS.filter(t => {
    if (state.catalogFilter === "mission" && !t.mission) return false;
    if (state.catalogFilter !== "all" && state.catalogFilter !== "mission") {
      if (t.origin !== state.catalogFilter && t.cls !== state.catalogFilter) return false;
    }
    if (q) {
      const origName = TRAIT_MAP[t.origin].name.toLowerCase();
      const clsName = TRAIT_MAP[t.cls].name.toLowerCase();
      if (!t.name.toLowerCase().includes(q) && !origName.includes(q) && !clsName.includes(q)) return false;
    }
    return true;
  });

  if (!filtered.length) {
    grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:18px;color:var(--text-muted);font-size:12px;">Nenhuma tropa encontrada.</div>`;
    return;
  }

  grid.innerHTML = filtered.map(t => {
    const orig = TRAIT_MAP[t.origin];
    const cls = TRAIT_MAP[t.cls];
    const cnt = onBoardCounts[t.id] || 0;
    const isArmed = state.armedTroopId === t.id;
    return `
      <div class="troop-card${t.mission ? " mission" : ""}${isArmed ? " armed" : ""}${cnt ? " on-board" : ""}" data-tid="${t.id}">
        ${t.mission ? `<span class="mission-dot">★</span>` : ""}
        ${cnt ? `<span class="onboard-count">×${cnt}</span>` : ""}
        <div class="tc-head">
          <div class="tc-avatar" style="background:${t.color};">${t.icon}</div>
          <button type="button" class="tc-quick-add" data-quick-add="${t.id}" title="Adicionar rápido">+</button>
        </div>
        <div class="tc-name">${t.name}</div>
        <div class="tc-traits">
          <span class="tc-tag">${orig.icon} ${orig.name}</span>
          <span class="tc-tag">${cls.icon}</span>
        </div>
      </div>
    `;
  }).join("");

  grid.querySelectorAll(".tc-quick-add").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      autoPlaceTroop(btn.dataset.quickAdd);
    });
  });

  grid.querySelectorAll(".troop-card").forEach(card => {
    const tid = card.dataset.tid;

    card.addEventListener("pointerdown", (e) => {
      if (e.target.closest(".tc-quick-add")) return;
      startCatalogDrag(e, tid);
    });

    card.addEventListener("click", (e) => {
      if (e.target.closest(".tc-quick-add")) return;
      const now = Date.now();
      if (state.armedEmptyKey) {
        placeTroopAt(state.armedEmptyKey, tid, 1, null);
        return;
      }
      if (lastCatalogTap.id === tid && (now - lastCatalogTap.time) < 380) {
        lastCatalogTap = { id: null, time: 0 };
        state.armedTroopId = null;
        autoPlaceTroop(tid);
        return;
      }
      lastCatalogTap = { id: tid, time: now };
      state.selectedKey = null;
      state.armedTroopId = (state.armedTroopId === tid) ? null : tid;
      renderContextBars();
      renderCatalog();
    });
  });
}

export function initBuilder(injectedDeps) {
  deps = injectedDeps || {};

  hexBoardSvg.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const g = e.target.closest(".hex-cell");
    if (!g) return;
    e.preventDefault();
    handleBoardTap(g.dataset.key);
  });

  hexBoardSvg.addEventListener("pointerdown", (e) => {
    const g = e.target.closest(".hex-cell");
    if (!g) return;
    const key = g.dataset.key;
    const unit = state.board[key];

    if (!unit) {
      handleBoardTap(key);
      return;
    }

    e.preventDefault();
    drag.active = true;
    drag.dragging = false;
    drag.pointerId = e.pointerId;
    drag.sourceType = "board";
    drag.sourceKey = key;
    drag.troopId = unit.id;
    drag.startX = e.clientX;
    drag.startY = e.clientY;
    drag.hoverKey = key;
    drag.overOutside = false;

    try { hexBoardSvg.setPointerCapture(e.pointerId); } catch (_) {}
  });

  window.addEventListener("pointermove", (e) => {
    if (!drag.active || e.pointerId !== drag.pointerId) return;

    const dist = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
    if (!drag.dragging) {
      if (drag.sourceType === "catalog") {
        const dy = e.clientY - drag.startY;
        const dx = Math.abs(e.clientX - drag.startX);
        if (dist < 10) return;
        if (dy > 6 && dy > dx) { drag.active = false; return; }
      } else {
        if (dist < 6) return;
      }

      drag.dragging = true;
      const troop = TROOP_MAP[drag.troopId];
      dragGhostIco.textContent = troop.icon;
      dragGhostName.textContent = troop.short;
      dragGhost.style.display = "flex";
      if (drag.sourceType === "board") dragTrashZone.classList.add("show");
    }

    if (drag.dragging) {
      dragGhost.style.left = `${e.clientX}px`;
      dragGhost.style.top = `${e.clientY}px`;

      const nearest = findNearestHexKey(e.clientX, e.clientY);
      const trashRect = dragTrashZone.getBoundingClientRect();
      const inTrash = drag.sourceType === "board" && (
        e.clientX >= trashRect.left && e.clientX <= trashRect.right &&
        e.clientY >= trashRect.top && e.clientY <= trashRect.bottom
      );

      drag.overOutside = drag.sourceType === "board" && (!nearest || inTrash);
      dragTrashZone.classList.toggle("hot", drag.overOutside);

      const effectiveHover = inTrash ? null : nearest;
      if (effectiveHover !== drag.hoverKey) {
        drag.hoverKey = effectiveHover;
        renderBoard(drag.hoverKey, drag.sourceKey);
      }
    }
  }, { passive: true });

  window.addEventListener("pointerup", finishDrag);
  window.addEventListener("pointercancel", finishDrag);

  document.getElementById("btnPickRuler").addEventListener("click", () => openPicker("ruler"));
  document.getElementById("btnPickModifier").addEventListener("click", () => openPicker("modifier"));
  document.getElementById("btnUnitEquip").addEventListener("click", () => {
    if (state.selectedKey) openPicker("equipment");
  });
  document.getElementById("btnUnequipSelected").addEventListener("click", () => {
    if (state.selectedKey) {
      setUnitEquip(state.selectedKey, null);
      showToast("Equipamento removido.");
    }
  });

  document.getElementById("btnClearBoard").addEventListener("click", clearBoard);
  document.getElementById("btnCopyBuild").addEventListener("click", () => copyBuildText(state.board));

  document.getElementById("btnCancelMode").addEventListener("click", () => {
    state.armedTroopId = null;
    state.armedEmptyKey = null;
    deps.renderAll();
  });

  document.getElementById("selectedUnitBar").querySelectorAll(".star-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      if (state.selectedKey) setUnitStars(state.selectedKey, Number(btn.dataset.star));
    });
  });

  document.getElementById("btnRemoveSelected").addEventListener("click", () => {
    if (state.selectedKey) removeUnit(state.selectedKey, true);
  });

  const debouncedRenderCatalog = debounce(renderCatalog, 150);
  document.getElementById("catalogSearch").addEventListener("input", (e) => {
    state.catalogSearch = e.target.value;
    debouncedRenderCatalog();
  });
}
