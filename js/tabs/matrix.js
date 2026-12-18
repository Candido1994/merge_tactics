import { ORIGINS, CLASSES, TROOPS } from '../data.js';
import { state } from '../state.js';

let deps = {};

export function initMatrix(injectedDeps) {
  deps = injectedDeps || {};
}

/* =========================================================
   9. RENDERING — TAB 2: MATRIZ S12 & 12 TRAITS WIKI
========================================================= */
export function renderMatrix() {
  const grid = document.getElementById("matrixGrid");
  const onBoardSet = new Set(Object.values(state.board).map(u => u.id));

  let html = `<div class="mx-corner">ORIGEM<br>×<br>CLASSE</div>`;
  CLASSES.forEach(c => {
    html += `<div class="mx-col-head"><span class="mx-ico">${c.icon}</span><span class="mx-lbl">${c.name}</span></div>`;
  });

  ORIGINS.forEach(o => {
    html += `<div class="mx-row-head"><span class="mx-ico">${o.icon}</span><span class="mx-lbl">${o.name}</span></div>`;
    CLASSES.forEach(c => {
      const troop = TROOPS.find(t => t.origin === o.id && t.cls === c.id);
      if (!troop) {
        html += `<div class="mx-cell empty" aria-hidden="true"></div>`;
      } else {
        const onBoard = onBoardSet.has(troop.id);
        const aria = `${troop.name} (${o.name} / ${c.name})${troop.mission ? " — Missão" : ""}${onBoard ? " — no tabuleiro" : ""}`;
        html += `
          <button type="button" class="mx-cell filled${troop.mission ? " mission" : ""}${onBoard ? " on-board" : ""}" data-mx-tid="${troop.id}" aria-label="${aria}">
            ${troop.mission ? `<span class="mx-mission-badge" aria-hidden="true">🔒</span>` : ""}
            <span class="mx-unit-ico" aria-hidden="true">${troop.icon}</span>
            <span class="mx-unit-name">${troop.name}</span>
          </button>
        `;
      }
    });
  });

  grid.innerHTML = html;

  grid.querySelectorAll(".mx-cell.filled").forEach(cell => {
    cell.addEventListener("click", () => {
      deps.autoPlaceTroop(cell.dataset.mxTid);
      renderMatrix();
    });
  });

  const wiki = document.getElementById("traitWikiGrid");
  wiki.innerHTML = [...ORIGINS, ...CLASSES].map(t => `
    <div class="trait-wiki-card">
      <div class="tw-head">
        <span>${t.icon} ${t.name}</span>
        <span class="style-tag" style="color:${t.color};">${ORIGINS.includes(t) ? "Origem" : "Classe"}</span>
      </div>
      <div class="tw-desc">${t.desc}</div>
    </div>
  `).join("");
}
