// BagBridge 3 — composition guides over the viewer (phase 9, Claude): rule of thirds, golden section, diagonals,
// golden triangles, golden spiral, centre, fine grid. They are drawn over the picture shown (photo or live view
// frame) in every space; O cycles the guides, Shift+O turns the spiral / triangles. State: "view.guides".
import { bus } from "/js/bus.js";
import { t, registerStrings } from "/js/i18n.js";
import { iconButton, openMenu } from "/js/ui-kit.js";
import { getState, setState } from "/js/state.js";
import { viewerRoot } from "/js/lib/viewer.js";
import { registerShortcut } from "/js/shortcuts.js";

registerStrings("it", {
  "gd.title": "Guide di composizione", "gd.none": "Nessuna", "gd.thirds": "Terzi", "gd.phi": "Sezione aurea",
  "gd.diagonals": "Diagonali", "gd.triangles": "Triangoli aurei", "gd.spiral": "Spirale aurea", "gd.center": "Centro",
  "gd.grid": "Griglia fine", "gd.turn": "Gira spirale / triangoli (Maiusc+O)", "gd.color": "Colore", "gd.cycle": "Guida successiva",
});
registerStrings("en", {
  "gd.title": "Composition guides", "gd.none": "None", "gd.thirds": "Thirds", "gd.phi": "Golden section",
  "gd.diagonals": "Diagonals", "gd.triangles": "Golden triangles", "gd.spiral": "Golden spiral", "gd.center": "Centre",
  "gd.grid": "Fine grid", "gd.turn": "Turn spiral / triangles (Shift+O)", "gd.color": "Color", "gd.cycle": "Next guide",
});

const TYPES = ["none", "thirds", "phi", "diagonals", "triangles", "spiral", "center", "grid"];
const COLORS = [["#ffffff", "Bianco / White"], ["#ffcc00", "Giallo / Yellow"], ["#ff3b30", "Rosso / Red"], ["#34c759", "Verde / Green"], ["#0a84ff", "Blu / Blue"], ["#000000", "Nero / Black"]];
const PHI = (1 + Math.sqrt(5)) / 2;
const NS = "http://www.w3.org/2000/svg";

let svg = null, lastView = null, btn = null, lastKey = "";
const cfg = () => ({ type: "none", orient: 0, color: "#ffffff", ...(getState("view.guides", {}) || {}) });
const save = (patch) => { setState("view.guides", { ...cfg(), ...patch }); draw(); };

function targetRect(root) {
  const live = root.querySelector(".live-view img");
  if (live && live.naturalWidth) {
    const r = live.getBoundingClientRect(), base = root.getBoundingClientRect();
    const s = Math.min(r.width / live.naturalWidth, r.height / live.naturalHeight);
    const w = live.naturalWidth * s, h = live.naturalHeight * s;
    return { x: r.left - base.left + (r.width - w) / 2, y: r.top - base.top + (r.height - h) / 2, w, h };
  }
  return lastView && lastView.w > 2 ? lastView : null;
}

function node(tag, attrs) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
}

/** Golden spiral path in a PHI × 1 rectangle: quarter arcs in squares cut left, top, right, bottom, … */
function spiralPath() {
  let x = 0, y = 0, w = PHI, h = 1;
  let d = `M ${x} ${y + h}`;
  const cuts = [];
  for (let i = 0; i < 12; i++) {
    const dir = i % 4;
    if (dir === 0) { const s = h; d += ` A ${s} ${s} 0 0 1 ${x + s} ${y}`; cuts.push([x + s, y, x + s, y + h]); x += s; w -= s; }
    else if (dir === 1) { const s = w; d += ` A ${s} ${s} 0 0 1 ${x + s} ${y + s}`; cuts.push([x, y + s, x + w, y + s]); y += s; h -= s; }
    else if (dir === 2) { const s = h; d += ` A ${s} ${s} 0 0 1 ${x + w - s} ${y + s}`; cuts.push([x + w - s, y, x + w - s, y + h]); w -= s; }
    else { const s = w; d += ` A ${s} ${s} 0 0 1 ${x} ${y + h - s}`; cuts.push([x, y + h - s, x + w, y + h - s]); h -= s; }
  }
  return { d, cuts };
}

function draw() {
  const root = viewerRoot();
  if (!root) return;
  const c = cfg();
  if (btn) btn.classList.toggle("active", c.type !== "none");
  const R = c.type === "none" ? null : targetRect(root);
  if (!R) { if (svg) svg.style.display = "none"; lastKey = ""; return; }
  const key = [c.type, c.orient, c.color, R.x, R.y, R.w, R.h].map((v) => (typeof v === "number" ? Math.round(v) : v)).join("|");
  if (key === lastKey && svg && svg.isConnected) return;       // live view frames: nothing changed
  lastKey = key;
  if (!svg || !svg.isConnected) { svg = node("svg", { class: "view-guides" }); root.appendChild(svg); }
  Object.assign(svg.style, { display: "block", left: `${R.x}px`, top: `${R.y}px`, width: `${R.w}px`, height: `${R.h}px` });
  const W = R.w, H = R.h;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.replaceChildren();
  const g = node("g", { stroke: c.color, "stroke-width": "1", fill: "none", "vector-effect": "non-scaling-stroke", opacity: "0.85" });
  svg.appendChild(g);
  const line = (x1, y1, x2, y2, extra = {}) => g.appendChild(node("line", { x1, y1, x2, y2, "vector-effect": "non-scaling-stroke", ...extra }));
  const fx = c.orient === 1 || c.orient === 2, fy = c.orient === 2 || c.orient === 3;
  const P = (x, y) => [fx ? W - x : x, fy ? H - y : y];
  switch (c.type) {
    case "thirds":
    case "phi": {
      const a = c.type === "thirds" ? 1 / 3 : 1 - 1 / PHI;
      for (const f of [a, 1 - a]) { line(W * f, 0, W * f, H); line(0, H * f, W, H * f); }
      break;
    }
    case "diagonals": {
      line(0, 0, W, H); line(W, 0, 0, H);
      const m = Math.min(W, H);
      line(0, 0, m, m); line(W, 0, W - m, m); line(0, H, m, H - m); line(W, H, W - m, H - m);
      break;
    }
    case "triangles": {
      const [ax, ay] = P(0, H), [bx, by] = P(W, 0);
      line(ax, ay, bx, by);
      const foot = (px, py) => {
        const dx = bx - ax, dy = by - ay, k = ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy);
        return [ax + k * dx, ay + k * dy];
      };
      for (const [px, py] of [P(0, 0), P(W, H)]) { const [qx, qy] = foot(px, py); line(px, py, qx, qy); }
      break;
    }
    case "spiral": {
      const { d, cuts } = spiralPath();
      const sx = W / PHI, sy = H;
      const tr = `translate(${fx ? W : 0} ${fy ? H : 0}) scale(${fx ? -sx : sx} ${fy ? -sy : sy})`;
      const grp = node("g", { transform: tr });
      grp.appendChild(node("path", { d, "vector-effect": "non-scaling-stroke" }));
      for (const [x1, y1, x2, y2] of cuts.slice(0, 7)) grp.appendChild(node("line", { x1, y1, x2, y2, "vector-effect": "non-scaling-stroke", opacity: "0.45" }));
      g.appendChild(grp);
      break;
    }
    case "center": {
      const s = Math.min(W, H) * 0.06;
      line(W / 2 - s, H / 2, W / 2 + s, H / 2); line(W / 2, H / 2 - s, W / 2, H / 2 + s);
      g.appendChild(node("circle", { cx: W / 2, cy: H / 2, r: s * 0.6, "vector-effect": "non-scaling-stroke" }));
      line(W / 2, 0, W / 2, H, { opacity: "0.35" }); line(0, H / 2, W, H / 2, { opacity: "0.35" });
      break;
    }
    case "grid": {
      const cell = Math.max(12, Math.min(W, H) / 8);
      for (let x = cell; x < W - 1; x += cell) line(x, 0, x, H, { opacity: "0.55" });
      for (let y = cell; y < H - 1; y += cell) line(0, y, W, y, { opacity: "0.55" });
      break;
    }
    default:
      break;
  }
}

function menuItems() {
  const c = cfg();
  return [
    ...TYPES.map((ty) => ({ label: t("gd." + ty), checked: c.type === ty, onClick: () => save({ type: ty }) })),
    "-",
    { label: t("gd.turn"), disabled: !["spiral", "triangles"].includes(c.type), onClick: () => save({ orient: (c.orient + 1) % 4 }) },
    { label: t("gd.color"), submenu: COLORS.map(([col, name]) => ({ label: name, checked: c.color === col, onClick: () => save({ color: col }) })) },
  ];
}

export function initGuides() {
  const bar = document.querySelector("#viewer-toolbar .lib-vt-zoomgroup");
  btn = iconButton({ icon: "grid", title: t("gd.title"), onClick: (e) => openMenu(e.currentTarget, menuItems()) });
  btn.classList.add("vt-guides");
  if (bar) bar.parentElement.insertBefore(btn, bar);
  bus.on("view:changed", (r) => { lastView = r; draw(); });
  bus.on("layout", () => requestAnimationFrame(draw));
  bus.on("space", () => requestAnimationFrame(draw));
  bus.on("tether:state", () => setTimeout(draw, 80));
  document.addEventListener("load", (e) => { if (e.target && e.target.closest && e.target.closest(".live-view")) draw(); }, true);
  registerShortcut("o", () => { const c = cfg(); save({ type: TYPES[(TYPES.indexOf(c.type) + 1) % TYPES.length] }); }, { description: t("gd.cycle") });
  registerShortcut("shift+o", () => { const c = cfg(); save({ orient: (c.orient + 1) % 4 }); }, { description: t("gd.turn") });
  bus.on("lang", () => btn && btn.setAttribute("aria-label", t("gd.title")));
  draw();
}
