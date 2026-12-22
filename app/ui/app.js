/* ==========================================================================
   BagBridge — Logica UI Browser Visivo & Catalogazione XMP (Stile Bridge)
   ========================================================================== */

(function () {
  "use strict";

  const state = {
    info: {},
    labels: [],
    labelById: {},
    roots: { quick: [], drives: [], favorites: [] },
    currentPath: "",
    parentPath: "",
    resumeLastPath: "",
    mainSystemDrive: "",
    folderMeta: null,
    items: [],
    filtered: [],
    selectedPaths: new Set(),
    lastClickedIndex: -1,
    historyStack: [],
    historyIdx: -1,
    viewMode: "grid",
    sortBy: "name",
    sortAsc: true,
    searchQuery: "",
    showHidden: false,
    filters: {
      rating: null, // null | 'rejected' | 'unrated' | 1..5
      label: null,  // null | '__none__' | 'Red'...
      kind: null,   // null | 'folder' | 'image' | 'raw' | 'video' | 'audio' | 'pdf' | 'other'
      tag: null,
      ext: null,        // es. 'NEF', 'ARW', 'JPG'
      camera: null,     // es. 'NIKON D810'
      lens: null,       // es. '24.0-70.0 mm f/2.8'
      focal: null,      // es. '50mm'
      focalMin: null,   // numero mm
      focalMax: null,   // numero mm
      aperture: null,   // es. 'f/2.8'
      resolution: null, // es. 'mp:24-45' o '6000×4000'
      yearMonth: null,  // es. '2026-12'
      dateFrom: null,   // es. '2026-01-01'
      dateTo: null,     // es. '2026-12-31'
    },
    exifByPath: new Map(), // normPathKey -> metadati EXIF indicizzati
    exifIndexSeq: 0,
    exifLoading: false,
    expandedTree: new Map(), // path -> folders[]
    loadingTree: new Set(),
    ctxOverrideTargets: null,
    ctxTargetDir: "",
    ctxIsBackground: false,
    fileClipboard: { mode: "", paths: [] }, // mode: "" | "cut" | "copy"
    dragPaths: [],
    isWindows: true,
    darkTheme: true,
    lightboxOpen: false,
    lightboxPath: "",
    lightboxZoom: false,
    lbFit: true,
    lbScale: 1,
    lbPanX: 0,
    lbPanY: 0,
    lbZoomTool: false,
    lbImgW: 0,
    lbImgH: 0,
    lbDrag: null,
    lbScrub: null,
    notesTimer: null,
    searchTimer: null,
    inspectorPreviewPath: "",
    inspectorExifSeq: 0,
    canUndoRename: false,
    renamePresets: [],
    brOpen: false,
    brPaths: [],
    brMethod: "tokens",
    brPlan: null,
    brPreviewTimer: null,
    cardByPath: new Map(),
    itemByPath: new Map(),
  };

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  function esc(s) {
    return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function formatBytes(b) {
    b = Number(b || 0);
    if (!b) return "";
    if (b < 1024) return b + " B";
    if (b < 1024 ** 2) return (b / 1024).toFixed(1) + " KB";
    if (b < 1024 ** 3) return (b / 1024 ** 2).toFixed(1) + " MB";
    return (b / 1024 ** 3).toFixed(2) + " GB";
  }

  let toastTimer = null;
  function tr(s) {
    return window.BB_T ? window.BB_T(s) : s;
  }
  function lblName(l) {
    return window.BB_I18N ? window.BB_I18N.labelName(l) : (l && (l.name || l.id)) || "";
  }
  function showToast(msg, ms = 2400) {
    const t = $("#toast");
    t.textContent = tr(msg);
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), ms || 2400);
  }

  async function apiGet(url) {
    return (await fetch(url)).json();
  }

  async function apiPost(url, data = {}) {
    return (
      await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      })
    ).json();
  }

  function thumbUrl(p, size = 340, mt = "", dv = "") {
    return `/api/thumb?path=${encodeURIComponent(p)}&size=${size}${mt ? "&mt=" + encodeURIComponent(mt) : ""}${dv ? "&dv=" + encodeURIComponent(dv) : ""}`;
  }
  function sysIconUrl(p, size = 128, bust = "") {
    return `/api/sysicon?path=${encodeURIComponent(p)}&size=${size}${bust ? "&v=" + encodeURIComponent(bust) : ""}`;
  }
  function previewUrl(p, size = 1800, mt = "", dv = "") {
    return `/api/preview?path=${encodeURIComponent(p)}&size=${size}${mt ? "&mt=" + encodeURIComponent(mt) : ""}${dv ? "&dv=" + encodeURIComponent(dv) : ""}`;
  }
  function mediaUrl(p) {
    return `/api/media?path=${encodeURIComponent(p)}`;
  }
  function normalizeThumbPct(rawVal) {
    const n = Number(rawVal);
    if (!Number.isFinite(n) || n <= 0) return 50;
    if (n > 100) {
      // Migrazione automatica da vecchi valori in px (120..340) al nuovo range 10..100%
      const t = Math.max(0, Math.min(1, (n - 120) / 220));
      return Math.round(18 + t * 62);
    }
    return Math.max(10, Math.min(100, Math.round(n)));
  }

  let _thumbSaveTimer = null;
  function applyZoomSizes(val, saveDebounced = false) {
    const pct = normalizeThumbPct(val);
    const sl = $("#zoom-slider");
    if (sl && Number(sl.value) !== pct) sl.value = String(pct);
    const container = $("#items-container");
    const stageW = Math.max(420, (container?.clientWidth || (window.innerWidth - 600)) - 30);
    // Monotonicamente crescente dal 10% (miniatura compatta ~110px) al 100% (2-3 grandi anteprime per riga)
    const minCardW = 110;
    const maxCardW = Math.min(640, Math.max(420, Math.floor((stageW - 14) / 2)));
    const t = (pct - 10) / 90;
    const cardW = Math.round(minCardW + (maxCardW - minCardW) * Math.pow(t, 1.35));
    document.documentElement.style.setProperty("--card-w", cardW + "px");
    // Scala anche filmstrip (115px -> 300px) e vista elenco (28px -> 72px)
    document.documentElement.style.setProperty("--filmstrip-card-w", Math.round(115 + t * 185) + "px");
    document.documentElement.style.setProperty("--list-row-h", Math.round(28 + t * 44) + "px");
    const pctEl = $("#lib-zoom-pct");
    if (pctEl) pctEl.textContent = `${pct}%`;
    if (saveDebounced) {
      clearTimeout(_thumbSaveTimer);
      _thumbSaveTimer = setTimeout(() => {
        apiPost("/api/prefs/save", { thumbSize: pct }).catch(() => {});
      }, 260);
    }
  }

  function applyThumbFitMode(mode) {
    const isFit = mode === "fit";
    document.body.classList.toggle("lib-thumb-fit", isFit);
    const btn = $("#btn-thumb-fit");
    if (btn) {
      btn.textContent = tr(isFit ? "Fit" : "Fill");
      btn.classList.toggle("active", !isFit);
    }
    try { localStorage.setItem("bagbridge_thumb_fit", isFit ? "fit" : "fill"); } catch (_) {}
  }
  function hexToRgba(hex, alpha) {
    const h = String(hex || "").replace("#", "");
    if (h.length !== 6) return "transparent";
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function applyTheme(mode) {
    // Supporta 'dark' | 'cool-gray' | 'light' (oltre a booleano legacy)
    const m = mode === true ? "dark" : (mode === false ? "light" : (["dark", "cool-gray", "light"].includes(mode) ? mode : "dark"));
    state.themeMode = m;
    state.darkTheme = m !== "light";
    document.body.classList.toggle("theme-dark", m === "dark");
    document.body.classList.toggle("theme-cool-gray", m === "cool-gray");
    document.body.classList.toggle("theme-light", m === "light");
    $$("#theme-switcher .theme-btn").forEach((b) => b.classList.toggle("active", b.dataset.theme === m));
    try { localStorage.setItem("bagbridge_theme", m); } catch (_) {}
  }

  // ==================== INIT ====================
  function applyOsAppearance(plat) {
    const p = String(plat || "").toLowerCase();
    const isWin = p === "windows" || p.startsWith("win");
    state.isWindows = isWin;
    document.body.classList.toggle("os-windows", isWin);
    document.body.classList.toggle("os-macos", !isWin);
    $("#nav-quick-title").textContent = tr(isWin ? "Quick Access" : "Favorites");
    $("#nav-drives-title").textContent = tr(isWin ? "This PC" : "This Mac");
    $("#nav-net-title").textContent = tr(isWin ? "Network" : "Network & Shares");
    // Su macOS assicurati che "Questo Mac" con i volumi collegati sia sempre espanso di default
    const secDrives = $("#sec-drives");
    if (secDrives && !isWin) secDrives.classList.remove("collapsed");
  }

  async function init() {
    let savedTheme = "dark";
    try { savedTheme = localStorage.getItem("bagbridge_theme") || "dark"; } catch (_) {}
    applyTheme(savedTheme);

    try {
      const savedLeftW = Number(localStorage.getItem("bagbridge_left_w") || 278);
      if (savedLeftW >= 210 && savedLeftW <= 480) {
        document.documentElement.style.setProperty("--left-w", savedLeftW + "px");
      }
      const savedRightW = Number(localStorage.getItem("bagbridge_right_w") || 306);
      if (savedRightW >= 220 && savedRightW <= 520) {
        document.documentElement.style.setProperty("--right-w", savedRightW + "px");
      }
    } catch (_) {}

    state.info = await apiGet("/api/info");
    applyOsAppearance(state.info.platform);
    state.labels = state.info.labels || [];
    state.labels.forEach((l) => { state.labelById[l.id] = l; });
    state.showHidden = Boolean(state.info.prefs?.showHidden);
    $("#chk-hidden").checked = state.showHidden;
    const chkOs = $("#chk-os-sync");
    if (chkOs) chkOs.checked = state.info.prefs?.syncOsLabels !== false;
    renderExplorerExtButton(state.info.explorerExt);
    state.canUndoRename = Boolean(state.info.canUndoRename);
    state.renamePresets = state.info.renamePresets || [];
    updateUndoRenameBtn();
    populateRenamePresets();

    const thumbPct = normalizeThumbPct(state.info.prefs?.thumbSize ?? 50);
    $("#zoom-slider").value = String(thumbPct);
    applyZoomSizes(thumbPct);
    let savedFit = "fill";
    try { savedFit = localStorage.getItem("bagbridge_thumb_fit") || "fill"; } catch (_) {}
    applyThumbFitMode(savedFit);

    // Heartbeat leggero per mantenere vivo il server locale Windows 11 anche con Edge Startup Boost
    try {
      setInterval(() => {
        fetch("/api/heartbeat", { cache: "no-store" }).catch(() => {});
      }, 5000);
      window.addEventListener("pagehide", () => {
        try { navigator.sendBeacon?.("/api/heartbeat?closing=1"); } catch (_) {}
      });
    } catch (_) {}

    // Ricalcola dimensioni griglia se cambia la larghezza della finestra o delle colonne
    try {
      const itemsEl = $("#items-container");
      if (itemsEl && typeof ResizeObserver !== "undefined") {
        new ResizeObserver(() => {
          applyZoomSizes(Number($("#zoom-slider")?.value || 50), false);
        }).observe(itemsEl);
      }
    } catch (_) {}

    buildStaticLabelControls();
    bindEvents();
    await loadRoots();

    // Determina sempre il disco principale di sistema e salva a parte l'ultima posizione per il tasto "Riprendi"
    const drives = state.roots.drives || [];
    const sysDrive = state.isWindows
      ? (drives.find((d) => /^c:/i.test(d.path))?.path || drives[0]?.path || "C:\\")
      : (drives.find((d) => d.path === "/")?.path || "/");
    state.mainSystemDrive = sysDrive;
    const prevPath = String(state.info.prefs?.lastPath || "").trim();
    state.resumeLastPath = (prevPath && normPathKey(prevPath) !== normPathKey(sysDrive)) ? prevPath : "";
    updateResumeButton();

    // Avvia SEMPRE dal disco principale del sistema (senza sovrascrivere lastPath finché l'utente non naviga!)
    await navigateTo(sysDrive, true, { noSaveLast: true });

    // Notifica il Workspace Manager che /api/info e i volumi sono pronti (per applicare eventuale area di lavoro di avvio)
    window.dispatchEvent(new CustomEvent("bagbridge:ready", { detail: { info: state.info } }));

    window.addEventListener("bagbridge:langchange", () => {
      applyOsAppearance(state.info.platform);
      buildStaticLabelControls();
      updateResumeButton();
      try { renderFilters(); } catch (_) {}
      try { renderInspector(false); } catch (_) {}
      try { renderBreadcrumbs(state.lastBreadcrumbs || []); } catch (_) {}
    });
  }

  function updateResumeButton() {
    const btn = $("#btn-resume-session");
    if (!btn) return;
    if (state.resumeLastPath && normPathKey(state.resumeLastPath) !== normPathKey(state.currentPath)) {
      btn.style.display = "inline-flex";
      const leaf = state.resumeLastPath.split(/[\\/]/).filter(Boolean).pop() || state.resumeLastPath;
      btn.title = tr(`Resume last session: ${state.resumeLastPath}`);
      btn.textContent = tr("↺ Resume");
      btn.dataset.leaf = leaf;
    } else {
      btn.style.display = "none";
    }
  }

  function buildStaticLabelControls() {
    // Swatches nell'inspector destro
    const sw = $("#label-swatches");
    sw.innerHTML = `<button class="swatch-btn" data-lbl="">${esc(tr("None"))}</button>`;
    state.labels.forEach((l) => {
      sw.innerHTML += `<button class="swatch-btn" data-lbl="${esc(l.id)}"><span class="color-dot" style="background:${l.color}"></span>${esc(lblName(l))}</button>`;
    });

    // Context menu colori & stelle
    const cc = $("#ctx-colors");
    cc.innerHTML = "";
    state.labels.forEach((l) => {
      cc.innerHTML += `<button class="ctx-dot-btn" data-clbl="${esc(l.id)}" title="${esc(lblName(l))}" style="background:${l.color}"></button>`;
    });
    cc.innerHTML += `<button class="ctx-clear-btn" data-clbl="">${esc(tr("None"))}</button>`;

    const cs = $("#ctx-stars");
    cs.innerHTML = `<button class="rate-btn rate-reject" data-crate="-1" title="${esc(tr("Reject (X)"))}">✕</button><button class="rate-btn" data-crate="0">0</button>`;
    for (let i = 1; i <= 5; i++) {
      cs.innerHTML += `<button class="rate-star" data-crate="${i}">★</button>`;
    }

    // Lightbox rating & labels
    const lr = $("#lb-rate-group");
    lr.innerHTML = `<button class="rate-btn rate-reject" data-lbrate="-1" title="${esc(tr("Reject (X)"))}">✕</button><button class="rate-btn" data-lbrate="0">0</button>`;
    for (let i = 1; i <= 5; i++) {
      lr.innerHTML += `<button class="rate-star" data-lbrate="${i}">★</button>`;
    }
    const ll = $("#lb-label-group");
    ll.innerHTML = "";
    state.labels.forEach((l) => {
      ll.innerHTML += `<button class="ctx-dot-btn" data-lblbl="${esc(l.id)}" title="${esc(lblName(l))}" style="background:${l.color}"></button>`;
    });
    ll.innerHTML += `<button class="ctx-clear-btn" data-lblbl="">${esc(tr("None"))}</button>`;
  }

  // ==================== ROOTS, FAVORITES & EXPANDABLE OS TREE ====================
  function chevronSvg() {
    if (state.isWindows) {
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 6 15 12 9 18"/></svg>`;
    }
    return `<svg viewBox="0 0 24 24" fill="currentColor"><polygon points="8 5 17 12 8 19"/></svg>`;
  }

  function navSvgIcon(iconKind, isOpen = false) {
    if (iconKind === "folder" || !iconKind) {
      if (state.isWindows) {
        // Cartella giallo-oro Fluent Windows 11
        if (isOpen) {
          return `<svg viewBox="0 0 24 24"><path d="M2 7a2 2 0 0 1 2-2h5l2 2h9a2 2 0 0 1 2 2v1H4.5a2 2 0 0 0-1.9 1.4L2 14V7z" fill="#D99B16"/><path d="M3.2 10.5A1.5 1.5 0 0 1 4.6 9.5h16.8a1.2 1.2 0 0 1 1.15 1.55l-1.9 7.1A2 2 0 0 1 18.7 19.5H4.2a2 2 0 0 1-1.95-1.55L3.2 10.5z" fill="#F8C845"/></svg>`;
        }
        return `<svg viewBox="0 0 24 24"><path d="M2.5 6.5A2 2 0 0 1 4.5 4.5h4.7l2 2h8.3a2 2 0 0 1 2 2v9.5a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2v-11.5z" fill="#F4C13D"/><path d="M2.5 8.5h19v9.5a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2v-9.5z" fill="#E3A81D" fill-opacity="0.32"/></svg>`;
      }
      // Cartella azzurro Finder macOS
      if (isOpen) {
        return `<svg viewBox="0 0 24 24"><path d="M2 7a2 2 0 0 1 2-2h5l2 2h9a2 2 0 0 1 2 2v1H4.5a2 2 0 0 0-1.9 1.4L2 14V7z" fill="#2388E6"/><path d="M3.2 10.5A1.5 1.5 0 0 1 4.6 9.5h16.8a1.2 1.2 0 0 1 1.15 1.55l-1.9 7.1A2 2 0 0 1 18.7 19.5H4.2a2 2 0 0 1-1.95-1.55L3.2 10.5z" fill="#5BC0FF"/></svg>`;
      }
      return `<svg viewBox="0 0 24 24"><path d="M2.5 6.5A2 2 0 0 1 4.5 4.5h4.7l2 2h8.3a2 2 0 0 1 2 2v9.5a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2v-11.5z" fill="#4DB8FF"/><path d="M2.5 9h19v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2V9z" fill="#1C8CEB" fill-opacity="0.32"/></svg>`;
    }

    const stroke = state.isWindows ? "var(--accent)" : "#4DB8FF";
    if (iconKind === "disk") {
      return `<svg viewBox="0 0 24 24" fill="none" stroke="${stroke}" stroke-width="1.8"><rect x="3" y="5" width="18" height="14" rx="2.5"/><line x1="3" y1="14" x2="21" y2="14"/><circle cx="7.5" cy="16.8" r="1" fill="${stroke}"/></svg>`;
    }
    if (iconKind === "removable") {
      return `<svg viewBox="0 0 24 24" fill="none" stroke="#10B981" stroke-width="1.8"><rect x="5" y="4" width="14" height="16" rx="2"/><line x1="9" y1="9" x2="15" y2="9"/><circle cx="12" cy="16" r="1.2" fill="#10B981"/></svg>`;
    }
    if (iconKind === "network") {
      return `<svg viewBox="0 0 24 24" fill="none" stroke="#A855F7" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>`;
    }
    if (iconKind === "fav") {
      return `<svg viewBox="0 0 24 24" fill="#FBBF24" stroke="#FBBF24" stroke-width="1.5"><polygon points="12 3 14.9 8.8 21.2 9.7 16.6 14.1 17.7 20.4 12 17.4 6.3 20.4 7.4 14.1 2.8 9.7 9.1 8.8 12 3"/></svg>`;
    }
    if (iconKind === "desktop") {
      return `<svg viewBox="0 0 24 24" fill="none" stroke="${stroke}" stroke-width="1.8"><rect x="3" y="4" width="18" height="12" rx="2"/><line x1="8" y1="20" x2="16" y2="20"/><line x1="12" y1="16" x2="12" y2="20"/></svg>`;
    }
    if (iconKind === "pictures") {
      return `<svg viewBox="0 0 24 24" fill="none" stroke="${stroke}" stroke-width="1.8"><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="M21 16l-5-5-8 8"/></svg>`;
    }
    if (iconKind === "video") {
      return `<svg viewBox="0 0 24 24" fill="none" stroke="${stroke}" stroke-width="1.8"><rect x="3" y="5" width="18" height="14" rx="2.5"/><polygon points="10 9 16 12 10 15" fill="${stroke}"/></svg>`;
    }
    if (iconKind === "documents") {
      return `<svg viewBox="0 0 24 24" fill="none" stroke="${stroke}" stroke-width="1.8"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`;
    }
    if (iconKind === "downloads") {
      return `<svg viewBox="0 0 24 24" fill="none" stroke="${stroke}" stroke-width="1.8"><path d="M12 3v12m0 0-4-4m4 4 4-4"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>`;
    }
    if (iconKind === "home") {
      return `<svg viewBox="0 0 24 24" fill="none" stroke="${stroke}" stroke-width="1.8"><path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/></svg>`;
    }
    return navSvgIcon("folder", isOpen);
  }

  function normPathKey(p) {
    const s = String(p || "").trim();
    if (!s) return "";
    if (state.isWindows) return s.replace(/[\\/]+$/, (m, off) => (off <= 2 ? m : "")).toLowerCase();
    return s.length > 1 ? s.replace(/\/+$/, "") : s;
  }

  async function loadRoots() {
    state.roots = await apiGet("/api/roots");
    renderSidebarRoots();
  }

  async function ensureTreeLoaded(folderPath, force = false) {
    const key = normPathKey(folderPath);
    if (!key) return [];
    if (!force && state.expandedTree.has(key)) {
      return state.expandedTree.get(key) || [];
    }
    state.loadingTree.add(key);
    try {
      const resp = await apiGet(`/api/tree?path=${encodeURIComponent(folderPath)}&hidden=${state.showHidden ? 1 : 0}`);
      const kids = resp.folders || [];
      state.expandedTree.set(key, kids);
      return kids;
    } catch (_) {
      state.expandedTree.set(key, []);
      return [];
    } finally {
      state.loadingTree.delete(key);
    }
  }

  async function toggleTreeNode(folderPath) {
    const key = normPathKey(folderPath);
    if (state.expandedTree.has(key)) {
      state.expandedTree.delete(key);
      renderSidebarRoots();
      return;
    }
    await ensureTreeLoaded(folderPath, true);
    renderSidebarRoots();
  }

  function ancestorPathsOf(fullPath) {
    const p = String(fullPath || "").trim();
    if (!p) return [];
    const out = [];
    if (p.startsWith("\\\\")) {
      const parts = p.replace(/^\\+/, "").split("\\").filter(Boolean);
      if (parts.length >= 2) {
        let acc = `\\\\${parts[0]}\\${parts[1]}`;
        out.push(acc);
        for (let i = 2; i < parts.length; i++) {
          acc += "\\" + parts[i];
          out.push(acc);
        }
      }
      return out;
    }
    if (/^[A-Za-z]:[\\/]/.test(p)) {
      const parts = p.split(/[\\/]+/).filter(Boolean);
      let acc = parts[0] + "\\";
      out.push(acc);
      for (let i = 1; i < parts.length; i++) {
        acc = acc.endsWith("\\") ? acc + parts[i] : acc + "\\" + parts[i];
        out.push(acc);
      }
      return out;
    }
    if (p.startsWith("/")) {
      const parts = p.split("/").filter(Boolean);
      // Su macOS i volumi montati partono da /Volumes/<Nome>
      let startIdx = 0;
      let acc = "";
      if (parts[0] === "Volumes" && parts.length >= 2) {
        acc = "/Volumes/" + parts[1];
        out.push(acc);
        startIdx = 2;
      } else {
        out.push("/");
      }
      for (let i = startIdx; i < parts.length; i++) {
        acc += "/" + parts[i];
        out.push(acc);
      }
      return out;
    }
    return [p];
  }

  function syncTreeActiveHighlight() {
    const curKey = normPathKey(state.currentPath);
    $$("#ltab-folders .tree-row").forEach((row) => {
      row.classList.toggle("active", normPathKey(row.dataset.tpath) === curKey);
    });
    updateFavoriteStar();
  }

  async function revealPathInSidebarTree(targetPath) {
    if (!targetPath) return;
    // Passa automaticamente alla scheda Cartelle nella barra sinistra
    $$(".left-tab").forEach((x) => x.classList.toggle("active", x.dataset.ltab === "folders"));
    $$(".left-tab-pane").forEach((p) => p.classList.toggle("active", p.id === "ltab-folders"));

    const chain = ancestorPathsOf(targetPath);
    // Espandi tutti i genitori lungo il percorso richiesto (solo su richiesta esplicita!)
    for (let i = 0; i < chain.length - 1; i++) {
      await ensureTreeLoaded(chain[i], false);
    }
    renderSidebarRoots();
    const tKey = normPathKey(targetPath);
    const matchRow = $$("#ltab-folders .tree-row").find((r) => normPathKey(r.dataset.tpath) === tKey);
    if (matchRow) {
      matchRow.scrollIntoView({ block: "center", behavior: "smooth" });
      matchRow.classList.add("active");
    }
  }

  function patchTreeRowDot(targetPath, saved) {
    const key = normPathKey(targetPath);
    const lblObj = saved.label ? state.labelById[saved.label] : null;
    $$("#ltab-folders .tree-row").forEach((row) => {
      if (normPathKey(row.dataset.tpath) !== key) return;
      let dot = row.querySelector(".color-dot");
      if (lblObj) {
        if (!dot) {
          dot = document.createElement("span");
          dot.className = "color-dot";
          const delBtn = row.querySelector(".nav-del");
          if (delBtn) row.insertBefore(dot, delBtn);
          else row.appendChild(dot);
        }
        dot.style.background = lblObj.color;
        dot.title = lblObj.name;
      } else if (dot) {
        dot.remove();
      }
    });
  }

  function renderTreeBranch(node, container, options = {}) {
    const { removable = false, iconOverride = null, expandable = true } = options;
    const key = normPathKey(node.path);
    const expanded = expandable && state.expandedTree.has(key);
    const active = key === normPathKey(state.currentPath);
    const hasKids = node.hasChildren !== false;
    const lblObj = node.label ? state.labelById[node.label] : null;
    const iconType = iconOverride || node.icon || node.type || "folder";

    const wrap = document.createElement("div");
    wrap.className = "tree-node";

    const row = document.createElement("div");
    row.className = "tree-row" + (active ? " active" : "");
    row.dataset.tpath = node.path;
    row.innerHTML = `
      <span class="tree-caret ${expanded ? "expanded" : ""} ${!expandable || !hasKids ? "leaf" : ""}" title="${expanded ? "Comprimi" : "Espandi sottocartelle"}">${chevronSvg()}</span>
      <span class="tree-icon">${navSvgIcon(iconType, expanded)}</span>
      <span class="tree-name" title="${esc(node.path)}">${esc(node.name)}</span>
      ${lblObj ? `<span class="color-dot" title="${esc(lblObj.name)}" style="background:${lblObj.color}"></span>` : ""}
      ${removable ? `<button class="nav-del" title="Rimuovi dai Preferiti">×</button>` : ""}`;

    const caret = row.querySelector(".tree-caret");
    if (expandable && hasKids) {
      caret.onclick = async (e) => {
        e.stopPropagation();
        await toggleTreeNode(node.path);
      };
    }

    row.onclick = async (e) => {
      if (e.target.closest(".nav-del")) {
        e.stopPropagation();
        await removeFavorite(node.path);
        return;
      }
      await navigateTo(node.path, true);
    };

    row.ondblclick = async (e) => {
      e.stopPropagation();
      if (expandable && hasKids) await toggleTreeNode(node.path);
    };

    row.oncontextmenu = (e) => {
      e.preventDefault();
      e.stopPropagation();
      state.ctxOverrideTargets = [node.path];
      state.ctxTargetDir = node.path;
      state.ctxIsBackground = false;
      showContextMenu(e.clientX, e.clientY, { path: node.path, name: node.name, isDir: true });
    };

    // Drag & Drop stile Finder / Esplora file: trascina file selezionati su qualsiasi cartella della barra sinistra!
    let expandHoverTimer = null;
    row.addEventListener("dragover", (e) => {
      const hasDrag = state.dragPaths.length > 0 || (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("application/x-bagbridge-paths"));
      if (!hasDrag) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = e.altKey ? "copy" : "move";
      row.classList.add("drop-target-hover");
      if (expandable && hasKids && !expanded && !expandHoverTimer) {
        expandHoverTimer = setTimeout(async () => {
          expandHoverTimer = null;
          await ensureTreeLoaded(node.path, false);
          renderSidebarRoots();
        }, 650);
      }
    });
    row.addEventListener("dragleave", () => {
      row.classList.remove("drop-target-hover");
      if (expandHoverTimer) { clearTimeout(expandHoverTimer); expandHoverTimer = null; }
    });
    row.addEventListener("drop", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      row.classList.remove("drop-target-hover");
      if (expandHoverTimer) { clearTimeout(expandHoverTimer); expandHoverTimer = null; }
      let paths = state.dragPaths.length ? [...state.dragPaths] : [];
      if (!paths.length && e.dataTransfer) {
        try { paths = JSON.parse(e.dataTransfer.getData("application/x-bagbridge-paths") || "[]"); } catch (_) {}
      }
      state.dragPaths = [];
      if (paths.length) {
        await executeFileTransfer(e.altKey ? "copy" : "move", paths, node.path);
      }
    });

    wrap.appendChild(row);

    if (expanded) {
      const chBox = document.createElement("div");
      chBox.className = "tree-children";
      const children = state.expandedTree.get(key) || [];
      if (children.length === 0) {
        chBox.innerHTML = `<div class="tree-empty-hint">Nessuna sottocartella</div>`;
      } else {
        children.forEach((c) => renderTreeBranch(c, chBox, { expandable: true, iconOverride: "folder" }));
      }
      wrap.appendChild(chBox);
    }

    container.appendChild(wrap);
  }

  function renderSidebarRoots() {
    const quickBox = $("#quick-tree");
    const drivesBox = $("#folder-tree");
    const netBox = $("#network-tree");
    quickBox.innerHTML = "";
    drivesBox.innerHTML = "";
    netBox.innerHTML = "";

    const localFavs = (state.roots.favorites || []).filter((f) => f.type !== "network");
    const netFavs = (state.roots.favorites || []).filter((f) => f.type === "network");

    // 1. Accesso rapido (Windows) / Preferiti (macOS) — anche espandibili verso il basso!
    (state.roots.quick || []).forEach((q) => {
      renderTreeBranch(q, quickBox, { expandable: true, iconOverride: q.icon || "folder" });
    });
    localFavs.forEach((f) => {
      renderTreeBranch(f, quickBox, { expandable: true, removable: true, iconOverride: "fav" });
    });

    // 2. Questo PC (Windows) / Questo Mac (macOS) — volumi collegati sempre visibili ed espandibili
    (state.roots.drives || []).forEach((d) => {
      renderTreeBranch(d, drivesBox, { expandable: true, iconOverride: d.type || "disk" });
    });

    // 3. Rete (percorsi UNC / SMB salvati)
    const netSec = $("#sec-network");
    if (netFavs.length > 0) {
      netSec.style.display = "flex";
      netFavs.forEach((nf) => {
        renderTreeBranch(nf, netBox, { expandable: true, removable: true, iconOverride: "network" });
      });
    } else {
      netSec.style.display = "flex";
      const netExample = state.isWindows ? "\\\\NAS\\Foto" : "/Volumes/NAS";
      netBox.innerHTML = `<div class="tree-empty-hint">Usa «+ Rete» per aggiungere un NAS (es. ${netExample})</div>`;
    }

    updateFavoriteStar();
  }

  function updateTreeNodeMetadataCache(targetPath, saved) {
    const key = normPathKey(targetPath);
    state.expandedTree.forEach((list) => {
      list.forEach((n) => {
        if (normPathKey(n.path) === key) {
          n.label = saved.label || "";
          n.rating = saved.rating || 0;
        }
      });
    });
  }

  function updateFavoriteStar() {
    const isFav = (state.roots.favorites || []).some((f) => normPathKey(f.path) === normPathKey(state.currentPath));
    const btn = $("#btn-star-fav");
    btn.textContent = isFav ? "★" : "☆";
    btn.classList.toggle("starred", isFav);
  }

  async function removeFavorite(p) {
    const r = await apiPost("/api/favorites/remove", { path: p });
    if (r.ok) {
      state.roots.favorites = r.favorites || [];
      renderSidebarRoots();
      showToast("Rimosso dai Preferiti");
    }
  }

  // ==================== NAVIGATION ====================
  async function navigateTo(targetPath, pushHistory = true, opts = {}) {
    const noSave = opts.noSaveLast ? "&noSaveLast=1" : "";
    const resp = await apiGet(`/api/browse?path=${encodeURIComponent(targetPath || "")}&hidden=${state.showHidden ? 1 : 0}${noSave}`);
    if (!resp.ok) {
      const mainDrive = state.mainSystemDrive || (state.isWindows ? "C:\\" : "/");
      const isAlreadyMain = normPathKey(targetPath) === normPathKey(mainDrive);
      if (!isAlreadyMain && !opts._fromFallback) {
        if (normPathKey(targetPath) === normPathKey(state.resumeLastPath)) {
          state.resumeLastPath = "";
          updateResumeButton();
        }
        showToast("Disco esterno scollegato o cartella non più disponibile — ritorno al disco principale", 3400);
        await loadRoots();
        return navigateTo(mainDrive, true, { noSaveLast: true, _fromFallback: true });
      }
      showToast(resp.error || "Impossibile aprire la cartella");
      return;
    }
    state.currentPath = resp.path;
    state.parentPath = resp.parent || "";
    state.folderMeta = resp.folderMeta || { rating: 0, label: "", tags: [], notes: "" };
    state.items = resp.items || [];
    state.itemByPath.clear();
    state.items.forEach((it) => state.itemByPath.set(normPathKey(it.path), it));
    state.selectedPaths.clear();
    state.lastClickedIndex = -1;
    state.inspectorPreviewPath = "";

    if (pushHistory) {
      state.historyStack = state.historyStack.slice(0, state.historyIdx + 1);
      if (state.historyStack[state.historyStack.length - 1] !== state.currentPath) {
        state.historyStack.push(state.currentPath);
        state.historyIdx = state.historyStack.length - 1;
      }
    }
    updateNavButtons();
    updateResumeButton();
    renderBreadcrumbs(resp.breadcrumbs || []);
    state.exifByPath.clear();
    applyFiltersAndRender();
    renderInspector(true);
    // NON espandere automaticamente la barra laterale sinistra: aggiorna solo l'evidenziazione dei nodi già aperti!
    syncTreeActiveHighlight();
    // Indicizza i metadati EXIF in background (non blocca l'apertura della cartella!)
    loadFolderExifIndex(state.currentPath);
    if (resp.previewsQueued > 0) {
      window.BagBridgeDevelop?.watchPreviewQueue?.();
    }
    // Se la cartella contiene regolazioni di sessione (BagBridge/Settings/) senza miniature renderizzate
    // (es. cartella spostata da un altro computer), applica e renderizza automaticamente le modifiche in GPU!
    const pendingSessionThumbs = (state.items || [])
      .filter((it) => !it.isDir && it.needsThumbRender)
      .map((it) => it.path);
    if (pendingSessionThumbs.length > 0) {
      showToast(`Sessione rilevata (${resp.sessionAdjustmentsCount || pendingSessionThumbs.length} foto): applicazione regolazioni…`, 2400);
      window.BagBridgeDevelop?.renderPendingSessionThumbs?.(pendingSessionThumbs);
    }
  }

  async function loadFolderExifIndex(folderPath) {
    const seq = ++state.exifIndexSeq;
    const hasMedia = (state.items || []).some((it) => !it.isDir && (it.kind === "image" || it.kind === "raw" || it.kind === "hdr"));
    if (!folderPath || !hasMedia) {
      state.exifLoading = false;
      renderFiltersPanel();
      return;
    }
    state.exifLoading = true;
    renderFiltersPanel();
    try {
      const r = await apiGet(`/api/folder/exif-index?path=${encodeURIComponent(folderPath)}&hidden=${state.showHidden ? 1 : 0}`);
      if (seq !== state.exifIndexSeq) return;
      state.exifByPath.clear();
      if (r.ok && r.exifByPath) {
        Object.entries(r.exifByPath).forEach(([p, ex]) => {
          state.exifByPath.set(normPathKey(p), ex);
        });
      }
    } catch (_) {
      // ignora errori non fatali
    } finally {
      if (seq === state.exifIndexSeq) {
        state.exifLoading = false;
        applyFiltersAndRender();
      }
    }
  }

  function updateNavButtons() {
    $("#btn-back").disabled = state.historyIdx <= 0;
    $("#btn-fwd").disabled = state.historyIdx >= state.historyStack.length - 1;
    $("#btn-up").disabled = !state.parentPath;
  }

  function renderBreadcrumbs(crumbs) {
    state.lastBreadcrumbs = crumbs || [];
    const box = $("#breadcrumbs");
    box.innerHTML = "";
    state.lastBreadcrumbs.forEach((c, idx) => {
      if (idx > 0) {
        const sep = document.createElement("span");
        sep.className = "crumb-sep";
        sep.textContent = "›";
        box.appendChild(sep);
      }
      const b = document.createElement("button");
      b.className = "crumb";
      b.textContent = /^(This Mac|Questo Mac|This PC|Questo PC)$/.test(c.name || "") ? tr(c.name) : c.name;
      b.onclick = () => navigateTo(c.path, true);
      box.appendChild(b);
    });
    box.scrollLeft = box.scrollWidth;
  }

  // ==================== FILTERS & SORTING (CON RICERCA AVANZATA METADATI EXIF) ====================
  function emptyFilters() {
    return {
      rating: null, label: null, kind: null, tag: null,
      ext: null, camera: null, lens: null, focal: null, focalMin: null, focalMax: null,
      aperture: null, resolution: null, yearMonth: null, dateFrom: null, dateTo: null,
    };
  }

  function getItemExif(it) {
    if (!it || it.isDir) return null;
    return state.exifByPath.get(normPathKey(it.path)) || null;
  }

  function renderFiltersPanel() {
    const box = $("#filters-body");
    const activeCount = Object.values(state.filters).filter((v) => v !== null && v !== "").length;
    const hasFilter = activeCount > 0;
    $("#btn-clear-filters").style.display = hasFilter ? "inline-block" : "none";
    const badge = $("#filters-badge");
    if (badge) {
      badge.style.display = hasFilter ? "inline-flex" : "none";
      badge.textContent = String(activeCount);
    }
    const chip = $("#active-filter-chip");
    if (chip) {
      chip.style.display = hasFilter ? "inline-block" : "none";
      chip.textContent = `Filtri attivi (${activeCount}) ×`;
    }

    const ratingCounts = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0, unrated: 0, rejected: 0 };
    const labelCounts = { __none__: 0 };
    const kindCounts = {};
    const tagCounts = {};
    const extCounts = {};
    const camCounts = {};
    const lensCounts = {};
    const focalCounts = {};
    const focalMmMap = {};
    const apCounts = {};
    const apNumMap = {};
    const resCounts = {};
    const resMpMap = {};
    const ymCounts = {};
    let indexedCount = 0;

    state.items.forEach((it) => {
      const r = Number(it.rating || 0);
      if (r === -1) ratingCounts.rejected++;
      else if (r === 0) ratingCounts.unrated++;
      else ratingCounts[r] = (ratingCounts[r] || 0) + 1;

      const lk = it.label || "__none__";
      labelCounts[lk] = (labelCounts[lk] || 0) + 1;

      kindCounts[it.kind] = (kindCounts[it.kind] || 0) + 1;
      (it.tags || []).forEach((tg) => {
        tagCounts[tg] = (tagCounts[tg] || 0) + 1;
      });

      if (!it.isDir) {
        const exExt = String(it.ext || "").toUpperCase();
        if (exExt) extCounts[exExt] = (extCounts[exExt] || 0) + 1;
        const ex = getItemExif(it);
        if (ex) {
          indexedCount++;
          if (ex.camera) camCounts[ex.camera] = (camCounts[ex.camera] || 0) + 1;
          if (ex.lens) lensCounts[ex.lens] = (lensCounts[ex.lens] || 0) + 1;
          if (ex.focal) {
            focalCounts[ex.focal] = (focalCounts[ex.focal] || 0) + 1;
            if (ex.focalMm != null) focalMmMap[ex.focal] = Number(ex.focalMm);
          }
          if (ex.aperture) {
            apCounts[ex.aperture] = (apCounts[ex.aperture] || 0) + 1;
            if (ex.fNumber != null) apNumMap[ex.aperture] = Number(ex.fNumber);
          }
          if (ex.resolution) {
            resCounts[ex.resolution] = (resCounts[ex.resolution] || 0) + 1;
            resMpMap[ex.resolution] = Number(ex.megapixels || 0);
          }
          if (ex.yearMonth) ymCounts[ex.yearMonth] = (ymCounts[ex.yearMonth] || 0) + 1;
        } else if (it.mtimeIso && it.mtimeIso.length >= 7) {
          const ym = it.mtimeIso.slice(0, 7);
          ymCounts[ym] = (ymCounts[ym] || 0) + 1;
        }
      }
    });

    let html = `<div class="filter-group-title">VALUTAZIONI</div>`;
    [5, 4, 3, 2, 1].forEach((n) => {
      if (ratingCounts[n] > 0 || state.filters.rating === n) {
        html += `<div class="filter-row ${state.filters.rating === n ? "active" : ""}" data-frate="${n}">
          <span style="color:var(--star)">${"★".repeat(n)}</span>
          <span class="filter-count">${ratingCounts[n]}</span>
        </div>`;
      }
    });
    if (ratingCounts.rejected > 0 || state.filters.rating === "rejected") {
      html += `<div class="filter-row ${state.filters.rating === "rejected" ? "active" : ""}" data-frate="rejected">
        <span style="color:var(--danger)">✕ Rifiutati</span>
        <span class="filter-count">${ratingCounts.rejected}</span>
      </div>`;
    }
    html += `<div class="filter-row ${state.filters.rating === "unrated" ? "active" : ""}" data-frate="unrated">
      <span>Senza stelle</span><span class="filter-count">${ratingCounts.unrated}</span>
    </div>`;

    html += `<div class="filter-group-title">ETICHETTE COLORE</div>`;
    state.labels.forEach((l) => {
      const cnt = labelCounts[l.id] || 0;
      if (cnt > 0 || state.filters.label === l.id) {
        html += `<div class="filter-row ${state.filters.label === l.id ? "active" : ""}" data-flbl="${esc(l.id)}">
          <span class="color-dot" style="background:${l.color}"></span>
          <span>${esc(lblName(l))}</span>
          <span class="filter-count">${cnt}</span>
        </div>`;
      }
    });
    html += `<div class="filter-row ${state.filters.label === "__none__" ? "active" : ""}" data-flbl="__none__">
      <span class="color-dot" style="background:var(--border)"></span>
      <span>Senza etichetta</span>
      <span class="filter-count">${labelCounts.__none__}</span>
    </div>`;

    // ==================== RICERCA AVANZATA METADATI EXIF ====================
    const extKeys = Object.keys(extCounts).sort((a, b) => (extCounts[b] - extCounts[a]) || a.localeCompare(b));
    const camKeys = Object.keys(camCounts).sort((a, b) => (camCounts[b] - camCounts[a]) || a.localeCompare(b));
    const lensKeys = Object.keys(lensCounts).sort((a, b) => (lensCounts[b] - lensCounts[a]) || a.localeCompare(b));
    const focalKeys = Object.keys(focalCounts).sort((a, b) => (focalMmMap[a] || 0) - (focalMmMap[b] || 0));
    const apKeys = Object.keys(apCounts).sort((a, b) => (apNumMap[a] || 0) - (apNumMap[b] || 0));
    const resKeys = Object.keys(resCounts).sort((a, b) => (resMpMap[b] || 0) - (resMpMap[a] || 0));
    const ymKeys = Object.keys(ymCounts).sort((a, b) => b.localeCompare(a));

    html += `<div class="exif-filter-box">
      <div class="exif-filter-head">
        <span>METADATI EXIF &amp; FOTO</span>
        <span class="exif-idx-pill">${state.exifLoading ? "Indicizzazione…" : `${indexedCount} foto`}</span>
      </div>`;

    if (extKeys.length || state.filters.ext) {
      html += `<div class="exif-f-field"><label>Formato file</label><div class="exif-ext-chips">`;
      extKeys.forEach((exk) => {
        html += `<button class="exif-ext-chip ${state.filters.ext === exk ? "active" : ""}" data-fext="${esc(exk)}">${esc(exk)} (${extCounts[exk]})</button>`;
      });
      html += `</div></div>`;
    }

    html += `<div class="exif-f-field">
      <label>Fotocamera</label>
      <select id="f-exif-camera" class="sel-sm ${state.filters.camera ? "active-f" : ""}">
        <option value="">Tutte le fotocamere (${camKeys.length})</option>
        ${camKeys.map((c) => `<option value="${esc(c)}" ${state.filters.camera === c ? "selected" : ""}>${esc(c)} (${camCounts[c]})</option>`).join("")}
      </select>
    </div>`;

    html += `<div class="exif-f-field">
      <label>Obiettivo</label>
      <select id="f-exif-lens" class="sel-sm ${state.filters.lens ? "active-f" : ""}">
        <option value="">Tutti gli obiettivi (${lensKeys.length})</option>
        ${lensKeys.map((l) => `<option value="${esc(l)}" ${state.filters.lens === l ? "selected" : ""}>${esc(l)} (${lensCounts[l]})</option>`).join("")}
      </select>
    </div>`;

    html += `<div class="exif-f-field">
      <label>Focale (mm)</label>
      <select id="f-exif-focal" class="sel-sm ${state.filters.focal ? "active-f" : ""}">
        <option value="">Tutte le focali (${focalKeys.length})</option>
        ${focalKeys.map((f) => `<option value="${esc(f)}" ${state.filters.focal === f ? "selected" : ""}>${esc(f)} (${focalCounts[f]})</option>`).join("")}
      </select>
      <div class="exif-range-row">
        <input type="number" id="f-exif-fmin" class="exif-inp ${state.filters.focalMin != null ? "active-f" : ""}" placeholder="Min mm" min="1" max="2000" value="${state.filters.focalMin != null ? state.filters.focalMin : ""}">
        <input type="number" id="f-exif-fmax" class="exif-inp ${state.filters.focalMax != null ? "active-f" : ""}" placeholder="Max mm" min="1" max="2000" value="${state.filters.focalMax != null ? state.filters.focalMax : ""}">
      </div>
    </div>`;

    html += `<div class="exif-f-field">
      <label>Diaframma</label>
      <select id="f-exif-aperture" class="sel-sm ${state.filters.aperture ? "active-f" : ""}">
        <option value="">Tutti i diaframmi (${apKeys.length})</option>
        ${apKeys.map((a) => `<option value="${esc(a)}" ${state.filters.aperture === a ? "selected" : ""}>${esc(a)} (${apCounts[a]})</option>`).join("")}
      </select>
    </div>`;

    html += `<div class="exif-f-field">
      <label>Risoluzione</label>
      <select id="f-exif-resolution" class="sel-sm ${state.filters.resolution ? "active-f" : ""}">
        <option value="">Tutte le risoluzioni</option>
        <optgroup label="Fasce Megapixel">
          <option value="mp:0-12" ${state.filters.resolution === "mp:0-12" ? "selected" : ""}>Fino a 12 MP (Web / Bassa)</option>
          <option value="mp:12-24" ${state.filters.resolution === "mp:12-24" ? "selected" : ""}>12 – 24 MP (Standard)</option>
          <option value="mp:24-45" ${state.filters.resolution === "mp:24-45" ? "selected" : ""}>24 – 45 MP (Alta · D810 / A7R / X-H2)</option>
          <option value="mp:45-999" ${state.filters.resolution === "mp:45-999" ? "selected" : ""}>Oltre 45 MP (Ultra · 5DS R / Medium)</option>
        </optgroup>
        ${resKeys.length ? `<optgroup label="Risoluzione esatta">${resKeys.map((r) => `<option value="${esc(r)}" ${state.filters.resolution === r ? "selected" : ""}>${esc(r)} · ${resMpMap[r].toFixed(1)} MP (${resCounts[r]})</option>`).join("")}</optgroup>` : ""}
      </select>
    </div>`;

    html += `<div class="exif-f-field">
      <label>Data scatto / file</label>
      <select id="f-exif-ym" class="sel-sm ${state.filters.yearMonth ? "active-f" : ""}">
        <option value="">Tutte le date</option>
        ${ymKeys.map((ym) => `<option value="${esc(ym)}" ${state.filters.yearMonth === ym ? "selected" : ""}>${esc(ym)} (${ymCounts[ym]})</option>`).join("")}
      </select>
      <div class="exif-range-row">
        <input type="date" id="f-exif-dfrom" class="exif-inp ${state.filters.dateFrom ? "active-f" : ""}" title="Data da" value="${esc(state.filters.dateFrom || "")}">
        <input type="date" id="f-exif-dto" class="exif-inp ${state.filters.dateTo ? "active-f" : ""}" title="Data a" value="${esc(state.filters.dateTo || "")}">
      </div>
    </div>`;
    html += `</div>`;

    const kindNames = {
      folder: "Cartelle",
      image: "Immagini Raster",
      raw: "Fotografie RAW",
      hdr: "HDR / EXR",
      video: "Video",
      audio: "Audio",
      pdf: "PDF",
      model3d: "Modelli 3D",
      other: "Altri file",
    };
    html += `<div class="filter-group-title">TIPO DI FILE</div>`;
    Object.keys(kindNames).forEach((k) => {
      if ((kindCounts[k] || 0) > 0 || state.filters.kind === k) {
        html += `<div class="filter-row ${state.filters.kind === k ? "active" : ""}" data-fkind="${k}">
          <span>${kindNames[k]}</span>
          <span class="filter-count">${kindCounts[k] || 0}</span>
        </div>`;
      }
    });

    const tagKeys = Object.keys(tagCounts).sort((a, b) => a.localeCompare(b));
    if (tagKeys.length) {
      html += `<div class="filter-group-title">PAROLE CHIAVE</div>`;
      tagKeys.forEach((tg) => {
        html += `<div class="filter-row ${state.filters.tag === tg ? "active" : ""}" data-ftag="${esc(tg)}">
          <span># ${esc(tg)}</span>
          <span class="filter-count">${tagCounts[tg]}</span>
        </div>`;
      });
    }

    box.innerHTML = html;
    if (window.BB_I18N) window.BB_I18N.translateSubtree(box);
    $$("[data-frate]", box).forEach((el) => {
      el.onclick = () => {
        const v = el.dataset.frate === "unrated" || el.dataset.frate === "rejected" ? el.dataset.frate : Number(el.dataset.frate);
        state.filters.rating = state.filters.rating === v ? null : v;
        applyFiltersAndRender();
      };
    });
    $$("[data-flbl]", box).forEach((el) => {
      el.onclick = () => {
        const v = el.dataset.flbl;
        state.filters.label = state.filters.label === v ? null : v;
        applyFiltersAndRender();
      };
    });
    $$("[data-fkind]", box).forEach((el) => {
      el.onclick = () => {
        const v = el.dataset.fkind;
        state.filters.kind = state.filters.kind === v ? null : v;
        applyFiltersAndRender();
      };
    });
    $$("[data-ftag]", box).forEach((el) => {
      el.onclick = () => {
        const v = el.dataset.ftag;
        state.filters.tag = state.filters.tag === v ? null : v;
        applyFiltersAndRender();
      };
    });
    $$("[data-fext]", box).forEach((el) => {
      el.onclick = () => {
        const v = el.dataset.fext;
        state.filters.ext = state.filters.ext === v ? null : v;
        applyFiltersAndRender();
      };
    });
    const bindSel = (id, prop) => {
      const s = $(id, box);
      if (s) s.onchange = () => { state.filters[prop] = s.value || null; applyFiltersAndRender(); };
    };
    bindSel("#f-exif-camera", "camera");
    bindSel("#f-exif-lens", "lens");
    bindSel("#f-exif-focal", "focal");
    bindSel("#f-exif-aperture", "aperture");
    bindSel("#f-exif-resolution", "resolution");
    bindSel("#f-exif-ym", "yearMonth");

    const fmin = $("#f-exif-fmin", box), fmax = $("#f-exif-fmax", box);
    if (fmin) fmin.onchange = () => { state.filters.focalMin = fmin.value !== "" ? Number(fmin.value) : null; applyFiltersAndRender(); };
    if (fmax) fmax.onchange = () => { state.filters.focalMax = fmax.value !== "" ? Number(fmax.value) : null; applyFiltersAndRender(); };
    const dfrom = $("#f-exif-dfrom", box), dto = $("#f-exif-dto", box);
    if (dfrom) dfrom.onchange = () => { state.filters.dateFrom = dfrom.value || null; applyFiltersAndRender(); };
    if (dto) dto.onchange = () => { state.filters.dateTo = dto.value || null; applyFiltersAndRender(); };
  }

  function applyFiltersAndRender() {
    renderFiltersPanel();
    const q = state.searchQuery.trim().toLowerCase();
    const f = state.filters;

    let list = state.items.filter((it) => {
      const ex = getItemExif(it);
      if (q) {
        const exHay = ex ? `${ex.camera} ${ex.lens} ${ex.focal} ${ex.aperture} ${ex.resolution} ${ex.dateTaken} ${ex.ext}` : "";
        const hay = `${it.name} ${(it.tags || []).join(" ")} ${it.notes || ""} ${it.label || ""} ${it.ext || ""} ${exHay}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (f.rating !== null) {
        const r = Number(it.rating || 0);
        if (f.rating === "unrated" && r !== 0) return false;
        if (f.rating === "rejected" && r !== -1) return false;
        if (typeof f.rating === "number" && r !== f.rating) return false;
      }
      if (f.label !== null) {
        if (f.label === "__none__" && it.label) return false;
        if (f.label !== "__none__" && it.label !== f.label) return false;
      }
      if (f.kind !== null && it.kind !== f.kind) return false;
      if (f.tag !== null && !(it.tags || []).includes(f.tag)) return false;

      // Filtri avanzati Metadati EXIF
      if (f.ext !== null) {
        if (it.isDir || String(it.ext || "").toUpperCase() !== f.ext) return false;
      }
      if (f.camera !== null) {
        if (!ex || ex.camera !== f.camera) return false;
      }
      if (f.lens !== null) {
        if (!ex || ex.lens !== f.lens) return false;
      }
      if (f.focal !== null) {
        if (!ex || ex.focal !== f.focal) return false;
      }
      if (f.focalMin !== null || f.focalMax !== null) {
        if (!ex || ex.focalMm == null) return false;
        if (f.focalMin !== null && Number(ex.focalMm) < f.focalMin) return false;
        if (f.focalMax !== null && Number(ex.focalMm) > f.focalMax) return false;
      }
      if (f.aperture !== null) {
        if (!ex || ex.aperture !== f.aperture) return false;
      }
      if (f.resolution !== null) {
        if (!ex) return false;
        if (f.resolution.startsWith("mp:")) {
          const [lo, hi] = f.resolution.slice(3).split("-").map(Number);
          const mp = Number(ex.megapixels || 0);
          if (!(mp > 0 && mp >= lo && mp < hi)) return false;
        } else if (ex.resolution !== f.resolution) {
          return false;
        }
      }
      if (f.yearMonth !== null || f.dateFrom !== null || f.dateTo !== null) {
        const day = (ex && ex.dateTaken) || (it.mtimeIso ? it.mtimeIso.slice(0, 10) : "");
        if (!day) return false;
        if (f.yearMonth !== null && !day.startsWith(f.yearMonth)) return false;
        if (f.dateFrom !== null && day < f.dateFrom) return false;
        if (f.dateTo !== null && day > f.dateTo) return false;
      }
      return true;
    });

    const dir = state.sortAsc ? 1 : -1;
    list.sort((a, b) => {
      // Cartelle sempre prima quando si ordina per nome o tipo
      if ((state.sortBy === "name" || state.sortBy === "kind") && a.isDir !== b.isDir) {
        return a.isDir ? -1 : 1;
      }
      if (state.sortBy === "mtime") return (a.mtime - b.mtime) * dir;
      if (state.sortBy === "size") return (a.size - b.size) * dir;
      if (state.sortBy === "rating") return ((a.rating || 0) - (b.rating || 0)) * dir || a.name.localeCompare(b.name);
      if (state.sortBy === "label") return (a.label || "zzz").localeCompare(b.label || "zzz") * dir || a.name.localeCompare(b.name);
      if (state.sortBy === "kind") return a.kind.localeCompare(b.kind) * dir || a.name.localeCompare(b.name);
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) * dir;
    });

    state.filtered = list;
    const selCount = state.selectedPaths.size;
    $("#folder-stats").textContent =
      `${list.length} elementi` +
      (list.length !== state.items.length ? ` (su ${state.items.length})` : "") +
      (selCount > 0 ? ` · ${selCount} selezionati` : "");

    renderItemsGrid();
    updateFilmstripStage();
  }

  function svgFallbackForKind(kind, labelColor) {
    if (kind === "folder") {
      const fill = labelColor || "#0A84FF";
      return `<svg viewBox="0 0 24 24" fill="${fill}" fill-opacity="0.24" stroke="${fill}" stroke-width="1.6"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/></svg>`;
    }
    if (kind === "video") return `<svg viewBox="0 0 24 24" fill="none" stroke="#A855F7" stroke-width="1.7"><rect x="3" y="5" width="18" height="14" rx="2.5"/><polygon points="10 9 16 12 10 15" fill="#A855F7"/></svg>`;
    if (kind === "audio") return `<svg viewBox="0 0 24 24" fill="none" stroke="#10B981" stroke-width="1.7"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`;
    if (kind === "pdf") return `<svg viewBox="0 0 24 24" fill="none" stroke="#EF4444" stroke-width="1.7"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`;
    if (kind === "model3d") return `<svg viewBox="0 0 24 24" fill="none" stroke="#38BDF8" stroke-width="1.7"><polygon points="12 2 21 7 21 17 12 22 3 17 3 7 12 2"/><polyline points="3 7 12 12 21 7"/><line x1="12" y1="12" x2="12" y2="22"/></svg>`;
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`;
  }

  function renderExplorerExtButton(extInfo) {
    const btn = $("#btn-explorer-ext");
    if (!btn) return;
    if (!extInfo || !extInfo.supported) {
      btn.style.display = "none";
      return;
    }
    btn.style.display = "inline-flex";
    const inst = Boolean(extInfo.installed);
    btn.classList.toggle("installed", inst);
    btn.textContent = inst
      ? "Menu Esplora ✓"
      : extInfo.legacyInstalled
      ? "Aggiorna Menu Esplora"
      : "+ Menu Esplora Risorse";
  }

  function buildCardStarsHtml(rating) {
    if (rating === -1) return `<span class="card-reject-badge">✕ Rifiutato</span>`;
    let html = "";
    for (let s = 1; s <= 5; s++) {
      html += `<button class="card-star ${s <= (rating || 0) ? "on" : ""}" data-qrate="${s}" title="${s} stelle">★</button>`;
    }
    return html;
  }

  function patchCardDom(it, refreshFolderIcon = false) {
    const card = state.cardByPath.get(normPathKey(it.path));
    if (!card) return;
    const isList = state.viewMode === "list";
    const lblObj = it.label ? state.labelById[it.label] : null;
    card.classList.toggle("rejected", it.rating === -1);

    const nameEl = card.querySelector(".card-name");
    if (nameEl) {
      nameEl.classList.toggle("has-label", Boolean(lblObj));
      if (lblObj) {
        nameEl.style.background = hexToRgba(lblObj.color, state.darkTheme ? 0.28 : 0.2);
        nameEl.style.borderColor = hexToRgba(lblObj.color, 0.72);
      } else {
        nameEl.style.background = "";
        nameEl.style.borderColor = "";
      }
    }

    const starsWrap = card.querySelector(".card-stars");
    if (starsWrap) {
      starsWrap.innerHTML = buildCardStarsHtml(it.rating || 0);
      $$("[data-qrate]", starsWrap).forEach((sb) => {
        sb.onclick = async (e) => {
          e.stopPropagation();
          const newRate = Number(sb.dataset.qrate);
          const finalRate = it.rating === newRate ? 0 : newRate;
          await applyMetadataUpdate([it.path], { rating: finalRate });
        };
      });
    }

    const dotParent = isList ? card.querySelector(".card-bottom-row") : card.querySelector(".card-thumb-box");
    if (dotParent) {
      let dot = dotParent.querySelector(".card-label-dot");
      if (lblObj) {
        if (!dot) {
          dot = document.createElement("span");
          dot.className = "card-label-dot";
          dotParent.appendChild(dot);
        }
        dot.style.background = lblObj.color;
        dot.title = `Etichetta: ${lblObj.name}`;
      } else if (dot) {
        dot.remove();
      }
    }

    if (refreshFolderIcon && it.isDir) {
      const img = card.querySelector("img.card-img-thumb");
      if (img) {
        img.src = sysIconUrl(it.path, isList ? 64 : 128, `${it.label || "0"}_${Date.now()}`);
      }
    }
  }

  function renderItemsGrid() {
    const container = $("#items-container");
    container.className = "items-grid" + (state.viewMode === "filmstrip" ? " mode-filmstrip" : state.viewMode === "list" ? " mode-list" : "");
    container.innerHTML = "";
    state.cardByPath.clear();

    if (!state.filtered.length) {
      container.innerHTML = `<div class="empty-msg">Nessun file o cartella corrisponde ai filtri attuali.</div>`;
      return;
    }

    const isList = state.viewMode === "list";
    const frag = document.createDocumentFragment();
    state.filtered.forEach((it, idx) => {
      const card = document.createElement("div");
      const isSel = state.selectedPaths.has(it.path);
      const isPrimary = isSel && (state.primarySelectedPath === it.path || (state.selectedPaths.size === 1));
      const lblObj = it.label ? state.labelById[it.label] : null;
      card.className = "media-card" + (isSel ? " selected" : "") + (isPrimary ? " primary-selected" : "") + (it.rating === -1 ? " rejected" : "") + (it.isVirtualCopy ? " is-virtual-copy" : "");
      card.dataset.path = it.path;
      card.dataset.idx = String(idx);
      state.cardByPath.set(normPathKey(it.path), card);

      const hasMediaThumb = ["image", "raw", "hdr", "video", "pdf"].includes(it.kind);
      const useSysIcon = !hasMediaThumb;
      const pillText = it.isDir ? "" : (it.ext || it.kind).toUpperCase();
      const starsHtml = buildCardStarsHtml(it.rating || 0);

      // L'etichetta colore interessa SOLO il nome + pallino nell'angolo in alto a destra!
      const nameStyle = lblObj
        ? `background:${hexToRgba(lblObj.color, state.darkTheme ? 0.28 : 0.2)};border-color:${hexToRgba(lblObj.color, 0.72)};`
        : "";
      const dotHtml = lblObj
        ? `<span class="card-label-dot" title="Etichetta: ${esc(lblObj.name)}" style="background:${lblObj.color}"></span>`
        : "";

      const primarySrc = hasMediaThumb
        ? thumbUrl(it.path, isList ? 128 : 720, it.mtimeNs || it.mtime || "", it.devMtime || "")
        : sysIconUrl(it.path, isList ? 64 : 256, it.isDir ? (it.label || "0") : (it.ext || "f"));

      const vcBadgeHtml = it.isVirtualCopy
        ? `<span class="card-vc-badge" title="${esc(tr("Virtual Copy (Sidecar-Only — zero extra disk space)"))}">VC ${esc(it.vcId || "1")}</span>`
        : "";

      card.innerHTML = `
        <div class="card-thumb-box ${useSysIcon ? "sysicon-box" : ""}">
          <div class="card-fallback-icon">${svgFallbackForKind(it.kind, "")}</div>
          <img class="card-img-thumb" loading="lazy" decoding="async" alt="" src="${primarySrc}">
          <span class="card-sel-chk" aria-hidden="true">✓</span>
          ${!isList ? dotHtml : ""}
          ${!isList ? vcBadgeHtml : ""}
          ${pillText ? `<span class="card-ext-pill kind-${esc(it.kind)}">${esc(pillText)}</span>` : ""}
          ${it.hasDevelop ? `<span class="card-dev-badge" title="Sviluppo salvato in BagBridge/Settings/">DEV</span>` : ""}
        </div>
        <div class="card-meta">
          <div class="card-name ${lblObj ? "has-label" : ""}" style="${nameStyle}" title="${esc(it.name)}">${esc(it.name)}</div>
          <div class="card-bottom-row">
            <div class="card-stars">${starsHtml}</div>
            ${isList ? vcBadgeHtml : ""}
            <span class="card-size">${it.isDir ? "" : formatBytes(it.size)}</span>
            ${isList ? dotHtml : ""}
          </div>
        </div>`;

      const img = card.querySelector("img.card-img-thumb");
      const fb = card.querySelector(".card-fallback-icon");
      if (img) {
        img.onload = () => {
          img.classList.add("loaded");
          if (fb) fb.classList.add("hidden");
        };
        img.onerror = () => {
          // Se la miniatura media fallisce (es. file corrotto o formato raro), passa all'icona di sistema OS!
          if (!img.dataset.triedSys && hasMediaThumb) {
            img.dataset.triedSys = "1";
            img.closest(".card-thumb-box")?.classList.add("sysicon-box");
            img.src = sysIconUrl(it.path, isList ? 64 : 128);
          } else {
            img.remove();
          }
        };
      }

      // Click rapido sulle stelline della card
      $$("[data-qrate]", card).forEach((sb) => {
        sb.onclick = async (e) => {
          e.stopPropagation();
          const newRate = Number(sb.dataset.qrate);
          const finalRate = it.rating === newRate ? 0 : newRate;
          await applyMetadataUpdate([it.path], { rating: finalRate });
        };
      });

      card.onclick = (e) => handleCardSelect(it, idx, e);
      card.ondblclick = () => {
        if (it.isDir) navigateTo(it.path, true);
        else openLightbox(it.path);
      };
      card.oncontextmenu = (e) => {
        e.preventDefault();
        e.stopPropagation();
        state.ctxOverrideTargets = null;
        state.ctxTargetDir = it.isDir ? it.path : state.currentPath;
        state.ctxIsBackground = false;
        if (!state.selectedPaths.has(it.path)) {
          state.selectedPaths.clear();
          state.selectedPaths.add(it.path);
          state.lastClickedIndex = idx;
          syncSelectionClasses();
          renderInspector();
        }
        showContextMenu(e.clientX, e.clientY, it);
      };

      // Stato visivo "Tagliato" (Cut pending) + Trascinamento Drag & Drop stile Finder / Esplora risorse!
      if (state.fileClipboard.mode === "cut" && state.fileClipboard.paths.some((p) => normPathKey(p) === normPathKey(it.path))) {
        card.classList.add("cut-pending");
      }
      card.draggable = true;
      card.addEventListener("dragstart", (e) => {
        const dragList = state.selectedPaths.has(it.path)
          ? state.filtered.filter((x) => state.selectedPaths.has(x.path)).map((x) => x.path)
          : [it.path];
        state.dragPaths = dragList;
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = "copyMove";
          e.dataTransfer.setData("application/x-bagbridge-paths", JSON.stringify(dragList));
          e.dataTransfer.setData("text/plain", dragList.join("\n"));
          // Badge drag pulito con conteggio elementi
          const ghost = document.createElement("div");
          ghost.style.cssText = "position:fixed;top:-9999px;left:-9999px;padding:6px 12px;border-radius:8px;background:#0284C7;color:#fff;font:700 12px -apple-system,BlinkMacSystemFont,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,0.5);";
          ghost.textContent = dragList.length > 1 ? `Sposta ${dragList.length} elementi` : it.name;
          document.body.appendChild(ghost);
          try { e.dataTransfer.setDragImage(ghost, 14, 14); } catch (_) {}
          setTimeout(() => ghost.remove(), 0);
        }
      });
      card.addEventListener("dragend", () => {
        state.dragPaths = [];
        $$(".drop-target-hover").forEach((el) => el.classList.remove("drop-target-hover"));
      });
      if (it.isDir) {
        card.addEventListener("dragover", (e) => {
          if (!state.dragPaths.length || state.dragPaths.some((p) => normPathKey(p) === normPathKey(it.path))) return;
          e.preventDefault();
          e.stopPropagation();
          if (e.dataTransfer) e.dataTransfer.dropEffect = e.altKey ? "copy" : "move";
          card.classList.add("drop-target-hover");
        });
        card.addEventListener("dragleave", () => card.classList.remove("drop-target-hover"));
        card.addEventListener("drop", async (e) => {
          e.preventDefault();
          e.stopPropagation();
          card.classList.remove("drop-target-hover");
          const paths = state.dragPaths.length ? [...state.dragPaths] : [];
          state.dragPaths = [];
          if (paths.length) await executeFileTransfer(e.altKey ? "copy" : "move", paths, it.path);
        });
      }

      frag.appendChild(card);
    });
    container.appendChild(frag);
  }

  function handleCardSelect(it, idx, e) {
    if (e.shiftKey && state.lastClickedIndex >= 0) {
      const a = Math.min(state.lastClickedIndex, idx);
      const b = Math.max(state.lastClickedIndex, idx);
      if (!e.ctrlKey && !e.metaKey) state.selectedPaths.clear();
      for (let i = a; i <= b; i++) {
        if (state.filtered[i]) state.selectedPaths.add(state.filtered[i].path);
      }
      state.primarySelectedPath = it.path;
    } else if (e.ctrlKey || e.metaKey) {
      if (state.selectedPaths.has(it.path)) {
        state.selectedPaths.delete(it.path);
        if (state.primarySelectedPath === it.path) {
          state.primarySelectedPath = Array.from(state.selectedPaths)[0] || "";
        }
      } else {
        state.selectedPaths.add(it.path);
        state.primarySelectedPath = it.path;
      }
      state.lastClickedIndex = idx;
    } else {
      state.selectedPaths.clear();
      state.selectedPaths.add(it.path);
      state.primarySelectedPath = it.path;
      state.lastClickedIndex = idx;
    }
    syncSelectionClasses();
    renderInspector();
    updateFilmstripStage();
  }

  function syncSelectionClasses() {
    if (!state.primarySelectedPath || !state.selectedPaths.has(state.primarySelectedPath)) {
      state.primarySelectedPath = Array.from(state.selectedPaths)[0] || "";
    }
    $$(".media-card", $("#items-container")).forEach((el) => {
      const isSel = state.selectedPaths.has(el.dataset.path);
      el.classList.toggle("selected", isSel);
      el.classList.toggle("primary-selected", isSel && el.dataset.path === state.primarySelectedPath);
    });
    const selCount = state.selectedPaths.size;
    $("#folder-stats").textContent =
      `${state.filtered.length} elementi` +
      (state.filtered.length !== state.items.length ? ` (su ${state.items.length})` : "") +
      (selCount > 0 ? ` · ${selCount} selezionati` : "");
  }

  async function createVirtualCopiesForPaths(paths, cloneEdits = true) {
    const clean = (paths || []).filter(Boolean);
    if (!clean.length) return [];
    const r = await apiPost("/api/virtual-copy/create", { paths: clean, cloneEdits });
    if (r.ok && Array.isArray(r.created) && r.created.length) {
      await navigateTo(state.currentPath, false);
      state.selectedPaths.clear();
      r.created.forEach((c) => state.selectedPaths.add(c.path));
      state.primarySelectedPath = r.created[0].path;
      syncSelectionClasses();
      renderInspector();
      const cnt = r.created.length;
      showToast(
        cloneEdits
          ? (cnt > 1 ? tr(`Created ${cnt} Virtual Copies (edits cloned)`) : tr(`Virtual Copy created (${r.created[0].vcLabel})`))
          : (cnt > 1 ? tr(`Created ${cnt} blank Virtual Copies`) : tr(`Blank Virtual Copy created (${r.created[0].vcLabel})`)),
        2600
      );
      return r.created;
    }
    showToast(r.errors?.[0] || r.error || tr("Could not create Virtual Copy"));
    return [];
  }

  async function deleteVirtualCopiesForPaths(paths) {
    const vcOnly = (paths || []).filter((p) => /::vc[A-Za-z0-9_-]+$/.test(String(p || "")));
    if (!vcOnly.length) return [];
    const msg = vcOnly.length > 1
      ? tr(`Delete ${vcOnly.length} Virtual Copies? (Original RAW/photo files on disk will NEVER be touched.)`)
      : tr("Delete this Virtual Copy? (The original file on disk will NOT be touched.)");
    if (!window.confirm(msg)) return [];
    const r = await apiPost("/api/virtual-copy/delete", { paths: vcOnly });
    if (r.ok) {
      await navigateTo(state.currentPath, false);
      showToast(vcOnly.length > 1 ? tr(`Deleted ${vcOnly.length} Virtual Copies`) : tr("Virtual Copy deleted"), 2200);
      return r.deleted || [];
    }
    showToast(r.errors?.[0] || r.error || tr("Error deleting Virtual Copy"));
    return [];
  }

  function getSelectedItems() {
    if (!state.selectedPaths.size) return [];
    return state.items.filter((it) => state.selectedPaths.has(it.path));
  }

  // ==================== INSPECTOR & FILMSTRIP ====================
  function renderMediaInto(container, item, highRes = false) {
    container.innerHTML = "";
    if (!item) {
      container.innerHTML = `<div class="preview-placeholder">Seleziona un file o una cartella</div>`;
      return;
    }
    if (item.kind === "video") {
      const v = document.createElement("video");
      v.src = mediaUrl(item.path);
      v.controls = true;
      v.preload = "metadata";
      v.playsInline = true;
      container.appendChild(v);
      return;
    }
    if (item.kind === "audio") {
      const a = document.createElement("audio");
      a.src = mediaUrl(item.path);
      a.controls = true;
      a.preload = "metadata";
      container.appendChild(a);
      return;
    }
    if (item.kind === "pdf" && highRes) {
      const ifr = document.createElement("iframe");
      ifr.src = mediaUrl(item.path);
      container.appendChild(ifr);
      return;
    }
    if (item.ext === "svg" || item.ext === "gif") {
      const img = document.createElement("img");
      img.src = mediaUrl(item.path);
      if (!highRes) img.onclick = () => openLightbox(item.path);
      container.appendChild(img);
      return;
    }
    if (["image", "raw", "hdr", "pdf", "folder", "model3d"].includes(item.kind)) {
      const img = document.createElement("img");
      img.src = highRes
        ? previewUrl(item.path, 2200, item.mtimeNs || item.mtime || "", item.devMtime || "")
        : previewUrl(item.path, 760, item.mtimeNs || item.mtime || "", item.devMtime || "");
      img.onerror = () => {
        const lblObj = item.label ? state.labelById[item.label] : null;
        container.innerHTML = `<div class="card-fallback-icon">${svgFallbackForKind(item.kind, lblObj?.color)}</div>`;
      };
      if (!highRes && !item.isDir) img.onclick = () => openLightbox(item.path);
      container.appendChild(img);
      return;
    }
    container.innerHTML = `<div class="card-fallback-icon">${svgFallbackForKind(item.kind)}</div>`;
  }

  function updateFilmstripStage() {
    const stg = $("#filmstrip-stage");
    stg.style.display = state.viewMode === "filmstrip" ? "flex" : "none";
    if (state.viewMode !== "filmstrip") return;
    const sel = getSelectedItems();
    const active = sel[0] || state.filtered[0] || null;
    renderMediaInto($("#filmstrip-media"), active, true);
    $("#filmstrip-caption").textContent = active ? `${active.name} ${active.size ? "· " + formatBytes(active.size) : ""}` : "Nessun elemento";
  }

  async function renderInspector(forceReloadMedia = false) {
    const sel = getSelectedItems();
    const prevEl = $("#inspector-preview");
    const batchBtn = $("#btn-insp-batch-rename");

    if (sel.length === 0) {
      state.inspectorPreviewPath = "";
      prevEl.innerHTML = `<div class="preview-placeholder">Seleziona file o cartelle nella griglia<br>(oppure clicca "Etichetta cartella")</div>`;
      $("#insp-name").textContent = "Nessuna selezione";
      $("#insp-kind").style.display = "none";
      $("#insp-sub").textContent = "Scorciatoie Bridge: 0–5 Stelle · 6–9 Colori · Spazio Anteprima · Ctrl+Shift+R Batch";
      $("#insp-actions").style.display = "none";
      if (batchBtn) batchBtn.style.display = "none";
      $("#sec-catalog").style.display = "none";
      $("#sec-meta").style.display = "none";
      return;
    }

    $("#sec-catalog").style.display = "flex";
    $("#insp-actions").style.display = "flex";

    if (sel.length > 1) {
      state.inspectorPreviewPath = "__multi__";
      prevEl.innerHTML = `<div class="preview-placeholder"><strong>${sel.length} elementi selezionati</strong><br>Stelle, colori, tag e Rinomina Batch si applicano a tutti.</div>`;
      $("#insp-name").textContent = `${sel.length} elementi selezionati`;
      $("#insp-kind").textContent = "BATCH";
      $("#insp-kind").style.display = "inline-block";
      const totSize = sel.reduce((a, b) => a + (b.size || 0), 0);
      $("#insp-sub").textContent = totSize ? `Dimensione totale: ${formatBytes(totSize)}` : "Selezione multipla";
      $("#btn-quick-look").style.display = "none";
      $("#btn-rename-item").style.display = "none";
      if (batchBtn) {
        batchBtn.style.display = "inline-block";
        batchBtn.textContent = `Rinomina batch (${sel.length})…`;
      }
      $("#sec-meta").style.display = "none";
      $("#storage-pill").textContent = "BATCH XMP";
      syncCatalogControls(0, "", [], "");
      return;
    }

    const item = sel[0];
    const sameItem = !forceReloadMedia && state.inspectorPreviewPath === item.path;
    if (!sameItem) {
      state.inspectorPreviewPath = item.path;
      renderMediaInto(prevEl, item, false);
    }
    $("#insp-name").textContent = item.name;
    $("#insp-kind").textContent = item.isDir ? "CARTELLA" : (item.ext || item.kind).toUpperCase();
    $("#insp-kind").style.display = "inline-block";
    $("#insp-sub").textContent = item.path;
    $("#btn-quick-look").style.display = item.isDir ? "none" : "inline-block";
    $("#btn-rename-item").style.display = "inline-block";
    if (batchBtn) batchBtn.style.display = "none";

    const storageMap = {
      embedded_xmp: "Incorporato XMP ✓",
      sidecar_xmp: "Sidecar .xmp ✓",
      folder_meta: "Cartella portabile ✓",
      windows_explorer: "Icona Esplora ✓",
      macos_finder: "Tag macOS ✓",
      none: "Pronto XMP",
    };
    $("#storage-pill").textContent = storageMap[item.storage] || "XMP";
    syncCatalogControls(item.rating || 0, item.label || "", item.tags || [], item.notes || "");

    // Evita di ri-interrogare EXIF se l'elemento selezionato non è cambiato (es. cambio stelle/colore!)
    if (sameItem) return;

    const mySeq = ++state.inspectorExifSeq;
    $("#sec-meta").style.display = "flex";
    $("#meta-table").innerHTML = `<div class="meta-row"><span>Dimensione</span><strong>${item.isDir ? "Cartella" : formatBytes(item.size)}</strong></div>
      <div class="meta-row"><span>Modificato</span><strong>${esc((item.mtimeIso || "").replace("T", " "))}</strong></div>`;

    const det = await apiGet(`/api/metadata/details?path=${encodeURIComponent(item.path)}`);
    if (mySeq !== state.inspectorExifSeq || !det.ok || !state.selectedPaths.has(item.path) || state.selectedPaths.size !== 1) return;
    const ex = det.exif || {};
    const rows = [
      ["Dimensione", item.isDir ? "Cartella" : formatBytes(det.size)],
      ["Modificato", (det.mtimeIso || "").replace("T", " ")],
      ex.width ? ["Risoluzione", `${ex.width} × ${ex.height} px`] : null,
      ex.format ? ["Formato", `${ex.format}${ex.mode ? " (" + ex.mode + ")" : ""}`] : null,
      ex.colorProfile ? ["Profilo ICC", ex.colorProfile] : null,
      ex.camera ? ["Fotocamera", ex.camera] : null,
      ex.lens ? ["Obiettivo", ex.lens] : null,
      ex.focalLength ? ["Focale", ex.focalLength] : null,
      ex.aperture ? ["Diaframma", ex.aperture] : null,
      ex.shutter ? ["Tempo", ex.shutter] : null,
      ex.iso ? ["ISO", String(ex.iso)] : null,
      ex.dateTaken ? ["Scatto EXIF", ex.dateTaken] : null,
    ].filter(Boolean);
    $("#meta-table").innerHTML = rows.map(([k, v]) => `<div class="meta-row"><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`).join("");
  }

  function syncCatalogControls(rating, label, tags, notes) {
    $$("#rating-editor [data-rate]").forEach((b) => {
      const r = Number(b.dataset.rate);
      if (r > 0) b.classList.toggle("on", rating > 0 && r <= rating);
      else b.classList.toggle("on", rating === r);
    });
    $$("#label-swatches [data-lbl]").forEach((b) => {
      b.classList.toggle("active", b.dataset.lbl === (label || ""));
    });
    const chips = $("#tags-chips");
    chips.innerHTML = "";
    (tags || []).forEach((tg) => {
      const c = document.createElement("span");
      c.className = "tag-chip";
      c.innerHTML = `${esc(tg)} <button title="Rimuovi tag">×</button>`;
      c.querySelector("button").onclick = () => {
        const targets = Array.from(state.selectedPaths);
        if (targets.length) applyMetadataUpdate(targets, { removeTags: [tg] });
      };
      chips.appendChild(c);
    });
    $("#notes-input").value = notes || "";
  }

  // ==================== SCRITTURA METADATI OTTIMISTICA (ZERO REBUILD DOM, <1ms!) ====================
  async function applyMetadataUpdate(paths, updates) {
    if (!paths || !paths.length) return;
    const labelChanged = "label" in updates;

    // 1. AGGIORNAMENTO OTTIMISTICO IMMEDIATO (<1ms): niente lag su tasti 0-5 / 6-9 / stelle!
    paths.forEach((p) => {
      const it = state.itemByPath.get(normPathKey(p));
      if (it) {
        if ("rating" in updates) it.rating = updates.rating;
        if ("label" in updates) it.label = updates.label;
        if ("notes" in updates) it.notes = updates.notes;
        patchCardDom(it, false);
      }
      if ("label" in updates) {
        patchTreeRowDot(p, { label: updates.label });
      }
    });
    renderInspector(false);
    if (state.lightboxOpen) syncLightboxToolbar();

    // 2. PERSISTENZA SU DISCO / XMP / OS IN BACKGROUND
    const resp = await apiPost("/api/metadata/set", { paths, ...updates });
    if (resp.updated) {
      Object.entries(resp.updated).forEach(([p, saved]) => {
        const it = state.itemByPath.get(normPathKey(p));
        if (it) {
          it.rating = saved.rating;
          it.label = saved.label;
          it.tags = saved.tags;
          it.notes = saved.notes;
          it.storage = saved.storage;
          patchCardDom(it, labelChanged && it.isDir);
        }
        if (normPathKey(p) === normPathKey(state.currentPath)) {
          state.folderMeta = saved;
        }
        updateTreeNodeMetadataCache(p, saved);
        patchTreeRowDot(p, saved);
      });
    }

    // Ricostruisci la griglia SOLO se è attivo un filtro o ordinamento che dipende dal campo modificato!
    const needsRefilter =
      (state.filters.rating !== null && "rating" in updates) ||
      (state.filters.label !== null && "label" in updates) ||
      (state.filters.tag !== null && ("tags" in updates || "addTags" in updates || "removeTags" in updates)) ||
      (state.sortBy === "rating" && "rating" in updates) ||
      (state.sortBy === "label" && "label" in updates);

    if (needsRefilter) {
      applyFiltersAndRender();
    } else {
      renderFiltersPanel();
    }
    renderInspector(false);
    if (state.lightboxOpen) syncLightboxToolbar();

    if (resp.errors && resp.errors.length) {
      showToast("Errore salvataggio: " + resp.errors[0]);
    } else {
      const sample = Object.values(resp.updated || {})[0];
      const where =
        sample?.storage === "embedded_xmp"
          ? "incorporato XMP nel file"
          : sample?.storage === "folder_meta"
          ? "salvato nella cartella"
          : "salvato in sidecar .xmp";
      showToast(`Salvato (${where}) su ${paths.length} ${paths.length === 1 ? "elemento" : "elementi"}`);
    }
  }

  // ==================== TRASFERIMENTO FILE (DRAG & DROP + TAGLIA/COPIA/INCOLLA) ====================
  function syncCutPendingVisual() {
    const cutKeys = state.fileClipboard.mode === "cut"
      ? new Set(state.fileClipboard.paths.map((p) => normPathKey(p)))
      : new Set();
    $$(".media-card", $("#items-container")).forEach((el) => {
      el.classList.toggle("cut-pending", cutKeys.has(normPathKey(el.dataset.path)));
    });
  }

  function setFileClipboard(mode, paths) {
    const clean = (paths || []).filter(Boolean);
    if (!clean.length) return;
    state.fileClipboard = { mode, paths: clean };
    syncCutPendingVisual();
    const verb = mode === "cut" ? "Tagliati" : "Copiati";
    showToast(`${verb} ${clean.length} ${clean.length === 1 ? "elemento" : "elementi"} (Incolla nella cartella di destinazione)`);
  }

  async function executeFileTransfer(action, paths, destDir) {
    if (!paths || !paths.length || !destDir) return;
    const destName = destDir.split(/[\\/]/).filter(Boolean).pop() || destDir;
    const resp = await apiPost("/api/files/transfer", { action, paths, destDir });
    const done = (resp.transferred || []).length;
    const errs = resp.errors || [];
    if (done > 0) {
      if (action === "move" && state.fileClipboard.mode === "cut") {
        state.fileClipboard = { mode: "", paths: [] };
      }
      // Se sono state spostate/copiate cartelle, rinfresca l'albero laterale
      state.expandedTree.clear();
      await loadRoots();
      await navigateTo(state.currentPath, false);
      const verb = action === "move" ? "Spostati" : "Copiati";
      showToast(`${verb} ${done} ${done === 1 ? "elemento" : "elementi"} in «${destName}»` + (errs.length ? ` (${errs.length} errori)` : ""));
    } else if (errs.length) {
      showToast("Errore trasferimento: " + errs[0]);
    } else if ((resp.skipped || []).length) {
      showToast("I file selezionati si trovano già in questa cartella.");
    }
  }

  // ==================== CONTEXT MENU ====================
  function showContextMenu(x, y, item) {
    const m = $("#ctx-menu");
    const isBg = Boolean(state.ctxIsBackground);
    const fromTree = Boolean(state.ctxOverrideTargets);
    const selCount = isBg ? 0 : (fromTree ? 1 : state.selectedPaths.size);
    const clipCount = (state.fileClipboard.paths || []).length;
    const targetDir = state.ctxTargetDir || state.currentPath;
    const destLabel = targetDir.split(/[\\/]/).filter(Boolean).pop() || "qui";

    const metaBlk = $("#ctx-meta-block");
    if (metaBlk) metaBlk.style.display = isBg ? "none" : "block";

    const cutBtn = $("#ctx-cut-btn");
    const copyBtn = $("#ctx-copy-btn");
    const pasteBtn = $("#ctx-paste-btn");
    if (cutBtn) {
      cutBtn.style.display = isBg ? "none" : "block";
      cutBtn.textContent = selCount > 1 ? `✂ Taglia (${selCount} selezionati)` : "✂ Taglia";
    }
    if (copyBtn) {
      copyBtn.style.display = isBg ? "none" : "block";
      copyBtn.textContent = selCount > 1 ? `⧉ Copia (${selCount} selezionati)` : "⧉ Copia";
    }
    if (pasteBtn) {
      pasteBtn.style.display = "block";
      pasteBtn.disabled = clipCount === 0 || !targetDir;
      const actLbl = state.fileClipboard.mode === "cut" ? "Sposta" : "Incolla";
      if (clipCount > 0) {
        pasteBtn.textContent = (item?.isDir || fromTree)
          ? `📋 ${actLbl} in «${destLabel}» (${clipCount})`
          : `📋 ${actLbl} qui (${clipCount})`;
      } else {
        pasteBtn.textContent = "📋 Incolla";
      }
    }

    const devBtn = $("#ctx-develop-btn");
    const vcCloneBtn = $("#ctx-vc-clone-btn");
    const vcBlankBtn = $("#ctx-vc-blank-btn");
    const vcDelBtn = $("#ctx-vc-del-btn");
    const ewBtn = $("#ctx-edit-with-btn");
    const rstOrigBtn = $("#ctx-reset-orig-btn");
    const selDevImgs = getSelectedItems().filter((it) => !it.isDir && (it.kind === "image" || it.kind === "raw" || it.kind === "hdr"));
    const selVcs = selDevImgs.filter((it) => it.isVirtualCopy);
    const hasDevImg = !isBg && !fromTree && selDevImgs.length > 0;
    const hasEditedImg = hasDevImg && selDevImgs.some((it) => it.hasDevelop);
    if (devBtn) {
      devBtn.style.display = hasDevImg ? "block" : "none";
      devBtn.textContent = selDevImgs.length > 1 ? `✨ Confronta ${selDevImgs.length} foto in Sviluppo` : "✨ Apri in Sviluppo";
    }
    if (vcCloneBtn) {
      vcCloneBtn.style.display = hasDevImg ? "block" : "none";
      vcCloneBtn.textContent = selDevImgs.length > 1
        ? tr(`⧉ Create Virtual Copies (${selDevImgs.length} · Clone Edits)`)
        : tr("⧉ Create Virtual Copy (Clone Edits)");
    }
    if (vcBlankBtn) {
      vcBlankBtn.style.display = hasDevImg ? "block" : "none";
      vcBlankBtn.textContent = selDevImgs.length > 1
        ? tr(`📄 Create Blank Virtual Copies (${selDevImgs.length})`)
        : tr("📄 Create Blank Virtual Copy");
    }
    if (vcDelBtn) {
      vcDelBtn.style.display = (!isBg && !fromTree && selVcs.length > 0) ? "block" : "none";
      vcDelBtn.textContent = selVcs.length > 1
        ? tr(`🗑 Delete ${selVcs.length} Virtual Copies`)
        : tr("🗑 Delete Virtual Copy");
    }
    if (ewBtn) {
      ewBtn.style.display = hasDevImg ? "block" : "none";
    }
    const prevWrap = $("#ctx-previews-wrap");
    const prevMenuBtn = $("#ctx-previews-btn");
    if (prevWrap) {
      const showPrev = hasDevImg || isBg;
      prevWrap.style.display = showPrev ? "block" : "none";
      if (prevMenuBtn) {
        const lbl = hasDevImg
          ? (selDevImgs.length > 1 ? `🖼 Anteprime (${selDevImgs.length} foto)` : "🖼 Genera / Rigenera Anteprima")
          : "🖼 Anteprime Cartella";
        prevMenuBtn.innerHTML = `${lbl} <span>▸</span>`;
      }
      const curDefPx = window.BagBridgeDevelop?.getPreviewSize?.() || 16384;
      prevWrap.querySelectorAll("[data-cprev]").forEach((b) => {
        b.classList.toggle("is-def-prev", Number(b.dataset.cprev) === Number(curDefPx));
      });
    }
    if (rstOrigBtn) {
      rstOrigBtn.style.display = hasEditedImg ? "block" : "none";
      const edCnt = selDevImgs.filter((it) => it.hasDevelop).length;
      rstOrigBtn.textContent = edCnt > 1 ? `↺ Ripristina Originale (${edCnt} foto)` : "↺ Ripristina Originale";
    }

    $("#ctx-fav-btn").style.display = (!isBg && item?.isDir) ? "block" : "none";
    const revTreeBtn = $("#ctx-reveal-tree-btn");
    if (revTreeBtn) revTreeBtn.style.display = (!isBg && !fromTree) ? "block" : "none";
    const prevBtn = $("#ctx-preview-btn");
    if (prevBtn) prevBtn.style.display = (!isBg && !fromTree && item && !item.isDir && selCount === 1) ? "block" : "none";
    const openBtn = $("#ctx-open-btn");
    if (openBtn) openBtn.style.display = isBg ? "none" : "block";
    const renBtn = $("#ctx-rename-btn");
    if (renBtn) renBtn.style.display = (!isBg && selCount === 1) ? "block" : "none";
    const brBtn = $("#ctx-batch-rename-btn");
    if (brBtn) {
      brBtn.style.display = (!isBg && !fromTree) ? "block" : "none";
      brBtn.textContent = selCount > 1 ? `Rinomina batch (${selCount} selezionati)…` : "Rinomina batch…";
    }
    const newFBtn = $("#ctx-new-folder-btn");
    if (newFBtn) newFBtn.style.display = isBg ? "block" : "none";
    const sepRen = $("#ctx-sep-ren");
    if (sepRen) sepRen.style.display = isBg ? "none" : "block";

    m.style.display = "flex";
    const rect = m.getBoundingClientRect();
    const leftPos = Math.min(window.innerWidth - rect.width - 8, x);
    m.style.left = leftPos + "px";
    m.style.top = Math.min(window.innerHeight - rect.height - 8, y) + "px";
    $("#ctx-previews-wrap")?.classList.toggle("flip-left", leftPos + rect.width + 255 > window.innerWidth);
  }
  function hideContextMenu() {
    $("#ctx-menu").style.display = "none";
  }

  // ==================== RINOMINA BATCH STILE CAPTURE ONE ====================
  const BR_TOKEN_LABELS = {
    job_name: "Nome lavoro",
    counter: "Contatore",
    name: "Nome immagine",
    folder: "Nome cartella",
    exif_date: "Data scatto",
    date: "Data scatto",
    year: "Anno",
    month: "Mese",
    day: "Giorno",
    time: "Ora",
    today: "Data oggi",
    rating: "Valutazione",
    label: "Etichetta",
    camera: "Fotocamera",
    iso: "ISO",
    focal: "Focale",
    aperture: "Diaframma",
    ext: "Estensione",
  };

  function updateUndoRenameBtn() {
    const btn = $("#btn-undo-rename");
    if (btn) btn.style.display = state.canUndoRename ? "inline-flex" : "none";
  }

  function populateRenamePresets(selectedId = "") {
    const sel = $("#br-preset-sel");
    if (!sel) return;
    const prev = selectedId || sel.value;
    sel.innerHTML = `<option value="">— Personalizzato —</option>`;
    (state.renamePresets || []).forEach((pr) => {
      const opt = document.createElement("option");
      opt.value = pr.id;
      opt.textContent = (pr.builtin ? "" : "★ ") + pr.name;
      sel.appendChild(opt);
    });
    if (prev && (state.renamePresets || []).some((p) => p.id === prev)) {
      sel.value = prev;
    }
    updatePresetDeleteBtn();
  }

  function updatePresetDeleteBtn() {
    const sel = $("#br-preset-sel");
    const delBtn = $("#br-del-preset");
    if (!sel || !delBtn) return;
    const pr = (state.renamePresets || []).find((p) => p.id === sel.value);
    delBtn.style.display = pr && !pr.builtin ? "inline-block" : "none";
  }

  function renderBrTokenVisual() {
    const box = $("#br-token-visual");
    if (!box) return;
    const fmt = $("#br-format")?.value || "";
    if (!fmt) {
      box.innerHTML = `<span style="color:var(--text-muted);font-style:italic;">Nessun token — clicca i pulsanti blu qui sotto o digita testo</span>`;
      return;
    }
    const parts = fmt.split(/(\{[a-zA-Z0-9_]+\})/g).filter(Boolean);
    box.innerHTML = parts
      .map((seg) => {
        const m = seg.match(/^\{([a-zA-Z0-9_]+)\}$/);
        if (m) {
          const key = m[1].toLowerCase();
          return `<span class="br-chip-pill">${esc(BR_TOKEN_LABELS[key] || m[1])}</span>`;
        }
        return `<span class="br-chip-text">${esc(seg)}</span>`;
      })
      .join("");
  }

  function setBrMethod(method) {
    state.brMethod = method === "replace" ? "replace" : "tokens";
    $$("[data-brmethod]").forEach((b) => b.classList.toggle("active", b.dataset.brmethod === state.brMethod));
    $("#br-pane-tokens").style.display = state.brMethod === "tokens" ? "flex" : "none";
    $("#br-pane-replace").style.display = state.brMethod === "replace" ? "flex" : "none";
  }

  function collectBrOptions() {
    return {
      method: state.brMethod,
      format: $("#br-format").value,
      jobName: $("#br-job-name").value,
      findText: $("#br-find").value,
      replaceText: $("#br-replace").value,
      caseSensitive: $("#br-case-sens").checked,
      useRegex: $("#br-use-regex").checked,
      counterStart: Number($("#br-cnt-start").value || 0),
      counterStep: Math.max(1, Number($("#br-cnt-step").value || 1)),
      counterDigits: Number($("#br-cnt-digits").value || 4),
      caseMode: $("#br-case-mode").value,
      spaceMode: $("#br-space-mode").value,
      extCase: $("#br-ext-case").value,
      sortOrder: $("#br-sort-order").value,
    };
  }

  function applyBrPreset(preset) {
    if (!preset) return;
    setBrMethod(preset.method || "tokens");
    if (preset.format !== undefined) $("#br-format").value = preset.format;
    if (preset.jobName !== undefined && preset.jobName) $("#br-job-name").value = preset.jobName;
    if (preset.findText !== undefined) $("#br-find").value = preset.findText;
    if (preset.replaceText !== undefined) $("#br-replace").value = preset.replaceText;
    if (preset.caseSensitive !== undefined) $("#br-case-sens").checked = Boolean(preset.caseSensitive);
    if (preset.useRegex !== undefined) $("#br-use-regex").checked = Boolean(preset.useRegex);
    if (preset.counterStart !== undefined) $("#br-cnt-start").value = String(preset.counterStart);
    if (preset.counterStep !== undefined) $("#br-cnt-step").value = String(preset.counterStep);
    if (preset.counterDigits !== undefined) $("#br-cnt-digits").value = String(preset.counterDigits);
    if (preset.caseMode) $("#br-case-mode").value = preset.caseMode;
    if (preset.spaceMode) $("#br-space-mode").value = preset.spaceMode;
    if (preset.extCase) $("#br-ext-case").value = preset.extCase;
    if (preset.sortOrder) $("#br-sort-order").value = preset.sortOrder;
    renderBrTokenVisual();
    scheduleBrPreview(true);
  }

  function openBatchRenameModal(explicitPaths = null) {
    let targetItems = [];
    let labelDesc = "";
    if (explicitPaths && explicitPaths.length) {
      targetItems = explicitPaths;
      labelDesc = `${targetItems.length} elementi selezionati`;
    } else if (state.selectedPaths.size >= 2) {
      // Rispetta l'ordine visivo della griglia corrente
      targetItems = state.filtered.filter((it) => state.selectedPaths.has(it.path)).map((it) => it.path);
      labelDesc = `${targetItems.length} elementi selezionati`;
    } else {
      // Se 0 o 1 elemento selezionato: propone tutti i file visibili nella cartella (o tutti gli elementi se solo cartelle)
      const filesOnly = state.filtered.filter((it) => !it.isDir);
      targetItems = (filesOnly.length ? filesOnly : state.filtered).map((it) => it.path);
      labelDesc = `${targetItems.length} ${filesOnly.length ? "file nella cartella" : "elementi"}`;
    }

    if (!targetItems.length) {
      showToast("Nessun file disponibile per la rinomina batch.");
      return;
    }

    state.brOpen = true;
    state.brPaths = targetItems;
    $("#br-count-badge").textContent = labelDesc;
    if (!$("#br-job-name").value.trim()) {
      const curFolderName = state.currentPath.split(/[\\/]/).filter(Boolean).pop() || "Progetto";
      $("#br-job-name").value = curFolderName;
    }
    populateRenamePresets();
    renderBrTokenVisual();
    $("#br-modal").style.display = "flex";
    scheduleBrPreview(true);
  }

  function closeBatchRenameModal() {
    state.brOpen = false;
    $("#br-modal").style.display = "none";
  }

  function scheduleBrPreview(immediate = false) {
    clearTimeout(state.brPreviewTimer);
    renderBrTokenVisual();
    state.brPreviewTimer = setTimeout(runBrPreview, immediate ? 10 : 120);
  }

  async function runBrPreview() {
    if (!state.brOpen || !state.brPaths.length) return;
    const resp = await apiPost("/api/batch-rename/preview", {
      paths: state.brPaths,
      options: collectBrOptions(),
    });
    if (!resp.ok) return;
    state.brPlan = resp;

    const items = resp.items || [];
    const first = items[0];
    if (first) {
      $("#br-sample-old").textContent = first.oldName;
      const sn = $("#br-sample-new");
      sn.textContent = first.newName || "(vuoto)";
      sn.classList.toggle("conflict", Boolean(first.conflict));
    } else {
      $("#br-sample-old").textContent = "—";
      $("#br-sample-new").textContent = "—";
    }

    const tbody = $("#br-preview-body");
    const frag = document.createDocumentFragment();
    items.forEach((it) => {
      const tr = document.createElement("tr");
      if (it.conflict) tr.className = "row-conflict";
      else if (it.unchanged) tr.className = "row-unchanged";

      let statusHtml = `<span class="br-st-pill br-st-ok">Pronto</span>`;
      if (it.conflict) statusHtml = `<span class="br-st-pill br-st-err" title="${esc(it.error)}">${esc(it.error || "Conflitto")}</span>`;
      else if (it.unchanged) statusHtml = `<span class="br-st-pill br-st-same">Invariato</span>`;

      tr.innerHTML = `
        <td style="color:var(--text-muted);">${it.index}</td>
        <td title="${esc(it.oldName)}">${esc(it.oldName)}</td>
        <td style="color:var(--accent);text-align:center;">→</td>
        <td title="${esc(it.newName)}"><strong>${esc(it.newName)}</strong></td>
        <td>${statusHtml}</td>`;
      frag.appendChild(tr);
    });
    tbody.innerHTML = "";
    tbody.appendChild(frag);

    const statusEl = $("#br-status-text");
    const applyBtn = $("#br-apply");
    if (resp.conflicts > 0) {
      statusEl.textContent = `⚠ ${resp.conflicts} conflitti rilevati: risolvi prima di rinominare (es. aggiungi [Contatore]).`;
      statusEl.classList.add("err");
    } else if (resp.changed === 0) {
      statusEl.textContent = "Nessun nome verrà modificato con le impostazioni attuali.";
      statusEl.classList.remove("err");
    } else {
      statusEl.textContent = `${resp.changed} di ${resp.total} elementi verranno rinominati · Sidecar .xmp sincronizzati · Annullabile con 1 clic`;
      statusEl.classList.remove("err");
    }
    applyBtn.disabled = !resp.canApply;
    applyBtn.textContent = resp.changed > 0 ? `Rinomina ${resp.changed} elementi` : "Rinomina";
  }

  async function applyBatchRename() {
    if (!state.brPlan?.canApply) return;
    const btn = $("#br-apply");
    btn.disabled = true;
    btn.textContent = "Rinomina in corso…";
    const resp = await apiPost("/api/batch-rename/apply", {
      paths: state.brPaths,
      options: collectBrOptions(),
    });
    if (resp.ok || (resp.renamedCount || 0) > 0) {
      state.canUndoRename = Boolean(resp.canUndo);
      updateUndoRenameBtn();
      closeBatchRenameModal();
      showToast(`Rinominati ${resp.renamedCount} elementi! (Usa «↶ Annulla rinomina» per ripristinare)`);
      await navigateTo(state.currentPath, false);
    } else {
      btn.disabled = false;
      btn.textContent = "Rinomina";
      showToast(resp.error || (resp.errors && resp.errors[0]) || "Errore rinomina batch");
    }
  }

  async function undoLastBatchRename() {
    const resp = await apiPost("/api/batch-rename/undo", {});
    if (resp.ok) {
      state.canUndoRename = false;
      updateUndoRenameBtn();
      showToast(`Ripristinati ${resp.revertedCount} nomi originali!`);
      await navigateTo(state.currentPath, false);
    } else {
      showToast(resp.error || "Impossibile annullare la rinomina");
    }
  }

  // ==================== LIGHTBOX / QUICK PREVIEW (WITH CONTINUOUS ZOOM & PAN) ====================
  function lbSliderToScale(v) {
    const t = Math.max(0, Math.min(100, Number(v))) / 100;
    return 0.15 * Math.pow(5.0 / 0.15, t);
  }
  function lbScaleToSlider(sc) {
    const s = Math.max(0.15, Math.min(5.0, Number(sc) || 1));
    return (Math.log(s / 0.15) / Math.log(5.0 / 0.15)) * 100;
  }
  function getLbFitScale() {
    const stage = $("#lb-stage");
    if (!stage || !state.lbImgW || !state.lbImgH) return 1;
    const availW = Math.max(120, stage.clientWidth - 110);
    const availH = Math.max(120, stage.clientHeight - 28);
    return Math.min(1.0, availW / state.lbImgW, availH / state.lbImgH);
  }
  function clampLbPan(scale) {
    const stage = $("#lb-stage");
    if (!stage || !state.lbImgW || !state.lbImgH) return;
    const dispW = state.lbImgW * scale;
    const dispH = state.lbImgH * scale;
    const maxX = Math.max(0, (dispW - stage.clientWidth) * 0.5 + 48);
    const maxY = Math.max(0, (dispH - stage.clientHeight) * 0.5 + 48);
    state.lbPanX = Math.max(-maxX, Math.min(maxX, state.lbPanX));
    state.lbPanY = Math.max(-maxY, Math.min(maxY, state.lbPanY));
  }
  function applyLbZoomUi() {
    const wrap = $("#lb-media-wrap");
    const stage = $("#lb-stage");
    const img = wrap?.querySelector("img");
    const bar = $("#lb-zoom-bar");
    if (bar) bar.style.display = img ? "inline-flex" : "none";
    if (!img || !stage) return;
    if (!state.lbImgW && img.naturalWidth > 0) {
      state.lbImgW = img.naturalWidth;
      state.lbImgH = img.naturalHeight;
    }
    const fit = getLbFitScale();
    const scale = state.lbFit ? fit : state.lbScale;
    if (state.lbFit) {
      state.lbScale = fit;
      state.lbPanX = 0;
      state.lbPanY = 0;
    } else {
      clampLbPan(scale);
    }
    if (state.lbImgW > 0 && state.lbImgH > 0) {
      img.style.width = `${state.lbImgW}px`;
      img.style.height = `${state.lbImgH}px`;
      img.style.maxWidth = "none";
      img.style.maxHeight = "none";
      img.style.transform = `translate(${state.lbPanX.toFixed(1)}px, ${state.lbPanY.toFixed(1)}px) scale(${scale.toFixed(4)})`;
    }
    const isZoomed = !state.lbFit && scale > fit + 0.008;
    state.lightboxZoom = isZoomed;
    stage.classList.toggle("lb-pannable", !state.lbZoomTool && isZoomed);
    stage.classList.toggle("lb-zoom-tool", state.lbZoomTool);
    const pctBtn = $("#lb-zoom-btn");
    if (pctBtn) pctBtn.textContent = state.lbFit ? `Fit (${Math.round(scale * 100)}%)` : `${Math.round(scale * 100)}%`;
    const sl = $("#lb-zoom-slider");
    if (sl) sl.value = lbScaleToSlider(scale).toFixed(1);
    $("#lb-zoom-tool")?.classList.toggle("active", state.lbZoomTool);
    $$("[data-lbzoom]").forEach((b) => {
      const zv = b.dataset.lbzoom;
      b.classList.toggle("active", zv === "fit" ? state.lbFit : (!state.lbFit && Math.abs(scale - Number(zv)) < 0.04));
    });
  }
  function setLbZoomAtPoint(nextScale, clientX = null, clientY = null) {
    const stage = $("#lb-stage");
    if (!stage || !state.lbImgW) return;
    const fit = getLbFitScale();
    const prevScale = state.lbFit ? fit : state.lbScale;
    nextScale = Math.max(Math.min(0.15, fit), Math.min(5.0, nextScale));
    if (nextScale <= fit * 1.01 && clientX === null && prevScale <= fit * 1.05) {
      state.lbFit = true;
      state.lbPanX = 0;
      state.lbPanY = 0;
      applyLbZoomUi();
      return;
    }
    if (clientX !== null && clientY !== null) {
      const r = stage.getBoundingClientRect();
      const mx = clientX - (r.left + r.width * 0.5);
      const my = clientY - (r.top + r.height * 0.5);
      const ratio = nextScale / Math.max(0.001, prevScale);
      state.lbPanX = mx - (mx - state.lbPanX) * ratio;
      state.lbPanY = my - (my - state.lbPanY) * ratio;
    } else {
      const ratio = nextScale / Math.max(0.001, prevScale);
      state.lbPanX *= ratio;
      state.lbPanY *= ratio;
    }
    state.lbFit = false;
    state.lbScale = nextScale;
    clampLbPan(nextScale);
    applyLbZoomUi();
  }
  function resetLbView() {
    state.lbFit = true;
    state.lbScale = 1;
    state.lbPanX = 0;
    state.lbPanY = 0;
    state.lbImgW = 0;
    state.lbImgH = 0;
    state.lbDrag = null;
    state.lbScrub = null;
  }

  function openLightbox(targetPath) {
    const item = state.filtered.find((x) => x.path === targetPath) || state.items.find((x) => x.path === targetPath);
    if (!item || item.isDir) return;
    state.lightboxOpen = true;
    state.lightboxPath = item.path;
    state.lightboxZoom = false;
    resetLbView();
    $("#lightbox").style.display = "flex";
    renderLightboxCurrent();
  }

  function closeLightbox() {
    state.lightboxOpen = false;
    state.lbZoomTool = false;
    resetLbView();
    $("#lightbox").style.display = "none";
    $("#lb-media-wrap").innerHTML = "";
  }

  function stepLightbox(delta) {
    const filesOnly = state.filtered.filter((x) => !x.isDir);
    if (!filesOnly.length) return;
    const idx = filesOnly.findIndex((x) => x.path === state.lightboxPath);
    const next = filesOnly[(idx + delta + filesOnly.length) % filesOnly.length];
    state.lightboxPath = next.path;
    state.lightboxZoom = false;
    resetLbView();
    state.selectedPaths.clear();
    state.selectedPaths.add(next.path);
    syncSelectionClasses();
    renderInspector();
    renderLightboxCurrent();
  }

  function renderLightboxCurrent() {
    const item = state.items.find((x) => x.path === state.lightboxPath);
    if (!item) return;
    $("#lb-title").textContent = item.name;
    $("#lb-meta").textContent = `${(item.ext || item.kind).toUpperCase()} · ${formatBytes(item.size)}`;
    const wrap = $("#lb-media-wrap");
    renderMediaInto(wrap, item, true);
    const img = wrap.querySelector("img");
    if (img) {
      img.draggable = false;
      const onReady = () => {
        state.lbImgW = img.naturalWidth || img.width || 0;
        state.lbImgH = img.naturalHeight || img.height || 0;
        if (state.lbImgW > 0) {
          $("#lb-meta").textContent = `${(item.ext || item.kind).toUpperCase()} · ${state.lbImgW}×${state.lbImgH} · ${formatBytes(item.size)}`;
        }
        applyLbZoomUi();
      };
      if (img.complete && img.naturalWidth > 0) onReady();
      else img.addEventListener("load", onReady, { once: true });
      img.ondblclick = (e) => {
        e.preventDefault();
        if (state.lbFit) setLbZoomAtPoint(1.0, e.clientX, e.clientY);
        else { state.lbFit = true; applyLbZoomUi(); }
      };
    } else {
      applyLbZoomUi();
    }
    syncLightboxToolbar();
  }

  function syncLightboxToolbar() {
    const item = state.items.find((x) => x.path === state.lightboxPath);
    if (!item) return;
    $$("[data-lbrate]").forEach((b) => {
      const r = Number(b.dataset.lbrate);
      if (r > 0) b.classList.toggle("on", (item.rating || 0) > 0 && r <= item.rating);
      else b.classList.toggle("on", (item.rating || 0) === r);
    });
  }

  // ==================== EVENT BINDINGS & KEYBOARD SHORTCUTS ====================
  function bindEvents() {
    $$("#theme-switcher .theme-btn").forEach((btn) => {
      btn.onclick = () => {
        applyTheme(btn.dataset.theme);
        const names = { dark: "Tema Scuro Profondo", "cool-gray": "Tema Grigio Freddo Intermedio", light: "Tema Chiaro" };
        showToast(names[btn.dataset.theme] || "Tema aggiornato", 1600);
      };
    });

    // Tab Cartelle / Filtri nella sidebar sinistra
    $$(".left-tab").forEach((b) => {
      b.onclick = () => {
        $$(".left-tab").forEach((x) => x.classList.toggle("active", x === b));
        $$(".left-tab-pane").forEach((p) => p.classList.toggle("active", p.id === "ltab-" + b.dataset.ltab));
      };
    });

    // Sezioni collassabili (Accesso rapido / Questo PC o Questo Mac / Rete)
    $$(".nav-sec-head").forEach((btn) => {
      btn.onclick = () => {
        const sec = btn.closest(".nav-section");
        if (sec) sec.classList.toggle("collapsed");
      };
    });

    // Pulsante aggiorna volumi collegati + aggiornamento automatico al ritorno in primo piano
    const refreshDrivesBtn = $("#btn-refresh-drives");
    if (refreshDrivesBtn) {
      refreshDrivesBtn.onclick = async (e) => {
        e.stopPropagation();
        await loadRoots();
        showToast(state.isWindows ? "Unità aggiornate" : "Volumi collegati aggiornati");
      };
    }
    window.addEventListener("focus", () => {
      loadRoots().catch(() => {});
    });

    // Ridimensionamento fluido del riquadro cartelle sinistro
    const resizer = $("#left-resizer");
    if (resizer) {
      resizer.onmousedown = (e) => {
        e.preventDefault();
        resizer.classList.add("dragging");
        const onMove = (ev) => {
          const w = Math.max(210, Math.min(480, ev.clientX));
          document.documentElement.style.setProperty("--left-w", w + "px");
        };
        const onUp = () => {
          resizer.classList.remove("dragging");
          document.removeEventListener("mousemove", onMove);
          document.removeEventListener("mouseup", onUp);
          try {
            const curW = parseInt(getComputedStyle(document.documentElement).getPropertyValue("--left-w"), 10);
            if (curW) localStorage.setItem("bagbridge_left_w", String(curW));
          } catch (_) {}
        };
        document.addEventListener("mousemove", onMove);
        document.addEventListener("mouseup", onUp);
      };
    }

    // Ridimensionamento fluido del pannello destro Dettagli / EXIF (ampiezza sempre costante durante la navigazione!)
    const rightResizer = $("#right-resizer");
    if (rightResizer) {
      rightResizer.onmousedown = (e) => {
        e.preventDefault();
        rightResizer.classList.add("dragging");
        const onMove = (ev) => {
          const w = Math.max(220, Math.min(520, window.innerWidth - ev.clientX));
          document.documentElement.style.setProperty("--right-w", w + "px");
        };
        const onUp = () => {
          rightResizer.classList.remove("dragging");
          document.removeEventListener("mousemove", onMove);
          document.removeEventListener("mouseup", onUp);
          try {
            const curW = parseInt(getComputedStyle(document.documentElement).getPropertyValue("--right-w"), 10);
            if (curW) localStorage.setItem("bagbridge_right_w", String(curW));
          } catch (_) {}
        };
        document.addEventListener("mousemove", onMove);
        document.addEventListener("mouseup", onUp);
      };
    }

    $("#active-filter-chip").onclick = () => $("#btn-clear-filters").click();
    $("#btn-back").onclick = () => {
      if (state.historyIdx > 0) {
        state.historyIdx--;
        navigateTo(state.historyStack[state.historyIdx], false);
      }
    };
    $("#btn-fwd").onclick = () => {
      if (state.historyIdx < state.historyStack.length - 1) {
        state.historyIdx++;
        navigateTo(state.historyStack[state.historyIdx], false);
      }
    };
    $("#btn-up").onclick = () => { if (state.parentPath) navigateTo(state.parentPath, true); };
    $("#btn-refresh").onclick = () => navigateTo(state.currentPath, false);
    const resumeBtn = $("#btn-resume-session");
    if (resumeBtn) {
      resumeBtn.onclick = async () => {
        if (!state.resumeLastPath) return;
        const target = state.resumeLastPath;
        await navigateTo(target, true);
      };
    }

    // Edit manuale percorso (locale o rete UNC \\SERVER\Share)
    const openPathEditor = () => {
      $("#breadcrumbs").style.display = "none";
      const inp = $("#path-input");
      inp.style.display = "block";
      inp.value = state.currentPath;
      inp.focus();
      inp.select();
    };
    const closePathEditor = () => {
      $("#path-input").style.display = "none";
      $("#breadcrumbs").style.display = "flex";
    };
    $("#btn-edit-path").onclick = openPathEditor;
    $("#path-input").onkeydown = async (e) => {
      if (e.key === "Enter") {
        const v = e.target.value.trim();
        closePathEditor();
        if (v) await navigateTo(v, true);
      } else if (e.key === "Escape") {
        closePathEditor();
      }
    };
    $("#path-input").onblur = closePathEditor;

    $("#btn-star-fav").onclick = async () => {
      const isFav = (state.roots.favorites || []).some((f) => f.path.toLowerCase() === state.currentPath.toLowerCase());
      if (isFav) {
        await removeFavorite(state.currentPath);
      } else {
        const r = await apiPost("/api/favorites/add", { path: state.currentPath });
        if (r.ok) {
          state.roots.favorites = r.favorites || [];
          renderSidebarRoots();
          showToast("Cartella aggiunta ai Preferiti");
        }
      }
    };

    $("#btn-add-net").onclick = async () => {
      const p = window.prompt("Inserisci un percorso di rete (es. \\\\NAS\\Archivio oppure /Volumes/NAS):");
      if (!p || !p.trim()) return;
      const r = await apiPost("/api/favorites/add", { path: p.trim() });
      if (r.ok) {
        state.roots.favorites = r.favorites || [];
        renderSidebarRoots();
        await navigateTo(p.trim(), true);
        showToast("Percorso di rete collegato!");
      } else {
        showToast(r.error || "Percorso di rete non raggiungibile");
      }
    };

    $("#btn-pick-folder").onclick = async () => {
      const r = await apiPost("/api/dialog/pick-folder", { title: "Apri cartella in BagBridge", initialDir: state.currentPath });
      if (r.ok && !r.canceled && r.folder) await navigateTo(r.folder, true);
    };

    $("#btn-new-folder").onclick = async () => {
      const name = window.prompt("Nome della nuova cartella:");
      if (!name || !name.trim()) return;
      const r = await apiPost("/api/mkdir", { parent: state.currentPath, name: name.trim() });
      if (r.ok) {
        showToast("Cartella creata");
        await ensureTreeLoaded(state.currentPath, true);
        await navigateTo(state.currentPath, false);
      } else {
        showToast(r.error || "Errore creazione cartella");
      }
    };

    $("#btn-label-cur-folder").onclick = () => {
      const lbl = window.prompt("Etichetta per la cartella corrente (Red, Orange, Yellow, Green, Blue, Purple, Gray o vuoto per rimuovere):", state.folderMeta?.label || "");
      if (lbl === null) return;
      applyMetadataUpdate([state.currentPath], { label: lbl.trim() });
    };

    $("#btn-reveal-cur-tree").onclick = () => {
      revealPathInSidebarTree(state.currentPath);
    };

    $("#btn-batch-rename").onclick = () => openBatchRenameModal();
    $("#btn-insp-batch-rename").onclick = () => openBatchRenameModal();
    $("#btn-undo-rename").onclick = undoLastBatchRename;

    // Eventi Modale Rinomina Batch (stile Capture One)
    $("#br-close").onclick = closeBatchRenameModal;
    $("#br-cancel").onclick = closeBatchRenameModal;
    $("#br-modal").onclick = (e) => {
      if (e.target.id === "br-modal") closeBatchRenameModal();
    };
    $("#br-apply").onclick = applyBatchRename;
    $$("[data-brmethod]").forEach((b) => {
      b.onclick = () => {
        setBrMethod(b.dataset.brmethod);
        scheduleBrPreview(true);
      };
    });
    $("#br-format-clear").onclick = () => {
      $("#br-format").value = "";
      $("#br-format").focus();
      scheduleBrPreview(true);
    };
    $("#br-cnt-reset").onclick = () => {
      $("#br-cnt-start").value = "1";
      scheduleBrPreview(true);
    };
    $$(".br-tok-btn").forEach((btn) => {
      btn.onclick = () => {
        const inp = $("#br-format");
        const tok = btn.dataset.tok || "";
        const start = inp.selectionStart ?? inp.value.length;
        const end = inp.selectionEnd ?? inp.value.length;
        const before = inp.value.slice(0, start);
        const after = inp.value.slice(end);
        // Aggiunge automaticamente "_" se si clicca un token subito dopo un altro token chiuso "}"
        const sep = before.endsWith("}") ? "_" : "";
        inp.value = before + sep + tok + after;
        const pos = (before + sep + tok).length;
        inp.focus();
        inp.setSelectionRange(pos, pos);
        scheduleBrPreview(true);
      };
    });
    [
      "#br-job-name", "#br-format", "#br-find", "#br-replace",
      "#br-cnt-start", "#br-cnt-step",
    ].forEach((sel) => {
      $(sel).oninput = () => scheduleBrPreview(false);
    });
    [
      "#br-cnt-digits", "#br-case-mode", "#br-space-mode", "#br-ext-case",
      "#br-sort-order", "#br-case-sens", "#br-use-regex",
    ].forEach((sel) => {
      $(sel).onchange = () => scheduleBrPreview(true);
    });
    $("#br-preset-sel").onchange = (e) => {
      const pr = (state.renamePresets || []).find((p) => p.id === e.target.value);
      updatePresetDeleteBtn();
      if (pr) applyBrPreset(pr);
    };
    $("#br-save-preset").onclick = async () => {
      const pname = window.prompt("Nome del preset di rinomina da salvare:");
      if (!pname || !pname.trim()) return;
      const r = await apiPost("/api/batch-rename/presets/save", {
        preset: { name: pname.trim(), ...collectBrOptions() },
      });
      if (r.ok) {
        state.renamePresets = r.presets || [];
        populateRenamePresets(r.preset?.id || "");
        showToast("Preset salvato!");
      } else {
        showToast(r.error || "Errore salvataggio preset");
      }
    };
    $("#br-del-preset").onclick = async () => {
      const pid = $("#br-preset-sel").value;
      if (!pid) return;
      const r = await apiPost("/api/batch-rename/presets/delete", { id: pid });
      if (r.ok) {
        state.renamePresets = r.presets || [];
        populateRenamePresets("");
        showToast("Preset eliminato");
      }
    };

    $("#search-input").oninput = (e) => {
      state.searchQuery = e.target.value || "";
      clearTimeout(state.searchTimer);
      state.searchTimer = setTimeout(() => applyFiltersAndRender(), 140);
    };

    $("#sort-select").onchange = (e) => {
      state.sortBy = e.target.value;
      applyFiltersAndRender();
    };
    $("#btn-sort-dir").onclick = () => {
      state.sortAsc = !state.sortAsc;
      $("#btn-sort-dir").textContent = state.sortAsc ? "↓" : "↑";
      applyFiltersAndRender();
    };

    $$("[data-vmode]").forEach((b) => {
      b.onclick = () => {
        state.viewMode = b.dataset.vmode;
        $$("[data-vmode]").forEach((x) => x.classList.toggle("active", x === b));
        renderItemsGrid();
        updateFilmstripStage();
      };
    });

    $("#zoom-slider").oninput = (e) => {
      applyZoomSizes(Number(e.target.value), false);
    };
    $("#zoom-slider").onchange = (e) => {
      const pct = normalizeThumbPct(e.target.value);
      apiPost("/api/prefs/save", { thumbSize: pct });
    };
    $("#btn-thumb-fit")?.addEventListener("click", () => {
      const curFit = document.body.classList.contains("lib-thumb-fit");
      applyThumbFitMode(curFit ? "fill" : "fit");
    });

    // BLOCCA COMPLETAMENTE LO ZOOM DELL'INTERFACCIA CON CTRL/CMD + ROTELLA & PINCH!
    // In Libreria ridimensiona le icone/miniature; in Sviluppo con selezioni multiple ridimensiona le anteprime/filmstrip!
    window.addEventListener("wheel", (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (state.lightboxOpen) {
        const cur = state.lbFit ? getLbFitScale() : state.lbScale;
        const clampedDy = Math.max(-140, Math.min(140, e.deltaY));
        setLbZoomAtPoint(cur * Math.exp(-clampedDy * 0.0045), e.clientX, e.clientY);
        return;
      }
      const ws = document.body.dataset.workspace || "library";
      if (ws === "library") {
        const curPct = normalizeThumbPct($("#zoom-slider")?.value || 50);
        const dir = e.deltaY < 0 ? 1 : -1;
        const step = Math.abs(e.deltaY) > 45 ? 6 : 3;
        applyZoomSizes(curPct + dir * step, true);
        return;
      }
      if (ws === "develop") {
        if (window.BagBridgeDevelop?.handleCtrlWheel) {
          window.BagBridgeDevelop.handleCtrlWheel(e);
        }
        return;
      }
    }, { passive: false, capture: true });

    ["gesturestart", "gesturechange", "gestureend"].forEach((evName) => {
      window.addEventListener(evName, (e) => { e.preventDefault(); }, { passive: false });
    });

    const chkOs = $("#chk-os-sync");
    if (chkOs) {
      chkOs.onchange = async (e) => {
        const val = Boolean(e.target.checked);
        await apiPost("/api/prefs/save", { syncOsLabels: val });
        showToast(val ? "Sync Finder / Esplora Risorse attiva!" : "Sync icone OS disattivata");
      };
    }

    const extBtn = $("#btn-explorer-ext");
    if (extBtn) {
      extBtn.onclick = async () => {
        const cur = await apiGet("/api/explorer-ext/status");
        if (cur.installed) {
          const r = await apiPost("/api/explorer-ext/uninstall", {});
          renderExplorerExtButton(r.status);
          showToast("Menu tasto destro Esplora Risorse rimosso.");
        } else {
          const r = await apiPost("/api/explorer-ext/install", {});
          if (r.ok) {
            renderExplorerExtButton(r.status);
            showToast("Menu «Etichetta BagBridge» installato in Esplora Risorse!");
          } else {
            showToast(r.error || "Errore installazione menu Esplora Risorse");
          }
        }
      };
    }

    $("#chk-hidden").onchange = async (e) => {
      state.showHidden = e.target.checked;
      state.expandedTree.clear();
      await apiPost("/api/prefs/save", { showHidden: state.showHidden });
      await navigateTo(state.currentPath, false);
    };

    $("#btn-clear-filters").onclick = () => {
      state.filters = emptyFilters();
      state.searchQuery = "";
      $("#search-input").value = "";
      applyFiltersAndRender();
    };

    $("#btn-clear-cache").onclick = async () => {
      await apiPost("/api/cache/clear", {});
      showToast("Cache miniature locale svuotata");
    };

    // Inspector actions
    $("#btn-quick-look").onclick = () => {
      const sel = getSelectedItems();
      if (sel.length === 1 && !sel[0].isDir) openLightbox(sel[0].path);
    };
    $("#btn-filmstrip-full").onclick = () => {
      const sel = getSelectedItems();
      if (sel[0] && !sel[0].isDir) openLightbox(sel[0].path);
    };
    $("#btn-open-os").onclick = () => {
      const sel = getSelectedItems();
      if (sel[0]) apiPost("/api/open-default", { path: sel[0].path });
    };
    $("#btn-reveal-os").onclick = () => {
      const sel = getSelectedItems();
      if (sel[0]) apiPost("/api/reveal", { path: sel[0].path });
    };
    $("#btn-rename-item").onclick = async () => {
      const sel = getSelectedItems();
      if (sel.length !== 1) return;
      const nn = window.prompt("Nuovo nome:", sel[0].name);
      if (!nn || !nn.trim() || nn.trim() === sel[0].name) return;
      const r = await apiPost("/api/rename", { path: sel[0].path, newName: nn.trim() });
      if (r.ok) {
        showToast("Rinominato!");
        await navigateTo(state.currentPath, false);
      } else {
        showToast(r.error || "Errore rinomina");
      }
    };

    // Inspector rating & labels & tags & notes
    $$("#rating-editor [data-rate]").forEach((b) => {
      b.onclick = () => {
        const targets = Array.from(state.selectedPaths);
        if (targets.length) applyMetadataUpdate(targets, { rating: Number(b.dataset.rate) });
      };
    });
    $$("#label-swatches [data-lbl]").forEach((b) => {
      b.onclick = () => {
        const targets = Array.from(state.selectedPaths);
        if (targets.length) applyMetadataUpdate(targets, { label: b.dataset.lbl });
      };
    });
    const addTagAction = () => {
      const inp = $("#tag-input");
      const raw = inp.value.trim();
      if (!raw) return;
      const tags = raw.split(",").map((x) => x.trim()).filter(Boolean);
      inp.value = "";
      const targets = Array.from(state.selectedPaths);
      if (targets.length && tags.length) applyMetadataUpdate(targets, { addTags: tags });
    };
    $("#btn-add-tag").onclick = addTagAction;
    $("#tag-input").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); addTagAction(); } };

    $("#notes-input").oninput = () => {
      clearTimeout(state.notesTimer);
      state.notesTimer = setTimeout(() => {
        const targets = Array.from(state.selectedPaths);
        if (targets.length) applyMetadataUpdate(targets, { notes: $("#notes-input").value });
      }, 650);
    };

    // Tasto destro sullo spazio vuoto della Libreria (per Incolla qui / Nuova cartella)
    $("#items-container")?.addEventListener("contextmenu", (e) => {
      if (e.target.closest(".media-card")) return;
      e.preventDefault();
      state.ctxOverrideTargets = null;
      state.ctxTargetDir = state.currentPath;
      state.ctxIsBackground = true;
      showContextMenu(e.clientX, e.clientY, { path: state.currentPath, name: "", isDir: true });
    });

    // Context menu clicks (funziona sia sulla griglia che sui nodi dell'albero cartelle che sullo sfondo!)
    document.addEventListener("click", hideContextMenu);
    $("#ctx-menu").onclick = async (e) => {
      e.stopPropagation();
      const targets = state.ctxOverrideTargets ? [...state.ctxOverrideTargets] : Array.from(state.selectedPaths);
      const targetPath = targets[0] || "";
      const pasteDest = state.ctxTargetDir || state.currentPath;
      const clbl = e.target.closest("[data-clbl]");
      if (clbl) {
        hideContextMenu();
        state.ctxOverrideTargets = null;
        await applyMetadataUpdate(targets, { label: clbl.dataset.clbl });
        return;
      }
      const crate = e.target.closest("[data-crate]");
      if (crate) {
        hideContextMenu();
        state.ctxOverrideTargets = null;
        await applyMetadataUpdate(targets, { rating: Number(crate.dataset.crate) });
        return;
      }
      const cprev = e.target.closest("[data-cprev]");
      if (cprev) {
        hideContextMenu();
        const sz = Number(cprev.dataset.cprev || 16384);
        const imgs = getSelectedItems().filter((it) => !it.isDir && (it.kind === "image" || it.kind === "raw" || it.kind === "hdr")).map((it) => it.path);
        state.ctxOverrideTargets = null;
        if (imgs.length) {
          window.BagBridgeDevelop?.regeneratePreviews?.(imgs, sz, true);
        } else if (state.currentPath) {
          window.BagBridgeDevelop?.regenerateFolderPreviews?.(state.currentPath, sz, true);
        }
        return;
      }
      if (e.target.closest("[data-cprev-folder]")) {
        hideContextMenu();
        state.ctxOverrideTargets = null;
        if (state.currentPath) {
          const sz = window.BagBridgeDevelop?.getPreviewSize?.() || 16384;
          window.BagBridgeDevelop?.regenerateFolderPreviews?.(state.currentPath, sz, false);
        }
        return;
      }
      if (e.target.closest("[data-cprev-del]")) {
        hideContextMenu();
        const imgs = getSelectedItems().filter((it) => !it.isDir && (it.kind === "image" || it.kind === "raw" || it.kind === "hdr")).map((it) => it.path);
        state.ctxOverrideTargets = null;
        if (imgs.length) window.BagBridgeDevelop?.deletePreviews?.(imgs);
        return;
      }
      const act = e.target.closest("[data-cact]")?.dataset.cact;
      hideContextMenu();
      const fromTree = Boolean(state.ctxOverrideTargets);
      state.ctxOverrideTargets = null;
      state.ctxIsBackground = false;

      if (act === "cut") {
        if (targets.length) setFileClipboard("cut", targets);
        return;
      }
      if (act === "copy") {
        if (targets.length) setFileClipboard("copy", targets);
        return;
      }
      if (act === "paste") {
        if (state.fileClipboard.paths.length && pasteDest) {
          await executeFileTransfer(state.fileClipboard.mode === "cut" ? "move" : "copy", [...state.fileClipboard.paths], pasteDest);
        }
        return;
      }
      if (act === "new-folder") {
        $("#btn-new-folder")?.click();
        return;
      }
      if (act === "develop") {
        const imgs = getSelectedItems().filter((it) => !it.isDir && (it.kind === "image" || it.kind === "raw" || it.kind === "hdr")).map((it) => it.path);
        if (imgs.length && window.BagBridgeDevelop?.openWithSelection) {
          window.BagBridgeDevelop.openWithSelection(imgs);
        } else {
          $(".ws-tab[data-ws='develop']")?.click();
        }
        return;
      }
      if (act === "vc-clone" || act === "vc-blank") {
        const imgs = getSelectedItems().filter((it) => !it.isDir && (it.kind === "image" || it.kind === "raw" || it.kind === "hdr")).map((it) => it.path);
        if (imgs.length) await createVirtualCopiesForPaths(imgs, act === "vc-clone");
        return;
      }
      if (act === "vc-delete") {
        const vcs = getSelectedItems().filter((it) => it.isVirtualCopy).map((it) => it.path);
        if (vcs.length) await deleteVirtualCopiesForPaths(vcs);
        return;
      }
      if (act === "edit-with") {
        const imgs = getSelectedItems().filter((it) => !it.isDir && (it.kind === "image" || it.kind === "raw" || it.kind === "hdr")).map((it) => it.path);
        if (imgs.length && window.BagBridgeDevelop?.openEditWithModal) {
          window.BagBridgeDevelop.openEditWithModal(imgs);
        }
        return;
      }
      if (act === "reset-original") {
        const imgs = getSelectedItems().filter((it) => !it.isDir && it.hasDevelop).map((it) => it.path);
        if (!imgs.length) return;
        const msg = imgs.length > 1
          ? `Ripristinare ${imgs.length} immagini all'originale rimuovendo tutte le modifiche di sviluppo, i livelli e le maschere?`
          : `Ripristinare questa immagine all'originale rimuovendo tutte le modifiche di sviluppo, i livelli e le maschere?`;
        if (!window.confirm(msg)) return;
        const r = await apiPost("/api/develop/reset", { paths: imgs });
        if (r.ok) {
          imgs.forEach((p) => {
            window.BagBridgeAPI?.markItemDevelop?.(p, false);
            window.BagBridgeAPI?.refreshItemThumb?.(p, Date.now(), false);
          });
          showToast(imgs.length > 1 ? `Ripristinate ${imgs.length} immagini all'originale` : "Immagine ripristinata all'originale");
        }
        return;
      }

      if (!targetPath) {
        if (act === "reveal" && state.currentPath) apiPost("/api/reveal", { path: state.currentPath });
        return;
      }

      if (act === "preview" && !fromTree) openLightbox(targetPath);
      else if (act === "open") {
        if (fromTree) navigateTo(targetPath, true);
        else apiPost("/api/open-default", { path: targetPath });
      } else if (act === "reveal-tree") {
        const it = state.itemByPath.get(normPathKey(targetPath));
        const folderToReveal = it && it.isDir ? it.path : state.currentPath;
        await revealPathInSidebarTree(folderToReveal);
      } else if (act === "reveal") apiPost("/api/reveal", { path: targetPath });
      else if (act === "favorite") {
        const r = await apiPost("/api/favorites/add", { path: targetPath });
        if (r.ok) { state.roots.favorites = r.favorites || []; renderSidebarRoots(); showToast("Aggiunto ai Preferiti"); }
      } else if (act === "batch-rename") {
        openBatchRenameModal(targets.length >= 2 ? targets : null);
      } else if (act === "rename") {
        const selIt = state.itemByPath.get(normPathKey(targetPath));
        if (selIt && selIt.isVirtualCopy) {
          const curLbl = selIt.vcLabel || `Copy ${selIt.vcId || 1}`;
          const nl = window.prompt(tr("Virtual Copy name:"), curLbl);
          if (nl && nl.trim() && nl.trim() !== curLbl) {
            const r = await apiPost("/api/virtual-copy/rename", { path: targetPath, label: nl.trim() });
            if (r.ok) {
              showToast(tr("Virtual Copy renamed!"));
              await navigateTo(state.currentPath, false);
            } else showToast(r.error || tr("Rename error"));
          }
          return;
        }
        const baseName = targetPath.split(/[\\/]/).filter(Boolean).pop() || "";
        const nn = window.prompt("Nuovo nome:", baseName);
        if (nn && nn.trim() && nn.trim() !== baseName) {
          const r = await apiPost("/api/rename", { path: targetPath, newName: nn.trim() });
          if (r.ok) {
            showToast("Rinominato!");
            state.expandedTree.clear();
            await navigateTo(state.currentPath, false);
          } else showToast(r.error || "Errore rinomina");
        }
      }
    };

    // Lightbox controls (Zoom Slider, Zoom Tool, Wheel Zoom, Click-Drag Pan)
    $("#lb-close").onclick = closeLightbox;
    $("#lb-prev").onclick = () => stepLightbox(-1);
    $("#lb-next").onclick = () => stepLightbox(1);
    $("#lb-zoom-btn").onclick = () => {
      if (!$("#lb-media-wrap img")) return;
      if (state.lbFit) setLbZoomAtPoint(1.0);
      else { state.lbFit = true; applyLbZoomUi(); }
    };
    $("#lb-zoom-tool")?.addEventListener("click", () => {
      state.lbZoomTool = !state.lbZoomTool;
      applyLbZoomUi();
    });
    $("#lb-zoom-slider")?.addEventListener("input", (e) => setLbZoomAtPoint(lbSliderToScale(e.target.value)));
    $("#lb-zin")?.addEventListener("click", () => setLbZoomAtPoint((state.lbFit ? getLbFitScale() : state.lbScale) * 1.25));
    $("#lb-zout")?.addEventListener("click", () => setLbZoomAtPoint((state.lbFit ? getLbFitScale() : state.lbScale) / 1.25));
    $$("[data-lbzoom]").forEach((btn) => btn.addEventListener("click", () => {
      const zv = btn.dataset.lbzoom;
      if (zv === "fit") { state.lbFit = true; state.lbPanX = 0; state.lbPanY = 0; applyLbZoomUi(); }
      else setLbZoomAtPoint(Number(zv));
    }));

    const lbStage = $("#lb-stage");
    lbStage?.addEventListener("wheel", (e) => {
      if (!state.lightboxOpen || !$("#lb-media-wrap img")) return;
      e.preventDefault();
      const cur = state.lbFit ? getLbFitScale() : state.lbScale;
      const dy = Math.max(-140, Math.min(140, e.deltaY));
      setLbZoomAtPoint(cur * Math.exp(-dy * 0.0022), e.clientX, e.clientY);
    }, { passive: false });

    lbStage?.addEventListener("mousedown", (e) => {
      if (!state.lightboxOpen || !$("#lb-media-wrap img")) return;
      if (e.target.closest(".lb-nav")) return;
      if (e.button !== 0 && e.button !== 1) return;
      e.preventDefault();
      if (state.lbZoomTool && e.button === 0) {
        state.lbScrub = {
          startX: e.clientX,
          startY: e.clientY,
          startScale: state.lbFit ? getLbFitScale() : state.lbScale,
          alt: e.altKey,
          moved: false,
        };
        return;
      }
      const fit = getLbFitScale();
      const sc = state.lbFit ? fit : state.lbScale;
      if (e.button === 1 || (!state.lbFit && sc > fit + 0.008)) {
        state.lbDrag = { startX: e.clientX, startY: e.clientY, ox: state.lbPanX, oy: state.lbPanY };
        lbStage.classList.add("lb-panning");
      }
    });
    window.addEventListener("mousemove", (e) => {
      if (state.lbScrub) {
        const dx = e.clientX - state.lbScrub.startX;
        if (Math.abs(dx) > 4) state.lbScrub.moved = true;
        if (state.lbScrub.moved) {
          setLbZoomAtPoint(state.lbScrub.startScale * Math.exp(dx * 0.0085), state.lbScrub.startX, state.lbScrub.startY);
        }
        return;
      }
      if (!state.lbDrag) return;
      state.lbPanX = state.lbDrag.ox + (e.clientX - state.lbDrag.startX);
      state.lbPanY = state.lbDrag.oy + (e.clientY - state.lbDrag.startY);
      applyLbZoomUi();
    });
    window.addEventListener("mouseup", () => {
      if (state.lbScrub) {
        const sc = state.lbScrub;
        state.lbScrub = null;
        if (!sc.moved) {
          setLbZoomAtPoint(sc.startScale * (sc.alt ? 1 / 1.25 : 1.25), sc.startX, sc.startY);
        }
      }
      if (state.lbDrag) {
        state.lbDrag = null;
        lbStage?.classList.remove("lb-panning");
      }
    });
    window.addEventListener("resize", () => {
      if (state.lightboxOpen) applyLbZoomUi();
    });

    $("#lb-open-os").onclick = () => { if (state.lightboxPath) apiPost("/api/open-default", { path: state.lightboxPath }); };
    $$("[data-lbrate]").forEach((b) => {
      b.onclick = () => { if (state.lightboxPath) applyMetadataUpdate([state.lightboxPath], { rating: Number(b.dataset.lbrate) }); };
    });
    $$("[data-lblbl]").forEach((b) => {
      b.onclick = () => { if (state.lightboxPath) applyMetadataUpdate([state.lightboxPath], { label: b.dataset.lblbl }); };
    });

    // Global Keyboard Shortcuts (Adobe Bridge + Capture One style!)
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && state.brOpen) {
        closeBatchRenameModal();
        return;
      }
      if (state.brOpen) return;

      const tag = (document.activeElement?.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return;

      // Le scorciatoie della Libreria (Spazio=Lightbox, F2, Ctrl+A, ecc.) operano solo in Libreria!
      if (document.body.dataset.workspace && document.body.dataset.workspace !== "library") return;

      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "r") {
        e.preventDefault();
        openBatchRenameModal();
        return;
      }
      if (e.key === "F2" && !state.lightboxOpen) {
        e.preventDefault();
        if (state.selectedPaths.size >= 2) openBatchRenameModal();
        else if (state.selectedPaths.size === 1) $("#btn-rename-item").click();
        return;
      }

      if (e.key === "Escape" && state.lightboxOpen) {
        closeLightbox();
        return;
      }
      if (e.key === " ") {
        e.preventDefault();
        if (state.lightboxOpen) closeLightbox();
        else {
          const sel = getSelectedItems();
          if (sel[0] && !sel[0].isDir) openLightbox(sel[0].path);
        }
        return;
      }

      if (state.lightboxOpen) {
        if (e.key === "ArrowRight") { e.preventDefault(); stepLightbox(1); return; }
        if (e.key === "ArrowLeft") { e.preventDefault(); stepLightbox(-1); return; }
        if (!e.ctrlKey && !e.metaKey && !e.altKey) {
          if (e.key === "+" || e.key === "=") { e.preventDefault(); setLbZoomAtPoint((state.lbFit ? getLbFitScale() : state.lbScale) * 1.25); return; }
          if (e.key === "-") { e.preventDefault(); setLbZoomAtPoint((state.lbFit ? getLbFitScale() : state.lbScale) / 1.25); return; }
          if (e.key.toLowerCase() === "z") { e.preventDefault(); state.lbZoomTool = !state.lbZoomTool; applyLbZoomUi(); return; }
        }
      }

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
        const kl = e.key.toLowerCase();
        // Blocca zoom pagina con Ctrl/Cmd + / - / 0 in Libreria: scala invece le miniature!
        if (!state.lightboxOpen && (e.key === "+" || e.key === "=" || e.key === "-" || e.key === "_" || e.key === "0")) {
          e.preventDefault();
          const curPct = normalizeThumbPct($("#zoom-slider")?.value || 50);
          if (e.key === "0") applyZoomSizes(50, true);
          else if (e.key === "+" || e.key === "=") applyZoomSizes(curPct + 8, true);
          else applyZoomSizes(curPct - 8, true);
          return;
        }
        // Cmd/Ctrl + ' : Crea Copia Virtuale degli scatti selezionati
        if (e.key === "'" && state.selectedPaths.size > 0 && !state.lightboxOpen) {
          const imgs = getSelectedItems().filter((it) => !it.isDir && (it.kind === "image" || it.kind === "raw" || it.kind === "hdr")).map((it) => it.path);
          if (imgs.length) {
            e.preventDefault();
            createVirtualCopiesForPaths(imgs, true);
            return;
          }
        }
        if (kl === "x" && state.selectedPaths.size > 0 && !state.lightboxOpen) {
          e.preventDefault();
          setFileClipboard("cut", Array.from(state.selectedPaths));
          return;
        }
        if (kl === "c" && state.selectedPaths.size > 0 && !state.lightboxOpen) {
          e.preventDefault();
          setFileClipboard("copy", Array.from(state.selectedPaths));
          return;
        }
        if (kl === "v" && state.fileClipboard.paths.length > 0 && state.currentPath && !state.lightboxOpen) {
          e.preventDefault();
          executeFileTransfer(state.fileClipboard.mode === "cut" ? "move" : "copy", [...state.fileClipboard.paths], state.currentPath);
          return;
        }
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        state.selectedPaths.clear();
        state.filtered.forEach((it) => state.selectedPaths.add(it.path));
        syncSelectionClasses();
        renderInspector();
        return;
      }

      if (e.key === "Backspace" && !state.lightboxOpen && state.parentPath) {
        e.preventDefault();
        navigateTo(state.parentPath, true);
        return;
      }

      const targets = state.lightboxOpen ? [state.lightboxPath] : Array.from(state.selectedPaths);
      if (!targets.length) return;

      // 0-5 stelle
      if (/^[0-5]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        applyMetadataUpdate(targets, { rating: Number(e.key) });
        return;
      }
      // X = Rifiuta (-1)
      if (e.key.toLowerCase() === "x" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        applyMetadataUpdate(targets, { rating: -1 });
        return;
      }
      // 6-9 etichette colore stile Bridge (6=Rosso, 7=Giallo, 8=Verde, 9=Blu)
      const colorKeys = { "6": "Red", "7": "Yellow", "8": "Green", "9": "Blue" };
      if (colorKeys[e.key] && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        const first = state.items.find((x) => x.path === targets[0]);
        const nextLbl = first && first.label === colorKeys[e.key] ? "" : colorKeys[e.key];
        applyMetadataUpdate(targets, { label: nextLbl });
        return;
      }

      // Frecce nella griglia
      if (!state.lightboxOpen && (e.key === "ArrowRight" || e.key === "ArrowLeft") && state.filtered.length) {
        e.preventDefault();
        const cur = state.lastClickedIndex >= 0 ? state.lastClickedIndex : 0;
        const nxt = Math.max(0, Math.min(state.filtered.length - 1, cur + (e.key === "ArrowRight" ? 1 : -1)));
        state.selectedPaths.clear();
        state.selectedPaths.add(state.filtered[nxt].path);
        state.primarySelectedPath = state.filtered[nxt].path;
        state.lastClickedIndex = nxt;
        syncSelectionClasses();
        const activeCard = state.cardByPath.get(normPathKey(state.filtered[nxt].path));
        if (activeCard) activeCard.scrollIntoView({ block: "nearest" });
        renderInspector();
        updateFilmstripStage();
      }
      if (!state.lightboxOpen && e.key === "Enter") {
        const first = getSelectedItems()[0];
        if (first) {
          if (first.isDir) navigateTo(first.path, true);
          else openLightbox(first.path);
        }
      }
    });
  }

  window.BagBridgeAPI = {
    getState: () => state,
    isLightboxOpen: () => Boolean(state.lightboxOpen),
    stepLightboxZoom: (deltaPct) => {
      if (!state.lightboxOpen) return;
      if (deltaPct === 0) { state.lbFit = true; state.lbPanX = 0; state.lbPanY = 0; applyLbZoomUi(); return; }
      const curPct = Math.round((state.lbFit ? getLbFitScale() : state.lbScale) * 100);
      setLbZoomAtPoint(Math.max(15, Math.min(500, curPct + deltaPct)) / 100);
    },
    getFilteredItems: () => state.filtered || [],
    getSelectedItems: () => getSelectedItems(),
    getCurrentPath: () => state.currentPath || "",
    thumbUrl: (p, sz, mt, dv) => thumbUrl(p, sz, mt, dv),
    showToast: (msg, ms) => showToast(msg, ms),
    navigateTo: (path, pushHistory = true) => (path ? navigateTo(path, pushHistory) : Promise.resolve()),
    refreshFolder: () => (state.currentPath ? navigateTo(state.currentPath, false) : Promise.resolve()),
    createVirtualCopy: (paths, cloneEdits = true) => createVirtualCopiesForPaths(paths, cloneEdits),
    deleteVirtualCopy: (paths) => deleteVirtualCopiesForPaths(paths),
    getTheme: () => state.theme || "dark",
    applyTheme: (mode) => applyTheme(mode),
    getLibraryLayout: () => {
      const rootStyle = getComputedStyle(document.documentElement);
      return {
        leftW: parseInt(rootStyle.getPropertyValue("--left-w"), 10) || 278,
        rightW: parseInt(rootStyle.getPropertyValue("--right-w"), 10) || 306,
        viewMode: state.viewMode || "grid",
        thumbSize: normalizeThumbPct($("#zoom-slider")?.value || 50),
        sortBy: state.sortBy || "name",
        sortAsc: state.sortAsc !== false,
      };
    },
    applyLibraryLayout: (cfg = {}) => {
      if (cfg.leftW && cfg.leftW >= 210 && cfg.leftW <= 480) {
        document.documentElement.style.setProperty("--left-w", cfg.leftW + "px");
        try { localStorage.setItem("bagbridge_left_w", String(cfg.leftW)); } catch (_) {}
      }
      if (cfg.rightW && cfg.rightW >= 220 && cfg.rightW <= 520) {
        document.documentElement.style.setProperty("--right-w", cfg.rightW + "px");
        try { localStorage.setItem("bagbridge_right_w", String(cfg.rightW)); } catch (_) {}
      }
      if (cfg.thumbSize) {
        const sz = normalizeThumbPct(cfg.thumbSize);
        const sl = $("#zoom-slider");
        if (sl) sl.value = String(sz);
        applyZoomSizes(sz);
      }
      if (cfg.sortBy) {
        state.sortBy = cfg.sortBy;
        const ss = $("#sort-select");
        if (ss) ss.value = cfg.sortBy;
      }
      if (typeof cfg.sortAsc === "boolean") {
        state.sortAsc = cfg.sortAsc;
        const sd = $("#btn-sort-dir");
        if (sd) sd.textContent = state.sortAsc ? "↓" : "↑";
      }
      if (cfg.viewMode && ["grid", "filmstrip", "list"].includes(cfg.viewMode)) {
        state.viewMode = cfg.viewMode;
        $$("[data-vmode]").forEach((x) => x.classList.toggle("active", x.dataset.vmode === state.viewMode));
      }
      try { applyFiltersAndRender(); } catch (_) {}
    },
    refreshItemThumb: (path, devMtime, hasDev = null) => {
      const key = normPathKey(path);
      const it = (state.items || []).find((x) => normPathKey(x.path) === key);
      const dv = devMtime || Date.now();
      if (it) {
        it.devMtime = dv;
        it.needsThumbRender = false;
        if (hasDev !== null) it.hasDevelop = Boolean(hasDev);
      }
      const card = state.cardByPath.get(key);
      if (card) {
        const img = card.querySelector("img.card-img-thumb");
        if (img) {
          const isList = state.viewMode === "list";
          img.src = thumbUrl(path, isList ? 128 : 720, it?.mtimeNs || it?.mtime || "", dv);
        }
      }
      if (state.inspectorPreviewPath && normPathKey(state.inspectorPreviewPath) === key) {
        state.inspectorPreviewPath = "";
        renderInspector(true);
      }
    },
    markItemDevelop: (path, hasDev) => {
      const it = (state.items || []).find((x) => normPathKey(x.path) === normPathKey(path));
      if (it) it.hasDevelop = Boolean(hasDev);
      const card = state.cardByPath.get(normPathKey(path));
      if (card) {
        const box = card.querySelector(".card-thumb-box");
        const existing = box?.querySelector(".card-dev-badge");
        if (hasDev && box && !existing) {
          const sp = document.createElement("span");
          sp.className = "card-dev-badge";
          sp.title = tr("Develop edits saved in BagBridge/Settings/");
          sp.textContent = "DEV";
          box.appendChild(sp);
        } else if (!hasDev && existing) {
          existing.remove();
        }
      }
    },
  };

  document.addEventListener("DOMContentLoaded", init);
})();
