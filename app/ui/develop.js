/* ==============================================================================
   BagBridge v2.1 — Modulo Sviluppo RAW GPU Pro (stile Capture One + Camera Raw)
   - Multi-Livello con Maschere (Pennello, Gomma, Gradiente, Radiale, Selezione Colore)
     + Anteprima Maschera + Riordinamento Drag & Drop + Overlay Maschera (M)
   - Ritocco non distruttivo: Rimozione Polvere (1 clic), Ripara (Heal), Clona (Clone)
   - Color Editor Avanzato con Contagocce Tono + Espansione/Sfumatura + Solo Selezione
   - Simulazione Pellicola (10 profili, anche su livello separato) + 3D LUT (.cube)
   - Grana Pellicola stile Capture One (6 tipi) + Vignettatura stile Lightroom (5 controlli)
   - Prospettiva & Geometria Camera Raw (omografia 3D + griglia automatica)
   - Undo / Redo (Cmd/Ctrl+Z) + Pannello EXIF ICC & Storico Modifiche apribile/chiudibile
   - Compatibile WebGL 1.0: MacBook Pro ARM, Mac Pro 2013 Intel AMD, Windows 11 RTX 3070
   ============================================================================== */
(() => {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const MASK_RES = 2048;
  const BAND_ORDER = ["red", "orange", "yellow", "green", "cyan", "blue", "purple", "magenta"];
  const BAND_HUES = { red: 0.0, orange: 0.083, yellow: 0.166, green: 0.333, cyan: 0.5, blue: 0.64, purple: 0.775, magenta: 0.9 };

  // 37 Profili di Interpretazione Fotocamera (Matrice 3x3 lineare RGB a righe sommate=1.0 + tonalità/split/B&N)
  const CAMERA_PROFILES = {
    // Fujifilm X-Trans / Simulazioni Pellicola
    fuji_provia: {
      name: "Fuji PROVIA / Standard",
      m: [1.03, -0.02, -0.01,  -0.01, 1.02, -0.01,  0.00, -0.02, 1.02],
      sh: [-0.004, 0.001, 0.008], hi: [0.006, 0.004, 0.000], t: [1.04, 1.04, 0.002, 0.0],
    },
    fuji_velvia: {
      name: "Fuji Velvia / Vivid",
      m: [1.14, -0.10, -0.04,  -0.05, 1.12, -0.07,  0.02, -0.09, 1.07],
      sh: [0.006, -0.002, 0.014], hi: [0.012, 0.006, 0.004], t: [1.18, 1.24, -0.004, 0.0],
    },
    fuji_astia: {
      name: "Fuji ASTIA / Soft",
      m: [1.02, -0.01, -0.01,  0.01, 1.00, -0.01,  0.00, -0.03, 1.03],
      sh: [0.008, 0.006, 0.006], hi: [0.008, 0.005, 0.000], t: [0.95, 1.06, 0.012, 0.0],
    },
    fuji_classic_chrome: {
      name: "Fuji Classic Chrome",
      m: [0.95, 0.06, -0.01,  -0.02, 0.99, 0.03,  -0.03, 0.06, 0.97],
      sh: [-0.012, 0.006, 0.018], hi: [0.012, 0.006, -0.010], t: [1.10, 0.80, 0.010, 0.0],
    },
    fuji_classic_neg: {
      name: "Fuji Classic Neg.",
      m: [1.08, -0.05, -0.03,  -0.06, 1.04, 0.02,  -0.04, 0.07, 0.97],
      sh: [-0.020, 0.016, 0.014], hi: [0.022, 0.006, -0.012], t: [1.18, 0.90, 0.008, 0.0],
    },
    fuji_nostalgic_neg: {
      name: "Fuji Nostalgic Neg.",
      m: [1.07, 0.01, -0.08,  0.02, 1.01, -0.03,  -0.04, 0.03, 1.01],
      sh: [-0.004, 0.012, 0.016], hi: [0.026, 0.014, -0.018], t: [1.02, 0.94, 0.016, 0.0],
    },
    fuji_reala_ace: {
      name: "Fuji REALA ACE",
      m: [1.04, -0.03, -0.01,  -0.01, 1.03, -0.02,  0.00, -0.01, 1.01],
      sh: [-0.004, 0.003, 0.008], hi: [0.006, 0.004, -0.002], t: [1.11, 0.98, 0.004, 0.0],
    },
    fuji_pro_neg_hi: {
      name: "Fuji PRO Neg. Hi",
      m: [1.01, 0.00, -0.01,  0.00, 1.01, -0.01,  0.00, 0.01, 0.99],
      sh: [-0.004, 0.002, 0.006], hi: [0.008, 0.004, -0.004], t: [1.10, 0.92, 0.006, 0.0],
    },
    fuji_pro_neg_std: {
      name: "Fuji PRO Neg. Std",
      m: [0.99, 0.01, 0.00,  0.01, 0.99, 0.00,  0.00, 0.02, 0.98],
      sh: [0.004, 0.004, 0.006], hi: [0.006, 0.004, -0.002], t: [0.90, 0.88, 0.018, 0.0],
    },
    fuji_eterna: {
      name: "Fuji ETERNA / Cinema",
      m: [0.96, 0.04, 0.00,  0.01, 0.98, 0.01,  -0.01, 0.04, 0.97],
      sh: [-0.006, 0.010, 0.015], hi: [0.006, 0.005, -0.006], t: [0.84, 0.72, 0.032, 0.0],
    },
    fuji_eterna_bleach: {
      name: "Fuji ETERNA Bleach Bypass",
      m: [0.92, 0.06, 0.02,  0.03, 0.95, 0.02,  0.02, 0.06, 0.92],
      sh: [-0.008, 0.004, 0.010], hi: [0.010, 0.008, -0.004], t: [1.28, 0.44, 0.004, 0.0],
    },
    fuji_acros: {
      name: "Fuji ACROS",
      m: [1, 0, 0,  0, 1, 0,  0, 0, 1],
      sh: [0, 0, 0], hi: [0, 0, 0], t: [1.18, 0.0, 0.003, 1.0], bw: [0.27, 0.63, 0.10],
    },
    fuji_acros_r: {
      name: "Fuji ACROS + Filtro Rosso",
      m: [1, 0, 0,  0, 1, 0,  0, 0, 1],
      sh: [0, 0, 0], hi: [0, 0, 0], t: [1.24, 0.0, 0.000, 1.0], bw: [0.62, 0.34, 0.04],
    },
    // Nikon Picture Control (D810 / D800E)
    nikon_standard: {
      name: "Nikon Standard",
      m: [1.03, -0.02, -0.01,  -0.01, 1.02, -0.01,  0.00, -0.01, 1.01],
      sh: [0.000, 0.000, 0.003], hi: [0.004, 0.002, -0.002], t: [1.04, 1.03, 0.000, 0.0],
    },
    nikon_neutral: {
      name: "Nikon Neutral",
      m: [1.00, 0.00, 0.00,  0.00, 1.00, 0.00,  0.00, 0.00, 1.00],
      sh: [0.000, 0.000, 0.000], hi: [0.000, 0.000, 0.000], t: [0.95, 0.94, 0.008, 0.0],
    },
    nikon_flat: {
      name: "Nikon Flat (Max DR)",
      m: [0.98, 0.01, 0.01,  0.01, 0.98, 0.01,  0.01, 0.01, 0.98],
      sh: [0.002, 0.002, 0.002], hi: [0.000, 0.000, 0.000], t: [0.80, 0.84, 0.036, 0.0],
    },
    nikon_portrait: {
      name: "Nikon Portrait",
      m: [1.04, -0.02, -0.02,  0.01, 0.99, 0.00,  0.00, -0.01, 1.01],
      sh: [0.006, 0.002, 0.000], hi: [0.008, 0.004, -0.002], t: [0.94, 0.96, 0.010, 0.0],
    },
    nikon_landscape: {
      name: "Nikon Landscape",
      m: [1.05, -0.04, -0.01,  -0.04, 1.09, -0.05,  -0.01, -0.05, 1.06],
      sh: [-0.002, 0.002, 0.008], hi: [0.006, 0.004, 0.002], t: [1.10, 1.14, 0.000, 0.0],
    },
    nikon_vivid: {
      name: "Nikon Vivid",
      m: [1.10, -0.07, -0.03,  -0.04, 1.09, -0.05,  0.01, -0.07, 1.06],
      sh: [0.002, 0.000, 0.008], hi: [0.010, 0.006, -0.002], t: [1.14, 1.20, -0.002, 0.0],
    },
    nikon_mono: {
      name: "Nikon Monochrome",
      m: [1, 0, 0,  0, 1, 0,  0, 0, 1],
      sh: [0, 0, 0], hi: [0, 0, 0], t: [1.08, 0.0, 0.004, 1.0], bw: [0.30, 0.59, 0.11],
    },
    // Sony Creative Look (A7R II / A7R III)
    sony_st: {
      name: "Sony ST (Standard)",
      m: [1.02, -0.01, -0.01,  -0.01, 1.02, -0.01,  0.00, -0.01, 1.01],
      sh: [-0.002, 0.000, 0.004], hi: [0.004, 0.003, 0.000], t: [1.05, 1.03, 0.002, 0.0],
    },
    sony_pt: {
      name: "Sony PT (Portrait)",
      m: [1.05, -0.02, -0.03,  0.01, 0.99, 0.00,  0.00, -0.01, 1.01],
      sh: [0.006, 0.003, 0.002], hi: [0.010, 0.005, -0.004], t: [0.94, 0.97, 0.012, 0.0],
    },
    sony_nt: {
      name: "Sony NT (Neutral)",
      m: [0.99, 0.01, 0.00,  0.00, 1.00, 0.00,  0.00, 0.01, 0.99],
      sh: [0.000, 0.000, 0.002], hi: [0.002, 0.002, 0.000], t: [0.93, 0.91, 0.012, 0.0],
    },
    sony_vv: {
      name: "Sony VV (Vivid)",
      m: [1.11, -0.08, -0.03,  -0.04, 1.09, -0.05,  0.01, -0.06, 1.05],
      sh: [0.000, 0.002, 0.010], hi: [0.010, 0.006, 0.000], t: [1.15, 1.22, 0.000, 0.0],
    },
    sony_fl: {
      name: "Sony FL (Film)",
      m: [1.02, 0.01, -0.03,  -0.03, 1.01, 0.02,  -0.03, 0.05, 0.98],
      sh: [-0.012, 0.008, 0.016], hi: [0.012, 0.006, -0.008], t: [1.14, 0.86, 0.010, 0.0],
    },
    sony_in: {
      name: "Sony IN (Instant)",
      m: [1.01, 0.02, -0.03,  0.00, 1.00, 0.00,  -0.02, 0.04, 0.98],
      sh: [-0.006, 0.010, 0.014], hi: [0.016, 0.010, -0.012], t: [0.92, 0.82, 0.028, 0.0],
    },
    sony_slog_flat: {
      name: "Sony S-Log Flat",
      m: [0.96, 0.02, 0.02,  0.02, 0.96, 0.02,  0.02, 0.02, 0.96],
      sh: [0.004, 0.004, 0.004], hi: [0.000, 0.000, 0.000], t: [0.74, 0.78, 0.048, 0.0],
    },
    sony_bw: {
      name: "Sony B&W",
      m: [1, 0, 0,  0, 1, 0,  0, 0, 1],
      sh: [0, 0, 0], hi: [0, 0, 0], t: [1.12, 0.0, 0.004, 1.0], bw: [0.29, 0.60, 0.11],
    },
    // Canon Picture Style (EOS 5DS R)
    canon_standard: {
      name: "Canon Standard",
      m: [1.05, -0.03, -0.02,  0.00, 1.01, -0.01,  0.01, -0.02, 1.01],
      sh: [0.004, 0.001, 0.002], hi: [0.008, 0.003, -0.003], t: [1.06, 1.05, 0.000, 0.0],
    },
    canon_portrait: {
      name: "Canon Portrait",
      m: [1.06, -0.02, -0.04,  0.02, 0.98, 0.00,  0.01, -0.02, 1.01],
      sh: [0.008, 0.003, 0.000], hi: [0.010, 0.005, -0.004], t: [0.95, 1.00, 0.008, 0.0],
    },
    canon_landscape: {
      name: "Canon Landscape",
      m: [1.04, -0.03, -0.01,  -0.04, 1.10, -0.06,  -0.01, -0.06, 1.07],
      sh: [-0.004, 0.003, 0.010], hi: [0.006, 0.004, 0.002], t: [1.12, 1.16, 0.000, 0.0],
    },
    canon_neutral: {
      name: "Canon Neutral",
      m: [1.00, 0.00, 0.00,  0.00, 1.00, 0.00,  0.00, 0.00, 1.00],
      sh: [0.000, 0.000, 0.000], hi: [0.000, 0.000, 0.000], t: [0.94, 0.93, 0.008, 0.0],
    },
    canon_faithful: {
      name: "Canon Faithful",
      m: [1.02, -0.01, -0.01,  0.01, 0.99, 0.00,  0.00, 0.00, 1.00],
      sh: [0.002, 0.001, 0.000], hi: [0.004, 0.002, -0.002], t: [0.97, 0.96, 0.005, 0.0],
    },
    canon_fine_detail: {
      name: "Canon Fine Detail",
      m: [1.03, -0.02, -0.01,  0.00, 1.01, -0.01,  0.00, -0.01, 1.01],
      sh: [0.002, 0.001, 0.002], hi: [0.004, 0.002, -0.001], t: [1.03, 1.01, 0.002, 0.0],
    },
    canon_mono: {
      name: "Canon Monochrome",
      m: [1, 0, 0,  0, 1, 0,  0, 0, 1],
      sh: [0, 0, 0], hi: [0, 0, 0], t: [1.10, 0.0, 0.004, 1.0], bw: [0.31, 0.58, 0.11],
    },
    // Universali
    univ_high_contrast: {
      name: "Universale · Contrasto Alto",
      m: [1.04, -0.02, -0.02,  -0.02, 1.04, -0.02,  -0.02, -0.02, 1.04],
      sh: [0.000, 0.000, 0.004], hi: [0.006, 0.004, 0.000], t: [1.22, 1.08, -0.006, 0.0],
    },
    univ_cinema_log: {
      name: "Universale · Cinema Log",
      m: [0.96, 0.03, 0.01,  0.01, 0.97, 0.02,  0.00, 0.03, 0.97],
      sh: [-0.006, 0.008, 0.014], hi: [0.010, 0.006, -0.008], t: [0.82, 0.78, 0.040, 0.0],
    },
  };

  // 32 Simulazioni Pellicola Parametriche (gamma RGB, split ombre/luci, contrasto, sat, blackLift, bwMix, pesi B&N)
  const FILM_PROFILES = {
    // Kodak Colore Negativo
    portra160:      { g: [0.985, 0.995, 1.018], sh: [0.018, 0.012, 0.006], hi: [0.012, 0.008, -0.004], t: [0.96, 0.91, 0.020, 0.0] },
    portra400:      { g: [0.965, 0.990, 1.035], sh: [0.028, 0.018, 0.008], hi: [0.018, 0.010, -0.008], t: [0.98, 0.94, 0.026, 0.0] },
    portra800:      { g: [0.950, 0.985, 1.045], sh: [0.032, 0.020, 0.006], hi: [0.024, 0.014, -0.010], t: [1.04, 1.05, 0.024, 0.0] },
    gold200:        { g: [0.940, 0.985, 1.085], sh: [0.024, 0.014, -0.012], hi: [0.030, 0.018, -0.018], t: [1.10, 1.10, 0.012, 0.0] },
    colorplus200:   { g: [0.955, 0.980, 1.090], sh: [0.026, 0.022, -0.006], hi: [0.026, 0.018, -0.016], t: [1.05, 1.02, 0.025, 0.0] },
    ultramax400:    { g: [0.960, 1.005, 0.985], sh: [0.005, 0.008, 0.022], hi: [0.022, 0.012, -0.012], t: [1.14, 1.14, 0.010, 0.0] },
    ektar100:       { g: [0.950, 1.015, 0.990], sh: [0.008, -0.004, 0.012], hi: [0.016, 0.004, -0.006], t: [1.18, 1.24, 0.004, 0.0] },
    proimage100:    { g: [0.970, 0.992, 1.030], sh: [0.018, 0.012, 0.004], hi: [0.018, 0.012, -0.008], t: [1.04, 1.02, 0.014, 0.0] },
    // Kodak Diapositiva & Cinema
    ektachrome100:  { g: [1.015, 0.998, 0.960], sh: [-0.012, 0.004, 0.028], hi: [-0.004, 0.004, 0.012], t: [1.15, 1.08, 0.000, 0.0] },
    kodachrome64:   { g: [0.945, 0.995, 1.055], sh: [0.012, -0.006, 0.008], hi: [0.024, 0.014, -0.016], t: [1.22, 1.12, -0.006, 0.0] },
    vision250d:     { g: [0.980, 0.995, 1.020], sh: [-0.014, 0.010, 0.022], hi: [0.020, 0.010, -0.010], t: [1.02, 0.95, 0.022, 0.0] },
    vision500t:     { g: [1.025, 0.995, 0.945], sh: [-0.022, 0.016, 0.044], hi: [0.026, 0.010, -0.012], t: [1.06, 0.96, 0.018, 0.0] },
    cinestill800:   { g: [1.010, 0.995, 0.940], sh: [-0.024, 0.024, 0.056], hi: [0.052, 0.018, -0.024], t: [1.12, 1.06, 0.014, 0.0] },
    // Fujifilm Simulazioni & Pellicole
    provia100f:     { g: [0.995, 0.995, 0.990], sh: [-0.004, 0.002, 0.010], hi: [0.006, 0.006, 0.004], t: [1.08, 1.06, 0.004, 0.0] },
    velvia50:       { g: [0.975, 0.965, 0.965], sh: [0.008, 0.004, 0.014], hi: [0.012, 0.008, 0.006], t: [1.22, 1.32, 0.000, 0.0] },
    velvia100:      { g: [0.960, 0.975, 0.985], sh: [0.012, 0.002, 0.010], hi: [0.018, 0.008, -0.004], t: [1.18, 1.26, 0.002, 0.0] },
    classic_chrome: { g: [0.985, 1.010, 1.020], sh: [-0.010, 0.006, 0.020], hi: [0.014, 0.006, -0.012], t: [1.10, 0.80, 0.012, 0.0] },
    classic_neg:    { g: [0.955, 1.015, 1.010], sh: [-0.022, 0.018, 0.016], hi: [0.026, 0.008, -0.014], t: [1.20, 0.92, 0.008, 0.0] },
    pro400h:        { g: [1.015, 0.980, 0.985], sh: [-0.006, 0.024, 0.022], hi: [0.010, 0.012, 0.006], t: [0.94, 0.92, 0.032, 0.0] },
    superia400:     { g: [1.005, 0.972, 1.010], sh: [-0.014, 0.024, 0.012], hi: [0.016, 0.010, -0.008], t: [1.08, 1.06, 0.016, 0.0] },
    eterna:         { g: [0.995, 1.000, 1.005], sh: [-0.008, 0.010, 0.016], hi: [0.008, 0.006, -0.006], t: [0.86, 0.72, 0.038, 0.0] },
    astia:          { g: [0.985, 0.995, 1.010], sh: [0.012, 0.008, 0.008], hi: [0.010, 0.006, 0.000], t: [0.95, 1.04, 0.018, 0.0] },
    // Bianco & Nero Classiche
    acros100:       { g: [1.0, 1.0, 1.0], sh: [0.0, 0.0, 0.0], hi: [0.0, 0.0, 0.0], t: [1.18, 0.0, 0.004, 1.0], bw: [0.28, 0.62, 0.10] },
    hp5:            { g: [1.0, 1.0, 1.0], sh: [0.0, 0.0, 0.0], hi: [0.0, 0.0, 0.0], t: [0.96, 0.0, 0.036, 1.0], bw: [0.32, 0.54, 0.14] },
    delta100:       { g: [1.0, 1.0, 1.0], sh: [0.0, 0.0, 0.0], hi: [0.0, 0.0, 0.0], t: [1.12, 0.0, 0.008, 1.0], bw: [0.30, 0.58, 0.12] },
    fp4:            { g: [1.0, 1.0, 1.0], sh: [0.0, 0.0, 0.0], hi: [0.0, 0.0, 0.0], t: [1.04, 0.0, 0.018, 1.0], bw: [0.34, 0.54, 0.12] },
    panf50:         { g: [1.0, 1.0, 1.0], sh: [0.0, 0.0, 0.0], hi: [0.0, 0.0, 0.0], t: [1.26, 0.0, -0.005, 1.0], bw: [0.26, 0.60, 0.14] },
    trix400:        { g: [1.0, 1.0, 1.0], sh: [0.0, 0.0, 0.0], hi: [0.0, 0.0, 0.0], t: [1.30, 0.0, 0.006, 1.0], bw: [0.36, 0.50, 0.14] },
    tmax400:        { g: [1.0, 1.0, 1.0], sh: [0.0, 0.0, 0.0], hi: [0.0, 0.0, 0.0], t: [1.08, 0.0, 0.012, 1.0], bw: [0.30, 0.59, 0.11] },
    apx100:         { g: [1.0, 1.0, 1.0], sh: [0.0, 0.0, 0.0], hi: [0.0, 0.0, 0.0], t: [1.14, 0.0, 0.016, 1.0], bw: [0.38, 0.48, 0.14] },
    // Istantanee & Creative
    polaroid_sx70:  { g: [0.975, 0.965, 1.060], sh: [0.014, 0.036, 0.018], hi: [0.036, 0.022, -0.018], t: [0.92, 0.88, 0.045, 0.0] },
    lomo400:        { g: [0.940, 0.985, 0.965], sh: [0.018, -0.006, 0.024], hi: [0.028, 0.014, -0.014], t: [1.24, 1.28, 0.006, 0.0] },
  };
  const GRAIN_TYPES = { fine: 0, silver: 1, soft: 2, cubic: 3, tabular: 4, harsh: 5 };

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function uid(prefix = "l") {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  }

  function defaultAdjustSettings() {
    return {
      version: 1,
      enabled: true,
      filmCurve: "sigmoid",
      cameraProfile: { auto: true, profile: "auto", strength: 100 },
      wbTemp: 0,
      wbTint: 0,
      exposure: 0,
      contrast: 0,
      brightness: 0,
      saturation: 0,
      vibrance: 0,
      hdrHighlights: 0,
      hdrShadows: 0,
      hdrWhites: 0,
      hdrBlacks: 0,
      clarity: 0,
      structure: 0,
      sharpness: 0,
      denoise: { luma: 0, lumaDetail: 50, chroma: 0, chromaDetail: 50 },
      vignette: 0,
      lumaCurve: [[0, 0], [1, 1]],
      rgbCurve: [[0, 0], [1, 1]],
      rCurve: [[0, 0], [1, 1]],
      gCurve: [[0, 0], [1, 1]],
      bCurve: [[0, 0], [1, 1]],
      colorBalance: {
        shadows: { h: 0, s: 0, l: 0 },
        midtones: { h: 0, s: 0, l: 0 },
        highlights: { h: 0, s: 0, l: 0 },
      },
      colorEditor: {
        red: { h: 0, s: 0, l: 0 }, orange: { h: 0, s: 0, l: 0 },
        yellow: { h: 0, s: 0, l: 0 }, green: { h: 0, s: 0, l: 0 },
        cyan: { h: 0, s: 0, l: 0 }, blue: { h: 0, s: 0, l: 0 },
        purple: { h: 0, s: 0, l: 0 }, magenta: { h: 0, s: 0, l: 0 },
      },
      colorPick: {
        enabled: false, targetHue: 0, targetSat: 0.5, targetLuma: 0.5,
        hueRange: 18, feather: 35, satMin: 0, satMax: 100, lumaMin: 0, lumaMax: 100,
        hueShift: 0, satShift: 0, lumaShift: 0,
      },
      skinTone: {
        enabled: false, targetHue: 0.055, targetSat: 0.36, targetLuma: 0.62,
        hueRange: 24, feather: 42,
        unifHue: 0, unifSat: 0, unifLuma: 0,
        amtHue: 0, amtSat: 0, amtLuma: 0, smooth: 0,
      },
      bw: {
        enabled: false, red: 0, yellow: 0, green: 0, cyan: 0, blue: 0, magenta: 0,
        hiHue: 42, hiSat: 0, shHue: 215, shSat: 0,
      },
      filmSim: { preset: "none", intensity: 100 },
      lut: { name: "", intensity: 100 },
      grain: { type: "fine", impact: 0, granularity: 35, seed: 1 },
      vignettePro: { amount: 0, midpoint: 50, roundness: 0, feather: 50, highlights: 0 },
      crop: { x: 0, y: 0, w: 1, h: 1, angle: 0, rot90: 0, aspect: "free", dpi: 300 },
      lens: { enabled: false, auto: true, profile: "", distortion: 0, vignette: 0, ca: 0 },
      geometry: { vertical: 0, horizontal: 0, rotate: 0, aspect: 0, scale: 100, offsetX: 0, offsetY: 0, autoScale: true, guides: [] },
      retouch: [],
      paths: [],
      layers: [],
    };
  }

  function defaultLayerAdjust() {
    const d = defaultAdjustSettings();
    delete d.layers;
    delete d.retouch;
    delete d.paths;
    delete d.crop;
    delete d.lens;
    delete d.geometry;
    delete d.cameraProfile;
    d.filmCurve = "linear"; // sui livelli locali non riapplica la curva filmica di base!
    return d;
  }

  const dev = {
    workspace: "library",
    currentPath: "",
    currentName: "",
    currentExif: {},
    settings: defaultAdjustSettings(),
    activeLayerId: null, // null = Sfondo (globale), oppure id di un livello in settings.layers
    maskCanvases: new Map(), // layerId -> HTMLCanvasElement (2048x2048 grayscale)
    maskSnapCache: new Map(), // layerId -> cached PNG dataUrl (instant Undo/History without re-encoding 2048px!)
    selectedPaths: new Set(),
    selectionAnchor: "",
    compareMode: true,
    compareTileScale: 1.0,
    compareCache: new Map(), // path -> { sig, url }
    compareRenderSeq: 0,
    reloadNonce: 0,
    editWithPaths: [],
    externalEditors: [],
    devCtxTargetPath: "",
    clipboard: null, // { settings, groups }
    activeBand: "red",
    activeCurveChannel: "lumaCurve",
    scopeMode: "hist", // "hist" | "waveform" | "parade" | "vectorscope"
    reorderMode: false,
    exportRecipes: [],
    activeRecipeId: "",
    recipeSaveTimer: null,
    // View toggles
    showBefore: false,
    splitMode: false,
    splitPos: 0.5,
    expWarn: false,
    focusMask: false,
    focusThresh: 48,
    focusColor: "green",
    compGuide: "none",
    compFlip: 0,
    cropMode: false,
    cropDrag: null,
    showMaskOverlay: false, // tasto M!
    colorPickViewOnly: false,
    skinViewOnly: false,
    // Interactive tools
    wbPickMode: false,
    cePickMode: false,
    skinPickMode: false,
    floatingZ: 960,
    normPickMode: "off", // "off" | "ref" | "apply"
    normRefRgb: [200, 162, 138],
    normSrcRgb: null,
    aiClickMode: false,
    aiBoxMode: false,
    aiBoxDrag: null,
    aiMaskOp: "new", // "new" | "add" | "sub" | "int"
    aiStepCount: 0,
    aiBusy: false,
    aiStatus: null,
    ortBirefSession: null,
    ortSamEncSession: null,
    ortSamDecSession: null,
    ortSkySession: null,
    samEmbedCache: null, // { key, embeddings, encW, encH }
    refineBaseSnapshot: null, // { layerId, canvas }
    refineTimer: null,
    maskTool: "none", // "none" | "brush" | "eraser" | "linear" | "radial"
    brushSize: 44,
    brushFeather: 65,
    brushFlow: 85,
    brushAutoRefine: true,
    aiAutoRefine: true,
    basePxCache: null,
    strokeRefRgb: null,
    retouchTool: "off", // "off" | "dust" | "heal" | "clone"
    retouchRadius: 22,
    retouchFeather: 60,
    retouchOpacity: 100,
    retouchSource: null, // {x, y} normalized 0..1
    hudMouse: null,
    gradDrag: null,
    brushDrag: null,
    suppressNextCtxMenu: false,
    lastBrushCtxPos: { x: 0, y: 0 },
    previewSize: 16384,
    previewPollTimer: null,
    previewLastDoneSet: new Set(),
    curveSelIdx: -1,
    curveHoverIdx: -1,
    curveDragOutIdx: -1,
    geoGuideMode: false,
    geoGuideDrag: null, // { idx, end: 'a'|'b'|'new', curOutX, curOutY }
    geoGuideHover: null, // { idx, end: 'a'|'b'|'line' }
    sessionThumbRunning: false,
    sessionThumbQueue: [],
    sessionThumbSeq: 0,
    // Zoom & Pan
    zoomFit: true,
    zoomScale: 1.0,
    zoomSensitivity: 5,
    panX: 0,
    panY: 0,
    spaceDown: false,
    tZoomFit: true,
    tZoomScale: 1.0,
    tPanX: 0,
    tPanY: 0,
    // Image & WebGL
    imgEl: null,
    baseCanvas: null, // pre-oriented/cropped canvas
    imgW: 0,
    imgH: 0,
    ctx: null, // main WebGL bundle
    lutData: null, // { size, data: Uint8Array, name }
    lensProfiles: [],
    lensMatch: null,
    cameraProfileMatch: null,
    rawEngineInfo: { active: "libraw", librawAvailable: true, librawVersion: "", appleAvailable: false, canSwitch: false },
    // Timers & History
    saveTimer: null,
    histTimer: null,
    rafPending: false,
    history: [], // [{label, settings, masks: {id: dataUrl}}]
    historyIdx: -1,
    historyRestoreSeq: 0,
    zoomToolMode: false,
    zoomScrubDrag: null,
    penMode: false,
    activePathId: null,
    penSelPtIdx: -1,
    penHover: null,
    penDrag: null,
    // Tether & Overlay & Live View Studio
    tetherWatchTimer: null,
    tetherKnownFiles: new Set(),
    tetherCurrentPath: "",
    tetherDestDir: "",
    tetherShotCount: 0,
    tetherCameras: [],
    tetherConnected: false,
    tetherLiveView: false,
    tetherViewMode: "live", // "live" | "shot"
    tetherStatus: null,
    tetherPollTimer: null,
    tetherHistTimer: null,
    tetherShotSeq: 0,
    tetherRecentShots: [],
    tetherGridColor: "#EF4444",
    tetherFocusMask: false,
    tetherBwPreview: false,
    tetherLvOrient: 0,
    tetherLvBright: 0,
    tetherLvMirror: false,
    tetherNamePrefix: "",
    tetherCounter: 1,
    tetherCapturing: false,
    tetherNextAdjMode: "last_shot", // "last_shot" | "active_dev" | "clipboard" | "none"
    tetherNextIncludeLayers: true,
    tetherNextIncludeCrop: false,
    tetherAutoOpenDev: true,
    tetherLastShotPath: "",
    overlayDataUrl: "",
  };

  function getActiveTargetSettings() {
    if (!dev.activeLayerId) return dev.settings;
    const lyr = (dev.settings.layers || []).find((l) => l.id === dev.activeLayerId);
    if (!lyr) {
      dev.activeLayerId = null;
      return dev.settings;
    }
    if (!lyr.settings) lyr.settings = defaultLayerAdjust();
    return lyr.settings;
  }

  function ensureLayerMaskCanvas(layerId, fillWhite = false) {
    let c = dev.maskCanvases.get(layerId);
    if (!c) {
      c = document.createElement("canvas");
      c.width = MASK_RES;
      c.height = MASK_RES;
      const g = c.getContext("2d", { willReadFrequently: true });
      g.fillStyle = fillWhite ? "#FFFFFF" : "#000000";
      g.fillRect(0, 0, MASK_RES, MASK_RES);
      dev.maskCanvases.set(layerId, c);
    }
    return c;
  }

  // ============================================================================
  // SHADERS WEBGL 1.0 (UNIVERSALE + MULTI-LIVELLO PING-PONG + 3D LUT + PELLICOLA)
  // ============================================================================
  const VERT_SRC = `
    attribute vec2 aPos;
    varying vec2 vUv;
    void main() {
      vUv = aPos * 0.5 + 0.5;
      gl_Position = vec4(aPos, 0.0, 1.0);
    }
  `;

  const PASS_FRAG_SRC = `
    precision highp float;
    varying vec2 vUv;

    uniform sampler2D uTex;
    uniform sampler2D uLumaLut;
    uniform sampler2D uMaskTex;
    uniform sampler2D uLutTex;

    uniform vec2 uTexel;
    uniform float uAspect;
    uniform float uIsLayer;
    uniform float uFlipY;
    uniform float uLayerOpacity;
    uniform float uMaskInvert;
    uniform vec4 uLumaRange; // (enabled, minL 0..1, maxL 0..1, feather 0..0.5)

    uniform float uFilmCurve;
    uniform float uCamEnabled;
    uniform float uCamStr;
    uniform vec3 uCamM0;
    uniform vec3 uCamM1;
    uniform vec3 uCamM2;
    uniform vec3 uCamShad;
    uniform vec3 uCamHigh;
    uniform vec4 uCamTone;
    uniform vec3 uCamBwW;
    uniform float uWbTemp;
    uniform float uWbTint;
    uniform float uExposure;
    uniform float uContrast;
    uniform float uBrightness;
    uniform float uSaturation;
    uniform float uVibrance;

    uniform float uHdrHigh;
    uniform float uHdrShad;
    uniform float uHdrWhite;
    uniform float uHdrBlack;

    uniform float uClarity;
    uniform float uStructure;
    uniform float uSharpness;
    uniform float uDenoiseLuma;
    uniform float uDenoiseLumaDet;
    uniform float uDenoiseChroma;
    uniform float uDenoiseChromaDet;
    uniform float uDistortion;
    uniform float uLensVig;
    uniform float uLensCa;
    uniform float uAngle;

    uniform float uGeoVert;
    uniform float uGeoHoriz;
    uniform float uGeoRot;
    uniform float uGeoAspect;
    uniform float uGeoScale;
    uniform float uGeoOffX;
    uniform float uGeoOffY;

    uniform vec3 uCbShad;
    uniform vec3 uCbMid;
    uniform vec3 uCbHigh;
    uniform vec3 uCbLuma;

    uniform vec3 uCe0; uniform vec3 uCe1; uniform vec3 uCe2; uniform vec3 uCe3;
    uniform vec3 uCe4; uniform vec3 uCe5; uniform vec3 uCe6; uniform vec3 uCe7;

    // Color Pick
    uniform float uCpEnabled;
    uniform vec3 uCpTarget;   // (hue 0..1, sat 0..1, luma 0..1)
    uniform vec2 uCpRange;    // (hueRange 0..0.5, feather 0..1)
    uniform vec2 uCpSatRange; // (satMin 0..1, satMax 0..1)
    uniform vec3 uCpShift;    // (h, s, l)
    uniform float uCpViewOnly;

    // Tono Pelle (Uniformita + Quantita + Levigatura edge-preserving)
    uniform float uSkinEnabled;
    uniform vec4 uSkinTarget; // (hue 0..1, sat 0..1, luma 0..1, viewOnly 0/1)
    uniform vec2 uSkinRange;  // (hueRange 0..0.5, feather 0..1)
    uniform vec4 uSkinUnif;   // (unifHue, unifSat, unifLuma, smooth)
    uniform vec3 uSkinAmt;    // (amtHue, amtSat, amtLuma)

    // Sviluppo Bianco & Nero (6 canali colore + Split Toning)
    uniform float uBwEnabled;
    uniform vec3 uBwMixA;     // (red, yellow, green) -1..1
    uniform vec3 uBwMixB;     // (cyan, blue, magenta) -1..1
    uniform vec4 uBwSplit;    // (hiHue 0..1, hiSat 0..1, shHue 0..1, shSat 0..1)

    // Film Simulation Parametrica (32 pellicole!) & 3D LUT
    uniform float uFilmEnabled;
    uniform float uFilmInt;
    uniform vec3 uFilmGamma;
    uniform vec3 uFilmShad;
    uniform vec3 uFilmHigh;
    uniform vec4 uFilmTone;   // (contrast, sat, blackLift, bwMix)
    uniform vec3 uFilmBwW;    // pesi spettrali B&N
    uniform float uLutEnabled;
    uniform float uLutSize;
    uniform float uLutInt;

    // Grana Pellicola Ottica ad Alta Frequenza (6 tipi + Seed randomizzabile)
    uniform float uGrainType;
    uniform float uGrainImpact;
    uniform float uGrainSize;
    uniform float uGrainSeed;

    // Lightroom Post-Crop Vignette
    uniform float uVigAmt;
    uniform float uVigMid;
    uniform float uVigRound;
    uniform float uVigFeather;
    uniform float uVigHigh;

    vec3 srgbToLin(vec3 c) { return pow(max(c, 0.0), vec3(2.2)); }
    vec3 linToSrgb(vec3 c) { return pow(max(c, 0.0), vec3(1.0 / 2.2)); }
    float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

    vec3 rgb2hsl(vec3 c) {
      float mx = max(c.r, max(c.g, c.b));
      float mn = min(c.r, min(c.g, c.b));
      float h = 0.0, s = 0.0, l = (mx + mn) * 0.5;
      float d = mx - mn;
      if (d > 1e-5) {
        s = l > 0.5 ? d / (2.0 - mx - mn) : d / (mx + mn);
        if (mx == c.r) h = (c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0);
        else if (mx == c.g) h = (c.b - c.r) / d + 2.0;
        else h = (c.r - c.g) / d + 4.0;
        h /= 6.0;
      }
      return vec3(h, s, l);
    }

    float hue2rgb(float p, float q, float t) {
      if (t < 0.0) t += 1.0;
      if (t > 1.0) t -= 1.0;
      if (t < 1.0 / 6.0) return p + (q - p) * 6.0 * t;
      if (t < 0.5) return q;
      if (t < 2.0 / 3.0) return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
      return p;
    }

    vec3 hsl2rgb(vec3 hsl) {
      float h = fract(hsl.x), s = clamp(hsl.y, 0.0, 1.0), l = clamp(hsl.z, 0.0, 1.0);
      if (s < 1e-5) return vec3(l);
      float q = l < 0.5 ? l * (1.0 + s) : l + s - l * s;
      float p = 2.0 * l - q;
      return vec3(hue2rgb(p, q, h + 1.0/3.0), hue2rgb(p, q, h), hue2rgb(p, q, h - 1.0/3.0));
    }

    float hueWeight(float h, float center, float width) {
      float d = abs(h - center);
      d = min(d, 1.0 - d);
      return smoothstep(width, 0.0, d);
    }

    float hash12(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    float valueNoise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      float a = hash12(i);
      float b = hash12(i + vec2(1.0, 0.0));
      float c = hash12(i + vec2(0.0, 1.0));
      float d = hash12(i + vec2(1.0, 1.0));
      return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
    }

    vec3 sampleLut3D(vec3 c, float N) {
      vec3 sc = clamp(c, 0.0, 1.0) * (N - 1.0);
      float b0 = floor(sc.b);
      float b1 = min(N - 1.0, b0 + 1.0);
      float fb = sc.b - b0;
      float invW = 1.0 / (N * N);
      float invH = 1.0 / N;
      vec2 uv0 = vec2((b0 * N + sc.r + 0.5) * invW, (sc.g + 0.5) * invH);
      vec2 uv1 = vec2((b1 * N + sc.r + 0.5) * invW, (sc.g + 0.5) * invH);
      return mix(texture2D(uLutTex, uv0).rgb, texture2D(uLutTex, uv1).rgb, fb);
    }

    vec3 applyFilmParametric(vec3 c) {
      vec3 o = pow(max(c, 0.0), uFilmGamma);
      float y = luma(o);
      o += uFilmShad * (1.0 - smoothstep(0.0, 0.58, y));
      o += uFilmHigh * smoothstep(0.45, 1.0, y);
      o = clamp((o - 0.5) * uFilmTone.x + 0.5, 0.0, 1.0);
      o = clamp(o * (1.0 - uFilmTone.z) + vec3(uFilmTone.z), 0.0, 1.0);
      float yo = luma(o);
      o = clamp(mix(vec3(yo), o, uFilmTone.y), 0.0, 1.0);
      if (uFilmTone.w > 0.5) {
        float bw = dot(c, uFilmBwW);
        bw = clamp((bw - 0.5) * uFilmTone.x + 0.5, 0.0, 1.0);
        bw = clamp(bw * (1.0 - uFilmTone.z) + uFilmTone.z, 0.0, 1.0);
        o = vec3(bw);
      }
      return clamp(o, 0.0, 1.0);
    }

    vec2 transformUv(vec2 uv) {
      vec2 p = vec2(uv.x, uFlipY > 0.5 ? (1.0 - uv.y) : uv.y) - 0.5;
      if (uIsLayer > 0.5) return p + 0.5;

      p -= vec2(uGeoOffX * 0.5, -uGeoOffY * 0.5);
      p /= max(0.5, uGeoScale);
      if (abs(uGeoAspect) > 0.0001) {
        p.x *= (1.0 - uGeoAspect * 0.35);
        p.y *= (1.0 + uGeoAspect * 0.35);
      }
      float totAng = uAngle + uGeoRot;
      if (abs(totAng) > 0.0001) {
        float c = cos(totAng), s = sin(totAng);
        vec2 pa = vec2(p.x * uAspect, p.y);
        pa = mat2(c, -s, s, c) * pa;
        p = vec2(pa.x / uAspect, pa.y);
      }
      if (abs(uGeoVert) > 0.0001 || abs(uGeoHoriz) > 0.0001) {
        float wPersp = 1.0 + p.y * (uGeoVert * 0.92) + p.x * (uGeoHoriz * 0.92);
        if (wPersp <= 0.14) return vec2(-1.0);
        p = p / wPersp;
      }
      if (abs(uDistortion) > 0.0001) {
        // Real Lensfun poly3 model calibrated 1:1 with lensfun_db.json (k in [-0.10, +0.10]):
        // Normalized corner radius r_c = 1.0 at all 4 frame corners.
        // Barrel correction (k < 0) auto-scales cleanly by 1/(1-k) so edges NEVER clip or produce black borders;
        // Pincushion correction (k > 0) maps strictly inside [0, 1] at every pixel.
        float k = uDistortion * 0.10;
        float rMax = sqrt(0.25 * uAspect * uAspect + 0.25);
        float autoSc = k < 0.0 ? (1.0 / (1.0 - k)) : 1.0;
        vec2 ps = p * autoSc;
        float rc = length(vec2(ps.x * uAspect, ps.y)) / max(0.0001, rMax);
        float factor = 1.0 + k * (rc * rc - 1.0);
        p = ps * factor;
      }
      return p + 0.5;
    }

    vec3 applyDenoise(vec3 c0, vec2 uv) {
      vec3 outC = c0;
      // 1. Edge-preserving bilateral Luminance Denoise (8-tap 2-ring kernel, WebGL 1.0 safe)
      if (uDenoiseLuma > 0.001) {
        float y0 = dot(outC, vec3(0.299, 0.587, 0.114));
        float sigY = mix(0.022, 0.18, uDenoiseLuma) * mix(1.50, 0.32, uDenoiseLumaDet);
        float inv2Sig2 = 1.0 / max(1e-5, 2.0 * sigY * sigY);
        vec2 r1 = uTexel * mix(1.0, 1.75, uDenoiseLuma);
        vec2 r2 = uTexel * mix(1.45, 2.55, uDenoiseLuma);

        float sumY = y0;
        float sumW = 1.0;

        vec3 s; float sy; float dy; float w;
        s = texture2D(uTex, clamp(uv + vec2(r1.x, 0.0), 0.0, 1.0)).rgb; sy = dot(s, vec3(0.299, 0.587, 0.114)); dy = sy - y0; w = 0.85 * exp(-dy * dy * inv2Sig2); sumY += sy * w; sumW += w;
        s = texture2D(uTex, clamp(uv - vec2(r1.x, 0.0), 0.0, 1.0)).rgb; sy = dot(s, vec3(0.299, 0.587, 0.114)); dy = sy - y0; w = 0.85 * exp(-dy * dy * inv2Sig2); sumY += sy * w; sumW += w;
        s = texture2D(uTex, clamp(uv + vec2(0.0, r1.y), 0.0, 1.0)).rgb; sy = dot(s, vec3(0.299, 0.587, 0.114)); dy = sy - y0; w = 0.85 * exp(-dy * dy * inv2Sig2); sumY += sy * w; sumW += w;
        s = texture2D(uTex, clamp(uv - vec2(0.0, r1.y), 0.0, 1.0)).rgb; sy = dot(s, vec3(0.299, 0.587, 0.114)); dy = sy - y0; w = 0.85 * exp(-dy * dy * inv2Sig2); sumY += sy * w; sumW += w;

        s = texture2D(uTex, clamp(uv + vec2(r2.x, r2.y), 0.0, 1.0)).rgb; sy = dot(s, vec3(0.299, 0.587, 0.114)); dy = sy - y0; w = 0.55 * exp(-dy * dy * inv2Sig2); sumY += sy * w; sumW += w;
        s = texture2D(uTex, clamp(uv + vec2(-r2.x, r2.y), 0.0, 1.0)).rgb; sy = dot(s, vec3(0.299, 0.587, 0.114)); dy = sy - y0; w = 0.55 * exp(-dy * dy * inv2Sig2); sumY += sy * w; sumW += w;
        s = texture2D(uTex, clamp(uv + vec2(r2.x, -r2.y), 0.0, 1.0)).rgb; sy = dot(s, vec3(0.299, 0.587, 0.114)); dy = sy - y0; w = 0.55 * exp(-dy * dy * inv2Sig2); sumY += sy * w; sumW += w;
        s = texture2D(uTex, clamp(uv + vec2(-r2.x, -r2.y), 0.0, 1.0)).rgb; sy = dot(s, vec3(0.299, 0.587, 0.114)); dy = sy - y0; w = 0.55 * exp(-dy * dy * inv2Sig2); sumY += sy * w; sumW += w;

        float ySmooth = sumY / max(0.0001, sumW);
        float lumaAmt = uDenoiseLuma * mix(0.95, 0.72, uDenoiseLumaDet * 0.5);
        float yNew = mix(y0, ySmooth, lumaAmt);
        outC = clamp(outC + vec3(yNew - y0), 0.0, 1.0);
      }

      // 2. Edge-aware YCbCr Chroma Denoise (eliminates color blotches while keeping Luminance 100% sharp)
      if (uDenoiseChroma > 0.001) {
        float y0 = dot(outC, vec3(0.299, 0.587, 0.114));
        float cb0 = outC.b - y0;
        float cr0 = outC.r - y0;
        float sigC = mix(0.04, 0.34, uDenoiseChroma) * mix(1.45, 0.35, uDenoiseChromaDet);
        float sigY = mix(0.05, 0.22, 1.0 - uDenoiseChromaDet * 0.75);
        float invC2 = 1.0 / max(1e-5, 2.0 * sigC * sigC);
        float invY2 = 1.0 / max(1e-5, 2.0 * sigY * sigY);
        vec2 r1 = uTexel * mix(1.8, 3.6, uDenoiseChroma);
        vec2 r2 = uTexel * mix(2.8, 5.4, uDenoiseChroma);

        float sumCb = cb0;
        float sumCr = cr0;
        float sumW = 1.0;

        vec3 s; float sy; float scb; float scr; float dy; float dc2; float w;
        s = texture2D(uTex, clamp(uv + vec2(r1.x, 0.0), 0.0, 1.0)).rgb; sy = dot(s, vec3(0.299, 0.587, 0.114)); scb = s.b - sy; scr = s.r - sy; dy = sy - y0; dc2 = (scb - cb0)*(scb - cb0) + (scr - cr0)*(scr - cr0); w = 0.85 * exp(-dy*dy*invY2 - dc2*invC2); sumCb += scb*w; sumCr += scr*w; sumW += w;
        s = texture2D(uTex, clamp(uv - vec2(r1.x, 0.0), 0.0, 1.0)).rgb; sy = dot(s, vec3(0.299, 0.587, 0.114)); scb = s.b - sy; scr = s.r - sy; dy = sy - y0; dc2 = (scb - cb0)*(scb - cb0) + (scr - cr0)*(scr - cr0); w = 0.85 * exp(-dy*dy*invY2 - dc2*invC2); sumCb += scb*w; sumCr += scr*w; sumW += w;
        s = texture2D(uTex, clamp(uv + vec2(0.0, r1.y), 0.0, 1.0)).rgb; sy = dot(s, vec3(0.299, 0.587, 0.114)); scb = s.b - sy; scr = s.r - sy; dy = sy - y0; dc2 = (scb - cb0)*(scb - cb0) + (scr - cr0)*(scr - cr0); w = 0.85 * exp(-dy*dy*invY2 - dc2*invC2); sumCb += scb*w; sumCr += scr*w; sumW += w;
        s = texture2D(uTex, clamp(uv - vec2(0.0, r1.y), 0.0, 1.0)).rgb; sy = dot(s, vec3(0.299, 0.587, 0.114)); scb = s.b - sy; scr = s.r - sy; dy = sy - y0; dc2 = (scb - cb0)*(scb - cb0) + (scr - cr0)*(scr - cr0); w = 0.85 * exp(-dy*dy*invY2 - dc2*invC2); sumCb += scb*w; sumCr += scr*w; sumW += w;

        s = texture2D(uTex, clamp(uv + vec2(r2.x, r2.y), 0.0, 1.0)).rgb; sy = dot(s, vec3(0.299, 0.587, 0.114)); scb = s.b - sy; scr = s.r - sy; dy = sy - y0; dc2 = (scb - cb0)*(scb - cb0) + (scr - cr0)*(scr - cr0); w = 0.60 * exp(-dy*dy*invY2 - dc2*invC2); sumCb += scb*w; sumCr += scr*w; sumW += w;
        s = texture2D(uTex, clamp(uv + vec2(-r2.x, r2.y), 0.0, 1.0)).rgb; sy = dot(s, vec3(0.299, 0.587, 0.114)); scb = s.b - sy; scr = s.r - sy; dy = sy - y0; dc2 = (scb - cb0)*(scb - cb0) + (scr - cr0)*(scr - cr0); w = 0.60 * exp(-dy*dy*invY2 - dc2*invC2); sumCb += scb*w; sumCr += scr*w; sumW += w;
        s = texture2D(uTex, clamp(uv + vec2(r2.x, -r2.y), 0.0, 1.0)).rgb; sy = dot(s, vec3(0.299, 0.587, 0.114)); scb = s.b - sy; scr = s.r - sy; dy = sy - y0; dc2 = (scb - cb0)*(scb - cb0) + (scr - cr0)*(scr - cr0); w = 0.60 * exp(-dy*dy*invY2 - dc2*invC2); sumCb += scb*w; sumCr += scr*w; sumW += w;
        s = texture2D(uTex, clamp(uv + vec2(-r2.x, -r2.y), 0.0, 1.0)).rgb; sy = dot(s, vec3(0.299, 0.587, 0.114)); scb = s.b - sy; scr = s.r - sy; dy = sy - y0; dc2 = (scb - cb0)*(scb - cb0) + (scr - cr0)*(scr - cr0); w = 0.60 * exp(-dy*dy*invY2 - dc2*invC2); sumCb += scb*w; sumCr += scr*w; sumW += w;

        float cbNew = mix(cb0, sumCb / max(0.0001, sumW), uDenoiseChroma * 0.96);
        float crNew = mix(cr0, sumCr / max(0.0001, sumW), uDenoiseChroma * 0.96);
        float nr = y0 + crNew;
        float nb = y0 + cbNew;
        float ng = (y0 - 0.299 * nr - 0.114 * nb) / 0.587;
        outC = clamp(vec3(nr, ng, nb), 0.0, 1.0);
      }
      return outC;
    }

    void main() {
      vec2 uv = transformUv(vUv);
      if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
        gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
        return;
      }

      vec3 orig = texture2D(uTex, uv).rgb;
      // Calibrated Lateral Chromatic Aberration (sub-pixel radial R/B alignment, Lensfun scale)
      if (uIsLayer < 0.5 && abs(uLensCa) > 0.0001) {
        vec2 dUv = uv - 0.5;
        vec2 uvR = clamp(0.5 + dUv * (1.0 + uLensCa * 0.0012), 0.0, 1.0);
        vec2 uvB = clamp(0.5 + dUv * (1.0 - uLensCa * 0.0012), 0.0, 1.0);
        orig.r = texture2D(uTex, uvR).r;
        orig.b = texture2D(uTex, uvB).b;
      }

      // Edge-preserving Luminance & Chroma Noise Reduction (runs before Sharpening & Clarity!)
      if (uDenoiseLuma > 0.001 || uDenoiseChroma > 0.001) {
        orig = applyDenoise(orig, uv);
      }

      vec3 col = srgbToLin(orig);

      // Calibrated Optical Vignette Recovery (normalized corner radius r2L <= 1.0 in linear light)
      if (uIsLayer < 0.5 && abs(uLensVig) > 0.0001) {
        vec2 vpL = (uv - 0.5) * 2.0;
        float r2L = dot(vpL, vpL) * 0.5;
        float gainL = 1.0 + (uLensVig * 0.65) * (0.55 * r2L + 0.45 * r2L * r2L);
        col *= clamp(gainL, 0.45, 2.0);
      }

      // 1. WB + Esposizione
      float tShift = uWbTemp * 0.32;
      float gShift = uWbTint * 0.24;
      vec3 wbGain = vec3(1.0 + tShift + gShift * 0.35, 1.0 - gShift * 0.65, 1.0 - tShift + gShift * 0.35);
      col *= max(wbGain, vec3(0.25));
      col *= pow(2.0, uExposure);

      // 2. HDR
      float y = luma(col);
      col *= pow(2.0, uHdrHigh * 0.95 * smoothstep(0.28, 1.15, y));
      col *= pow(2.0, uHdrShad * 1.15 * (1.0 - smoothstep(0.0, 0.48, y)));
      col += vec3(uHdrWhite * 0.22 * smoothstep(0.55, 1.4, y));
      col += vec3(uHdrBlack * 0.14 * (1.0 - smoothstep(0.0, 0.22, y)));
      col = max(col, vec3(0.0));

      // 3. Profilo Interpretazione Fotocamera (Matrice 3x3 in luce lineare) + Curva di Risposta Base
      if (uIsLayer < 0.5 && uCamEnabled > 0.5 && uCamStr > 0.001) {
        vec3 cMat = vec3(dot(col, uCamM0), dot(col, uCamM1), dot(col, uCamM2));
        col = max(mix(col, cMat, uCamStr), vec3(0.0));
      }
      if (uFilmCurve < 0.5) {
        // 0: Sigmoid (Filmic)
        vec3 s = col / (col + vec3(0.82));
        col = mix(col, s * 1.48, 0.55);
      } else if (uFilmCurve < 1.5) {
        // 1: Film Standard
        col = col / (vec3(1.0) + max(col - vec3(0.85), vec3(0.0)) * 0.45);
      } else if (uFilmCurve < 2.5) {
        // 2: Extra Shadow (Recupero Ombre ampio + protezione alte luci)
        float yl = luma(col);
        float lift = 1.0 + 0.58 * (1.0 - smoothstep(0.0, 0.34, yl));
        col = col * lift;
        col = col / (vec3(1.0) + max(col - vec3(0.76), vec3(0.0)) * 0.62);
      } else if (uFilmCurve < 3.5) {
        // 3: Alto Contrasto (S-curve decisa in spazio lineare)
        vec3 hc = pow(max(col, vec3(0.0)), vec3(1.16));
        col = hc / (vec3(1.0) + max(hc - vec3(0.82), vec3(0.0)) * 0.55);
      }
      // 4: Risposta Lineare (RAW Puro) -> nessuna compressione

      col = clamp(linToSrgb(col), 0.0, 1.0);

      // 3b. Modellazione tonale & cromatica del Profilo Fotocamera (solo Sfondo)
      if (uIsLayer < 0.5 && uCamEnabled > 0.5 && uCamStr > 0.001) {
        vec3 cp = col;
        float yc0 = luma(cp);
        cp += uCamShad * (1.0 - smoothstep(0.0, 0.52, yc0));
        cp += uCamHigh * smoothstep(0.46, 1.0, yc0);
        cp = clamp((cp - 0.5) * uCamTone.x + 0.5, 0.0, 1.0);
        cp = clamp(cp * (1.0 - uCamTone.z) + vec3(uCamTone.z), 0.0, 1.0);
        float yc1 = luma(cp);
        cp = clamp(mix(vec3(yc1), cp, uCamTone.y), 0.0, 1.0);
        if (uCamTone.w > 0.5) {
          float bwC = dot(col, uCamBwW);
          bwC = clamp((bwC - 0.5) * uCamTone.x + 0.5, 0.0, 1.0);
          bwC = clamp(bwC * (1.0 - uCamTone.z) + uCamTone.z, 0.0, 1.0);
          cp = vec3(bwC);
        }
        col = mix(col, clamp(cp, 0.0, 1.0), uCamStr);
      }

      // 4. Brightness & Contrast
      if (abs(uBrightness) > 0.001) {
        col = pow(max(col, 0.0), vec3(pow(2.0, -uBrightness * 0.72)));
      }
      if (abs(uContrast) > 0.001) {
        col = clamp((col - 0.5) * (1.0 + uContrast * 0.85) + 0.5, 0.0, 1.0);
      }

      // 5. Curve RGB (R, G, B + RGB composita) e Curva Luma (impacchettate in uLumaLut RGBA)
      col = vec3(
        texture2D(uLumaLut, vec2(clamp(col.r, 0.0, 1.0), 0.5)).r,
        texture2D(uLumaLut, vec2(clamp(col.g, 0.0, 1.0), 0.5)).g,
        texture2D(uLumaLut, vec2(clamp(col.b, 0.0, 1.0), 0.5)).b
      );
      float y0 = clamp(luma(col), 0.0, 1.0);
      float y1 = texture2D(uLumaLut, vec2(y0, 0.5)).a;
      if (y0 > 0.0005) col = clamp(col * (y1 / y0), 0.0, 1.0);
      else col = vec3(y1);

      // 6. Color Balance 3 Vie
      float yc = luma(col);
      float wS = 1.0 - smoothstep(0.0, 0.52, yc);
      float wH = smoothstep(0.42, 1.0, yc);
      float wM = clamp(1.0 - abs(yc - 0.5) * 2.0, 0.0, 1.0);
      col += uCbShad * wS * 0.28 + uCbMid * wM * 0.24 + uCbHigh * wH * 0.28;
      col += vec3(uCbLuma.x * wS * 0.14 + uCbLuma.y * wM * 0.14 + uCbLuma.z * wH * 0.14);
      col = clamp(col, 0.0, 1.0);

      // 7. Color Editor 8 Bande + Color Pick Capture One
      vec3 hsl = rgb2hsl(col);
      if (hsl.y > 0.015) {
        float h = hsl.x;
        vec3 delta =
          uCe0 * hueWeight(h, 0.000, 0.085) + uCe1 * hueWeight(h, 0.083, 0.075) +
          uCe2 * hueWeight(h, 0.166, 0.085) + uCe3 * hueWeight(h, 0.333, 0.120) +
          uCe4 * hueWeight(h, 0.500, 0.100) + uCe5 * hueWeight(h, 0.640, 0.110) +
          uCe6 * hueWeight(h, 0.775, 0.095) + uCe7 * hueWeight(h, 0.900, 0.095);
        hsl.x = fract(hsl.x + delta.x * 0.11);
        hsl.y = clamp(hsl.y * (1.0 + delta.y * 0.9), 0.0, 1.0);
        hsl.z = clamp(hsl.z + delta.z * 0.22 * hsl.y, 0.0, 1.0);
      }

      if (uCpEnabled > 0.5) {
        float hd = abs(hsl.x - uCpTarget.x);
        hd = min(hd, 1.0 - hd);
        float core = max(0.01, uCpRange.x);
        float feath = max(0.005, core * (0.2 + uCpRange.y * 1.4));
        float satFeath = 0.06 + uCpRange.y * 0.10;
        float wSat = smoothstep(uCpSatRange.x - satFeath, uCpSatRange.x + 0.02, hsl.y)
                   * (1.0 - smoothstep(uCpSatRange.y - 0.02, uCpSatRange.y + satFeath, hsl.y));
        float wCp = (1.0 - smoothstep(core, core + feath, hd)) * clamp(wSat, 0.0, 1.0);
        if (uCpViewOnly > 0.5) {
          vec3 rgbNow = hsl2rgb(hsl);
          col = mix(vec3(luma(rgbNow)), rgbNow, wCp);
        } else {
          hsl.x = fract(hsl.x + uCpShift.x * 0.15 * wCp);
          hsl.y = clamp(hsl.y * (1.0 + uCpShift.y * 0.95 * wCp), 0.0, 1.0);
          hsl.z = clamp(hsl.z + uCpShift.z * 0.26 * wCp, 0.0, 1.0);
          col = hsl2rgb(hsl);
        }
      } else {
        col = hsl2rgb(hsl);
      }

      // 7b. Tono Pelle (Ritratto): Uniformita (Hue/Sat/Luma) + Quantita + Levigatura Edge-Preserving
      if (uSkinEnabled > 0.5) {
        vec3 hslS = rgb2hsl(col);
        float hdS = abs(hslS.x - uSkinTarget.x);
        hdS = min(hdS, 1.0 - hdS);
        float coreS = max(0.012, uSkinRange.x);
        float feathS = max(0.008, coreS * (0.25 + uSkinRange.y * 1.45));
        float wSatS = smoothstep(0.04, 0.14, hslS.y) * (1.0 - smoothstep(0.88, 0.99, hslS.y));
        float wLumS = smoothstep(0.05, 0.14, hslS.z) * (1.0 - smoothstep(0.92, 0.99, hslS.z));
        float wSkin = (1.0 - smoothstep(coreS, coreS + feathS, hdS)) * wSatS * wLumS;
        if (uSkinTarget.w > 0.5) {
          col = mix(vec3(luma(col)), col, wSkin);
        } else if (wSkin > 0.001) {
          float dhS = uSkinTarget.x - hslS.x;
          if (dhS > 0.5) dhS -= 1.0;
          if (dhS < -0.5) dhS += 1.0;
          hslS.x = fract(hslS.x + dhS * uSkinUnif.x * wSkin * 0.85 + uSkinAmt.x * 0.085 * wSkin);
          hslS.y = clamp(mix(hslS.y, uSkinTarget.y, uSkinUnif.y * wSkin * 0.78) * (1.0 + uSkinAmt.y * 0.82 * wSkin), 0.0, 1.0);
          hslS.z = clamp(mix(hslS.z, uSkinTarget.z, uSkinUnif.z * wSkin * 0.45) + uSkinAmt.z * 0.22 * wSkin, 0.0, 1.0);
          col = hsl2rgb(hslS);
          if (uSkinUnif.w > 0.001) {
            vec2 ts1 = uTexel * 2.2;
            vec2 ts2 = uTexel * 4.4;
            vec3 b1 = (
              texture2D(uTex, uv + vec2(ts1.x, ts1.y)).rgb + texture2D(uTex, uv + vec2(-ts1.x, ts1.y)).rgb +
              texture2D(uTex, uv + vec2(ts1.x, -ts1.y)).rgb + texture2D(uTex, uv + vec2(-ts1.x, -ts1.y)).rgb
            ) * 0.25;
            vec3 b2 = (
              texture2D(uTex, uv + vec2(ts2.x, 0.0)).rgb + texture2D(uTex, uv - vec2(ts2.x, 0.0)).rgb +
              texture2D(uTex, uv + vec2(0.0, ts2.y)).rgb + texture2D(uTex, uv - vec2(0.0, ts2.y)).rgb
            ) * 0.25;
            vec3 blurSkin = mix(b1, b2, 0.5);
            float edgeGuard = smoothstep(0.14, 0.015, abs(luma(orig) - luma(blurSkin)));
            col = clamp(col + (blurSkin - orig) * (uSkinUnif.w * 0.78 * wSkin * edgeGuard), 0.0, 1.0);
          }
        }
      }

      // 8. Chiarezza, Struttura, Nitidezza
      if (abs(uClarity) > 0.001 || abs(uStructure) > 0.001 || uSharpness > 0.001) {
        vec2 t1 = uTexel * 1.2;
        vec3 blurFine = (
          texture2D(uTex, uv + vec2(t1.x, 0.0)).rgb + texture2D(uTex, uv - vec2(t1.x, 0.0)).rgb +
          texture2D(uTex, uv + vec2(0.0, t1.y)).rgb + texture2D(uTex, uv - vec2(0.0, t1.y)).rgb
        ) * 0.25;
        vec3 hpFine = orig - blurFine;
        vec2 t2 = uTexel * 4.5;
        vec3 hpWide = orig - (
          texture2D(uTex, uv + vec2(t2.x, t2.y)).rgb + texture2D(uTex, uv + vec2(-t2.x, t2.y)).rgb +
          texture2D(uTex, uv + vec2(t2.x, -t2.y)).rgb + texture2D(uTex, uv + vec2(-t2.x, -t2.y)).rgb
        ) * 0.25;
        col = clamp(col + hpWide * (uClarity * 0.55) + hpFine * (uStructure * 0.65 + uSharpness * 1.15), 0.0, 1.0);
      }

      // 9. Saturazione & Vividezza
      float ySat = luma(col);
      if (abs(uVibrance) > 0.001) {
        float satNow = max(col.r, max(col.g, col.b)) - min(col.r, min(col.g, col.b));
        col = mix(vec3(ySat), col, 1.0 + uVibrance * (1.0 - satNow) * 0.85);
      }
      if (abs(uSaturation) > 0.001) {
        col = mix(vec3(ySat), col, 1.0 + uSaturation);
      }
      col = clamp(col, 0.0, 1.0);

      // 9b. Sviluppo Bianco & Nero a 6 canali colore + Viraggio Split Toning
      if (uBwEnabled > 0.5) {
        vec3 hslB = rgb2hsl(col);
        float hB = hslB.x;
        float dBw =
          uBwMixA.x * hueWeight(hB, 0.000, 0.175) +
          uBwMixA.y * hueWeight(hB, 0.166, 0.175) +
          uBwMixA.z * hueWeight(hB, 0.333, 0.175) +
          uBwMixB.x * hueWeight(hB, 0.500, 0.175) +
          uBwMixB.y * hueWeight(hB, 0.666, 0.175) +
          uBwMixB.z * hueWeight(hB, 0.833, 0.175);
        float yBw = clamp(luma(col) + dBw * hslB.y * 0.52, 0.0, 1.0);
        vec3 bwCol = vec3(yBw);
        if (uBwSplit.y > 0.001) {
          vec3 hiTint = hsl2rgb(vec3(uBwSplit.x, 0.65, 0.55)) - vec3(0.55);
          bwCol += hiTint * uBwSplit.y * 0.38 * smoothstep(0.38, 0.96, yBw);
        }
        if (uBwSplit.w > 0.001) {
          vec3 shTint = hsl2rgb(vec3(uBwSplit.z, 0.65, 0.45)) - vec3(0.45);
          bwCol += shTint * uBwSplit.w * 0.38 * (1.0 - smoothstep(0.04, 0.62, yBw));
        }
        col = clamp(bwCol, 0.0, 1.0);
      }

      // 10. Simulazione Pellicola Parametrica (32 profili, anche su livello separato!)
      if (uFilmEnabled > 0.5 && uFilmInt > 0.001) {
        col = mix(col, applyFilmParametric(col), uFilmInt);
      }

      // 11. LUT 3D (.cube)
      if (uLutEnabled > 0.5 && uLutInt > 0.001) {
        col = mix(col, sampleLut3D(col, uLutSize), uLutInt);
      }

      // 12. Grana Pellicola Ottica Ultra-Fine (3 ottave organiche ad alta frequenza + Seed WebGL 1.0 safe)
      if (uGrainImpact > 0.001) {
        // Frequenza ottica ultra-fine (fino a ~6.5x più fine) con protezione Nyquist sulle anteprime ridotte
        float imgShort = 1.0 / max(uTexel.x, uTexel.y);
        float refFreq = mix(3400.0, 820.0, pow(clamp(uGrainSize, 0.0, 1.0), 0.78));
        if (uGrainType < 0.5) refFreq *= 1.35;                           // Fine: micro-grana ISO 50-100
        else if (uGrainType > 3.5 && uGrainType < 4.5) refFreq *= 1.25;  // Tabular: cristalli piatti finissimi
        else if (uGrainType > 2.5 && uGrainType < 3.5) refFreq *= 1.08;  // Cubic: micro-cristalli nitidi
        else if (uGrainType > 0.5 && uGrainType < 1.5) refFreq *= 0.96;  // Silver Rich: grappoli d'argento organici
        else if (uGrainType > 1.5 && uGrainType < 2.5) refFreq *= 0.88;  // Soft: emulsione morbida
        else if (uGrainType > 4.5) refFreq *= 0.78;                      // Harsh: grana ISO alta spinta
        float effFreq = min(refFreq, max(320.0, imgShort * 0.88));

        // Offset decorrelati dal Seed (safe su float32 / WebGL 1.0 senza banding)
        float sd = max(1.0, uGrainSeed);
        vec2 s1 = vec2(fract(sd * 0.1031) * 193.7, fract(sd * 0.17369) * 241.3);
        vec2 s2 = vec2(fract(sd * 0.2913) * 311.9, fract(sd * 0.37191) * 157.1);
        vec2 s3 = vec2(fract(sd * 0.4317) * 127.3, fract(sd * 0.51731) * 283.9);

        vec2 gpBase = vUv * vec2(effFreq * uAspect, effFreq);
        vec2 gp1 = mod(gpBase * 0.65 + s1, 4096.0);
        vec2 gp2 = mod(gpBase * 1.25 + s2, 4096.0);
        vec2 gp3 = mod(gpBase * 2.15 + s3, 4096.0);

        // Distribuzione quasi-gaussiana a 3 ottave (clump + cristallo primario + micro-cristallo)
        float o1 = valueNoise(gp1) - 0.5;
        float o2 = valueNoise(gp2) - 0.5;
        float o3 = (hash12(floor(gp3)) + hash12(floor(gp3) + vec2(17.0, 31.0))) * 0.5 - 0.5;

        float n = 0.0;
        if (uGrainType < 0.5) {
          n = o1 * 0.18 + o2 * 0.40 + o3 * 0.42;                         // Fine
        } else if (uGrainType < 1.5) {
          n = o1 * 0.36 + o2 * 0.38 + o3 * 0.26;                         // Silver Rich
          n = sign(n) * pow(abs(n) * 2.0, 0.88) * 0.54;
        } else if (uGrainType < 2.5) {
          n = o1 * 0.52 + o2 * 0.36 + o3 * 0.12;                         // Soft
        } else if (uGrainType < 3.5) {
          n = o1 * 0.24 + o2 * 0.34 + o3 * 0.42;                         // Cubic
        } else if (uGrainType < 4.5) {
          n = o1 * 0.28 + o2 * 0.46 + o3 * 0.26;                         // Tabular
        } else {
          n = o1 * 0.42 + o2 * 0.36 + o3 * 0.22;                         // Harsh
          n = sign(n) * pow(abs(n) * 2.0, 0.76) * 0.60;
        }

        // Risposta realistica dell'emulsione: massima sui mezzitoni, pulita su neri profondi e alte luci
        float yG = luma(col);
        float env = smoothstep(0.0, 0.16, yG) * (1.0 - smoothstep(0.74, 1.0, yG));
        float midWeight = 0.16 + 0.84 * env;
        float amp = uGrainImpact * 0.25 * midWeight;

        // Micro-variazione cromatica impercettibile su foto a colori (emulsione dye-cloud), pura luma in B&N
        float chromaSpan = max(col.r, max(col.g, col.b)) - min(col.r, min(col.g, col.b));
        float cMix = smoothstep(0.02, 0.14, chromaSpan) * 0.12;
        vec3 nRgb = vec3(
          n + (hash12(floor(gp2) + vec2(11.0, 5.0)) - 0.5) * cMix,
          n,
          n + (hash12(floor(gp2) + vec2(23.0, 41.0)) - 0.5) * cMix
        );
        col = clamp(col + nRgb * amp, 0.0, 1.0);
      }

      // 13. Vignettatura Avanzata stile Lightroom (Amount, Midpoint, Roundness, Feather, Highlights)
      if (abs(uVigAmt) > 0.001) {
        vec2 vp = (vUv - 0.5) * 2.0;
        float expP = mix(4.2, 2.0, (uVigRound + 1.0) * 0.5);
        float dist = pow(pow(abs(vp.x), expP) + pow(abs(vp.y), expP), 1.0 / expP);
        float midR = mix(0.25, 1.35, uVigMid);
        float feathW = max(0.06, uVigFeather * 1.15);
        float vigMask = smoothstep(midR - feathW * 0.5, midR + feathW * 0.85, dist);
        float hiProtect = (uVigAmt < 0.0) ? (1.0 - uVigHigh * smoothstep(0.55, 1.0, luma(col))) : 1.0;
        col = clamp(col * (1.0 + uVigAmt * 0.88 * vigMask * hiProtect), 0.0, 1.0);
      }

      // Se è un Livello sopra lo Sfondo, miscela tramite Maschera × Luma Range × Opacità
      if (uIsLayer > 0.5) {
        float m = texture2D(uMaskTex, vec2(vUv.x, 1.0 - vUv.y)).r;
        if (uMaskInvert > 0.5) m = 1.0 - m;
        if (uLumaRange.x > 0.5) {
          float lIn = luma(orig);
          float lf = max(0.005, uLumaRange.w);
          float wL = smoothstep(uLumaRange.y - lf, uLumaRange.y + lf, lIn)
                   * (1.0 - smoothstep(uLumaRange.z - lf, uLumaRange.z + lf, lIn));
          m *= clamp(wL, 0.0, 1.0);
        }
        float alpha = clamp(m * uLayerOpacity, 0.0, 1.0);
        col = mix(orig, col, alpha);
      }

      gl_FragColor = vec4(col, 1.0);
    }
  `;

  // Shader finale display: Split Prima/Dopo + Exposure Warning (O) + Focus Mask (F) + Mask Overlay Rosso (M)
  const FINAL_FRAG_SRC = `
    precision highp float;
    varying vec2 vUv;
    uniform sampler2D uResultTex;
    uniform sampler2D uOrigTex;
    uniform sampler2D uActiveMaskTex;
    uniform vec2 uTexel;
    uniform float uShowBefore;
    uniform float uSplitMode;
    uniform float uSplitPos;
    uniform float uExpWarn;
    uniform float uFocusMask;
    uniform float uFocusThresh;
    uniform vec3 uFocusColor;
    uniform float uShowMask;
    uniform float uMaskInvert;
    uniform vec4 uLumaRange;

    float fluma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

    void main() {
      vec3 res = texture2D(uResultTex, vUv).rgb;
      vec3 orig = texture2D(uOrigTex, vec2(vUv.x, 1.0 - vUv.y)).rgb;
      vec3 col = (uShowBefore > 0.5 || (uSplitMode > 0.5 && vUv.x < uSplitPos)) ? orig : res;

      if (uFocusMask > 0.5) {
        vec2 t1 = uTexel * 1.15;
        float c0 = fluma(res);
        float nL = fluma(texture2D(uResultTex, vUv - vec2(t1.x, 0.0)).rgb);
        float nR = fluma(texture2D(uResultTex, vUv + vec2(t1.x, 0.0)).rgb);
        float nU = fluma(texture2D(uResultTex, vUv - vec2(0.0, t1.y)).rgb);
        float nD = fluma(texture2D(uResultTex, vUv + vec2(0.0, t1.y)).rgb);
        float nUL = fluma(texture2D(uResultTex, vUv + vec2(-t1.x, -t1.y)).rgb);
        float nUR = fluma(texture2D(uResultTex, vUv + vec2( t1.x, -t1.y)).rgb);
        float nDL = fluma(texture2D(uResultTex, vUv + vec2(-t1.x,  t1.y)).rgb);
        float nDR = fluma(texture2D(uResultTex, vUv + vec2( t1.x,  t1.y)).rgb);
        float lap = abs(8.0 * c0 - (nL + nR + nU + nD + nUL + nUR + nDL + nDR));
        float gx = abs((nUR + 2.0 * nR + nDR) - (nUL + 2.0 * nL + nDL));
        float gy = abs((nDL + 2.0 * nD + nDR) - (nUL + 2.0 * nU + nUR));
        float sharp = lap * 1.35 + (gx + gy) * 0.42;
        float thr = mix(0.08, 0.72, clamp(uFocusThresh, 0.0, 1.0));
        if (sharp > thr) {
          float strength = clamp((sharp - thr) / max(0.06, thr * 0.85), 0.0, 0.86);
          col = mix(col, uFocusColor, strength);
        }
      }

      if (uExpWarn > 0.5) {
        if (col.r >= 0.985 && col.g >= 0.985 && col.b >= 0.985) col = vec3(1.0, 0.14, 0.14);
        else if (col.r <= 0.012 && col.g <= 0.012 && col.b <= 0.012) col = vec3(0.15, 0.48, 1.0);
      }

      // Overlay Maschera rosso rubino (tasto M) comprensivo di Luma Range live
      if (uShowMask > 0.5) {
        float m = texture2D(uActiveMaskTex, vec2(vUv.x, 1.0 - vUv.y)).r;
        if (uMaskInvert > 0.5) m = 1.0 - m;
        if (uLumaRange.x > 0.5) {
          float lIn = dot(res, vec3(0.2126, 0.7152, 0.0722));
          float lf = max(0.005, uLumaRange.w);
          float wL = smoothstep(uLumaRange.y - lf, uLumaRange.y + lf, lIn)
                   * (1.0 - smoothstep(uLumaRange.z - lf, uLumaRange.z + lf, lIn));
          m *= clamp(wL, 0.0, 1.0);
        }
        col = mix(col, vec3(0.95, 0.18, 0.22), m * 0.54);
      }

      gl_FragColor = vec4(col, 1.0);
    }
  `;

  // ============================================================================
  // SPLINE MONOTONA CURVE LUMA & RGB, RUOTE COLORE & PARSER .CUBE 3D LUT
  // ============================================================================
  function evalCurve1D(points) {
    const pts = (points && points.length >= 2 ? points : [[0, 0], [1, 1]]).slice().sort((a, b) => a[0] - b[0]);
    const n = pts.length;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const ds = [], ms = new Array(n).fill(0);
    for (let i = 0; i < n - 1; i++) ds.push((ys[i + 1] - ys[i]) / Math.max(1e-5, xs[i + 1] - xs[i]));
    ms[0] = ds[0] || 0; ms[n - 1] = ds[n - 2] || 0;
    for (let i = 1; i < n - 1; i++) ms[i] = ds[i - 1] * ds[i] <= 0 ? 0 : (ds[i - 1] + ds[i]) * 0.5;
    for (let i = 0; i < n - 1; i++) {
      if (Math.abs(ds[i]) < 1e-5) { ms[i] = 0; ms[i + 1] = 0; }
      else {
        const a = ms[i] / ds[i], b = ms[i + 1] / ds[i], s = a * a + b * b;
        if (s > 9) { const t = 3 / Math.sqrt(s); ms[i] = t * a * ds[i]; ms[i + 1] = t * b * ds[i]; }
      }
    }
    const out = new Uint8Array(256);
    for (let i = 0; i < 256; i++) {
      const x = i / 255;
      let y = x;
      if (x <= xs[0]) y = ys[0];
      else if (x >= xs[n - 1]) y = ys[n - 1];
      else {
        let seg = 0;
        for (let j = 0; j < n - 1; j++) { if (x >= xs[j] && x <= xs[j + 1]) { seg = j; break; } }
        const h = Math.max(1e-5, xs[seg + 1] - xs[seg]);
        const t = (x - xs[seg]) / h, t2 = t * t, t3 = t2 * t;
        y = (2 * t3 - 3 * t2 + 1) * ys[seg] + (t3 - 2 * t2 + t) * h * ms[seg] + (-2 * t3 + 3 * t2) * ys[seg + 1] + (t3 - t2) * h * ms[seg + 1];
      }
      out[i] = Math.max(0, Math.min(255, Math.round(y * 255)));
    }
    return out;
  }

  function buildCombinedCurveLut(s) {
    const rgbL = evalCurve1D(s?.rgbCurve);
    const rL = evalCurve1D(s?.rCurve);
    const gL = evalCurve1D(s?.gCurve);
    const bL = evalCurve1D(s?.bCurve);
    const lumaL = evalCurve1D(s?.lumaCurve);
    const lut = new Uint8Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      lut[i * 4] = rgbL[rL[i]];
      lut[i * 4 + 1] = rgbL[gL[i]];
      lut[i * 4 + 2] = rgbL[bL[i]];
      lut[i * 4 + 3] = lumaL[i];
    }
    return lut;
  }

  function wheelToRgbOffset(w) {
    const sat = Math.max(0, Math.min(1, Number(w?.s || 0)));
    const hue = Number(w?.h || 0) * Math.PI * 2;
    if (sat < 0.001) return [0, 0, 0];
    return [Math.cos(hue) * sat, Math.cos(hue - (2 * Math.PI) / 3) * sat, Math.cos(hue + (2 * Math.PI) / 3) * sat];
  }

  function parseCubeLut(text, name) {
    let size = 0;
    const vals = [];
    const lines = text.split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      if (line.startsWith("LUT_3D_SIZE")) { size = parseInt(line.split(/\s+/)[1], 10) || 0; continue; }
      if (/^[A-Z_]+/.test(line)) continue;
      const parts = line.split(/\s+/);
      if (parts.length >= 3) {
        vals.push(parseFloat(parts[0]), parseFloat(parts[1]), parseFloat(parts[2]));
      }
    }
    if (!size || vals.length < size * size * size * 3) return null;
    // Impacchetta in texture 2D (size*size) x size: R = x locale, G = y, B = slice
    const data = new Uint8Array(size * size * size * 4);
    let idx = 0;
    for (let b = 0; b < size; b++) {
      for (let g = 0; g < size; g++) {
        for (let r = 0; r < size; r++) {
          const px = b * size + r;
          const off = (g * (size * size) + px) * 4;
          data[off] = Math.max(0, Math.min(255, Math.round(vals[idx++] * 255)));
          data[off + 1] = Math.max(0, Math.min(255, Math.round(vals[idx++] * 255)));
          data[off + 2] = Math.max(0, Math.min(255, Math.round(vals[idx++] * 255)));
          data[off + 3] = 255;
        }
      }
    }
    return { size, data, name };
  }

  // ============================================================================
  // RITOCCO NON DISTRUTTIVO (POLVERE 1-CLIC, RIPARA HEAL, CLONA CLONE)
  // ============================================================================
  function buildRetouchedCanvas(srcCanvas, retouchList) {
    if (!retouchList || !retouchList.length) return srcCanvas;
    const W = srcCanvas.width, H = srcCanvas.height;
    const out = document.createElement("canvas");
    out.width = W; out.height = H;
    const ctx = out.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(srcCanvas, 0, 0);

    const patchC = document.createElement("canvas");
    const pCtx = patchC.getContext("2d", { willReadFrequently: true });

    for (const spot of retouchList) {
      const r = Math.max(3, Math.round((spot.r || 20) * (W / 1200)));
      const sz = r * 2 + 2;
      const dx = Math.round(spot.x * W);
      const dy = Math.round(spot.y * H);
      const sx = Math.round(spot.sx * W);
      const sy = Math.round(spot.sy * H);
      const feather = Math.max(0.05, Math.min(1, Number(spot.feather ?? 60) / 100));
      const op = Math.max(0.05, Math.min(1, Number(spot.opacity ?? 100) / 100));

      patchC.width = sz; patchC.height = sz;
      pCtx.clearRect(0, 0, sz, sz);
      pCtx.drawImage(out, sx - r, sy - r, sz, sz, 0, 0, sz, sz);

      // Heal / Dust: abbina la luminanza e il colore medio della destinazione (vero healing!)
      if (spot.type === "heal" || spot.type === "dust") {
        try {
          const srcData = pCtx.getImageData(0, 0, sz, sz);
          const dstData = ctx.getImageData(Math.max(0, dx - r), Math.max(0, dy - r), sz, sz);
          let sr = 0, sg = 0, sb = 0, dr = 0, dg = 0, db = 0, cnt = 0;
          // Media sull'anello perimetrale del cerchio (ignora la macchia al centro!)
          for (let py = 0; py < sz; py++) {
            for (let px = 0; px < sz; px++) {
              const dist = Math.hypot(px - r, py - r) / r;
              if (dist >= 0.72 && dist <= 1.0) {
                const i = (py * sz + px) * 4;
                sr += srcData.data[i]; sg += srcData.data[i + 1]; sb += srcData.data[i + 2];
                dr += dstData.data[i]; dg += dstData.data[i + 1]; db += dstData.data[i + 2];
                cnt++;
              }
            }
          }
          if (cnt > 4) {
            const offR = (dr - sr) / cnt, offG = (dg - sg) / cnt, offB = (db - sb) / cnt;
            const d = srcData.data;
            for (let i = 0; i < d.length; i += 4) {
              d[i] = Math.max(0, Math.min(255, d[i] + offR));
              d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + offG));
              d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + offB));
            }
            pCtx.putImageData(srcData, 0, 0);
          }
        } catch (_) {}
      }

      // Applica maschera radiale sfumata sul patch
      pCtx.globalCompositeOperation = "destination-in";
      const grad = pCtx.createRadialGradient(r, r, r * (1 - feather) * 0.85, r, r, r);
      grad.addColorStop(0, `rgba(255,255,255,${op})`);
      grad.addColorStop(1, "rgba(255,255,255,0)");
      pCtx.fillStyle = grad;
      pCtx.fillRect(0, 0, sz, sz);
      pCtx.globalCompositeOperation = "source-over";

      ctx.drawImage(patchC, dx - r, dy - r);
    }
    return out;
  }

  // ============================================================================
  // WEBGL CONTEXT + PING-PONG FBO PER MULTI-LIVELLO
  // ============================================================================
  function compileShader(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.error("BagBridge WebGL shader error:", gl.getShaderInfoLog(sh));
      return null;
    }
    return sh;
  }

  function makeProgram(gl, vSrc, fSrc) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vSrc);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fSrc);
    if (!vs || !fs) return null;
    const p = gl.createProgram();
    gl.attachShader(p, vs); gl.attachShader(p, fs);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      console.error("BagBridge WebGL link error:", gl.getProgramInfoLog(p));
      return null;
    }
    return p;
  }

  function makeTex(gl) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return t;
  }

  function initWebGL(canvas) {
    const opts = { preserveDrawingBuffer: true, antialias: false, alpha: false };
    const gl = canvas.getContext("webgl", opts) || canvas.getContext("experimental-webgl", opts);
    if (!gl) return null;

    const passProg = makeProgram(gl, VERT_SRC, PASS_FRAG_SRC);
    const finalProg = makeProgram(gl, VERT_SRC, FINAL_FRAG_SRC);
    if (!passProg || !finalProg) return null;

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);

    const texOrig = makeTex(gl);
    const texLutLuma = makeTex(gl);
    const texMask = makeTex(gl);
    const texLut3D = makeTex(gl);
    const texFbo0 = makeTex(gl);
    const texFbo1 = makeTex(gl);
    const fbo0 = gl.createFramebuffer();
    const fbo1 = gl.createFramebuffer();

    // Dummy 1x1 white mask & neutral LUT
    gl.bindTexture(gl.TEXTURE_2D, texMask);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    gl.bindTexture(gl.TEXTURE_2D, texLut3D);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 128, 255]));

    const passNames = [
      "uTex", "uLumaLut", "uMaskTex", "uLutTex", "uTexel", "uAspect",
      "uIsLayer", "uFlipY", "uLayerOpacity", "uMaskInvert", "uLumaRange",
      "uFilmCurve", "uCamEnabled", "uCamStr", "uCamM0", "uCamM1", "uCamM2", "uCamShad", "uCamHigh", "uCamTone", "uCamBwW",
      "uWbTemp", "uWbTint", "uExposure", "uContrast", "uBrightness",
      "uSaturation", "uVibrance", "uHdrHigh", "uHdrShad", "uHdrWhite", "uHdrBlack",
      "uClarity", "uStructure", "uSharpness",
      "uDenoiseLuma", "uDenoiseLumaDet", "uDenoiseChroma", "uDenoiseChromaDet",
      "uDistortion", "uLensVig", "uLensCa", "uAngle",
      "uGeoVert", "uGeoHoriz", "uGeoRot", "uGeoAspect", "uGeoScale", "uGeoOffX", "uGeoOffY",
      "uCbShad", "uCbMid", "uCbHigh", "uCbLuma",
      "uCe0", "uCe1", "uCe2", "uCe3", "uCe4", "uCe5", "uCe6", "uCe7",
      "uCpEnabled", "uCpTarget", "uCpRange", "uCpSatRange", "uCpShift", "uCpViewOnly",
      "uSkinEnabled", "uSkinTarget", "uSkinRange", "uSkinUnif", "uSkinAmt",
      "uBwEnabled", "uBwMixA", "uBwMixB", "uBwSplit",
      "uFilmEnabled", "uFilmInt", "uFilmGamma", "uFilmShad", "uFilmHigh", "uFilmTone", "uFilmBwW",
      "uLutEnabled", "uLutSize", "uLutInt",
      "uGrainType", "uGrainImpact", "uGrainSize", "uGrainSeed",
      "uVigAmt", "uVigMid", "uVigRound", "uVigFeather", "uVigHigh",
    ];
    const passU = {};
    passNames.forEach((n) => { passU[n] = gl.getUniformLocation(passProg, n); });

    const finalNames = [
      "uResultTex", "uOrigTex", "uActiveMaskTex", "uTexel",
      "uShowBefore", "uSplitMode", "uSplitPos", "uExpWarn", "uFocusMask", "uFocusThresh", "uFocusColor",
      "uShowMask", "uMaskInvert", "uLumaRange",
    ];
    const finalU = {};
    finalNames.forEach((n) => { finalU[n] = gl.getUniformLocation(finalProg, n); });

    return {
      gl, buf, passProg, finalProg, passU, finalU,
      texOrig, texLutLuma, texMask, texLut3D,
      fbos: [fbo0, fbo1], fboTexs: [texFbo0, texFbo1], fboW: 0, fboH: 0,
    };
  }

  function resizeFbos(ctx, w, h) {
    if (ctx.fboW === w && ctx.fboH === h) return;
    const gl = ctx.gl;
    for (let i = 0; i < 2; i++) {
      gl.bindTexture(gl.TEXTURE_2D, ctx.fboTexs[i]);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, ctx.fbos[i]);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, ctx.fboTexs[i], 0);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    ctx.fboW = w; ctx.fboH = h;
  }

  const CROP_RATIOS = {
    "1:1": 1.0, "3:2": 1.5, "2:3": 2 / 3, "4:3": 4 / 3, "3:4": 0.75,
    "4:5": 0.8, "5:4": 1.25, "5:7": 5 / 7, "7:5": 1.4,
    "16:9": 16 / 9, "9:16": 9 / 16, "21:9": 21 / 9,
    "a4p": 1 / Math.SQRT2, "a4l": Math.SQRT2,
  };

  function getCropAspectRatio(aspectKey, fullW, fullH) {
    if (!aspectKey || aspectKey === "free") return null;
    if (aspectKey === "orig") return fullW / Math.max(1, fullH);
    return CROP_RATIOS[aspectKey] || null;
  }

  function getFullOrientedDims() {
    const nw = Number(dev.currentExif?.width || dev.imgEl?.naturalWidth || dev.imgW || 0);
    const nh = Number(dev.currentExif?.height || dev.imgEl?.naturalHeight || dev.imgH || 0);
    const rot = (((dev.settings.crop?.rot90 || 0) % 4) + 4) % 4;
    return (rot === 1 || rot === 3) ? { w: nh, h: nw } : { w: nw, h: nh };
  }

  function computeCropMetrics(cropObj) {
    const full = getFullOrientedDims();
    const c = cropObj || dev.settings.crop || { x: 0, y: 0, w: 1, h: 1, dpi: 300 };
    const cw = Math.max(1, Math.round(full.w * Math.max(0.02, Math.min(1, Number(c.w ?? 1)))));
    const ch = Math.max(1, Math.round(full.h * Math.max(0.02, Math.min(1, Number(c.h ?? 1)))));
    const dpi = Math.max(36, Number(c.dpi || 300));
    const cmW = ((cw / dpi) * 2.54).toFixed(1);
    const cmH = ((ch / dpi) * 2.54).toFixed(1);
    return { cw, ch, dpi, cmW, cmH, fullW: full.w, fullH: full.h };
  }

  function updateCropReadout() {
    const m = computeCropMetrics(dev.settings.crop);
    const pxEl = $("#dev-crop-px-readout");
    const cmEl = $("#dev-crop-cm-readout");
    const dpiLbl = $("#dev-crop-dpi-lbl");
    if (pxEl) pxEl.textContent = m.fullW > 0 ? `${m.cw} × ${m.ch} px` : "— × — px";
    if (cmEl) cmEl.textContent = m.fullW > 0 ? `${m.cmW} × ${m.cmH} cm` : "— × — cm";
    if (dpiLbl) dpiLbl.textContent = String(m.dpi);
  }

  function fitCropRectToAspect(cropObj, aspectKey, fullW, fullH) {
    const targetR = getCropAspectRatio(aspectKey, fullW, fullH);
    if (!targetR) return;
    const imgR = fullW / Math.max(1, fullH);
    const cx = (cropObj.x ?? 0) + (cropObj.w ?? 1) * 0.5;
    const cy = (cropObj.y ?? 0) + (cropObj.h ?? 1) * 0.5;
    let w = cropObj.w ?? 1;
    let h = (w * imgR) / targetR;
    if (h > 1) { h = 1; w = (h * targetR) / imgR; }
    if (w > 1) { w = 1; h = (w * imgR) / targetR; }
    cropObj.w = Math.max(0.04, Math.min(1, w));
    cropObj.h = Math.max(0.04, Math.min(1, h));
    cropObj.x = Math.max(0, Math.min(1 - cropObj.w, cx - cropObj.w * 0.5));
    cropObj.y = Math.max(0, Math.min(1 - cropObj.h, cy - cropObj.h * 0.5));
  }

  function prepareOrientedBaseCanvas(imgEl, rot90 = 0, cropObj = null, applyCropRect = true) {
    const rot = ((rot90 % 4) + 4) % 4;
    const nw = imgEl.naturalWidth || imgEl.width;
    const nh = imgEl.naturalHeight || imgEl.height;
    const cw = (rot === 1 || rot === 3) ? nh : nw;
    const ch = (rot === 1 || rot === 3) ? nw : nh;
    const full = document.createElement("canvas");
    full.width = cw; full.height = ch;
    const f2d = full.getContext("2d", { willReadFrequently: true });
    f2d.translate(cw / 2, ch / 2);
    f2d.rotate((rot * Math.PI) / 2);
    f2d.drawImage(imgEl, -nw / 2, -nh / 2);

    if (!applyCropRect || !cropObj) return full;
    // Supporta sia rettangolo interattivo (x,y,w,h) sia eventuale vecchio formato aspect
    let rx = Math.max(0, Math.min(0.96, Number(cropObj.x || 0)));
    let ry = Math.max(0, Math.min(0.96, Number(cropObj.y || 0)));
    let rw = Math.max(0.04, Math.min(1 - rx, Number(cropObj.w ?? 1)));
    let rh = Math.max(0.04, Math.min(1 - ry, Number(cropObj.h ?? 1)));
    if (rx <= 0.001 && ry <= 0.001 && rw >= 0.999 && rh >= 0.999) {
      const targetR = getCropAspectRatio(cropObj.aspect, cw, ch);
      if (!targetR) return full;
      let outW = cw, outH = ch;
      if (cw / ch > targetR) outW = Math.round(ch * targetR);
      else outH = Math.round(cw / targetR);
      const sx = Math.round((cw - outW) * 0.5), sy = Math.round((ch - outH) * 0.5);
      const out = document.createElement("canvas");
      out.width = Math.max(1, outW); out.height = Math.max(1, outH);
      out.getContext("2d", { willReadFrequently: true }).drawImage(full, sx, sy, outW, outH, 0, 0, out.width, out.height);
      return out;
    }
    const sx = Math.round(rx * cw), sy = Math.round(ry * ch);
    const sw = Math.max(2, Math.round(rw * cw)), sh = Math.max(2, Math.round(rh * ch));
    const out = document.createElement("canvas");
    out.width = sw; out.height = sh;
    out.getContext("2d", { willReadFrequently: true }).drawImage(full, sx, sy, sw, sh, 0, 0, sw, sh);
    return out;
  }

  function uploadBaseToGL(ctx, baseCanvas, retouchList) {
    let src = buildRetouchedCanvas(baseCanvas, retouchList);
    const gl = ctx.gl;
    const maxTex = Math.min(16384, gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096);
    if (src.width > maxTex || src.height > maxTex) {
      const sc = maxTex / Math.max(src.width, src.height);
      const tmp = document.createElement("canvas");
      tmp.width = Math.max(1, Math.round(src.width * sc));
      tmp.height = Math.max(1, Math.round(src.height * sc));
      tmp.getContext("2d", { willReadFrequently: true }).drawImage(src, 0, 0, tmp.width, tmp.height);
      src = tmp;
    }
    gl.canvas.width = src.width;
    gl.canvas.height = src.height;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, ctx.texOrig);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    resizeFbos(ctx, src.width, src.height);
    return { w: src.width, h: src.height };
  }

  function uploadLutToGL(ctx) {
    if (!ctx || !dev.lutData) return;
    const gl = ctx.gl;
    const { size, data } = dev.lutData;
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, ctx.texLut3D);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size * size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  }

  function bindQuad(gl, prog, buf) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    const loc = gl.getAttribLocation(prog, "aPos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  }

  function runDevelopPass(ctx, srcTex, dstFbo, w, h, s, layerOpts = {}) {
    const gl = ctx.gl;
    const u = ctx.passU;
    gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
    gl.viewport(0, 0, w, h);
    gl.useProgram(ctx.passProg);
    bindQuad(gl, ctx.passProg, ctx.buf);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.uniform1i(u.uTex, 0);

    const lutData = buildCombinedCurveLut(s);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, ctx.texLutLuma);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, lutData);
    gl.uniform1i(u.uLumaLut, 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, ctx.texMask);
    if (layerOpts.maskCanvas) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, layerOpts.maskCanvas);
    }
    gl.uniform1i(u.uMaskTex, 2);

    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, ctx.texLut3D);
    gl.uniform1i(u.uLutTex, 3);

    const isLayer = Boolean(layerOpts.isLayer);
    gl.uniform2f(u.uTexel, 1 / Math.max(1, w), 1 / Math.max(1, h));
    gl.uniform1f(u.uAspect, w / Math.max(1, h));
    gl.uniform1f(u.uIsLayer, isLayer ? 1 : 0);
    gl.uniform1f(u.uFlipY, layerOpts.flipY ? 1 : 0);
    gl.uniform1f(u.uLayerOpacity, isLayer ? Math.max(0, Math.min(1, Number(layerOpts.opacity ?? 100) / 100)) : 1.0);
    gl.uniform1f(u.uMaskInvert, layerOpts.inverted ? 1 : 0);
    const lr = layerOpts.lumaRange || {};
    gl.uniform4f(
      u.uLumaRange,
      (isLayer && lr.enabled) ? 1 : 0,
      Number(lr.min ?? 0) / 100,
      Number(lr.max ?? 100) / 100,
      Number(lr.feather ?? 18) / 100
    );

    const fcMap = { sigmoid: 0, standard: 1, extra_shadow: 2, high_contrast: 3, linear: 4 };
    const curveIdx = isLayer ? 4 : (fcMap[s.filmCurve] != null ? fcMap[s.filmCurve] : 0);
    gl.uniform1f(u.uFilmCurve, curveIdx);

    // Profilo Fotocamera (solo su Sfondo — con risoluzione "auto" dai MakerNotes RAW/EXIF)
    let camProfObj = null;
    let camStr = 1.0;
    if (!isLayer) {
      const cpCfg = s.cameraProfile || { auto: true, profile: "auto", strength: 100 };
      const matchObj = layerOpts.camMatch !== undefined ? layerOpts.camMatch : dev.cameraProfileMatch;
      let pid = cpCfg.profile || "auto";
      if (pid === "auto") {
        pid = (cpCfg.auto !== false && matchObj?.profileId) ? matchObj.profileId : "none";
      }
      camProfObj = CAMERA_PROFILES[pid] || null;
      camStr = Math.max(0, Math.min(1, Number(cpCfg.strength ?? 100) / 100));
    }
    gl.uniform1f(u.uCamEnabled, camProfObj ? 1 : 0);
    gl.uniform1f(u.uCamStr, camProfObj ? camStr : 0);
    if (camProfObj) {
      const m = camProfObj.m;
      gl.uniform3f(u.uCamM0, m[0], m[1], m[2]);
      gl.uniform3f(u.uCamM1, m[3], m[4], m[5]);
      gl.uniform3f(u.uCamM2, m[6], m[7], m[8]);
      gl.uniform3f(u.uCamShad, camProfObj.sh[0], camProfObj.sh[1], camProfObj.sh[2]);
      gl.uniform3f(u.uCamHigh, camProfObj.hi[0], camProfObj.hi[1], camProfObj.hi[2]);
      gl.uniform4f(u.uCamTone, camProfObj.t[0], camProfObj.t[1], camProfObj.t[2], camProfObj.t[3]);
      const bw = camProfObj.bw || [0.30, 0.59, 0.11];
      gl.uniform3f(u.uCamBwW, bw[0], bw[1], bw[2]);
    }
    gl.uniform1f(u.uWbTemp, Number(s.wbTemp || 0) / 100);
    gl.uniform1f(u.uWbTint, Number(s.wbTint || 0) / 100);
    gl.uniform1f(u.uExposure, Number(s.exposure || 0));
    gl.uniform1f(u.uContrast, Number(s.contrast || 0) / 100);
    gl.uniform1f(u.uBrightness, Number(s.brightness || 0) / 100);
    gl.uniform1f(u.uSaturation, Number(s.saturation || 0) / 100);
    gl.uniform1f(u.uVibrance, Number(s.vibrance || 0) / 100);

    gl.uniform1f(u.uHdrHigh, Number(s.hdrHighlights || 0) / 100);
    gl.uniform1f(u.uHdrShad, Number(s.hdrShadows || 0) / 100);
    gl.uniform1f(u.uHdrWhite, Number(s.hdrWhites || 0) / 100);
    gl.uniform1f(u.uHdrBlack, Number(s.hdrBlacks || 0) / 100);

    gl.uniform1f(u.uClarity, Number(s.clarity || 0) / 100);
    gl.uniform1f(u.uStructure, Number(s.structure || 0) / 100);
    gl.uniform1f(u.uSharpness, Number(s.sharpness || 0) / 100);
    const dn = s.denoise || {};
    gl.uniform1f(u.uDenoiseLuma, Math.max(0, Math.min(1, Number(dn.luma || 0) / 100)));
    gl.uniform1f(u.uDenoiseLumaDet, Math.max(0, Math.min(1, Number(dn.lumaDetail ?? 50) / 100)));
    gl.uniform1f(u.uDenoiseChroma, Math.max(0, Math.min(1, Number(dn.chroma || 0) / 100)));
    gl.uniform1f(u.uDenoiseChromaDet, Math.max(0, Math.min(1, Number(dn.chromaDetail ?? 50) / 100)));
    const lensOn = !isLayer && Boolean(s.lens?.enabled);
    gl.uniform1f(u.uDistortion, lensOn ? (Number(s.lens?.distortion || 0) / 100) : 0);
    gl.uniform1f(u.uLensVig, lensOn ? (Number(s.lens?.vignette || 0) / 100) : 0);
    gl.uniform1f(u.uLensCa, lensOn ? (Number(s.lens?.ca || 0) / 50) : 0);
    gl.uniform1f(u.uAngle, isLayer ? 0 : (Number(s.crop?.angle || 0) * Math.PI) / 180);

    gl.uniform1f(u.uGeoVert, isLayer ? 0 : Number(s.geometry?.vertical || 0) / 100);
    gl.uniform1f(u.uGeoHoriz, isLayer ? 0 : Number(s.geometry?.horizontal || 0) / 100);
    gl.uniform1f(u.uGeoRot, isLayer ? 0 : (Number(s.geometry?.rotate || 0) * Math.PI) / 180);
    gl.uniform1f(u.uGeoAspect, isLayer ? 0 : Number(s.geometry?.aspect || 0) / 100);
    gl.uniform1f(u.uGeoScale, isLayer ? 1 : Number(s.geometry?.scale || 100) / 100);
    gl.uniform1f(u.uGeoOffX, isLayer ? 0 : Number(s.geometry?.offsetX || 0) / 100);
    gl.uniform1f(u.uGeoOffY, isLayer ? 0 : Number(s.geometry?.offsetY || 0) / 100);

    const cbS = wheelToRgbOffset(s.colorBalance?.shadows);
    const cbM = wheelToRgbOffset(s.colorBalance?.midtones);
    const cbH = wheelToRgbOffset(s.colorBalance?.highlights);
    gl.uniform3f(u.uCbShad, cbS[0], cbS[1], cbS[2]);
    gl.uniform3f(u.uCbMid, cbM[0], cbM[1], cbM[2]);
    gl.uniform3f(u.uCbHigh, cbH[0], cbH[1], cbH[2]);
    gl.uniform3f(u.uCbLuma, Number(s.colorBalance?.shadows?.l || 0) / 100, Number(s.colorBalance?.midtones?.l || 0) / 100, Number(s.colorBalance?.highlights?.l || 0) / 100);

    BAND_ORDER.forEach((b, idx) => {
      const bd = s.colorEditor?.[b] || { h: 0, s: 0, l: 0 };
      gl.uniform3f(u["uCe" + idx], Number(bd.h || 0) / 100, Number(bd.s || 0) / 100, Number(bd.l || 0) / 100);
    });

    const cp = s.colorPick || {};
    gl.uniform1f(u.uCpEnabled, cp.enabled ? 1 : 0);
    gl.uniform3f(u.uCpTarget, Number(cp.targetHue || 0), Number(cp.targetSat || 0.5), Number(cp.targetLuma || 0.5));
    gl.uniform2f(u.uCpRange, Number(cp.hueRange || 18) / 360, Number(cp.feather || 35) / 100);
    gl.uniform2f(u.uCpSatRange, Number(cp.satMin ?? 5) / 100, Number(cp.satMax ?? 100) / 100);
    gl.uniform3f(u.uCpShift, Number(cp.hueShift || 0) / 100, Number(cp.satShift || 0) / 100, Number(cp.lumaShift || 0) / 100);
    gl.uniform1f(u.uCpViewOnly, (!isLayer && dev.colorPickViewOnly && !dev.activeLayerId) || (isLayer && dev.colorPickViewOnly && layerOpts.isActive) ? 1 : 0);

    const sk = s.skinTone || {};
    const skView = (!isLayer && dev.skinViewOnly && !dev.activeLayerId) || (isLayer && dev.skinViewOnly && layerOpts.isActive);
    gl.uniform1f(u.uSkinEnabled, (sk.enabled || skView) ? 1 : 0);
    gl.uniform4f(u.uSkinTarget, Number(sk.targetHue ?? 0.055), Number(sk.targetSat ?? 0.36), Number(sk.targetLuma ?? 0.62), skView ? 1 : 0);
    gl.uniform2f(u.uSkinRange, Number(sk.hueRange ?? 24) / 360, Number(sk.feather ?? 42) / 100);
    gl.uniform4f(u.uSkinUnif, Number(sk.unifHue || 0) / 100, Number(sk.unifSat || 0) / 100, Number(sk.unifLuma || 0) / 100, Number(sk.smooth || 0) / 100);
    gl.uniform3f(u.uSkinAmt, Number(sk.amtHue || 0) / 100, Number(sk.amtSat || 0) / 100, Number(sk.amtLuma || 0) / 100);

    const bw = s.bw || {};
    gl.uniform1f(u.uBwEnabled, bw.enabled ? 1 : 0);
    gl.uniform3f(u.uBwMixA, Number(bw.red || 0) / 100, Number(bw.yellow || 0) / 100, Number(bw.green || 0) / 100);
    gl.uniform3f(u.uBwMixB, Number(bw.cyan || 0) / 100, Number(bw.blue || 0) / 100, Number(bw.magenta || 0) / 100);
    gl.uniform4f(u.uBwSplit, (Number(bw.hiHue ?? 42) % 360) / 360, Number(bw.hiSat || 0) / 100, (Number(bw.shHue ?? 215) % 360) / 360, Number(bw.shSat || 0) / 100);

    const fpObj = FILM_PROFILES[s.filmSim?.preset || "none"] || null;
    gl.uniform1f(u.uFilmEnabled, fpObj ? 1 : 0);
    gl.uniform1f(u.uFilmInt, Number(s.filmSim?.intensity ?? 100) / 100);
    if (fpObj) {
      gl.uniform3f(u.uFilmGamma, fpObj.g[0], fpObj.g[1], fpObj.g[2]);
      gl.uniform3f(u.uFilmShad, fpObj.sh[0], fpObj.sh[1], fpObj.sh[2]);
      gl.uniform3f(u.uFilmHigh, fpObj.hi[0], fpObj.hi[1], fpObj.hi[2]);
      gl.uniform4f(u.uFilmTone, fpObj.t[0], fpObj.t[1], fpObj.t[2], fpObj.t[3]);
      const bw = fpObj.bw || [0.30, 0.59, 0.11];
      gl.uniform3f(u.uFilmBwW, bw[0], bw[1], bw[2]);
    }

    const hasLut = Boolean(dev.lutData && s.lut?.name);
    gl.uniform1f(u.uLutEnabled, hasLut ? 1 : 0);
    gl.uniform1f(u.uLutSize, dev.lutData?.size || 17);
    gl.uniform1f(u.uLutInt, Number(s.lut?.intensity ?? 100) / 100);

    const gr = s.grain || {};
    gl.uniform1f(u.uGrainType, GRAIN_TYPES[gr.type || "fine"] || 0);
    gl.uniform1f(u.uGrainImpact, Number(gr.impact || 0) / 100);
    gl.uniform1f(u.uGrainSize, Number(gr.granularity ?? 35) / 100);
    gl.uniform1f(u.uGrainSeed, Math.max(1, Number(gr.seed ?? 1)));

    const vp = s.vignettePro || {};
    const vigAmt = Number(vp.amount || s.vignette || 0) / 100;
    gl.uniform1f(u.uVigAmt, vigAmt);
    gl.uniform1f(u.uVigMid, Number(vp.midpoint ?? 50) / 100);
    gl.uniform1f(u.uVigRound, Number(vp.roundness ?? 0) / 100);
    gl.uniform1f(u.uVigFeather, Number(vp.feather ?? 50) / 100);
    gl.uniform1f(u.uVigHigh, Number(vp.highlights ?? 0) / 100);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  function renderPipelineToContext(ctx, w, h, rootSettings, opts = {}) {
    const gl = ctx.gl;
    resizeFbos(ctx, w, h);

    // PASS 0: Sfondo (globale) -> FBO 0 (flipY=true perché texOrig viene da canvas 2D top-down)
    runDevelopPass(ctx, ctx.texOrig, ctx.fbos[0], w, h, rootSettings, { isLayer: false, flipY: true, camMatch: opts.camMatch });
    let readIdx = 0;

    // PASS 1..N: Livelli visibili (dal basso verso l'alto, rispettando l'ordine scelto dall'utente!)
    const layers = (rootSettings.layers || []).slice().reverse(); // in UI l'indice 0 è in cima, quindi renderizziamo dal fondo
    for (const lyr of layers) {
      if (lyr.visible === false) continue;
      const writeIdx = 1 - readIdx;
      const maskCanvas = ensureLayerMaskCanvas(lyr.id, lyr.kind === "film");
      runDevelopPass(ctx, ctx.fboTexs[readIdx], ctx.fbos[writeIdx], w, h, lyr.settings || defaultLayerAdjust(), {
        isLayer: true,
        isActive: lyr.id === dev.activeLayerId,
        flipY: false,
        opacity: lyr.opacity ?? 100,
        inverted: Boolean(lyr.inverted),
        lumaRange: lyr.lumaRange || null,
        maskCanvas,
      });
      readIdx = writeIdx;
    }

    // PASS FINALE -> Schermo (Split Prima/Dopo, Exposure Warning, Focus Mask, Red Mask Overlay M)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.useProgram(ctx.finalProg);
    bindQuad(gl, ctx.finalProg, ctx.buf);
    const fu = ctx.finalU;

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, ctx.fboTexs[readIdx]);
    gl.uniform1i(fu.uResultTex, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, ctx.texOrig);
    gl.uniform1i(fu.uOrigTex, 1);

    const activeLyr = dev.activeLayerId ? (rootSettings.layers || []).find((l) => l.id === dev.activeLayerId) : null;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, ctx.texMask);
    if (activeLyr) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, ensureLayerMaskCanvas(activeLyr.id));
    }
    gl.uniform1i(fu.uActiveMaskTex, 2);

    gl.uniform2f(fu.uTexel, 1 / Math.max(1, w), 1 / Math.max(1, h));
    gl.uniform1f(fu.uShowBefore, opts.showBefore ? 1 : 0);
    gl.uniform1f(fu.uSplitMode, opts.splitMode ? 1 : 0);
    gl.uniform1f(fu.uSplitPos, opts.splitPos != null ? opts.splitPos : 0.5);
    gl.uniform1f(fu.uExpWarn, opts.expWarn ? 1 : 0);
    gl.uniform1f(fu.uFocusMask, opts.focusMask ? 1 : 0);
    gl.uniform1f(fu.uFocusThresh, Math.max(0.05, Math.min(0.95, Number(dev.focusThresh ?? 48) / 100)));
    const fColMap = { green: [0.13, 0.90, 0.38], cyan: [0.14, 0.82, 0.98], magenta: [0.96, 0.25, 0.48] };
    const fcRgb = fColMap[dev.focusColor] || fColMap.green;
    gl.uniform3f(fu.uFocusColor, fcRgb[0], fcRgb[1], fcRgb[2]);
    gl.uniform1f(fu.uShowMask, (opts.showMask && activeLyr) ? 1 : 0);
    gl.uniform1f(fu.uMaskInvert, activeLyr?.inverted ? 1 : 0);
    const alr = activeLyr?.lumaRange || {};
    gl.uniform4f(
      fu.uLumaRange,
      (activeLyr && alr.enabled) ? 1 : 0,
      Number(alr.min ?? 0) / 100,
      Number(alr.max ?? 100) / 100,
      Number(alr.feather ?? 18) / 100
    );

    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  function ensureMainGL() {
    if (dev.ctx) return true;
    const canvas = $("#dev-gl-canvas");
    if (!canvas) return false;
    dev.ctx = initWebGL(canvas);
    return Boolean(dev.ctx);
  }

  function scheduleRender(refreshHist = true) {
    if (!dev.imgEl || !dev.ctx || !dev.imgW) return;
    if (dev.rafPending) return;
    dev.rafPending = true;
    requestAnimationFrame(() => {
      dev.rafPending = false;
      if (!dev.imgEl || !dev.ctx || !dev.imgW) return;
      renderPipelineToContext(dev.ctx, dev.imgW, dev.imgH, dev.settings, {
        showBefore: dev.showBefore,
        splitMode: dev.splitMode,
        splitPos: dev.splitPos,
        expWarn: dev.expWarn,
        focusMask: dev.focusMask,
        showMask: dev.showMaskOverlay,
      });
      if (refreshHist) scheduleHistogram();
      syncActiveCompareTileCanvas();
    });
  }

  // ============================================================================
  // VISTA AFFIANCATA MULTI-IMMAGINE (CONFRONTO FINO A ESAURIMENTO SPAZIO DISPONIBILE)
  // ============================================================================
  function isCompareGridActive() {
    return dev.workspace === "develop" && dev.compareMode && !dev.cropMode && dev.selectedPaths.size >= 2;
  }

  function syncActiveCompareTileCanvas() {
    if (!isCompareGridActive()) return;
    const glC = $("#dev-gl-canvas");
    const liveC = $("#dev-compare-grid .dev-cmp-tile.active canvas.dev-cmp-live-canvas");
    if (!glC || !liveC || !glC.width || !glC.height) return;
    if (liveC.width !== glC.width || liveC.height !== glC.height) {
      liveC.width = glC.width;
      liveC.height = glC.height;
    }
    const ctx2 = liveC.getContext("2d");
    if (ctx2) ctx2.drawImage(glC, 0, 0);
  }

  function computeCompareLayout(count, availW, availH) {
    const gap = 12, pad = 24;
    const w = Math.max(240, availW - pad);
    const h = Math.max(200, availH - pad);
    const sc = Math.max(0.55, Math.min(2.2, Number(dev.compareTileScale || 1.0)));
    const minTileW = Math.round(190 * sc);
    const minTileH = Math.round(155 * sc);
    const maxCols = Math.max(1, Math.floor((w + gap) / (minTileW + gap)));
    const maxRows = Math.max(1, Math.floor((h + gap) / (minTileH + gap)));

    // Quando l'utente ingrandisce le miniature in confronto con Ctrl/Cmd+rotella (sc > 1.05),
    // consenti lo scroll verticale così tutte le immagini selezionate restano visibili e ben grandi!
    if (sc > 1.05) {
      const cols = Math.max(1, Math.min(count, maxCols));
      const rows = Math.max(1, Math.ceil(count / cols));
      const tileH = Math.max(minTileH, Math.round(((w - gap * (cols - 1)) / cols) * 0.72));
      return { cols, rows, maxFit: count, shown: count, scrollMode: true, tileH };
    }

    const maxFit = Math.max(2, maxCols * maxRows);
    const shown = Math.min(count, maxFit);

    let bestCols = Math.min(shown, maxCols);
    let bestScore = -1;
    for (let c = 1; c <= Math.min(shown, maxCols); c++) {
      const r = Math.ceil(shown / c);
      if (r > maxRows) continue;
      const tw = (w - gap * (c - 1)) / c;
      const th = (h - gap * (r - 1)) / r;
      // Massimizza l'area utile di ogni immagine 3:2 / 4:3 dentro la cella
      const fitArea = Math.min(tw, th * 1.45) * Math.min(th, tw / 1.45);
      if (fitArea > bestScore) { bestScore = fitArea; bestCols = c; }
    }
    const rows = Math.max(1, Math.ceil(shown / bestCols));
    return { cols: bestCols, rows, maxFit, shown, scrollMode: false, tileH: 0 };
  }

  let _cmpOffCanvas = null;
  let _cmpOffCtx = null;
  async function renderDevelopedCompareThumb(path, imgElTarget) {
    try {
      const got = await fetch(`/api/develop/settings?path=${encodeURIComponent(path)}`).then((r) => r.json());
      if (!got.ok || !got.hasDevelop || !got.settings) return;
      const sig = JSON.stringify(got.settings);
      const cached = dev.compareCache.get(path);
      if (cached && cached.sig === sig) {
        if (imgElTarget && imgElTarget.isConnected) imgElTarget.src = cached.url;
        return;
      }
      const im = new Image();
      im.crossOrigin = "anonymous";
      await new Promise((res, rej) => {
        im.onload = res; im.onerror = rej;
        im.src = `/api/develop/source?path=${encodeURIComponent(path)}&size=1024`;
      });
      if (!imgElTarget || !imgElTarget.isConnected) return;
      if (!_cmpOffCanvas) {
        _cmpOffCanvas = document.createElement("canvas");
        _cmpOffCtx = initWebGL(_cmpOffCanvas);
      }
      if (!_cmpOffCtx) return;
      const base = prepareOrientedBaseCanvas(im, got.settings.crop?.rot90 || 0, got.settings.crop, true);
      const dim = uploadBaseToGL(_cmpOffCtx, base, got.settings.retouch);
      renderPipelineToContext(_cmpOffCtx, dim.w, dim.h, got.settings, {
        showBefore: false, splitMode: false, expWarn: false, focusMask: dev.focusMask, showMask: false,
        camMatch: got.cameraProfileMatch || null,
      });
      const url = _cmpOffCanvas.toDataURL("image/jpeg", 0.90);
      dev.compareCache.set(path, { sig, url });
      if (dev.compareCache.size > 36) {
        const firstK = dev.compareCache.keys().next().value;
        dev.compareCache.delete(firstK);
      }
      if (imgElTarget.isConnected) imgElTarget.src = url;
    } catch (_) {}
  }

  function renderCompareGrid() {
    const grid = $("#dev-compare-grid");
    const stage = $("#dev-canvas-stage");
    const wrap = $("#dev-canvas-wrap");
    const btn = $("#dev-btn-compare");
    if (!grid || !wrap) return;

    if (btn) btn.classList.toggle("active", dev.compareMode);
    const active = isCompareGridActive();
    if (!active) {
      grid.style.display = "none";
      if (dev.currentPath && stage) stage.style.display = "flex";
      return;
    }

    // Ordina le immagini selezionate secondo l'ordine del browser sinistro, garantendo che quella attiva sia inclusa!
    const allItems = getDevelopableItems();
    const byPath = new Map(allItems.map((it) => [it.path, it]));
    let ordered = allItems.filter((it) => dev.selectedPaths.has(it.path)).map((it) => it.path);
    if (!ordered.length) ordered = Array.from(dev.selectedPaths);

    const layout = computeCompareLayout(ordered.length, wrap.clientWidth, wrap.clientHeight);
    let shownPaths = ordered.slice(0, layout.shown);
    if (dev.currentPath && ordered.includes(dev.currentPath) && !shownPaths.includes(dev.currentPath)) {
      shownPaths[shownPaths.length - 1] = dev.currentPath;
    }

    grid.style.gridTemplateColumns = `repeat(${layout.cols}, minmax(0, 1fr))`;
    if (layout.scrollMode) {
      grid.style.gridTemplateRows = "none";
      grid.style.gridAutoRows = `${layout.tileH}px`;
      grid.style.alignContent = "start";
    } else {
      grid.style.gridTemplateRows = `repeat(${layout.rows}, minmax(0, 1fr))`;
      grid.style.gridAutoRows = "";
      grid.style.alignContent = "";
    }
    grid.style.display = "grid";
    if (stage) stage.style.display = "none";
    grid.innerHTML = "";

    const seq = ++dev.compareRenderSeq;
    const toDevRender = [];

    shownPaths.forEach((p) => {
      const it = byPath.get(p);
      const name = it?.name || p.split(/[\\/]/).pop();
      const isAct = p === dev.currentPath;
      const tile = document.createElement("div");
      tile.className = "dev-cmp-tile" + (isAct ? " active" : "");
      tile.dataset.path = p;

      const media = document.createElement("div");
      media.className = "dev-cmp-media";
      if (isAct) {
        const c = document.createElement("canvas");
        c.className = "dev-cmp-live-canvas";
        media.appendChild(c);
      } else {
        const im = document.createElement("img");
        im.alt = name;
        const cached = dev.compareCache.get(p);
        im.src = cached ? cached.url : `/api/develop/source?path=${encodeURIComponent(p)}&size=1024`;
        media.appendChild(im);
        if (it?.hasDevelop) toDevRender.push([p, im]);
      }

      const bar = document.createElement("div");
      bar.className = "dev-cmp-bar";
      bar.innerHTML = `
        <span class="dev-cmp-title" title="${name}">${name}</span>
        <div class="dev-cmp-actions">
          ${it?.isVirtualCopy ? `<span class="dev-cmp-vc-badge">VC ${it.vcId || "1"}</span>` : ""}
          ${isAct ? `<span class="dev-cmp-badge">ATTIVA</span>` : ""}
          ${it?.hasDevelop ? `<span class="dev-cmp-badge">DEV</span>` : ""}
          <button class="dev-cmp-rm" title="Rimuovi dal confronto">✕</button>
        </div>
      `;
      bar.querySelector(".dev-cmp-rm").onclick = (ev) => {
        ev.stopPropagation();
        dev.selectedPaths.delete(p);
        if (p === dev.currentPath) {
          const nxt = Array.from(dev.selectedPaths)[0];
          if (nxt) loadDevelopImage(nxt, true);
          else updateBrowserSelectionUi();
        } else {
          updateBrowserSelectionUi();
        }
      };

      tile.onclick = () => {
        if (p !== dev.currentPath) loadDevelopImage(p, true);
      };
      tile.oncontextmenu = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (!dev.selectedPaths.has(p)) {
          dev.selectedPaths.clear();
          dev.selectedPaths.add(p);
          loadDevelopImage(p, true);
        }
        showDevelopContextMenu(ev.clientX, ev.clientY, p);
      };
      tile.ondblclick = () => {
        dev.compareMode = false;
        if (p !== dev.currentPath) loadDevelopImage(p, true);
        else { renderCompareGrid(); requestAnimationFrame(() => applyZoomUi()); }
      };

      tile.appendChild(media);
      tile.appendChild(bar);
      grid.appendChild(tile);
    });

    if (ordered.length > shownPaths.length) {
      const ov = document.createElement("div");
      ov.className = "dev-cmp-overflow-pill";
      ov.textContent = `Mostrate ${shownPaths.length} di ${ordered.length} selezionate (+${ordered.length - shownPaths.length} oltre lo spazio disponibile)`;
      grid.appendChild(ov);
    }

    requestAnimationFrame(() => syncActiveCompareTileCanvas());

    // Renderizza in sequenza i sidecar sviluppati delle altre foto in confronto
    (async () => {
      for (const [p, im] of toDevRender) {
        if (seq !== dev.compareRenderSeq) return;
        await renderDevelopedCompareThumb(p, im);
      }
    })();
  }

  // ============================================================================
  // SCOPES STILE DAVINCI RESOLVE (ISTOGRAMMA · WAVEFORM · RGB PARADE · VECTORSCOPE)
  // ============================================================================
  const histOff = document.createElement("canvas");
  histOff.width = 160; histOff.height = 100;
  const histOff2d = histOff.getContext("2d", { willReadFrequently: true });

  function scheduleHistogram() {
    clearTimeout(dev.histTimer);
    dev.histTimer = setTimeout(drawHistogram, 55);
  }

  function drawHistogram() {
    const glCanvas = $("#dev-gl-canvas");
    const hCanvas = $("#dev-histogram");
    if (!glCanvas || !hCanvas || !dev.imgW) return;
    const mode = dev.scopeMode || "hist";
    hCanvas.classList.toggle("scope-tall", mode !== "hist");

    histOff2d.drawImage(glCanvas, 0, 0, 160, 100);
    const img = histOff2d.getImageData(0, 0, 160, 100).data;
    const ctx = hCanvas.getContext("2d");
    const W = hCanvas.width, H = hCanvas.height;
    const rd = $("#dev-hist-readout");

    ctx.fillStyle = "#0A0B0E";
    ctx.fillRect(0, 0, W, H);

    // 1. ISTOGRAMMA RGB LIVE
    if (mode === "hist") {
      const binsR = new Uint32Array(128), binsG = new Uint32Array(128), binsB = new Uint32Array(128);
      let hiClip = 0, loClip = 0;
      for (let i = 0; i < img.length; i += 4) {
        const r = img[i], g = img[i + 1], b = img[i + 2];
        binsR[r >> 1]++; binsG[g >> 1]++; binsB[b >> 1]++;
        if (r >= 252 && g >= 252 && b >= 252) hiClip++;
        if (r <= 3 && g <= 3 && b <= 3) loClip++;
      }
      let peak = 1;
      for (let i = 2; i < 126; i++) peak = Math.max(peak, binsR[i], binsG[i], binsB[i]);
      ctx.strokeStyle = "rgba(255,255,255,0.08)"; ctx.lineWidth = 1;
      for (let q = 1; q <= 3; q++) { ctx.beginPath(); ctx.moveTo((W * q) / 4, 0); ctx.lineTo((W * q) / 4, H); ctx.stroke(); }
      ctx.globalCompositeOperation = "screen";
      const drawCh = (bins, col) => {
        ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(0, H);
        for (let i = 0; i < 128; i++) ctx.lineTo((i / 127) * W, H - Math.min(1, bins[i] / (peak * 1.12)) * (H - 6));
        ctx.lineTo(W, H); ctx.closePath(); ctx.fill();
      };
      drawCh(binsR, "rgba(239,68,68,0.68)");
      drawCh(binsG, "rgba(34,197,94,0.68)");
      drawCh(binsB, "rgba(59,130,246,0.68)");
      ctx.globalCompositeOperation = "source-over";
      if (rd) rd.textContent = `Ombre ${((loClip / 16000) * 100).toFixed(1)}% · Alte ${((hiClip / 16000) * 100).toFixed(1)}%`;
      return;
    }

    // Helper: Graticolo IRE 0..100 stile DaVinci Resolve
    const drawIreGrid = () => {
      ctx.font = "9px ui-monospace, Menlo, monospace";
      ctx.fillStyle = "rgba(255,255,255,0.34)";
      ctx.strokeStyle = "rgba(255,255,255,0.10)";
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      [0, 25, 50, 75, 100].forEach((ire) => {
        const y = Math.round(H - 6 - (ire / 100) * (H - 12)) + 0.5;
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
        ctx.fillText(String(ire), 3, ire === 100 ? y + 8 : y - 2);
      });
      ctx.setLineDash([]);
    };

    // 2. WAVEFORM (LUMINANZA COLORIZZATA STILE DAVINCI RESOLVE)
    if (mode === "waveform") {
      const out = ctx.createImageData(W, H);
      const d = out.data;
      for (let i = 0; i < d.length; i += 4) { d[i] = 10; d[i + 1] = 11; d[i + 2] = 14; d[i + 3] = 255; }
      const pad = 6, spanH = H - 12;
      for (let sy = 0; sy < 100; sy++) {
        for (let sx = 0; sx < 160; sx++) {
          const si = (sy * 160 + sx) * 4;
          const r = img[si], g = img[si + 1], b = img[si + 2];
          const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          const dx = Math.min(W - 1, Math.floor((sx / 160) * W));
          const dy = Math.max(0, Math.min(H - 1, Math.round(H - pad - (luma / 255) * spanH)));
          const di = (dy * W + dx) * 4;
          // Fosforo luminoso stile Resolve (bianco-ciano con leggera tinta del pixel)
          d[di]     = Math.min(255, d[di]     + 14 + (r >> 4));
          d[di + 1] = Math.min(255, d[di + 1] + 22 + (g >> 4));
          d[di + 2] = Math.min(255, d[di + 2] + 24 + (b >> 4));
        }
      }
      ctx.putImageData(out, 0, 0);
      drawIreGrid();
      if (rd) rd.textContent = "Waveform · IRE 0–100";
      return;
    }

    // 3. RGB PARADE (3 COLONNE R · G · B STILE DAVINCI RESOLVE)
    if (mode === "parade") {
      const out = ctx.createImageData(W, H);
      const d = out.data;
      for (let i = 0; i < d.length; i += 4) { d[i] = 10; d[i + 1] = 11; d[i + 2] = 14; d[i + 3] = 255; }
      const colW = Math.floor(W / 3);
      const pad = 6, spanH = H - 12;
      for (let sy = 0; sy < 100; sy++) {
        for (let sx = 0; sx < 160; sx++) {
          const si = (sy * 160 + sx) * 4;
          const lx = Math.min(colW - 2, Math.floor((sx / 160) * (colW - 2)));
          // Red
          const yr = Math.max(0, Math.min(H - 1, Math.round(H - pad - (img[si] / 255) * spanH)));
          const ir = (yr * W + lx) * 4;
          d[ir] = Math.min(255, d[ir] + 34); d[ir + 1] = Math.min(255, d[ir + 1] + 7); d[ir + 2] = Math.min(255, d[ir + 2] + 7);
          // Green
          const yg = Math.max(0, Math.min(H - 1, Math.round(H - pad - (img[si + 1] / 255) * spanH)));
          const ig = (yg * W + colW + lx) * 4;
          d[ig] = Math.min(255, d[ig] + 6); d[ig + 1] = Math.min(255, d[ig + 1] + 34); d[ig + 2] = Math.min(255, d[ig + 2] + 10);
          // Blue
          const yb = Math.max(0, Math.min(H - 1, Math.round(H - pad - (img[si + 2] / 255) * spanH)));
          const ib = (yb * W + colW * 2 + lx) * 4;
          d[ib] = Math.min(255, d[ib] + 8); d[ib + 1] = Math.min(255, d[ib + 1] + 16); d[ib + 2] = Math.min(255, d[ib + 2] + 38);
        }
      }
      ctx.putImageData(out, 0, 0);
      drawIreGrid();
      ctx.strokeStyle = "rgba(255,255,255,0.16)"; ctx.lineWidth = 1;
      [colW, colW * 2].forEach((x) => { ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, H); ctx.stroke(); });
      if (rd) rd.textContent = "RGB Parade · R | G | B";
      return;
    }

    // 4. VECTORSCOPE (BT.709 + SKIN TONE I-LINE + 6 TARGET BOXES STILE DAVINCI RESOLVE)
    if (mode === "vectorscope") {
      const cx = W * 0.5, cy = H * 0.5, R = Math.min(W, H) * 0.44;
      const out = ctx.createImageData(W, H);
      const d = out.data;
      for (let i = 0; i < d.length; i += 4) { d[i] = 10; d[i + 1] = 11; d[i + 2] = 14; d[i + 3] = 255; }
      const gain = R * 1.88;
      for (let i = 0; i < img.length; i += 4) {
        const r = img[i] / 255, g = img[i + 1] / 255, b = img[i + 2] / 255;
        // BT.709 Cb / Cr in [-0.5, +0.5]
        const cb = -0.1146 * r - 0.3854 * g + 0.5000 * b;
        const cr =  0.5000 * r - 0.4542 * g - 0.0458 * b;
        const px = Math.round(cx + cb * gain);
        const py = Math.round(cy - cr * gain);
        if (px >= 0 && px < W && py >= 0 && py < H) {
          const di = (py * W + px) * 4;
          d[di]     = Math.min(255, d[di]     + 12 + (img[i] >> 3));
          d[di + 1] = Math.min(255, d[di + 1] + 12 + (img[i + 1] >> 3));
          d[di + 2] = Math.min(255, d[di + 2] + 12 + (img[i + 2] >> 3));
        }
      }
      ctx.putImageData(out, 0, 0);

      // Graticolo circolare + croce centrale
      ctx.strokeStyle = "rgba(255,255,255,0.16)"; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = "rgba(255,255,255,0.09)";
      ctx.beginPath(); ctx.arc(cx, cy, R * 0.5, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R); ctx.stroke();

      // Linea Skin Tone (I-Line BT.709 ~123°)
      const skinAng = (123 * Math.PI) / 180;
      ctx.strokeStyle = "rgba(251, 191, 36, 0.58)"; ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(skinAng) * R, cy - Math.sin(skinAng) * R);
      ctx.stroke();

      // 6 Target Box calibrati al 75% (R, Mg, B, Cy, G, Yl)
      const targets = [
        ["R",  1, 0, 0, "#F87171"],
        ["Mg", 1, 0, 1, "#E879F9"],
        ["B",  0, 0, 1, "#60A5FA"],
        ["Cy", 0, 1, 1, "#22D3EE"],
        ["G",  0, 1, 0, "#4ADE80"],
        ["Yl", 1, 1, 0, "#FACC15"],
      ];
      ctx.font = "bold 8.5px ui-monospace, Menlo, monospace";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      targets.forEach(([lbl, tr, tg, tb, col]) => {
        const cb = (-0.1146 * tr - 0.3854 * tg + 0.5000 * tb) * 0.75;
        const cr = ( 0.5000 * tr - 0.4542 * tg - 0.0458 * tb) * 0.75;
        const tx = cx + cb * gain, ty = cy - cr * gain;
        ctx.strokeStyle = col; ctx.lineWidth = 1;
        ctx.strokeRect(tx - 4, ty - 4, 8, 8);
        ctx.fillStyle = col;
        ctx.fillText(lbl, tx + (cb >= 0 ? 11 : -11), ty + (cr >= 0 ? -9 : 9));
      });
      ctx.textAlign = "start"; ctx.textBaseline = "alphabetic";
      if (rd) rd.textContent = "Vectorscope · BT.709 + Skin";
    }
  }

  // ============================================================================
  // UNDO / REDO & STORICO MODIFICHE (ISTANTANEO · CMD/CTRL+Z + COLONNA SINISTRA & DESTRA)
  // ============================================================================
  function getBaseGeometrySig(s) {
    const c = s?.crop || {};
    return JSON.stringify([
      Number(c.rot90 || 0),
      Number(c.x || 0), Number(c.y || 0), Number(c.w ?? 1), Number(c.h ?? 1),
      String(c.aspect || "free"),
      s?.retouch || [],
    ]);
  }

  function snapshotMasks() {
    const out = {};
    (dev.settings.layers || []).forEach((l) => {
      const cached = dev.maskSnapCache.get(l.id);
      if (cached) {
        out[l.id] = cached;
        return;
      }
      const c = dev.maskCanvases.get(l.id);
      if (c) {
        const u = c.toDataURL("image/png");
        dev.maskSnapCache.set(l.id, u);
        out[l.id] = u;
      }
    });
    return out;
  }

  function pushHistory(label) {
    if (!dev.currentPath) return;
    if (dev.historyIdx < dev.history.length - 1) {
      dev.history = dev.history.slice(0, dev.historyIdx + 1);
    }
    const langNow = window.BagBridgeI18n?.getLang?.() === "it" ? "it-IT" : "en-US";
    const niceLabel = window.BagBridgeI18n?.translateText ? window.BagBridgeI18n.translateText(String(label || "")) : String(label || "");
    dev.history.push({
      label: niceLabel || String(label || ""),
      time: new Date().toLocaleTimeString(langNow, { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
      settings: deepClone(dev.settings),
      activeLayerId: dev.activeLayerId,
      masks: snapshotMasks(),
    });
    if (dev.history.length > 80) dev.history.shift();
    dev.historyIdx = dev.history.length - 1;
    renderHistoryPanel();
  }

  async function restoreHistoryIndex(idx) {
    if (idx < 0 || idx >= dev.history.length) return;
    const seq = ++dev.historyRestoreSeq;
    const prevBaseSig = getBaseGeometrySig(dev.settings);
    const prevEntry = dev.history[dev.historyIdx];
    dev.historyIdx = idx;
    const entry = dev.history[idx];
    dev.settings = deepClone(entry.settings);
    dev.activeLayerId = entry.activeLayerId || null;

    // Ripristina le maschere solo se effettivamente diverse dallo snapshot precedente (istantaneo per gli slider!)
    const prevMasks = prevEntry?.masks || {};
    const nextMasks = entry.masks || {};
    const changedMasks = Object.entries(nextMasks).filter(([lid, url]) => prevMasks[lid] !== url);
    if (changedMasks.length) {
      await Promise.all(changedMasks.map(([lid, url]) => new Promise((res) => {
        const im = new Image();
        im.onload = () => {
          if (seq !== dev.historyRestoreSeq) { res(); return; }
          const c = ensureLayerMaskCanvas(lid);
          const g = c.getContext("2d");
          g.clearRect(0, 0, MASK_RES, MASK_RES);
          g.drawImage(im, 0, 0, MASK_RES, MASK_RES);
          dev.maskSnapCache.set(lid, url);
          res();
        };
        im.onerror = res;
        im.src = url;
      })));
      if (seq !== dev.historyRestoreSeq) return;
    }

    // Ricostruisci e ricarica baseCanvas in GPU SOLO se rot90 / ritaglio / ritocco sono cambiati (~3ms vs 2500ms!)
    const nextBaseSig = getBaseGeometrySig(dev.settings);
    if (dev.imgEl && dev.ctx && prevBaseSig !== nextBaseSig) {
      dev.baseCanvas = prepareOrientedBaseCanvas(dev.imgEl, dev.settings.crop?.rot90 || 0, dev.settings.crop, !dev.cropMode);
      const dim = uploadBaseToGL(dev.ctx, dev.baseCanvas, dev.settings.retouch);
      dev.imgW = dim.w; dev.imgH = dim.h;
      applyZoomUi();
    }
    renderLayersPanel();
    syncControlsFromSettings();
    scheduleRender(true);
    scheduleSidecarSave();
    renderHistoryPanel();
  }

  function renderHistoryPanel() {
    const lists = [$("#dev-history-list"), $("#dev-left-history-list")].filter(Boolean);
    const cnts = [$("#dev-history-count"), $("#dev-left-history-count")].filter(Boolean);
    const uBtn = $("#dev-btn-undo");
    const rBtn = $("#dev-btn-redo");
    const canUndo = dev.historyIdx > 0;
    const canRedo = dev.historyIdx >= 0 && dev.historyIdx < dev.history.length - 1;
    const isIt = window.BagBridgeI18n?.getLang?.() === "it";
    if (uBtn) {
      uBtn.disabled = !canUndo;
      const undoLbl = canUndo ? dev.history[dev.historyIdx]?.label : "";
      uBtn.title = canUndo
        ? (isIt ? `Annulla: ${undoLbl} (Cmd/Ctrl+Z)` : `Undo: ${undoLbl} (Cmd/Ctrl+Z)`)
        : (isIt ? "Annulla (Cmd/Ctrl+Z)" : "Undo (Cmd/Ctrl+Z)");
    }
    if (rBtn) {
      rBtn.disabled = !canRedo;
      const redoLbl = canRedo ? dev.history[dev.historyIdx + 1]?.label : "";
      rBtn.title = canRedo
        ? (isIt ? `Ripristina: ${redoLbl} (Cmd/Ctrl+Shift+Z)` : `Redo: ${redoLbl} (Cmd/Ctrl+Shift+Z)`)
        : (isIt ? "Ripristina modifica (Cmd/Ctrl+Shift+Z)" : "Redo (Cmd/Ctrl+Shift+Z)");
    }
    cnts.forEach((cnt) => { cnt.textContent = String(dev.history.length); });
    lists.forEach((list) => {
      list.innerHTML = "";
      dev.history.forEach((h, i) => {
        const btn = document.createElement("button");
        btn.className = "dev-hist-item" + (i === dev.historyIdx ? " active" : "") + (i > dev.historyIdx ? " future" : "");
        btn.innerHTML = `<span class="dev-hist-lbl">${h.label}</span><span class="dev-hist-time">${h.time}</span>`;
        btn.onclick = () => restoreHistoryIndex(i);
        list.appendChild(btn);
      });
      const act = list.querySelector(".dev-hist-item.active");
      if (act) act.scrollIntoView({ block: "nearest" });
    });
  }

  function renderRightExifPanel() {
    const box = $("#dev-right-exif");
    const iccBadge = $("#dev-icc-badge");
    if (!box) return;
    const ex = dev.currentExif || {};
    if (iccBadge) {
      const prof = ex.colorProfile || "sRGB";
      iccBadge.textContent = prof.length > 18 ? prof.slice(0, 16) + "…" : prof;
      iccBadge.title = `Profilo immagine: ${prof} → Ambiente color-managed sRGB`;
    }
    const rows = [
      ["File", dev.currentName || "—"],
      ex.width ? ["Risoluzione", `${ex.width} × ${ex.height}`] : null,
      ex.colorProfile ? ["Profilo ICC", `${ex.colorProfile} → sRGB`] : ["Profilo ICC", "sRGB Calibrato"],
      ex.camera ? ["Fotocamera", ex.camera] : null,
      (dev.cameraProfileMatch && dev.cameraProfileMatch.source === "makernote") ? ["Stile RAW", dev.cameraProfileMatch.detectedName] : null,
      ex.lens ? ["Obiettivo", ex.lens] : null,
      ex.focalLength ? ["Focale", ex.focalLength] : null,
      ex.aperture ? ["Diaframma", ex.aperture] : null,
      ex.shutter ? ["Tempo", ex.shutter] : null,
      ex.iso ? ["ISO", String(ex.iso)] : null,
    ].filter(Boolean);
    box.innerHTML = rows.map(([k, v]) => `<div class="meta-row"><span>${k}</span><strong>${v}</strong></div>`).join("");
  }

  // ============================================================================
  // PANNELLO LIVELLI STILE CAPTURE ONE (ANTEPRIMA MASCHERA + RIORDINO DRAG&DROP)
  // ============================================================================
  function saveLayerMaskToDisk(layerId) {
    if (!dev.currentPath) return;
    const c = dev.maskCanvases.get(layerId);
    if (!c) return;
    const lyr = (dev.settings.layers || []).find((l) => l.id === layerId);
    if (!lyr) return;
    const dataUrl = c.toDataURL("image/png");
    dev.maskSnapCache.set(layerId, dataUrl);
    fetch("/api/develop/mask/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: dev.currentPath, layerId, maskDataUrl: dataUrl }),
    }).then((r) => r.json()).then((res) => {
      if (res.ok && res.maskFile) {
        lyr.maskFile = res.maskFile;
        scheduleSidecarSave();
      }
    }).catch(() => {});
  }

  function addLayer(kind = "adjust", name = "", fillWhite = false, presetFilm = null) {
    const layers = dev.settings.layers || (dev.settings.layers = []);
    const lid = uid("lyr");
    const lSettings = defaultLayerAdjust();
    if (presetFilm) {
      lSettings.filmSim = { preset: presetFilm, intensity: 100 };
    }
    const newLyr = {
      id: lid,
      name: name || (kind === "film" ? "Pellicola" : `Livello ${layers.length + 1}`),
      kind,
      visible: true,
      opacity: 100,
      inverted: false,
      maskFile: "",
      settings: lSettings,
    };
    layers.unshift(newLyr); // Nuovo livello in cima!
    ensureLayerMaskCanvas(lid, fillWhite);
    dev.activeLayerId = lid;
    if (!fillWhite && kind === "adjust") {
      setMaskTool("brush");
    }
    renderLayersPanel();
    syncControlsFromSettings();
    scheduleRender(true);
    saveLayerMaskToDisk(lid);
    pushHistory(`Nuovo livello: ${newLyr.name}`);
    return newLyr;
  }

  function renderLayersPanel() {
    const box = $("#dev-layers-list");
    const ctrl = $("#dev-layer-controls");
    if (!box) return;
    box.innerHTML = "";
    const layers = dev.settings.layers || [];
    let dragSrcIdx = -1;

    layers.forEach((lyr, idx) => {
      const row = document.createElement("div");
      row.className = "dev-layer-item" + (dev.activeLayerId === lyr.id ? " active" : "");
      row.draggable = true;

      const chk = document.createElement("input");
      chk.type = "checkbox";
      chk.checked = lyr.visible !== false;
      chk.title = "Mostra/Nascondi livello";
      chk.onclick = (e) => {
        e.stopPropagation();
        lyr.visible = chk.checked;
        scheduleRender(true);
        scheduleSidecarSave();
        pushHistory(`${lyr.visible ? "Attiva" : "Nascondi"} ${lyr.name}`);
      };

      // Miniatura Maschera Live (stile Capture One!)
      const thumb = document.createElement("canvas");
      thumb.className = "dev-layer-mask-thumb";
      thumb.width = 28; thumb.height = 22;
      const mc = ensureLayerMaskCanvas(lyr.id, lyr.kind === "film");
      const tg = thumb.getContext("2d");
      if (lyr.inverted) {
        tg.filter = "invert(1)";
      }
      tg.drawImage(mc, 0, 0, 28, 22);
      tg.filter = "none";

      const meta = document.createElement("div");
      meta.className = "dev-layer-meta";
      const subTxt = lyr.settings?.filmSim?.preset && lyr.settings.filmSim.preset !== "none"
        ? `Pellicola · ${lyr.opacity ?? 100}%`
        : `${lyr.opacity ?? 100}%`;
      meta.innerHTML = `<div class="dev-layer-title">${lyr.name}</div><div class="dev-layer-sub">${subTxt}</div>`;

      const btns = document.createElement("div");
      btns.className = "dev-layer-btns";
      const upB = document.createElement("button");
      upB.textContent = "↑"; upB.title = "Sposta livello sopra";
      upB.onclick = (e) => {
        e.stopPropagation();
        if (idx > 0) {
          [layers[idx - 1], layers[idx]] = [layers[idx], layers[idx - 1]];
          renderLayersPanel(); scheduleRender(true); scheduleSidecarSave(); pushHistory(`Riordina ${lyr.name}`);
        }
      };
      const dnB = document.createElement("button");
      dnB.textContent = "↓"; dnB.title = "Sposta livello sotto";
      dnB.onclick = (e) => {
        e.stopPropagation();
        if (idx < layers.length - 1) {
          [layers[idx + 1], layers[idx]] = [layers[idx], layers[idx + 1]];
          renderLayersPanel(); scheduleRender(true); scheduleSidecarSave(); pushHistory(`Riordina ${lyr.name}`);
        }
      };
      const delB = document.createElement("button");
      delB.textContent = "✕"; delB.title = "Elimina livello";
      delB.onclick = (e) => {
        e.stopPropagation();
        layers.splice(idx, 1);
        dev.maskCanvases.delete(lyr.id);
        if (dev.activeLayerId === lyr.id) dev.activeLayerId = layers[0]?.id || null;
        renderLayersPanel(); syncControlsFromSettings(); scheduleRender(true); scheduleSidecarSave();
        pushHistory(`Eliminato ${lyr.name}`);
      };
      btns.append(upB, dnB, delB);

      row.append(chk, thumb, meta, btns);
      row.onclick = () => {
        dev.activeLayerId = lyr.id;
        renderLayersPanel();
        syncControlsFromSettings();
        if (dev.showMaskOverlay) scheduleRender(false);
      };
      row.ondblclick = (e) => {
        e.stopPropagation();
        const nn = window.prompt("Nome livello:", lyr.name);
        if (nn && nn.trim()) {
          lyr.name = nn.trim();
          renderLayersPanel();
          scheduleSidecarSave();
        }
      };

      // Drag & Drop riordinamento livelli
      row.addEventListener("dragstart", () => { dragSrcIdx = idx; });
      row.addEventListener("dragover", (e) => { e.preventDefault(); row.classList.add("drag-over"); });
      row.addEventListener("dragleave", () => row.classList.remove("drag-over"));
      row.addEventListener("drop", (e) => {
        e.preventDefault();
        row.classList.remove("drag-over");
        if (dragSrcIdx >= 0 && dragSrcIdx !== idx) {
          const [moved] = layers.splice(dragSrcIdx, 1);
          layers.splice(idx, 0, moved);
          renderLayersPanel(); scheduleRender(true); scheduleSidecarSave(); pushHistory(`Riordina ${moved.name}`);
        }
      });
      box.appendChild(row);
    });

    // Riga fissa Sfondo in fondo
    const bgRow = document.createElement("div");
    bgRow.className = "dev-layer-item" + (!dev.activeLayerId ? " active" : "");
    bgRow.innerHTML = `<span class="dev-layer-dot"></span><div class="dev-layer-meta"><div class="dev-layer-title">Sfondo (Regolazioni globali)</div><div class="dev-layer-sub">100% · Base</div></div>`;
    bgRow.onclick = () => {
      dev.activeLayerId = null;
      setMaskTool("none");
      renderLayersPanel();
      syncControlsFromSettings();
      if (dev.showMaskOverlay) scheduleRender(false);
    };
    box.appendChild(bgRow);

    // Mostra controlli maschera + Luma Range se è selezionato un livello sopra lo sfondo
    const activeLyr = dev.activeLayerId ? layers.find((l) => l.id === dev.activeLayerId) : null;
    if (ctrl) {
      ctrl.style.display = activeLyr ? "flex" : "none";
      if (activeLyr) {
        $("#dev-layer-opacity").value = String(activeLyr.opacity ?? 100);
        $("#dev-layer-opacity-v").textContent = String(Math.round(activeLyr.opacity ?? 100));
        if (!activeLyr.lumaRange) activeLyr.lumaRange = { enabled: false, min: 0, max: 100, feather: 18 };
        const lr = activeLyr.lumaRange;
        if ($("#dev-lr-enabled")) $("#dev-lr-enabled").checked = Boolean(lr.enabled);
        if ($("#dev-lr-min")) { $("#dev-lr-min").value = String(lr.min ?? 0); $("#dev-lr-min-v").textContent = String(Math.round(lr.min ?? 0)); }
        if ($("#dev-lr-max")) { $("#dev-lr-max").value = String(lr.max ?? 100); $("#dev-lr-max-v").textContent = String(Math.round(lr.max ?? 100)); }
        if ($("#dev-lr-feather")) { $("#dev-lr-feather").value = String(lr.feather ?? 18); $("#dev-lr-feather-v").textContent = String(Math.round(lr.feather ?? 18)); }
      }
    }
    renderTetherLayersMirror();
  }

  function renderTetherLayersMirror() {
    const tbox = $("#tether-layers-list");
    if (!tbox) return;
    tbox.innerHTML = "";
    const layers = dev.settings?.layers || [];
    layers.forEach((lyr) => {
      const row = document.createElement("div");
      row.className = "tether-layer-row" + (dev.activeLayerId === lyr.id ? " active" : "");
      const chk = document.createElement("input");
      chk.type = "checkbox";
      chk.checked = lyr.visible !== false;
      chk.title = "Show/Hide layer";
      chk.onclick = (e) => {
        e.stopPropagation();
        lyr.visible = chk.checked;
        renderLayersPanel();
        scheduleRender(true);
        scheduleSidecarSave();
        pushHistory(`${lyr.visible ? "Show" : "Hide"} ${lyr.name}`);
      };
      const nameEl = document.createElement("span");
      nameEl.className = "tether-layer-name";
      nameEl.textContent = lyr.name || "Layer";
      const opEl = document.createElement("span");
      opEl.className = "tether-layer-op";
      opEl.textContent = `${Math.round(lyr.opacity ?? 100)}%`;
      row.append(chk, nameEl, opEl);
      row.onclick = () => {
        dev.activeLayerId = lyr.id;
        renderLayersPanel();
        syncControlsFromSettings();
        if (dev.showMaskOverlay) scheduleRender(false);
      };
      tbox.appendChild(row);
    });
    const bgRow = document.createElement("div");
    bgRow.className = "tether-layer-row" + (!dev.activeLayerId ? " active" : "");
    bgRow.innerHTML = `<span class="dev-layer-dot"></span><span class="tether-layer-name">Background (Global)</span><span class="tether-layer-op">100%</span>`;
    bgRow.onclick = () => {
      dev.activeLayerId = null;
      setMaskTool("none");
      renderLayersPanel();
      syncControlsFromSettings();
      if (dev.showMaskOverlay) scheduleRender(false);
    };
    tbox.appendChild(bgRow);
  }

  // ============================================================================
  // MOTORE AI OFFLINE SOTA (BIREFNET FP32 1024px · META SAM ViT-B · SKYSEG · VISION)
  // + COLOR GUIDED FILTER RGB 3x3 (RIFINISCI MASCHERA PRO)
  // ============================================================================
  async function loadAiCapabilities() {
    try {
      const st = await fetch("/api/ai/status").then((r) => r.json());
      dev.aiStatus = st;
      const badge = $("#dev-ai-status-line");
      if (badge) {
        const tags = [];
        if (st.birefnetBundled) tags.push("BiRefNet");
        if (st.samBundled) tags.push("SAM");
        if (st.skyBundled) tags.push("SkySeg");
        if (st.nativeVision) tags.push("Vision");
        badge.textContent = tags.length ? tags.join(" · ") : "AI Offline pronta";
      }
      const engSel = $("#dev-ai-engine-sel");
      if (engSel && !st.nativeVision) engSel.value = "birefnet";
    } catch (_) {}
  }

  // Box Mean O(N) via Summed-Area Table (Integral Image)
  function boxMean2D(src, W, H, r) {
    const integ = new Float64Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) {
      let rowSum = 0;
      const ro = y * W, io = (y + 1) * (W + 1), po = y * (W + 1);
      for (let x = 0; x < W; x++) {
        rowSum += src[ro + x];
        integ[io + x + 1] = integ[po + x + 1] + rowSum;
      }
    }
    const out = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      const y0 = Math.max(0, y - r), y1 = Math.min(H - 1, y + r);
      const o0 = y0 * (W + 1), o1 = (y1 + 1) * (W + 1);
      for (let x = 0; x < W; x++) {
        const x0 = Math.max(0, x - r), x1 = Math.min(W - 1, x + r);
        const area = (y1 - y0 + 1) * (x1 - x0 + 1);
        out[y * W + x] = (integ[o1 + x1 + 1] - integ[o0 + x1 + 1] - integ[o1 + x0] + integ[o0 + x0]) / area;
      }
    }
    return out;
  }

  // Morfologia separabile veloce (Espandi / Contrai 1D H + V = O(N) indipendente dal raggio!)
  function morphArray1D(src, W, H, radius, expand) {
    const r = Math.max(1, Math.round(radius));
    const tmp = new Float32Array(W * H);
    const out = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) {
        let best = expand ? 0 : 1;
        const x0 = Math.max(0, x - r), x1 = Math.min(W - 1, x + r);
        for (let k = x0; k <= x1; k++) {
          const v = src[row + k];
          if (expand ? (v > best) : (v < best)) best = v;
        }
        tmp[row + x] = best;
      }
    }
    for (let y = 0; y < H; y++) {
      const y0 = Math.max(0, y - r), y1 = Math.min(H - 1, y + r);
      for (let x = 0; x < W; x++) {
        let best = expand ? 0 : 1;
        for (let k = y0; k <= y1; k++) {
          const v = tmp[k * W + x];
          if (expand ? (v > best) : (v < best)) best = v;
        }
        out[y * W + x] = best;
      }
    }
    return out;
  }

  // Fast Color Guided Matting RGB 3x3 (He & Sun, TPAMI) — Calcola i coefficienti a 512x512 (~40ms)
  // e li valuta direttamente sui pixel RGB nitidi a 2048x2048 per bordi, capelli e scontorni taglienti al pixel!
  function applyColorGuidedRefine(srcMaskCanvas, dstMaskCanvas, srcImageCanvas, opts = {}) {
    if (!srcMaskCanvas || !dstMaskCanvas || !srcImageCanvas) return;
    const radiusPx = Math.max(2, Math.min(40, Number(opts.radius ?? 16)));
    const contrastPct = Math.max(0, Math.min(100, Number(opts.contrast ?? 68)));
    const shiftPx = Math.max(-20, Math.min(20, Number(opts.shift ?? 0)));
    const featherPx = Math.max(0, Math.min(20, Number(opts.feather ?? 0)));

    const W = 512, H = 512, N = W * H;
    const mTmp = document.createElement("canvas"); mTmp.width = W; mTmp.height = H;
    mTmp.getContext("2d", { willReadFrequently: true }).drawImage(srcMaskCanvas, 0, 0, W, H);
    const mPx = mTmp.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, W, H).data;

    const gTmp = document.createElement("canvas"); gTmp.width = W; gTmp.height = H;
    gTmp.getContext("2d", { willReadFrequently: true }).drawImage(srcImageCanvas, 0, 0, W, H);
    const gPx = gTmp.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, W, H).data;

    let P = new Float32Array(N);
    for (let i = 0; i < N; i++) P[i] = mPx[i * 4] / 255;

    // 1. Sposta bordo morfologico prima del guided filter (se richiesto)
    if (Math.abs(shiftPx) >= 1) {
      P = morphArray1D(P, W, H, Math.max(1, Math.round(Math.abs(shiftPx) * 0.55)), shiftPx > 0);
    }

    // 2. Color Guided Filter RGB 3x3 (coefficienti aR, aG, aB, b)
    const R = new Float32Array(N), G = new Float32Array(N), B = new Float32Array(N);
    const RR = new Float32Array(N), RG = new Float32Array(N), RB = new Float32Array(N);
    const GG = new Float32Array(N), GB = new Float32Array(N), BB = new Float32Array(N);
    const RP = new Float32Array(N), GP = new Float32Array(N), BP = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const j = i * 4;
      const r = gPx[j] / 255, gr = gPx[j + 1] / 255, b = gPx[j + 2] / 255, p = P[i];
      R[i] = r; G[i] = gr; B[i] = b;
      RR[i] = r * r; RG[i] = r * gr; RB[i] = r * b;
      GG[i] = gr * gr; GB[i] = gr * b; BB[i] = b * b;
      RP[i] = r * p; GP[i] = gr * p; BP[i] = b * p;
    }

    const rWork = Math.max(2, Math.round(radiusPx * 0.65));
    const eps = 0.0006 + (1 - contrastPct / 100) * 0.0055;

    const mR = boxMean2D(R, W, H, rWork), mG = boxMean2D(G, W, H, rWork), mB = boxMean2D(B, W, H, rWork);
    const mP = boxMean2D(P, W, H, rWork);
    const mRR = boxMean2D(RR, W, H, rWork), mRG = boxMean2D(RG, W, H, rWork), mRB = boxMean2D(RB, W, H, rWork);
    const mGG = boxMean2D(GG, W, H, rWork), mGB = boxMean2D(GB, W, H, rWork), mBB = boxMean2D(BB, W, H, rWork);
    const mRP = boxMean2D(RP, W, H, rWork), mGP = boxMean2D(GP, W, H, rWork), mBP = boxMean2D(BP, W, H, rWork);

    const aR = new Float32Array(N), aG = new Float32Array(N), aB = new Float32Array(N), bArr = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const vRR = mRR[i] - mR[i] * mR[i] + eps;
      const vRG = mRG[i] - mR[i] * mG[i];
      const vRB = mRB[i] - mR[i] * mB[i];
      const vGG = mGG[i] - mG[i] * mG[i] + eps;
      const vGB = mGB[i] - mG[i] * mB[i];
      const vBB = mBB[i] - mB[i] * mB[i] + eps;

      const cRP = mRP[i] - mR[i] * mP[i];
      const cGP = mGP[i] - mG[i] * mP[i];
      const cBP = mBP[i] - mB[i] * mP[i];

      const c00 = vGG * vBB - vGB * vGB;
      const c01 = vGB * vRB - vRG * vBB;
      const c02 = vRG * vGB - vGG * vRB;
      const c11 = vRR * vBB - vRB * vRB;
      const c12 = vRG * vRB - vRR * vGB;
      const c22 = vRR * vGG - vRG * vRG;
      const det = Math.max(1e-12, vRR * c00 + vRG * c01 + vRB * c02);
      const invD = 1 / det;

      const ar = (c00 * cRP + c01 * cGP + c02 * cBP) * invD;
      const ag = (c01 * cRP + c11 * cGP + c12 * cBP) * invD;
      const ab = (c02 * cRP + c12 * cGP + c22 * cBP) * invD;
      aR[i] = ar; aG[i] = ag; aB[i] = ab;
      bArr[i] = mP[i] - ar * mR[i] - ag * mG[i] - ab * mB[i];
    }

    const maR = boxMean2D(aR, W, H, rWork);
    const maG = boxMean2D(aG, W, H, rWork);
    const maB = boxMean2D(aB, W, H, rWork);
    const mb = boxMean2D(bArr, W, H, rWork);

    // 3. Valutazione High-Res (2048x2048) con upsampling bilineare dei coefficienti sui pixel RGB reali!
    let hiRgb = (srcImageCanvas === dev.baseCanvas) ? getBasePxCache() : null;
    if (!hiRgb) {
      const hiC = document.createElement("canvas");
      hiC.width = MASK_RES; hiC.height = MASK_RES;
      hiC.getContext("2d", { willReadFrequently: true }).drawImage(srcImageCanvas, 0, 0, MASK_RES, MASK_RES);
      hiRgb = hiC.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, MASK_RES, MASK_RES).data;
    }

    const gain = 1.0 + (contrastPct / 100) * 5.8;
    const dstCtx = dstMaskCanvas.getContext("2d", { willReadFrequently: true });
    const outImg = dstCtx.createImageData(MASK_RES, MASK_RES);
    const od = outImg.data;
    const inv255 = 1 / 255;
    const scaleX = (W - 1) / Math.max(1, MASK_RES - 1);
    const scaleY = (H - 1) / Math.max(1, MASK_RES - 1);

    for (let y = 0; y < MASK_RES; y++) {
      const fy = y * scaleY;
      const y0 = fy | 0;
      const y1 = y0 < H - 1 ? y0 + 1 : y0;
      const wy1 = fy - y0, wy0 = 1 - wy1;
      const row0 = y0 * W, row1 = y1 * W;
      const outRow = y * MASK_RES;
      for (let x = 0; x < MASK_RES; x++) {
        const fx = x * scaleX;
        const x0 = fx | 0;
        const x1 = x0 < W - 1 ? x0 + 1 : x0;
        const wx1 = fx - x0, wx0 = 1 - wx1;
        const w00 = wx0 * wy0, w10 = wx1 * wy0, w01 = wx0 * wy1, w11 = wx1 * wy1;
        const i00 = row0 + x0, i10 = row0 + x1, i01 = row1 + x0, i11 = row1 + x1;

        const cR = maR[i00] * w00 + maR[i10] * w10 + maR[i01] * w01 + maR[i11] * w11;
        const cG = maG[i00] * w00 + maG[i10] * w10 + maG[i01] * w01 + maG[i11] * w11;
        const cB = maB[i00] * w00 + maB[i10] * w10 + maB[i01] * w01 + maB[i11] * w11;
        const cb = mb[i00] * w00 + mb[i10] * w10 + mb[i01] * w01 + mb[i11] * w11;

        const j = (outRow + x) * 4;
        let q = cR * (hiRgb[j] * inv255) + cG * (hiRgb[j + 1] * inv255) + cB * (hiRgb[j + 2] * inv255) + cb;
        q = (q - 0.5) * gain + 0.5;
        let v;
        if (q <= 0.02) v = 0;
        else if (q >= 0.98) v = 255;
        else v = (q * 255 + 0.5) | 0;
        od[j] = v; od[j + 1] = v; od[j + 2] = v; od[j + 3] = 255;
      }
    }

    if (featherPx > 0) {
      const fTmp = document.createElement("canvas");
      fTmp.width = MASK_RES; fTmp.height = MASK_RES;
      fTmp.getContext("2d").putImageData(outImg, 0, 0);
      dstCtx.save();
      dstCtx.clearRect(0, 0, MASK_RES, MASK_RES);
      dstCtx.filter = `blur(${(featherPx * 1.4).toFixed(1)}px)`;
      dstCtx.drawImage(fTmp, 0, 0, MASK_RES, MASK_RES);
      dstCtx.restore();
    } else {
      dstCtx.putImageData(outImg, 0, 0);
    }
  }

  function applyGuidedEdgeRefine(maskCanvas, srcCanvas, radius = 12, eps = 0.002) {
    applyColorGuidedRefine(maskCanvas, maskCanvas, srcCanvas, { radius, contrast: 55, shift: 0, feather: 0 });
  }

  // Trimap Auto-Refine RGB 2048px (protegge interno & sfondo puro, rifinisce SOLO i contorni a 2048x2048!)
  function applyTrimapAutoRefine(srcMaskCanvas, dstMaskCanvas, srcImageCanvas, opts = {}) {
    if (!srcMaskCanvas || !dstMaskCanvas || !srcImageCanvas) return;
    const bandR = Math.max(3, Math.min(20, Number(opts.bandRadius ?? 8)));
    const radius = Math.max(4, Math.min(24, Number(opts.radius ?? 10)));
    const contrast = Math.max(20, Math.min(100, Number(opts.contrast ?? 72)));

    // 1. Calcola maschera rifinita RGB Fast Guided Matting a piena risoluzione 2048x2048
    const refinedC = document.createElement("canvas");
    refinedC.width = MASK_RES; refinedC.height = MASK_RES;
    applyColorGuidedRefine(srcMaskCanvas, refinedC, srcImageCanvas, { radius, contrast, shift: 0, feather: 0 });

    // 2. Calcola trimap fascia di contorno a 512x512 (~12ms), poi fonde direttamente a 2048x2048!
    const W = 512, H = 512, N = W * H;
    const baseSmall = document.createElement("canvas"); baseSmall.width = W; baseSmall.height = H;
    baseSmall.getContext("2d", { willReadFrequently: true }).drawImage(srcMaskCanvas, 0, 0, W, H);
    const bPx = baseSmall.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, W, H).data;

    const P = new Float32Array(N);
    for (let i = 0; i < N; i++) P[i] = bPx[i * 4] / 255;
    const dilated = morphArray1D(P, W, H, bandR, true);
    const eroded = morphArray1D(P, W, H, bandR, false);
    const edgeBand = new Float32Array(N);
    for (let i = 0; i < N; i++) edgeBand[i] = Math.max(0, Math.min(1, dilated[i] - eroded[i]));
    const smoothBand = boxMean2D(edgeBand, W, H, 3);

    // 3. Blending diretto a 2048x2048 (zero downscaling!)
    const origHi = srcMaskCanvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, MASK_RES, MASK_RES).data;
    const refHi = refinedC.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, MASK_RES, MASK_RES).data;
    const dCtx = dstMaskCanvas.getContext("2d", { willReadFrequently: true });
    const outImg = dCtx.createImageData(MASK_RES, MASK_RES);
    const od = outImg.data;
    const inv255 = 1 / 255;
    const scaleX = (W - 1) / Math.max(1, MASK_RES - 1);
    const scaleY = (H - 1) / Math.max(1, MASK_RES - 1);

    for (let y = 0; y < MASK_RES; y++) {
      const fy = y * scaleY;
      const y0 = fy | 0, y1 = y0 < H - 1 ? y0 + 1 : y0;
      const wy1 = fy - y0, wy0 = 1 - wy1;
      const row0 = y0 * W, row1 = y1 * W;
      const outRow = y * MASK_RES;
      for (let x = 0; x < MASK_RES; x++) {
        const fx = x * scaleX;
        const x0 = fx | 0, x1 = x0 < W - 1 ? x0 + 1 : x0;
        const wx1 = fx - x0, wx0 = 1 - wx1;
        const w00 = wx0 * wy0, w10 = wx1 * wy0, w01 = wx0 * wy1, w11 = wx1 * wy1;
        const i00 = row0 + x0, i10 = row0 + x1, i01 = row1 + x0, i11 = row1 + x1;

        const sb = smoothBand[i00] * w00 + smoothBand[i10] * w10 + smoothBand[i01] * w01 + smoothBand[i11] * w11;
        const er = eroded[i00] * w00 + eroded[i10] * w10 + eroded[i01] * w01 + eroded[i11] * w11;
        const dl = dilated[i00] * w00 + dilated[i10] * w10 + dilated[i01] * w01 + dilated[i11] * w11;
        const w = Math.max(0, Math.min(1, sb * 1.45));

        const j = (outRow + x) * 4;
        const origV = origHi[j] * inv255;
        const refV = refHi[j] * inv255;
        let finalV;
        if (er >= 0.96 && w < 0.08) finalV = Math.max(origV, 0.99);
        else if (dl <= 0.04 && w < 0.08) finalV = Math.min(origV, 0.01);
        else finalV = origV * (1 - w) + refV * w;
        let v;
        if (finalV <= 0.02) v = 0;
        else if (finalV >= 0.98) v = 255;
        else v = (finalV * 255 + 0.5) | 0;
        od[j] = v; od[j + 1] = v; od[j + 2] = v; od[j + 3] = 255;
      }
    }
    dCtx.putImageData(outImg, 0, 0);
  }

  function morphMaskCanvas(maskCanvas, action) {
    if (!maskCanvas) return;
    const ctx = maskCanvas.getContext("2d", { willReadFrequently: true });
    if (action === "feather") {
      const tmp = document.createElement("canvas");
      tmp.width = MASK_RES; tmp.height = MASK_RES;
      const tc = tmp.getContext("2d");
      tc.filter = "blur(6px)";
      tc.drawImage(maskCanvas, 0, 0);
      ctx.clearRect(0, 0, MASK_RES, MASK_RES);
      ctx.drawImage(tmp, 0, 0);
      return;
    }
    const img = ctx.getImageData(0, 0, MASK_RES, MASK_RES);
    const src = new Float32Array(MASK_RES * MASK_RES);
    for (let i = 0; i < src.length; i++) src[i] = img.data[i * 4] / 255;
    const res = morphArray1D(src, MASK_RES, MASK_RES, 4, action === "expand");
    const d = img.data;
    for (let i = 0; i < res.length; i++) {
      const v = Math.round(res[i] * 255), j = i * 4;
      d[j] = v; d[j + 1] = v; d[j + 2] = v; d[j + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }

  // Calibrazione alpha pulita per maschere AI (elimina micro-aloni grigi mantenendo bordi ultra-nitidi)
  function sharpenAiAlpha(normVal, invert = false) {
    let v = invert ? (1 - normVal) : normVal;
    v = (v - 0.5) * 1.38 + 0.5;
    if (v < 0.03) v = 0;
    else if (v > 0.97) v = 1;
    return Math.max(0, Math.min(255, Math.round(v * 255)));
  }

  // Runtime ONNX offline (BiRefNet FP32 1024px · Meta SAM ViT-B · SkySeg)
  function configureOrtEnv() {
    if (!window.ort) throw new Error("Runtime ONNX offline non caricato");
    window.ort.env.wasm.numThreads = 1;
    window.ort.env.wasm.wasmPaths = "/vendor/ort/";
  }

  async function getBirefSession() {
    if (dev.ortBirefSession) return dev.ortBirefSession;
    configureOrtEnv();
    dev.ortBirefSession = await window.ort.InferenceSession.create("/api/ai/model/birefnet.onnx", {
      executionProviders: ["wasm"],
    });
    return dev.ortBirefSession;
  }

  async function getSamSessions() {
    configureOrtEnv();
    if (!dev.ortSamEncSession) {
      dev.ortSamEncSession = await window.ort.InferenceSession.create("/api/ai/model/sam_encoder.onnx", {
        executionProviders: ["wasm"],
      });
    }
    if (!dev.ortSamDecSession) {
      dev.ortSamDecSession = await window.ort.InferenceSession.create("/api/ai/model/sam_decoder.onnx", {
        executionProviders: ["wasm"],
      });
    }
    return { enc: dev.ortSamEncSession, dec: dev.ortSamDecSession };
  }

  async function getSkySegSession() {
    if (dev.ortSkySession) return dev.ortSkySession;
    configureOrtEnv();
    dev.ortSkySession = await window.ort.InferenceSession.create("/api/ai/model/skyseg.onnx", {
      executionProviders: ["wasm"],
    });
    return dev.ortSkySession;
  }

  // 1. BiRefNet FP32 (1024x1024 SOTA Matting — ZERO blur post-process, 1024x1024 nativo!)
  async function runOnnxSubjectMask(srcCanvas, invert = false) {
    const session = await getBirefSession();
    const S = 1024;
    const tmp = document.createElement("canvas");
    tmp.width = S; tmp.height = S;
    const g = tmp.getContext("2d", { willReadFrequently: true });
    g.drawImage(srcCanvas, 0, 0, S, S);
    const px = g.getImageData(0, 0, S, S).data;

    // BiRefNet ImageNet preprocessing: [1, 3, 1024, 1024]
    const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
    const plane = S * S;
    const input = new Float32Array(3 * plane);
    for (let i = 0; i < plane; i++) {
      const j = i * 4;
      input[i] = (px[j] / 255.0 - mean[0]) / std[0];
      input[plane + i] = (px[j + 1] / 255.0 - mean[1]) / std[1];
      input[plane * 2 + i] = (px[j + 2] / 255.0 - mean[2]) / std[2];
    }

    const inName = session.inputNames[0];
    const tensor = new window.ort.Tensor("float32", input, [1, 3, S, S]);
    const outMap = await session.run({ [inName]: tensor });
    const outData = outMap[session.outputNames[0]].data;

    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < plane; i++) {
      const v = outData[i];
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    const isLogits = mn < -0.15 || mx > 1.15;

    const outC = document.createElement("canvas");
    outC.width = MASK_RES; outC.height = MASK_RES;
    const oCtx = outC.getContext("2d");
    const oImg = oCtx.createImageData(MASK_RES, MASK_RES);
    const span = Math.max(1e-5, mx - mn);
    for (let i = 0; i < plane; i++) {
      const prob = isLogits ? (1 / (1 + Math.exp(-outData[i]))) : ((outData[i] - mn) / span);
      const v = sharpenAiAlpha(prob, invert);
      const j = i * 4;
      oImg.data[j] = v; oImg.data[j + 1] = v; oImg.data[j + 2] = v; oImg.data[j + 3] = 255;
    }
    oCtx.putImageData(oImg, 0, 0);
    return outC;
  }

  // 2. Meta Segment Anything (SAM ViT-B) — Trova Oggetto AI (Riquadro Box Prompt) & Clicca Oggetto!
  async function ensureSamEmbeddings(srcCanvas, statusCb) {
    const cacheKey = `${dev.currentPath}|${dev.settings.crop?.rot90 || 0}|${dev.settings.crop?.aspect || "free"}|${srcCanvas.width}x${srcCanvas.height}`;
    if (dev.samEmbedCache && dev.samEmbedCache.key === cacheKey) {
      return dev.samEmbedCache;
    }
    const { enc } = await getSamSessions();
    if (statusCb) statusCb("SAM Encoder (analisi foto…)");

    const sw = srcCanvas.width, sh = srcCanvas.height;
    const scale = 1024 / Math.max(sw, sh);
    const encW = Math.max(16, Math.round(sw * scale));
    const encH = Math.max(16, Math.round(sh * scale));

    const tmp = document.createElement("canvas");
    tmp.width = encW; tmp.height = encH;
    const g = tmp.getContext("2d", { willReadFrequently: true });
    g.drawImage(srcCanvas, 0, 0, encW, encH);
    const px = g.getImageData(0, 0, encW, encH).data;

    // sam_encoder.onnx accetta [encH, encW, 3] float32 RGB in [0..255] (preprocessing interno!)
    const rgb = new Float32Array(encH * encW * 3);
    for (let i = 0, p = 0; i < px.length; i += 4) {
      rgb[p++] = px[i];
      rgb[p++] = px[i + 1];
      rgb[p++] = px[i + 2];
    }
    const inTensor = new window.ort.Tensor("float32", rgb, [encH, encW, 3]);
    const encOut = await enc.run({ [enc.inputNames[0]]: inTensor });
    const embeddings = encOut[enc.outputNames[0]];
    dev.samEmbedCache = { key: cacheKey, embeddings, encW, encH };
    return dev.samEmbedCache;
  }

  async function runSamPromptMask(srcCanvas, prompt, statusCb) {
    const emb = await ensureSamEmbeddings(srcCanvas, statusCb);
    const { dec } = await getSamSessions();
    if (statusCb) statusCb("SAM Decoder (isolamento oggetto…)");

    let coordsData, labelsData, numPts;
    if (prompt.type === "box") {
      const x0 = Math.min(prompt.x0, prompt.x1) * emb.encW;
      const y0 = Math.min(prompt.y0, prompt.y1) * emb.encH;
      const x1 = Math.max(prompt.x0, prompt.x1) * emb.encW;
      const y1 = Math.max(prompt.y0, prompt.y1) * emb.encH;
      coordsData = new Float32Array([x0, y0, x1, y1]);
      labelsData = new Float32Array([2, 3]); // 2 = Box Top-Left, 3 = Box Bottom-Right
      numPts = 2;
    } else {
      coordsData = new Float32Array([prompt.x * emb.encW, prompt.y * emb.encH, 0, 0]);
      labelsData = new Float32Array([1, -1]); // 1 = Foreground point, -1 = Padding
      numPts = 2;
    }

    const decInputs = {
      image_embeddings: emb.embeddings,
      point_coords: new window.ort.Tensor("float32", coordsData, [1, numPts, 2]),
      point_labels: new window.ort.Tensor("float32", labelsData, [1, numPts]),
      mask_input: new window.ort.Tensor("float32", new Float32Array(256 * 256), [1, 1, 256, 256]),
      has_mask_input: new window.ort.Tensor("float32", new Float32Array([0]), [1]),
      orig_im_size: new window.ort.Tensor("float32", new Float32Array([emb.encH, emb.encW]), [2]),
    };

    const decOut = await dec.run(decInputs);
    const masksTensor = decOut.masks || decOut[dec.outputNames[0]];
    const mData = masksTensor.data;
    const mDims = masksTensor.dims; // [1, C, H, W]
    const mH = mDims[mDims.length - 2];
    const mW = mDims[mDims.length - 1];
    const plane = mH * mW;

    // Scegli la maschera con IoU più alto se multi-mask
    let bestCh = 0;
    const iouT = decOut.iou_predictions;
    if (iouT && iouT.data.length > 1) {
      let bestScore = -Infinity;
      for (let c = 0; c < iouT.data.length; c++) {
        if (iouT.data[c] > bestScore) { bestScore = iouT.data[c]; bestCh = c; }
      }
    }
    const off = bestCh * plane;

    const rawC = document.createElement("canvas");
    rawC.width = mW; rawC.height = mH;
    const rCtx = rawC.getContext("2d");
    const rImg = rCtx.createImageData(mW, mH);
    for (let i = 0; i < plane; i++) {
      // Logit SAM: > 0 = oggetto (sigmoide ripida = bordi ultra-netti senza aloni!)
      const prob = 1 / (1 + Math.exp(-mData[off + i] * 2.4));
      const v = prob < 0.04 ? 0 : (prob > 0.96 ? 255 : Math.round(prob * 255));
      const j = i * 4;
      rImg.data[j] = v; rImg.data[j + 1] = v; rImg.data[j + 2] = v; rImg.data[j + 3] = 255;
    }
    rCtx.putImageData(rImg, 0, 0);

    const outC = document.createElement("canvas");
    outC.width = MASK_RES; outC.height = MASK_RES;
    const oCtx = outC.getContext("2d");
    oCtx.imageSmoothingEnabled = true;
    oCtx.imageSmoothingQuality = "high";
    oCtx.drawImage(rawC, 0, 0, MASK_RES, MASK_RES);
    return outC;
  }

  // 3. Rete neurale dedicata Cielo (SkySeg U2-Net 168MB) + Color Guided Edge-Aware netto
  async function runOnnxSkySegMask(srcCanvas) {
    const session = await getSkySegSession();
    const S = 320;
    const tmp = document.createElement("canvas");
    tmp.width = S; tmp.height = S;
    const g = tmp.getContext("2d", { willReadFrequently: true });
    g.drawImage(srcCanvas, 0, 0, S, S);
    const px = g.getImageData(0, 0, S, S).data;

    const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
    const plane = S * S;
    const input = new Float32Array(3 * plane);
    for (let i = 0; i < plane; i++) {
      const j = i * 4;
      input[i] = (px[j] / 255.0 - mean[0]) / std[0];
      input[plane + i] = (px[j + 1] / 255.0 - mean[1]) / std[1];
      input[plane * 2 + i] = (px[j + 2] / 255.0 - mean[2]) / std[2];
    }

    const inName = session.inputNames[0];
    const tensor = new window.ort.Tensor("float32", input, [1, 3, S, S]);
    const outMap = await session.run({ [inName]: tensor });
    const outData = outMap[session.outputNames[0]].data;

    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < plane; i++) {
      const v = outData[i];
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    const rawC = document.createElement("canvas");
    rawC.width = S; rawC.height = S;
    const rCtx = rawC.getContext("2d");
    const rImg = rCtx.createImageData(S, S);
    const span = Math.max(0.25, mx - mn);
    for (let i = 0; i < plane; i++) {
      const norm = mx < 0.15 ? 0 : Math.max(0, Math.min(1, (outData[i] - mn) / span));
      const v = Math.round(norm * 255);
      const j = i * 4;
      rImg.data[j] = v; rImg.data[j + 1] = v; rImg.data[j + 2] = v; rImg.data[j + 3] = 255;
    }
    rCtx.putImageData(rImg, 0, 0);

    const outC = document.createElement("canvas");
    outC.width = MASK_RES; outC.height = MASK_RES;
    const oCtx = outC.getContext("2d");
    oCtx.imageSmoothingEnabled = true;
    oCtx.imageSmoothingQuality = "high";
    oCtx.drawImage(rawC, 0, 0, MASK_RES, MASK_RES);
    // Color Guided Filter RGB netto sui bordi di alberi/edifici contro il cielo
    applyColorGuidedRefine(outC, outC, srcCanvas, { radius: 8, contrast: 72, shift: 0, feather: 0 });
    return outC;
  }

  // Segmentazione Cielo AI (connettività top-horizon + analisi spettrale + Guided Edge-Aware)
  function runSkyMaskCanvas(srcCanvas) {
    const W = 256, H = 256, N = W * H;
    const tmp = document.createElement("canvas");
    tmp.width = W; tmp.height = H;
    const g = tmp.getContext("2d", { willReadFrequently: true });
    g.drawImage(srcCanvas, 0, 0, W, H);
    const px = g.getImageData(0, 0, W, H).data;

    const score = new Float32Array(N);
    const lum = new Float32Array(N);
    for (let y = 0; y < H; y++) {
      const yPrior = Math.max(0, 1 - (y / H) * 1.18);
      for (let x = 0; x < W; x++) {
        const i = y * W + x, j = i * 4;
        const r = px[j] / 255, gr = px[j + 1] / 255, b = px[j + 2] / 255;
        const l = 0.299 * r + 0.587 * gr + 0.114 * b;
        lum[i] = l;
        const mx = Math.max(r, gr, b), mn = Math.min(r, gr, b), d = mx - mn;
        const sat = mx > 0.001 ? d / mx : 0;
        let hue = 0;
        if (d > 1e-4) {
          if (mx === r) hue = ((gr - b) / d + (gr < b ? 6 : 0)) / 6;
          else if (mx === gr) hue = ((b - r) / d + 2) / 6;
          else hue = ((r - gr) / d + 4) / 6;
        }
        // Cielo azzurro/ciano, cielo nuvoloso luminoso o tramonto nella fascia alta
        const isBlueSky = (hue >= 0.48 && hue <= 0.72 && b >= r * 0.98 && l > 0.22) ? 1.0 : 0.0;
        const isOvercast = (l > 0.62 && sat < 0.24) ? 0.92 : 0.0;
        const isSunset = (y < H * 0.55 && (hue <= 0.14 || hue >= 0.88) && l > 0.42 && sat > 0.12) ? 0.80 : 0.0;
        score[i] = Math.max(isBlueSky, isOvercast, isSunset) * (0.45 + 0.55 * yPrior);
      }
    }

    // BFS connesso dal bordo superiore per escludere oggetti blu/chiari nella parte bassa della foto
    const visited = new Uint8Array(N);
    const mask = new Float32Array(N);
    const queue = new Int32Array(N);
    let qHead = 0, qTail = 0;
    for (let x = 0; x < W; x++) {
      if (score[x] > 0.36) {
        visited[x] = 1;
        mask[x] = 1;
        queue[qTail++] = x;
      }
    }
    const dirs = [-1, 1, -W, W];
    while (qHead < qTail) {
      const idx = queue[qHead++];
      const x = idx % W, y = (idx / W) | 0;
      const baseL = lum[idx];
      for (let k = 0; k < 4; k++) {
        const ni = idx + dirs[k];
        if (ni < 0 || ni >= N || visited[ni]) continue;
        const nx = ni % W, ny = (ni / W) | 0;
        if (Math.abs(nx - x) + Math.abs(ny - y) !== 1) continue;
        if (ny > H * 0.82) continue;
        const edgeDiff = Math.abs(lum[ni] - baseL);
        if (score[ni] > 0.30 && edgeDiff < 0.16) {
          visited[ni] = 1;
          mask[ni] = Math.min(1, score[ni] * 1.35);
          queue[qTail++] = ni;
        }
      }
    }

    const rawC = document.createElement("canvas");
    rawC.width = W; rawC.height = H;
    const rCtx = rawC.getContext("2d");
    const rImg = rCtx.createImageData(W, H);
    for (let i = 0; i < N; i++) {
      const v = Math.round(mask[i] * 255);
      const j = i * 4;
      rImg.data[j] = v; rImg.data[j + 1] = v; rImg.data[j + 2] = v; rImg.data[j + 3] = 255;
    }
    rCtx.putImageData(rImg, 0, 0);

    const outC = document.createElement("canvas");
    outC.width = MASK_RES; outC.height = MASK_RES;
    const oCtx = outC.getContext("2d");
    oCtx.drawImage(rawC, 0, 0, MASK_RES, MASK_RES);
    applyColorGuidedRefine(outC, outC, srcCanvas, { radius: 8, contrast: 72, shift: 0, feather: 0 });
    return outC;
  }

  // Fallback selezione oggetto al clic (edge-aware region growing + Guided Filter)
  function runClickFallbackMaskCanvas(srcCanvas, nx, ny) {
    const W = 256, H = 256, N = W * H;
    const tmp = document.createElement("canvas");
    tmp.width = W; tmp.height = H;
    const g = tmp.getContext("2d", { willReadFrequently: true });
    g.drawImage(srcCanvas, 0, 0, W, H);
    const px = g.getImageData(0, 0, W, H).data;

    const sx = Math.max(0, Math.min(W - 1, Math.round(nx * (W - 1))));
    const sy = Math.max(0, Math.min(H - 1, Math.round(ny * (H - 1))));
    const si = sy * W + sx;
    const sr = px[si * 4], sg = px[si * 4 + 1], sb = px[si * 4 + 2];

    const visited = new Uint8Array(N);
    const mask = new Uint8Array(N);
    const queue = new Int32Array(N);
    let qh = 0, qt = 0;
    visited[si] = 1; mask[si] = 255; queue[qt++] = si;
    const dirs = [-1, 1, -W, W];
    while (qh < qt) {
      const idx = queue[qh++];
      const cx = idx % W, cy = (idx / W) | 0;
      const cr = px[idx * 4], cg = px[idx * 4 + 1], cb = px[idx * 4 + 2];
      for (let k = 0; k < 4; k++) {
        const ni = idx + dirs[k];
        if (ni < 0 || ni >= N || visited[ni]) continue;
        const x = ni % W, y = (ni / W) | 0;
        if (Math.abs(x - cx) + Math.abs(y - cy) !== 1) continue;
        const nr = px[ni * 4], ng = px[ni * 4 + 1], nb = px[ni * 4 + 2];
        const dSeed = Math.hypot(nr - sr, ng - sg, nb - sb);
        const dLocal = Math.hypot(nr - cr, ng - cg, nb - cb);
        if (dSeed < 64 && dLocal < 28) {
          visited[ni] = 1; mask[ni] = 255; queue[qt++] = ni;
        }
      }
    }

    const rawC = document.createElement("canvas");
    rawC.width = W; rawC.height = H;
    const rCtx = rawC.getContext("2d");
    const rImg = rCtx.createImageData(W, H);
    for (let i = 0; i < N; i++) {
      const v = mask[i], j = i * 4;
      rImg.data[j] = v; rImg.data[j + 1] = v; rImg.data[j + 2] = v; rImg.data[j + 3] = 255;
    }
    rCtx.putImageData(rImg, 0, 0);

    const outC = document.createElement("canvas");
    outC.width = MASK_RES; outC.height = MASK_RES;
    outC.getContext("2d").drawImage(rawC, 0, 0, MASK_RES, MASK_RES);
    applyColorGuidedRefine(outC, outC, srcCanvas, { radius: 8, contrast: 72, shift: 0, feather: 0 });
    return outC;
  }

  function combineMaskCanvases(dstCanvas, srcCanvas, op = "add") {
    const dg = dstCanvas.getContext("2d", { willReadFrequently: true });
    const sg = srcCanvas.getContext("2d", { willReadFrequently: true });
    const dImg = dg.getImageData(0, 0, MASK_RES, MASK_RES);
    const sImg = sg.getImageData(0, 0, MASK_RES, MASK_RES);
    const d = dImg.data, s = sImg.data;
    if (op === "add") {
      for (let i = 0; i < d.length; i += 4) {
        const v = d[i] > s[i] ? d[i] : s[i];
        d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255;
      }
    } else if (op === "sub") {
      for (let i = 0; i < d.length; i += 4) {
        const v = Math.max(0, Math.round(d[i] * (1 - s[i] / 255)));
        d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255;
      }
    } else if (op === "int") {
      for (let i = 0; i < d.length; i += 4) {
        const v = d[i] < s[i] ? d[i] : s[i];
        d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255;
      }
    } else {
      for (let i = 0; i < d.length; i += 4) {
        const v = s[i];
        d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255;
      }
    }
    dg.putImageData(dImg, 0, 0);
  }

  function setAiMaskOp(op) {
    const valid = ["new", "add", "sub", "int"].includes(op) ? op : "new";
    dev.aiMaskOp = valid;
    $$("#dev-ai-op-bar .dev-ai-op-btn").forEach((b) => b.classList.toggle("active", b.dataset.aiop === valid));
    $$("#dev-ai-step-hud [data-hud-aiop]").forEach((b) => b.classList.toggle("active", b.dataset.hudAiop === valid));
    updateAiStepHud();
  }

  function updateAiStepHud() {
    const hud = $("#dev-ai-step-hud");
    if (!hud) return;
    const on = Boolean(dev.aiBoxMode || dev.aiClickMode);
    hud.style.display = on ? "flex" : "none";
    if (!on) return;
    const lbl = $("#dev-ai-step-lbl");
    const toolName = dev.aiBoxMode ? "⬚ AI Find Object" : "◎ AI Point";
    const opMap = { new: "New Layer", add: "+ ADD parts", sub: "− SUBTRACT parts", int: "∩ INTERSECT" };
    const stepStr = dev.aiStepCount > 0 ? ` · Step ${dev.aiStepCount}` : "";
    if (lbl) lbl.textContent = `${toolName} · ${opMap[dev.aiMaskOp] || "New"}${stepStr} (Shift=+Add · Alt=−Sub · Esc=Done)`;
    $$("#dev-ai-step-hud [data-hud-aiop]").forEach((b) => b.classList.toggle("active", b.dataset.hudAiop === dev.aiMaskOp));
  }

  function exitAiInteractiveModes(resetOp = false) {
    dev.aiBoxMode = false;
    dev.aiClickMode = false;
    dev.aiBoxDrag = null;
    dev.aiStepCount = 0;
    $("#dev-ai-box-btn")?.classList.remove("active");
    $("#dev-ai-click-btn")?.classList.remove("active");
    if ($("#dev-gl-canvas")) $("#dev-gl-canvas").style.cursor = "";
    if (resetOp) setAiMaskOp("new");
    else updateAiStepHud();
    drawHudOverlay();
  }

  async function applyMaskCanvasToNewAiLayer(maskSourceCanvas, label, engineTag, opOverride = null, rawPreRefineCanvas = null) {
    const effOp = opOverride || dev.aiMaskOp || "new";
    const canCombine = effOp !== "new" && Boolean(dev.activeLayerId) && Boolean(getActiveLayer());

    if (canCombine) {
      const lyr = getActiveLayer();
      const mc = ensureLayerMaskCanvas(lyr.id);
      combineMaskCanvases(mc, maskSourceCanvas, effOp);
      // Aggiorna anche lo snapshot pre-refine non distruttivo
      if (rawPreRefineCanvas) {
        if (dev.refineBaseSnapshot && dev.refineBaseSnapshot.layerId === lyr.id && dev.refineBaseSnapshot.canvas) {
          combineMaskCanvases(dev.refineBaseSnapshot.canvas, rawPreRefineCanvas, effOp);
        } else {
          const snap = document.createElement("canvas");
          snap.width = MASK_RES; snap.height = MASK_RES;
          snap.getContext("2d").drawImage(mc, 0, 0, MASK_RES, MASK_RES);
          dev.refineBaseSnapshot = { layerId: lyr.id, canvas: snap };
        }
      } else {
        dev.refineBaseSnapshot = null;
      }
      dev.aiStepCount = (dev.aiStepCount || 1) + 1;
      dev.showMaskOverlay = true;
      $("#dev-btn-mask-ov")?.classList.add("active");
      renderLayersPanel();
      scheduleRender(true);
      saveLayerMaskToDisk(lyr.id);
      const opTag = effOp === "add" ? "+ Aggiunto" : (effOp === "sub" ? "− Sottratto" : "∩ Intersecato");
      pushHistory(`Maschera AI (${opTag} #${dev.aiStepCount}): ${label}`);
      updateAiStepHud();
      window.BagBridgeAPI?.showToast?.(`${opTag} su «${lyr.name}» (${engineTag}) · Continua a selezionare altre parti o premi Esc`, 2800);
      return;
    }

    dev.refineBaseSnapshot = null;
    const lyr = addLayer("adjust", label, false);
    const mc = ensureLayerMaskCanvas(lyr.id);
    const g = mc.getContext("2d");
    g.clearRect(0, 0, MASK_RES, MASK_RES);
    g.drawImage(maskSourceCanvas, 0, 0, MASK_RES, MASK_RES);
    if (rawPreRefineCanvas) {
      dev.refineBaseSnapshot = { layerId: lyr.id, canvas: rawPreRefineCanvas };
    }
    dev.aiStepCount = 1;
    dev.showMaskOverlay = true;
    $("#dev-btn-mask-ov")?.classList.add("active");
    renderLayersPanel();
    scheduleRender(true);
    saveLayerMaskToDisk(lyr.id);
    pushHistory(`Maschera AI: ${label}`);
    updateAiStepHud();
    window.BagBridgeAPI?.showToast?.(`${label} creata (${engineTag}) · Premi M per l'overlay · Trascina altre parti per aggiungere`, 3200);
  }

  async function runAiMaskAction(mode, nx = 0.5, ny = 0.5, boxRect = null, opOverride = null) {
    if (!dev.currentPath || !dev.baseCanvas) {
      window.BagBridgeAPI?.showToast?.("Apri prima un'immagine in Sviluppo");
      return;
    }
    if (dev.aiBusy) return;
    dev.aiBusy = true;
    const badge = $("#dev-ai-status-line");
    const prevBadge = badge ? badge.textContent : "";
    $$(".dev-ai-btn").forEach((b) => { b.disabled = true; });
    const labels = {
      subject: "Soggetto AI", background: "Sfondo AI", sky: "Cielo AI",
      person: "Persona AI", face: "Volto AI", click: "Oggetto AI", box: "Oggetto AI (Selezione)",
    };
    const lbl = labels[mode] || "Maschera AI";
    if (badge) badge.textContent = `Elaborazione ${lbl}…`;

    try {
      const prefEngine = $("#dev-ai-engine-sel")?.value || "birefnet";

      // Chiama il motore nativo 64-bit multi-thread (macOS: BagBridgeAI C++ + libonnxruntime + Vision; Windows: onnxruntime GPU/CPU)
      const res = await fetch("/api/ai/mask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: dev.currentPath,
          mode,
          engine: prefEngine,
          x: nx,
          y: ny,
          box: boxRect || null,
        }),
      }).then((r) => r.json());

      if (res && res.ok && res.maskDataUrl) {
        const img = new Image();
        await new Promise((resolve, reject) => {
          img.onload = resolve; img.onerror = reject; img.src = res.maskDataUrl;
        });
        const mc = document.createElement("canvas");
        mc.width = MASK_RES; mc.height = MASK_RES;
        mc.getContext("2d").drawImage(img, 0, 0, MASK_RES, MASK_RES);

        let rawPreRefine = null;
        let refinedTag = "";
        // Su Cielo neurale rifinisce automaticamente i contorni RGB di alberi/edifici
        if (mode === "sky") {
          applyColorGuidedRefine(mc, mc, dev.baseCanvas, { radius: 8, contrast: 72, shift: 0, feather: 0 });
        } else if (dev.aiAutoRefine && (mode === "subject" || mode === "background" || mode === "person" || mode === "box" || mode === "click")) {
          // Salva snapshot pre-refine così i cursori di Rifinisci Maschera restano non distruttivi!
          rawPreRefine = document.createElement("canvas");
          rawPreRefine.width = MASK_RES; rawPreRefine.height = MASK_RES;
          rawPreRefine.getContext("2d").drawImage(mc, 0, 0, MASK_RES, MASK_RES);
          applyTrimapAutoRefine(rawPreRefine, mc, dev.baseCanvas, { bandRadius: 8, radius: 10, contrast: 72 });
          refinedTag = " + Auto-Refine";
        }
        const engNames = {
          "birefnet-fp32-native": "BiRefNet FP32 · 2048px",
          "skyseg-native": "SkySeg · 2048px",
          "sam-vit-b-native": res.cached ? "Meta SAM · 2048px" : "Meta SAM ViT-B · 2048px",
          "apple-vision-neural": "Apple Neural Engine 2048px",
          "apple-vision-person": "Apple Vision Persona 2048px",
          "apple-vision-face": "Apple Vision Volto 2048px",
        };
        await applyMaskCanvasToNewAiLayer(mc, lbl, (engNames[res.engine] || res.engine || "AI Nativa 64-bit") + refinedTag, opOverride, rawPreRefine);
        return;
      }

      // Fallback locale se su Windows non è ancora installato onnxruntime Python
      if (mode === "sky") {
        const skyC = runSkyMaskCanvas(dev.baseCanvas);
        await applyMaskCanvasToNewAiLayer(skyC, lbl, "Sky Edge-Aware", opOverride);
        return;
      }
      if (mode === "box" && boxRect) {
        const cx = (boxRect.x0 + boxRect.x1) * 0.5, cy = (boxRect.y0 + boxRect.y1) * 0.5;
        const fbC = runClickFallbackMaskCanvas(dev.baseCanvas, cx, cy);
        await applyMaskCanvasToNewAiLayer(fbC, lbl, "Edge-Aware Select", opOverride);
        return;
      }
      if (mode === "click") {
        const clickC = runClickFallbackMaskCanvas(dev.baseCanvas, nx, ny);
        await applyMaskCanvasToNewAiLayer(clickC, lbl, "Edge-Aware Select", opOverride);
        return;
      }

      window.BagBridgeAPI?.showToast?.(res?.error || `Nessun elemento rilevato per ${lbl}`, 3200);
    } catch (err) {
      window.BagBridgeAPI?.showToast?.(`Errore AI: ${err.message || err}`, 3200);
    } finally {
      dev.aiBusy = false;
      $$(".dev-ai-btn").forEach((b) => { b.disabled = false; });
      if (badge) badge.textContent = prevBadge || "AI Nativa pronta";
    }
  }

  // Auto-Bilanciamento AI (1 clic): WB + Esposizione + HDR + Contrasto + Vividezza
  function runAutoBalanceAI() {
    if (!dev.baseCanvas) return;
    const S = 160;
    const tmp = document.createElement("canvas");
    tmp.width = S; tmp.height = S;
    const g = tmp.getContext("2d", { willReadFrequently: true });
    g.drawImage(dev.baseCanvas, 0, 0, S, S);
    const px = g.getImageData(0, 0, S, S).data;

    const lumHist = new Uint32Array(256);
    let sumR = 0, sumG = 0, sumB = 0, midCnt = 0, satSum = 0;
    const N = S * S;
    for (let i = 0; i < px.length; i += 4) {
      const r = px[i], gr = px[i + 1], b = px[i + 2];
      const y = Math.max(0, Math.min(255, Math.round(0.2126 * r + 0.7152 * gr + 0.0722 * b)));
      lumHist[y]++;
      const mx = Math.max(r, gr, b), mn = Math.min(r, gr, b);
      satSum += mx > 0 ? (mx - mn) / mx : 0;
      if (y >= 28 && y <= 232) {
        sumR += r; sumG += gr; sumB += b; midCnt++;
      }
    }

    const pct = (q) => {
      const target = N * q;
      let acc = 0;
      for (let i = 0; i < 256; i++) { acc += lumHist[i]; if (acc >= target) return i / 255; }
      return 1;
    };
    const p02 = pct(0.02), p10 = pct(0.10), p50 = pct(0.50), p90 = pct(0.90), p98 = pct(0.98);
    const s = getActiveTargetSettings();

    // 1. Auto WB conservativo sui mezzitoni
    if (midCnt > 100) {
      const mR = sumR / midCnt, mG = sumG / midCnt, mB = sumB / midCnt;
      const avg = Math.max(1, (mR + mG + mB) / 3);
      const rawTemp = ((mB - mR) / avg) * 65;
      const rawTint = ((mG - (mR + mB) * 0.5) / avg) * 75;
      s.wbTemp = Math.max(-28, Math.min(28, Math.round(rawTemp)));
      s.wbTint = Math.max(-18, Math.min(18, Math.round(rawTint)));
    }

    // 2. Auto Esposizione verso mezzitoni bilanciati (~0.46) rispettando margine alte luci
    const targetMid = 0.46;
    let exp = Math.log2(targetMid / Math.max(0.08, p50)) * 0.65;
    if (p98 > 0.94 && exp > 0) exp *= 0.35;
    s.exposure = Math.round(Math.max(-1.25, Math.min(1.45, exp)) * 20) / 20;

    // 3. Auto HDR (Alte luci, Ombre, Bianchi, Neri)
    s.hdrHighlights = p98 > 0.92 ? -Math.min(48, Math.round((p98 - 0.88) * 320)) : (p90 < 0.72 ? 12 : 0);
    s.hdrShadows = p10 < 0.14 ? Math.min(46, Math.round((0.16 - p10) * 280)) : 0;
    s.hdrWhites = p98 < 0.86 ? Math.min(32, Math.round((0.92 - p98) * 180)) : 0;
    s.hdrBlacks = p02 > 0.08 ? -Math.min(28, Math.round((p02 - 0.04) * 190)) : 0;

    // 4. Contrasto & Vividezza adattivi
    const dynSpan = p90 - p10;
    s.contrast = dynSpan < 0.52 ? Math.min(24, Math.round((0.58 - dynSpan) * 75)) : (dynSpan > 0.78 ? -8 : 6);
    const meanSat = satSum / N;
    s.vibrance = meanSat < 0.34 ? Math.min(22, Math.round((0.38 - meanSat) * 70)) : 4;

    syncControlsFromSettings();
    onSettingsChanged();
    pushHistory("Auto-Bilanciamento AI");
    window.BagBridgeAPI?.showToast?.("Auto-Bilanciamento AI applicato (Cmd/Ctrl+Z per annullare)", 2600);
  }

  function setMaskTool(tool) {
    dev.maskTool = dev.maskTool === tool ? "none" : tool;
    if (dev.maskTool !== "none") {
      dev.retouchTool = "off";
      $$("[data-rtool]").forEach((b) => b.classList.toggle("active", b.dataset.rtool === "off"));
    }
    $$("[data-mtool]").forEach((b) => b.classList.toggle("active", b.dataset.mtool === dev.maskTool));
    drawHudOverlay();
  }

  function getBasePxCache() {
    if (!dev.baseCanvas) return null;
    if (dev.basePxCache && dev.basePxCache.canvas === dev.baseCanvas) return dev.basePxCache.data;
    const tmp = document.createElement("canvas");
    tmp.width = MASK_RES; tmp.height = MASK_RES;
    const tg = tmp.getContext("2d", { willReadFrequently: true });
    tg.drawImage(dev.baseCanvas, 0, 0, MASK_RES, MASK_RES);
    const data = tg.getImageData(0, 0, MASK_RES, MASK_RES).data;
    dev.basePxCache = { canvas: dev.baseCanvas, data };
    return data;
  }

  function paintMaskDab(layerId, nx, ny, erase = false, isStrokeStart = false) {
    dev.refineBaseSnapshot = null;
    const mc = ensureLayerMaskCanvas(layerId);
    const g = mc.getContext("2d", { willReadFrequently: true });
    const cx = nx * MASK_RES, cy = ny * MASK_RES;
    const rad = Math.max(2, (dev.brushSize / Math.max(300, dev.imgW)) * MASK_RES * 1.4);
    const feath = Math.max(0.02, dev.brushFeather / 100);
    const flow = Math.max(0.05, dev.brushFlow / 100);

    // Modalità Auto-Rifinisci (Auto-Mask RGB sui bordi per Pennello e Gomma!)
    if (dev.brushAutoRefine) {
      const basePx = getBasePxCache();
      if (basePx) {
        const icx = Math.max(0, Math.min(MASK_RES - 1, Math.round(cx)));
        const icy = Math.max(0, Math.min(MASK_RES - 1, Math.round(cy)));
        const ci = (icy * MASK_RES + icx) * 4;
        const curR = basePx[ci], curG = basePx[ci + 1], curB = basePx[ci + 2];
        if (isStrokeStart || !dev.strokeRefRgb) {
          dev.strokeRefRgb = [curR, curG, curB];
        } else {
          // Adatta dolcemente solo lungo sfumature continue dello stesso oggetto (non salta mai oltre un bordo netto)
          const dCur = Math.hypot(curR - dev.strokeRefRgb[0], curG - dev.strokeRefRgb[1], curB - dev.strokeRefRgb[2]);
          if (dCur < 56) {
            dev.strokeRefRgb[0] = dev.strokeRefRgb[0] * 0.78 + curR * 0.22;
            dev.strokeRefRgb[1] = dev.strokeRefRgb[1] * 0.78 + curG * 0.22;
            dev.strokeRefRgb[2] = dev.strokeRefRgb[2] * 0.78 + curB * 0.22;
          }
        }
        const [sr, sg, sb] = dev.strokeRefRgb;
        const x0 = Math.max(0, Math.floor(cx - rad));
        const y0 = Math.max(0, Math.floor(cy - rad));
        const x1 = Math.min(MASK_RES - 1, Math.ceil(cx + rad));
        const y1 = Math.min(MASK_RES - 1, Math.ceil(cy + rad));
        const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
        if (bw > 0 && bh > 0) {
          const patch = g.getImageData(x0, y0, bw, bh);
          const pd = patch.data;
          const innerR = rad * (1 - feath) * 0.9;
          const feathSpan = Math.max(1e-3, rad - innerR);
          const targetVal = erase ? 0 : 255;
          for (let py = 0; py < bh; py++) {
            const y = y0 + py;
            const dy = y - cy;
            const rowBase = y * MASK_RES;
            for (let px = 0; px < bw; px++) {
              const x = x0 + px;
              const dist = Math.hypot(x - cx, dy);
              if (dist > rad) continue;
              const radW = dist <= innerR ? 1.0 : Math.max(0, 1.0 - (dist - innerR) / feathSpan);
              const bi = (rowBase + x) * 4;
              const dCol = Math.hypot(basePx[bi] - sr, basePx[bi + 1] - sg, basePx[bi + 2] - sb) / 441.67;
              let t = (dCol - 0.065) / 0.175;
              t = Math.max(0, Math.min(1, t));
              const edgeW = 1.0 - t * t * (3 - 2 * t);
              const alpha = radW * flow * edgeW;
              if (alpha <= 0.002) continue;
              const pi = (py * bw + px) * 4;
              const curM = pd[pi];
              const nxt = Math.round(curM + (targetVal - curM) * alpha);
              pd[pi] = nxt; pd[pi + 1] = nxt; pd[pi + 2] = nxt; pd[pi + 3] = 255;
            }
          }
          g.putImageData(patch, x0, y0);
          return;
        }
      }
    }

    // Modalità classica libera (Auto-Rifinisci disattivato)
    const grad = g.createRadialGradient(cx, cy, rad * (1 - feath) * 0.9, cx, cy, rad);
    const col = erase ? "0,0,0" : "255,255,255";
    grad.addColorStop(0, `rgba(${col},${flow})`);
    grad.addColorStop(1, `rgba(${col},0)`);
    g.fillStyle = grad;
    g.beginPath();
    g.arc(cx, cy, rad, 0, Math.PI * 2);
    g.fill();
  }

  function applyMaskGradient(layerId, x0, y0, x1, y1, radial = false) {
    dev.refineBaseSnapshot = null;
    const mc = ensureLayerMaskCanvas(layerId);
    const g = mc.getContext("2d");
    g.fillStyle = "#000000";
    g.fillRect(0, 0, MASK_RES, MASK_RES);
    if (radial) {
      const r = Math.max(10, Math.hypot((x1 - x0) * MASK_RES, (y1 - y0) * MASK_RES));
      const gr = g.createRadialGradient(x0 * MASK_RES, y0 * MASK_RES, r * 0.15, x0 * MASK_RES, y0 * MASK_RES, r);
      gr.addColorStop(0, "#FFFFFF");
      gr.addColorStop(1, "#000000");
      g.fillStyle = gr;
    } else {
      const gr = g.createLinearGradient(x0 * MASK_RES, y0 * MASK_RES, x1 * MASK_RES, y1 * MASK_RES);
      gr.addColorStop(0, "#FFFFFF");
      gr.addColorStop(1, "#000000");
      g.fillStyle = gr;
    }
    g.fillRect(0, 0, MASK_RES, MASK_RES);
  }

  // Crea un nuovo Livello con Maschera rasterizzata dalla Selezione Colore
  function createLayerFromColorSelection() {
    if (!dev.baseCanvas) return;
    const s = getActiveTargetSettings();
    const cp = s.colorPick || {};
    if (!cp.enabled) {
      window.BagBridgeAPI?.showToast?.("Campiona prima un tono con 🎯 Campiona Tono!");
      return;
    }
    const lyr = addLayer("adjust", "Maschera Colore", false);
    const mc = ensureLayerMaskCanvas(lyr.id);
    const mg = mc.getContext("2d");

    // Campiona l'immagine a MASK_RES e calcola il peso colore di ogni pixel
    const tmp = document.createElement("canvas");
    tmp.width = MASK_RES; tmp.height = MASK_RES;
    const tg = tmp.getContext("2d", { willReadFrequently: true });
    tg.drawImage(dev.baseCanvas, 0, 0, MASK_RES, MASK_RES);
    const srcPx = tg.getImageData(0, 0, MASK_RES, MASK_RES).data;
    const maskImg = mg.createImageData(MASK_RES, MASK_RES);
    const md = maskImg.data;

    const targetH = Number(cp.targetHue || 0);
    const core = Math.max(0.01, Number(cp.hueRange || 18) / 360);
    const feath = Math.max(0.005, core * (0.2 + (Number(cp.feather || 35) / 100) * 1.4));
    const satMin = Number(cp.satMin ?? 5) / 100;
    const satMax = Number(cp.satMax ?? 100) / 100;
    const satFeath = 0.06 + (Number(cp.feather || 35) / 100) * 0.10;

    for (let i = 0; i < srcPx.length; i += 4) {
      const r = srcPx[i] / 255, g = srcPx[i + 1] / 255, b = srcPx[i + 2] / 255;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
      let h = 0, sat = 0;
      const l = (mx + mn) * 0.5;
      if (d > 1e-5) {
        sat = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
        if (mx === r) h = (g - b) / d + (g < b ? 6 : 0);
        else if (mx === g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
        h /= 6;
      }
      let hd = Math.abs(h - targetH);
      hd = Math.min(hd, 1 - hd);
      let wH = 0;
      if (hd <= core) wH = 1;
      else if (hd < core + feath) { const t = (hd - core) / feath; wH = 1 - t * t * (3 - 2 * t); }
      const ss = (e0, e1, x) => { const t = Math.max(0, Math.min(1, (x - e0) / Math.max(1e-5, e1 - e0))); return t * t * (3 - 2 * t); };
      const wSat = ss(satMin - satFeath, satMin + 0.02, sat) * (1 - ss(satMax - 0.02, satMax + satFeath, sat));
      const v = Math.max(0, Math.min(255, Math.round(wH * wSat * 255)));
      md[i] = v; md[i + 1] = v; md[i + 2] = v; md[i + 3] = 255;
    }
    mg.putImageData(maskImg, 0, 0);
    dev.showMaskOverlay = true;
    $("#dev-btn-mask-ov")?.classList.add("active");
    renderLayersPanel();
    scheduleRender(true);
    saveLayerMaskToDisk(lyr.id);
    window.BagBridgeAPI?.showToast?.("Livello creato dalla selezione colore! Premi M per nascondere/mostrare la maschera.");
  }

  // ============================================================================
  // GUIDE DI COMPOSIZIONE (TERZI · SEZIONE AUREA · SPIRALE AUREA · DIAGONALI)
  // + HUD RITAGLIO INTERATTIVO (PIXEL & CM LIVE) + CURSORE PENNELLO/RITOCCO
  // ============================================================================
  function drawCompositionGuide(g, rx, ry, rw, rh, guide, flip = 0) {
    if (!guide || guide === "none" || rw < 16 || rh < 16) return;
    g.save();
    g.beginPath();
    g.rect(rx, ry, rw, rh);
    g.clip();

    const strokeGuide = (fn) => {
      g.strokeStyle = "rgba(0, 0, 0, 0.48)"; g.lineWidth = 2.4; fn();
      g.strokeStyle = "rgba(255, 255, 255, 0.78)"; g.lineWidth = 1.05; fn();
    };

    if (guide === "thirds") {
      strokeGuide(() => {
        g.beginPath();
        g.moveTo(rx + rw / 3, ry); g.lineTo(rx + rw / 3, ry + rh);
        g.moveTo(rx + (rw * 2) / 3, ry); g.lineTo(rx + (rw * 2) / 3, ry + rh);
        g.moveTo(rx, ry + rh / 3); g.lineTo(rx + rw, ry + rh / 3);
        g.moveTo(rx, ry + (rh * 2) / 3); g.lineTo(rx + rw, ry + (rh * 2) / 3);
        g.stroke();
      });
    } else if (guide === "golden") {
      const a = 0.381966, b = 0.618034;
      strokeGuide(() => {
        g.beginPath();
        g.moveTo(rx + rw * a, ry); g.lineTo(rx + rw * a, ry + rh);
        g.moveTo(rx + rw * b, ry); g.lineTo(rx + rw * b, ry + rh);
        g.moveTo(rx, ry + rh * a); g.lineTo(rx + rw, ry + rh * a);
        g.moveTo(rx, ry + rh * b); g.lineTo(rx + rw, ry + rh * b);
        g.stroke();
      });
    } else if (guide === "spiral") {
      // Vera Spirale Aurea di Fibonacci (suddivisione ricorsiva phi + archi ellittici lisci, 4 orientamenti)
      const flipX = (flip === 1 || flip === 3);
      const flipY = (flip === 2 || flip === 3);
      g.save();
      g.translate(rx + (flipX ? rw : 0), ry + (flipY ? rh : 0));
      g.scale(flipX ? -1 : 1, flipY ? -1 : 1);
      const phi = 0.61803398875;
      strokeGuide(() => {
        let bx = 0, by = 0, bw = rw, bh = rh;
        g.beginPath();
        for (let step = 0; step < 8; step++) {
          const dir = step % 4;
          let cx, cy, a0, a1, rX, rY;
          if (dir === 0) {
            // Quadrato a sinistra
            const sw = bw * phi;
            g.moveTo(bx + sw, by); g.lineTo(bx + sw, by + bh);
            cx = bx + sw; cy = by + bh; rX = sw; rY = bh; a0 = Math.PI; a1 = 1.5 * Math.PI;
            bx += sw; bw -= sw;
          } else if (dir === 1) {
            // Quadrato in alto
            const sh = bh * phi;
            g.moveTo(bx, by + sh); g.lineTo(bx + bw, by + sh);
            cx = bx; cy = by + sh; rX = bw; rY = sh; a0 = 1.5 * Math.PI; a1 = 2.0 * Math.PI;
            by += sh; bh -= sh;
          } else if (dir === 2) {
            // Quadrato a destra
            const sw = bw * phi;
            g.moveTo(bx + bw - sw, by); g.lineTo(bx + bw - sw, by + bh);
            cx = bx + bw - sw; cy = by; rX = sw; rY = bh; a0 = 0; a1 = 0.5 * Math.PI;
            bw -= sw;
          } else {
            // Quadrato in basso
            const sh = bh * phi;
            g.moveTo(bx, by + bh - sh); g.lineTo(bx + bw, by + bh - sh);
            cx = bx + bw; cy = by + bh - sh; rX = bw; rY = sh; a0 = 0.5 * Math.PI; a1 = Math.PI;
            bh -= sh;
          }
          g.save();
          g.translate(cx, cy);
          g.scale(Math.max(0.5, rX), Math.max(0.5, rY));
          g.moveTo(Math.cos(a0), Math.sin(a0));
          g.arc(0, 0, 1, a0, a1, false);
          g.restore();
        }
        g.stroke();
      });
      g.restore();
    } else if (guide === "diagonals") {
      // Diagonale principale + 2 perpendicolari dei Triangoli Aurei (specchiabile!)
      const mir = (flip % 2) === 1;
      strokeGuide(() => {
        g.beginPath();
        const xA = mir ? rx + rw : rx, yA = ry;
        const xB = mir ? rx : rx + rw, yB = ry + rh;
        g.moveTo(xA, yA); g.lineTo(xB, yB);
        // Proiezione ortogonale degli altri due angoli sulla diagonale
        const dx = xB - xA, dy = yB - yA, d2 = Math.max(1, dx * dx + dy * dy);
        [[mir ? rx : rx + rw, ry], [mir ? rx + rw : rx, ry + rh]].forEach(([px, py]) => {
          const t = ((px - xA) * dx + (py - yA) * dy) / d2;
          g.moveTo(px, py); g.lineTo(xA + t * dx, yA + t * dy);
        });
        g.stroke();
      });
    } else if (guide === "center") {
      strokeGuide(() => {
        g.beginPath();
        for (let i = 1; i < 6; i++) {
          g.moveTo(rx + (rw * i) / 6, ry); g.lineTo(rx + (rw * i) / 6, ry + rh);
          g.moveTo(rx, ry + (rh * i) / 6); g.lineTo(rx + rw, ry + (rh * i) / 6);
        }
        g.stroke();
      });
      // Mirino centrale evidenziato
      g.strokeStyle = "rgba(56, 189, 248, 0.85)"; g.lineWidth = 1.4;
      const cx = rx + rw * 0.5, cy = ry + rh * 0.5;
      g.beginPath();
      g.moveTo(cx - 18, cy); g.lineTo(cx + 18, cy);
      g.moveTo(cx, cy - 18); g.lineTo(cx, cy + 18);
      g.arc(cx, cy, 10, 0, Math.PI * 2);
      g.stroke();
    }
    g.restore();
  }

  function getCropBoxStageRect() {
    const glC = $("#dev-gl-canvas"), stage = $("#dev-canvas-stage");
    if (!glC || !stage) return null;
    const cr = glC.getBoundingClientRect(), sr = stage.getBoundingClientRect();
    if (cr.width < 10 || cr.height < 10) return null;
    const imgX = cr.left - sr.left, imgY = cr.top - sr.top, imgW = cr.width, imgH = cr.height;
    const c = dev.settings.crop || { x: 0, y: 0, w: 1, h: 1 };
    const bx = imgX + Number(c.x || 0) * imgW;
    const by = imgY + Number(c.y || 0) * imgH;
    const bw = Math.max(12, Number(c.w ?? 1) * imgW);
    const bh = Math.max(12, Number(c.h ?? 1) * imgH);
    return { imgX, imgY, imgW, imgH, bx, by, bw, bh };
  }

  function hitTestCropHandle(sx, sy) {
    if (!dev.cropMode) return null;
    const r = getCropBoxStageRect();
    if (!r) return null;
    const { bx, by, bw, bh } = r;
    const tol = 12;
    const nearL = Math.abs(sx - bx) <= tol, nearR = Math.abs(sx - (bx + bw)) <= tol;
    const nearT = Math.abs(sy - by) <= tol, nearB = Math.abs(sy - (by + bh)) <= tol;
    if (nearL && nearT) return "nw";
    if (nearR && nearT) return "ne";
    if (nearL && nearB) return "sw";
    if (nearR && nearB) return "se";
    if (nearL && sy >= by - tol && sy <= by + bh + tol) return "w";
    if (nearR && sy >= by - tol && sy <= by + bh + tol) return "e";
    if (nearT && sx >= bx - tol && sx <= bx + bw + tol) return "n";
    if (nearB && sx >= bx - tol && sx <= bx + bw + tol) return "s";
    if (sx > bx && sx < bx + bw && sy > by && sy < by + bh) return "move";
    return null;
  }

  function drawHudOverlay() {
    const hud = $("#dev-hud-canvas");
    const stage = $("#dev-canvas-stage");
    if (!hud || !stage) return;
    const W = stage.clientWidth, H = stage.clientHeight;
    if (hud.width !== W || hud.height !== H) { hud.width = W; hud.height = H; }
    const g = hud.getContext("2d");
    g.clearRect(0, 0, W, H);

    const rInfo = getCropBoxStageRect();

    // 1. Modalità Ritaglio Interattivo (Maschera esterna scura + Maniglie + Guida + Pill px & cm live!)
    if (dev.cropMode && rInfo) {
      const { imgX, imgY, imgW, imgH, bx, by, bw, bh } = rInfo;
      // Velo scuro fuori dal riquadro di ritaglio
      g.fillStyle = "rgba(0, 0, 0, 0.62)";
      g.fillRect(imgX, imgY, imgW, Math.max(0, by - imgY));
      g.fillRect(imgX, by + bh, imgW, Math.max(0, (imgY + imgH) - (by + bh)));
      g.fillRect(imgX, by, Math.max(0, bx - imgX), bh);
      g.fillRect(bx + bw, by, Math.max(0, (imgX + imgW) - (bx + bw)), bh);

      // Guida composizione dentro il riquadro di ritaglio (default Regola dei Terzi se "none")
      const activeGuide = dev.compGuide !== "none" ? dev.compGuide : "thirds";
      drawCompositionGuide(g, bx, by, bw, bh, activeGuide, dev.compFlip);

      // Cornice bianca + 4 angoli spessi + 4 maniglie laterali
      g.strokeStyle = "#FFFFFF"; g.lineWidth = 1.6;
      g.strokeRect(bx + 0.5, by + 0.5, bw, bh);
      const arm = Math.min(18, bw * 0.22, bh * 0.22);
      g.strokeStyle = "#38BDF8"; g.lineWidth = 3.2;
      g.beginPath();
      g.moveTo(bx, by + arm); g.lineTo(bx, by); g.lineTo(bx + arm, by);
      g.moveTo(bx + bw - arm, by); g.lineTo(bx + bw, by); g.lineTo(bx + bw, by + arm);
      g.moveTo(bx, by + bh - arm); g.lineTo(bx, by + bh); g.lineTo(bx + arm, by + bh);
      g.moveTo(bx + bw - arm, by + bh); g.lineTo(bx + bw, by + bh); g.lineTo(bx + bw, by + bh - arm);
      g.stroke();
      // Maniglie centrali sui 4 lati
      g.fillStyle = "#FFFFFF";
      g.fillRect(bx + bw * 0.5 - 10, by - 2, 20, 4);
      g.fillRect(bx + bw * 0.5 - 10, by + bh - 2, 20, 4);
      g.fillRect(bx - 2, by + bh * 0.5 - 10, 4, 20);
      g.fillRect(bx + bw - 2, by + bh * 0.5 - 10, 4, 20);

      // Badge flottante live con Risoluzione in pixel e centimetri!
      const m = computeCropMetrics(dev.settings.crop);
      const label = `${m.cw} × ${m.ch} px  ·  ${m.cmW} × ${m.cmH} cm @ ${m.dpi} DPI`;
      g.font = "700 11px -apple-system, BlinkMacSystemFont, sans-serif";
      const tw = g.measureText(label).width;
      const pw = tw + 18, ph = 24;
      const px = Math.max(8, Math.min(W - pw - 8, bx + (bw - pw) * 0.5));
      const py = (by + bh + ph + 10 < H) ? (by + bh + 8) : Math.max(8, by + bh - ph - 8);
      g.fillStyle = "rgba(15, 23, 42, 0.90)";
      g.strokeStyle = "rgba(56, 189, 248, 0.78)";
      g.lineWidth = 1.2;
      g.beginPath();
      g.roundRect ? g.roundRect(px, py, pw, ph, 6) : g.rect(px, py, pw, ph);
      g.fill(); g.stroke();
      g.fillStyle = "#E0F2FE";
      g.fillText(label, px + 9, py + 15.5);
    } else if (dev.compGuide !== "none" && rInfo) {
      // 2. Guide di composizione standalone sull'intera immagine
      drawCompositionGuide(g, rInfo.imgX, rInfo.imgY, rInfo.imgW, rInfo.imgH, dev.compGuide, dev.compFlip);
    }

    if (dev.aiBoxDrag) {
      const { sx, sy, ex, ey } = dev.aiBoxDrag;
      const rx = Math.min(sx, ex), ry = Math.min(sy, ey);
      const rw = Math.abs(ex - sx), rh = Math.abs(ey - sy);
      g.fillStyle = "rgba(56, 189, 248, 0.12)";
      g.fillRect(rx, ry, rw, rh);
      g.strokeStyle = "#38BDF8"; g.lineWidth = 1.8;
      g.setLineDash([6, 4]);
      g.strokeRect(rx + 0.5, ry + 0.5, rw, rh);
      g.setLineDash([]);
      g.fillStyle = "#38BDF8";
      g.font = "600 11px -apple-system, BlinkMacSystemFont, sans-serif";
      g.fillText("Trova Oggetto AI", rx + 6, Math.max(14, ry - 6));
    }

    if (dev.gradDrag) {
      const { sx, sy, ex, ey, radial } = dev.gradDrag;
      g.strokeStyle = "#38BDF8"; g.lineWidth = 1.6;
      g.beginPath(); g.moveTo(sx, sy); g.lineTo(ex, ey); g.stroke();
      if (radial) {
        g.beginPath(); g.arc(sx, sy, Math.hypot(ex - sx, ey - sy), 0, Math.PI * 2); g.stroke();
      }
    }

    // 2b. Linee Guida Prospettiva interattive (stile Guided Upright) + Lente di precisione 4x!
    const geoGuides = dev.settings?.geometry?.guides;
    if ((dev.geoGuideMode || dev.geoGuideDrag) && Array.isArray(geoGuides)) {
      const glC = $("#dev-gl-canvas");
      const cr = glC?.getBoundingClientRect();
      const sr = stage.getBoundingClientRect();
      if (cr && cr.width > 10 && cr.height > 10) {
        const aspect = Math.max(0.1, (dev.imgW || cr.width) / Math.max(1, dev.imgH || cr.height));
        const geo = dev.settings.geometry || {};
        const cAng = Number(dev.settings.crop?.angle || 0);
        const oxBase = cr.left - sr.left, oyBase = cr.top - sr.top;

        // Griglia di riferimento discreta quando le guide sono attive
        g.save();
        g.strokeStyle = "rgba(255,255,255,0.12)";
        g.lineWidth = 1;
        for (let gi = 1; gi < 6; gi++) {
          const gx = oxBase + (cr.width * gi) / 6;
          const gy = oyBase + (cr.height * gi) / 6;
          g.beginPath(); g.moveTo(gx, oyBase); g.lineTo(gx, oyBase + cr.height); g.stroke();
          g.beginPath(); g.moveTo(oxBase, gy); g.lineTo(oxBase + cr.width, gy); g.stroke();
        }
        g.restore();

        geoGuides.forEach((gd, idx) => {
          const p1 = geoSrcToOut(gd.x1, gd.y1, geo, cAng, aspect);
          const p2 = geoSrcToOut(gd.x2, gd.y2, geo, cAng, aspect);
          if (!p1 || !p2) return;
          const x1 = oxBase + p1.x * cr.width, y1 = oyBase + p1.y * cr.height;
          const x2 = oxBase + p2.x * cr.width, y2 = oyBase + p2.y * cr.height;
          const isVert = Math.abs((gd.x2 - gd.x1) * aspect) < Math.abs(gd.y2 - gd.y1);
          const col = isVert ? "#38BDF8" : "#F59E0B";
          const isHov = dev.geoGuideHover?.idx === idx;
          const isDrg = dev.geoGuideDrag?.idx === idx;

          g.save();
          // Linea tratteggiata estesa per allineamento preciso
          const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy);
          if (len > 4) {
            const ux = dx / len, uy = dy / len;
            g.strokeStyle = isVert ? "rgba(56,189,248,0.28)" : "rgba(245,158,11,0.28)";
            g.lineWidth = 1;
            g.setLineDash([4, 4]);
            g.beginPath();
            g.moveTo(x1 - ux * 2000, y1 - uy * 2000);
            g.lineTo(x2 + ux * 2000, y2 + uy * 2000);
            g.stroke();
            g.setLineDash([]);
          }
          // Linea guida principale con bordo scuro ad alto contrasto
          g.strokeStyle = "rgba(0,0,0,0.75)"; g.lineWidth = (isHov || isDrg) ? 4.2 : 3.4;
          g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
          g.strokeStyle = col; g.lineWidth = (isHov || isDrg) ? 2.4 : 1.8;
          g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();

          // Estremi trascinabili A & B
          [[x1, y1, "a"], [x2, y2, "b"]].forEach(([hx, hy, end]) => {
            const hot = (isDrg && dev.geoGuideDrag.end === end) || (isHov && dev.geoGuideHover.end === end);
            g.fillStyle = hot ? col : "#FFFFFF";
            g.strokeStyle = hot ? "#FFFFFF" : "#0F172A";
            g.lineWidth = 2;
            g.beginPath(); g.arc(hx, hy, hot ? 6.5 : 5.2, 0, Math.PI * 2); g.fill(); g.stroke();
          });

          // Etichetta compatta V / O al centro della linea
          if (len > 28) {
            const mx = (x1 + x2) * 0.5, my = (y1 + y2) * 0.5;
            const tag = isVert ? `V${idx + 1}` : `O${idx + 1}`;
            g.font = "700 10px -apple-system, BlinkMacSystemFont, sans-serif";
            const tw = g.measureText(tag).width + 10;
            g.fillStyle = "rgba(15,23,42,0.88)";
            g.strokeStyle = col; g.lineWidth = 1.2;
            g.beginPath();
            if (g.roundRect) g.roundRect(mx - tw / 2, my - 9, tw, 18, 4); else g.rect(mx - tw / 2, my - 9, tw, 18);
            g.fill(); g.stroke();
            g.fillStyle = col;
            g.textAlign = "center"; g.textBaseline = "middle";
            g.fillText(tag, mx, my + 0.5);
          }
          g.restore();
        });

        // Lente d'ingrandimento (Loupe 4x) stile studio mentre disegni o rifinisci una guida!
        if (dev.geoGuideDrag && dev.hudMouse && glC.width > 10 && glC.height > 10) {
          const mx = dev.hudMouse.x, my = dev.hudMouse.y;
          const u = (mx - oxBase) / cr.width;
          const v = (my - oyBase) / cr.height;
          if (u >= -0.05 && u <= 1.05 && v >= -0.05 && v <= 1.05) {
            const lr = 54;
            let lx = mx + lr + 24;
            let ly = my - lr - 18;
            if (lx + lr + 8 > W) lx = mx - lr - 24;
            if (ly - lr < 8) ly = my + lr + 22;
            lx = Math.max(lr + 8, Math.min(W - lr - 8, lx));
            ly = Math.max(lr + 8, Math.min(H - lr - 8, ly));
            const zoom = 4.0;
            const patchW = (lr * 2) / zoom * (glC.width / cr.width);
            const patchH = (lr * 2) / zoom * (glC.height / cr.height);
            const sx = u * glC.width - patchW * 0.5;
            const sy = v * glC.height - patchH * 0.5;

            g.save();
            g.beginPath(); g.arc(lx, ly, lr, 0, Math.PI * 2); g.closePath();
            g.fillStyle = "#0A0A0D"; g.fill();
            g.clip();
            try {
              g.imageSmoothingEnabled = false;
              g.drawImage(glC, sx, sy, patchW, patchH, lx - lr, ly - lr, lr * 2, lr * 2);
            } catch (_) {}
            // Croce centrale di precisione nella lente
            g.strokeStyle = "rgba(0,0,0,0.75)"; g.lineWidth = 2.4;
            g.beginPath(); g.moveTo(lx - lr, ly); g.lineTo(lx + lr, ly); g.moveTo(lx, ly - lr); g.lineTo(lx, ly + lr); g.stroke();
            g.strokeStyle = "#38BDF8"; g.lineWidth = 1.2;
            g.beginPath(); g.moveTo(lx - lr, ly); g.lineTo(lx + lr, ly); g.moveTo(lx, ly - lr); g.lineTo(lx, ly + lr); g.stroke();
            g.restore();

            g.save();
            g.strokeStyle = "#38BDF8"; g.lineWidth = 2.2;
            g.beginPath(); g.arc(lx, ly, lr, 0, Math.PI * 2); g.stroke();
            g.restore();
          }
        }
      }
    }

    // 2c. Strumento Penna Bézier & Tracciati Vettoriali (con lente 4x durante la modifica!)
    if (dev.penMode) {
      drawPenHud(g, W, H);
    }

    // Disegna il cerchio cursore per Pennello / Gomma / Polvere / Ripara / Clona
    if (dev.hudMouse && !dev.spaceDown) {
      const glC = $("#dev-gl-canvas");
      const cr = glC?.getBoundingClientRect();
      const sr = stage.getBoundingClientRect();
      if (!cr || cr.width < 10) return;
      const scaleFactor = cr.width / Math.max(1, dev.imgW);

      if (dev.activeLayerId && (dev.maskTool === "brush" || dev.maskTool === "eraser")) {
        const pxR = Math.max(4, dev.brushSize * scaleFactor * 1.4);
        g.strokeStyle = dev.maskTool === "eraser" ? "#F97316" : "#EF4444";
        g.lineWidth = 1.5;
        g.beginPath(); g.arc(dev.hudMouse.x, dev.hudMouse.y, pxR, 0, Math.PI * 2); g.stroke();
      } else if (dev.retouchTool !== "off") {
        const pxR = Math.max(4, (dev.retouchRadius * (dev.imgW / 1200)) * scaleFactor);
        g.strokeStyle = dev.retouchTool === "dust" ? "#22C55E" : (dev.retouchTool === "heal" ? "#38BDF8" : "#F59E0B");
        g.lineWidth = 1.5;
        g.beginPath(); g.arc(dev.hudMouse.x, dev.hudMouse.y, pxR, 0, Math.PI * 2); g.stroke();
        if (dev.retouchSource && (dev.retouchTool === "heal" || dev.retouchTool === "clone")) {
          const sx = cr.left - sr.left + dev.retouchSource.x * cr.width;
          const sy = cr.top - sr.top + dev.retouchSource.y * cr.height;
          g.setLineDash([4, 3]);
          g.beginPath(); g.arc(sx, sy, pxR, 0, Math.PI * 2); g.stroke();
          g.beginPath(); g.moveTo(sx, sy); g.lineTo(dev.hudMouse.x, dev.hudMouse.y); g.stroke();
          g.setLineDash([]);
        }
      }
    }
  }

  // ============================================================================
  // PROSPETTIVA GUIDATA (2-4 LINEE GUIDA) & AUTO-PROSPETTIVA (HOUGH / SOLVER GPU)
  // ============================================================================
  function geoOutToSrc(ox, oy, geo, cropAngleDeg = 0, aspectRatio = 1.5) {
    const g = geo || {};
    let px = ox - 0.5 - (Number(g.offsetX || 0) / 100) * 0.5;
    let py = oy - 0.5 + (Number(g.offsetY || 0) / 100) * 0.5;
    const sc = Math.max(0.5, Number(g.scale ?? 100) / 100);
    px /= sc; py /= sc;
    const gAsp = Number(g.aspect || 0) / 100;
    if (Math.abs(gAsp) > 1e-4) {
      px *= (1.0 - gAsp * 0.35);
      py *= (1.0 + gAsp * 0.35);
    }
    const totAng = ((Number(cropAngleDeg || 0) + Number(g.rotate || 0)) * Math.PI) / 180;
    if (Math.abs(totAng) > 1e-4) {
      const c = Math.cos(totAng), s = Math.sin(totAng);
      const ax = px * aspectRatio, ay = py;
      px = (c * ax + s * ay) / aspectRatio;
      py = -s * ax + c * ay;
    }
    const kv = (Number(g.vertical || 0) / 100) * 0.92;
    const kh = (Number(g.horizontal || 0) / 100) * 0.92;
    if (Math.abs(kv) > 1e-4 || Math.abs(kh) > 1e-4) {
      const w = 1.0 + py * kv + px * kh;
      if (w <= 0.14) return null;
      px /= w; py /= w;
    }
    return { x: px + 0.5, y: py + 0.5 };
  }

  function geoSrcToOut(sx, sy, geo, cropAngleDeg = 0, aspectRatio = 1.5) {
    const g = geo || {};
    let px = sx - 0.5, py = sy - 0.5;
    const kv = (Number(g.vertical || 0) / 100) * 0.92;
    const kh = (Number(g.horizontal || 0) / 100) * 0.92;
    if (Math.abs(kv) > 1e-4 || Math.abs(kh) > 1e-4) {
      const denom = 1.0 - py * kv - px * kh;
      if (denom <= 0.14) return null;
      px /= denom; py /= denom;
    }
    const totAng = ((Number(cropAngleDeg || 0) + Number(g.rotate || 0)) * Math.PI) / 180;
    if (Math.abs(totAng) > 1e-4) {
      const c = Math.cos(totAng), s = Math.sin(totAng);
      const ax = px * aspectRatio, ay = py;
      px = (c * ax - s * ay) / aspectRatio;
      py = s * ax + c * ay;
    }
    const gAsp = Number(g.aspect || 0) / 100;
    if (Math.abs(gAsp) > 1e-4) {
      px /= Math.max(0.25, 1.0 - gAsp * 0.35);
      py /= Math.max(0.25, 1.0 + gAsp * 0.35);
    }
    const sc = Math.max(0.5, Number(g.scale ?? 100) / 100);
    px *= sc; py *= sc;
    px += (Number(g.offsetX || 0) / 100) * 0.5;
    py -= (Number(g.offsetY || 0) / 100) * 0.5;
    return { x: px + 0.5, y: py + 0.5 };
  }

  function computeAutoFitScaleAndOffset(baseGeo, cropAngleDeg = 0, aspectRatio = 1.5) {
    const testBase = { ...baseGeo, scale: 100, offsetX: 0, offsetY: 0 };
    const corners = [
      geoSrcToOut(0, 0, testBase, cropAngleDeg, aspectRatio),
      geoSrcToOut(1, 0, testBase, cropAngleDeg, aspectRatio),
      geoSrcToOut(0, 1, testBase, cropAngleDeg, aspectRatio),
      geoSrcToOut(1, 1, testBase, cropAngleDeg, aspectRatio),
    ];
    let offX = 0, offY = 0;
    if (corners.every(Boolean)) {
      // Centra il rettangolo interno inscritto nel quadrilatero deformato
      const minX = Math.max(corners[0].x, corners[2].x);
      const maxX = Math.min(corners[1].x, corners[3].x);
      const minY = Math.max(corners[0].y, corners[1].y);
      const maxY = Math.min(corners[2].y, corners[3].y);
      if (maxX > minX + 0.05 && maxY > minY + 0.05) {
        const cx = (minX + maxX) * 0.5;
        const cy = (minY + maxY) * 0.5;
        offX = Math.max(-45, Math.min(45, Math.round(-(cx - 0.5) * 200)));
        offY = Math.max(-45, Math.min(45, Math.round((cy - 0.5) * 200)));
      }
    }
    const insideAll = (sc) => {
      const g = { ...baseGeo, scale: sc, offsetX: offX, offsetY: offY };
      const steps = 8;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const pts = [[t, 0], [t, 1], [0, t], [1, t]];
        for (const [ox, oy] of pts) {
          const src = geoOutToSrc(ox, oy, g, cropAngleDeg, aspectRatio);
          if (!src || src.x < 0.002 || src.x > 0.998 || src.y < 0.002 || src.y > 0.998) return false;
        }
      }
      return true;
    };
    if (insideAll(100)) return { scale: 100, offsetX: offX, offsetY: offY };
    let lo = 100, hi = 200;
    for (let it = 0; it < 14; it++) {
      const mid = (lo + hi) * 0.5;
      if (insideAll(mid)) hi = mid; else lo = mid;
    }
    return { scale: Math.min(200, Math.ceil(hi)), offsetX: offX, offsetY: offY };
  }

  function solvePerspectiveFromGuides(guides, aspectRatio = 1.5, cropAngleDeg = 0, opts = {}) {
    if (!Array.isArray(guides) || !guides.length) return null;
    const classified = guides.map((g) => {
      const dx = (g.x2 - g.x1) * aspectRatio;
      const dy = (g.y2 - g.y1);
      const isVert = g.isVert != null ? Boolean(g.isVert) : (Math.abs(dx) < Math.abs(dy));
      return { x1: g.x1, y1: g.y1, x2: g.x2, y2: g.y2, isVert, w: Number(g.w || 1) };
    });
    const nV = classified.filter((g) => g.isVert).length;
    const nH = classified.filter((g) => !g.isVert).length;

    const allowVert = opts.allowVert != null ? opts.allowVert : (nV >= 2 || (nV >= 1 && nH >= 2));
    const allowHoriz = opts.allowHoriz != null ? opts.allowHoriz : (nH >= 2 || (nH >= 1 && nV >= 2));
    const allowRot = opts.allowRot != null ? opts.allowRot : true;
    const maxV = Number(opts.maxVert ?? 92);
    const maxH = Number(opts.maxHoriz ?? 92);
    const maxR = Number(opts.maxRot ?? 30);
    const robust = Boolean(opts.robust);
    const regVH = opts.regVH ?? (robust ? 1.8e-6 : 3e-7);

    const evalCost = (v, h, r) => {
      const testG = { vertical: v, horizontal: h, rotate: r, aspect: 0, scale: 100, offsetX: 0, offsetY: 0 };
      let total = 0;
      for (let i = 0; i < classified.length; i++) {
        const gd = classified[i];
        const p1 = geoSrcToOut(gd.x1, gd.y1, testG, cropAngleDeg, aspectRatio);
        const p2 = geoSrcToOut(gd.x2, gd.y2, testG, cropAngleDeg, aspectRatio);
        if (!p1 || !p2) return 1e9;
        const dx = (p2.x - p1.x) * aspectRatio;
        const dy = (p2.y - p1.y);
        const len = Math.hypot(dx, dy);
        if (len < 1e-4) return 1e9;
        const sinErr = gd.isVert ? (dx / len) : (dy / len);
        if (robust) {
          // Perdita Huber robusta: ignora segmenti spuri inclinati
          const a = Math.abs(sinErr);
          const d = 0.045;
          total += gd.w * (a <= d ? 0.5 * a * a : d * (a - 0.5 * d));
        } else {
          total += gd.w * sinErr * sinErr;
        }
      }
      total += regVH * (v * v + h * h) + 2e-7 * r * r;
      return total;
    };

    let bestV = 0, bestH = 0, bestR = 0;
    let bestC = evalCost(0, 0, 0);

    // Scansione iniziale rapida su griglia grossolana per evitare minimi locali
    const vSeeds = allowVert ? [-45, -20, 0, 20, 45] : [0];
    const hSeeds = allowHoriz ? [-45, -20, 0, 20, 45] : [0];
    const rSeeds = allowRot ? [-10, -4, 0, 4, 10] : [0];
    for (const vs of vSeeds) {
      for (const hs of hSeeds) {
        for (const rs of rSeeds) {
          const c = evalCost(vs, hs, rs);
          if (c < bestC) { bestC = c; bestV = vs; bestH = hs; bestR = rs; }
        }
      }
    }

    // Ottimizzazione coordinate + diagonali multi-scala fino a precisione sub-decimale (< 0.01°)
    const steps = [12, 5, 2, 0.8, 0.3, 0.1, 0.03];
    for (const st of steps) {
      const stR = st * 0.45;
      let improved = true;
      let guard = 0;
      while (improved && guard++ < 14) {
        improved = false;
        const dirs = [];
        if (allowVert) dirs.push([st, 0, 0], [-st, 0, 0]);
        if (allowHoriz) dirs.push([0, st, 0], [0, -st, 0]);
        if (allowRot) dirs.push([0, 0, stR], [0, 0, -stR]);
        if (allowVert && allowRot) dirs.push([st, 0, stR], [st, 0, -stR], [-st, 0, stR], [-st, 0, -stR]);
        if (allowHoriz && allowRot) dirs.push([0, st, stR], [0, st, -stR], [0, -st, stR], [0, -st, -stR]);
        if (allowVert && allowHoriz) dirs.push([st, st, 0], [st, -st, 0], [-st, st, 0], [-st, -st, 0]);
        for (const [dv, dh, dr] of dirs) {
          const nv = Math.max(-maxV, Math.min(maxV, bestV + dv));
          const nh = Math.max(-maxH, Math.min(maxH, bestH + dh));
          const nr = Math.max(-maxR, Math.min(maxR, bestR + dr));
          const c = evalCost(nv, nh, nr);
          if (c < bestC - 1e-12) {
            bestC = c; bestV = nv; bestH = nh; bestR = nr;
            improved = true;
          }
        }
      }
    }

    return {
      vertical: Math.round(bestV),
      horizontal: Math.round(bestH),
      rotate: Math.round(bestR * 10) / 10,
      cost: bestC,
      nV, nH,
    };
  }

  function detectAutoPerspectiveSegments(baseCanvas) {
    if (!baseCanvas || baseCanvas.width < 32 || baseCanvas.height < 32) return [];
    const maxDim = 520;
    const sc = Math.min(1, maxDim / Math.max(baseCanvas.width, baseCanvas.height));
    const W = Math.max(48, Math.round(baseCanvas.width * sc));
    const H = Math.max(48, Math.round(baseCanvas.height * sc));
    const tmp = document.createElement("canvas");
    tmp.width = W; tmp.height = H;
    const ctx = tmp.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(baseCanvas, 0, 0, W, H);
    const rgba = ctx.getImageData(0, 0, W, H).data;
    const gray = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) {
      gray[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
    }

    const bx = Math.max(4, Math.floor(W * 0.04));
    const by = Math.max(4, Math.floor(H * 0.04));
    const mags = new Float32Array(W * H);
    const gxs = new Float32Array(W * H);
    const gys = new Float32Array(W * H);
    const hist = new Uint32Array(256);
    let edgeCandidates = 0;

    for (let y = by; y < H - by; y++) {
      const r0 = (y - 1) * W, r1 = y * W, r2 = (y + 1) * W;
      for (let x = bx; x < W - bx; x++) {
        const gx = -gray[r0 + x - 1] + gray[r0 + x + 1] - 2 * gray[r1 + x - 1] + 2 * gray[r1 + x + 1] - gray[r2 + x - 1] + gray[r2 + x + 1];
        const gy = -gray[r0 + x - 1] - 2 * gray[r0 + x] - gray[r0 + x + 1] + gray[r2 + x - 1] + 2 * gray[r2 + x] + gray[r2 + x + 1];
        const m = Math.hypot(gx, gy);
        const idx = r1 + x;
        mags[idx] = m; gxs[idx] = gx; gys[idx] = gy;
        if (m > 22) {
          hist[Math.min(255, Math.floor(m / 4))]++;
          edgeCandidates++;
        }
      }
    }
    if (edgeCandidates < 60) return [];

    // Soglia adattiva sul top ~10% dei gradienti più forti
    let accCnt = 0;
    const wantCnt = Math.max(120, Math.floor(edgeCandidates * 0.12));
    let thr = 34;
    for (let b = 255; b >= 6; b--) {
      accCnt += hist[b];
      if (accCnt >= wantCnt) { thr = Math.max(26, b * 4); break; }
    }

    const extractLinesForFamily = (isVertFamily) => {
      // Angolo normale alla retta: per linee quasi-verticali theta ∈ [-24°, +24°]; per quasi-orizzontali theta ∈ [66°, 114°]
      const minDeg = isVertFamily ? -24 : 66;
      const maxDeg = isVertFamily ? 24 : 114;
      const nAng = maxDeg - minDeg + 1;
      const diag = Math.ceil(Math.hypot(W, H));
      const rhoStep = 3;
      const nRho = Math.ceil((2 * diag) / rhoStep) + 1;
      const acc = new Float32Array(nAng * nRho);
      const cosT = new Float32Array(nAng), sinT = new Float32Array(nAng);
      for (let a = 0; a < nAng; a++) {
        const rad = ((minDeg + a) * Math.PI) / 180;
        cosT[a] = Math.cos(rad); sinT[a] = Math.sin(rad);
      }

      const pts = [];
      for (let y = by; y < H - by; y++) {
        const row = y * W;
        for (let x = bx; x < W - bx; x++) {
          const idx = row + x;
          const m = mags[idx];
          if (m < thr) continue;
          // Non-maximum suppression locale lungo il gradiente
          let angDeg = (Math.atan2(gys[idx], gxs[idx]) * 180) / Math.PI;
          if (isVertFamily) {
            if (angDeg > 90) angDeg -= 180;
            else if (angDeg < -90) angDeg += 180;
          } else {
            if (angDeg < 0) angDeg += 180;
          }
          if (angDeg < minDeg || angDeg > maxDeg) continue;
          const aBin = Math.round(angDeg) - minDeg;
          const weight = Math.min(4.0, m / thr);
          pts.push(x, y, angDeg, weight);
          for (let da = -1; da <= 1; da++) {
            const ab = aBin + da;
            if (ab < 0 || ab >= nAng) continue;
            const rho = x * cosT[ab] + y * sinT[ab];
            const rb = Math.round((rho + diag) / rhoStep);
            if (rb >= 0 && rb < nRho) acc[ab * nRho + rb] += (da === 0 ? weight : weight * 0.45);
          }
        }
      }

      // Estrae i picchi migliori con NMS spaziale e angolare
      const peaks = [];
      for (let a = 1; a < nAng - 1; a++) {
        const base = a * nRho;
        for (let r = 1; r < nRho - 1; r++) {
          const v = acc[base + r];
          if (v < 18) continue;
          if (v >= acc[base + r - 1] && v >= acc[base + r + 1] && v >= acc[base - nRho + r] && v >= acc[base + nRho + r]) {
            peaks.push({ a, r, v });
          }
        }
      }
      peaks.sort((p, q) => q.v - p.v);

      const selected = [];
      const minSpan = (isVertFamily ? H : W) * 0.11;
      for (const pk of peaks) {
        if (selected.length >= 10) break;
        const deg0 = minDeg + pk.a;
        const rho0 = pk.r * rhoStep - diag;
        // Evita duplicati troppo vicini
        if (selected.some((s) => Math.abs(s.deg0 - deg0) < 4 && Math.abs(s.rho0 - rho0) < 18)) continue;

        const c0 = cosT[pk.a], s0 = sinT[pk.a];
        // Fit PCA preciso su tutti i pixel inlier di questo picco
        let sw = 0, mx = 0, my = 0;
        const inliers = [];
        for (let i = 0; i < pts.length; i += 4) {
          const px = pts[i], py = pts[i + 1], pa = pts[i + 2], pw = pts[i + 3];
          if (Math.abs(pa - deg0) > 6.5) continue;
          if (Math.abs(px * c0 + py * s0 - rho0) <= 2.4) {
            sw += pw; mx += px * pw; my += py * pw;
            inliers.push(px, py, pw);
          }
        }
        if (inliers.length < 36 || sw < 12) continue;
        mx /= sw; my /= sw;
        let sxx = 0, sxy = 0, syy = 0;
        for (let i = 0; i < inliers.length; i += 3) {
          const dx = inliers[i] - mx, dy = inliers[i + 1] - my, pw = inliers[i + 2];
          sxx += pw * dx * dx; sxy += pw * dx * dy; syy += pw * dy * dy;
        }
        // Direzione principale (autovettore maggiore della covarianza)
        const dirAng = 0.5 * Math.atan2(2 * sxy, sxx - syy);
        const ux = Math.cos(dirAng), uy = Math.sin(dirAng);
        let tMin = Infinity, tMax = -Infinity;
        for (let i = 0; i < inliers.length; i += 3) {
          const t = (inliers[i] - mx) * ux + (inliers[i + 1] - my) * uy;
          if (t < tMin) tMin = t;
          if (t > tMax) tMax = t;
        }
        const span = tMax - tMin;
        if (span < minSpan) continue;
        const x1 = (mx + ux * tMin) / W, y1 = (my + uy * tMin) / H;
        const x2 = (mx + ux * tMax) / W, y2 = (my + uy * tMax) / H;
        selected.push({
          deg0, rho0,
          x1: Math.max(0, Math.min(1, x1)), y1: Math.max(0, Math.min(1, y1)),
          x2: Math.max(0, Math.min(1, x2)), y2: Math.max(0, Math.min(1, y2)),
          isVert: isVertFamily,
          w: Math.sqrt(sw) * (span / Math.max(W, H)),
        });
      }
      return selected;
    };

    return [...extractLinesForFamily(true), ...extractLinesForFamily(false)];
  }

  function syncGeoGuideUi() {
    const guides = Array.isArray(dev.settings?.geometry?.guides) ? dev.settings.geometry.guides : [];
    const cntEl = $("#dev-geo-guide-cnt");
    if (cntEl) cntEl.textContent = `${guides.length}/4`;
    $("#dev-geo-guide-btn")?.classList.toggle("active", Boolean(dev.geoGuideMode));
    const hint = $("#dev-geo-guide-hint");
    if (hint) hint.style.display = dev.geoGuideMode ? "block" : "none";
    const asChk = $("#dev-geo-autoscale-chk");
    if (asChk) asChk.checked = dev.settings?.geometry?.autoScale !== false;
  }

  function applyGuidedPerspectiveNow(pushHist = false) {
    if (!dev.settings.geometry) dev.settings.geometry = defaultAdjustSettings().geometry;
    const guides = Array.isArray(dev.settings.geometry.guides) ? dev.settings.geometry.guides : [];
    const aspect = Math.max(0.1, (dev.imgW || 1500) / Math.max(1, dev.imgH || 1000));
    const cAng = Number(dev.settings.crop?.angle || 0);
    if (guides.length < 2) {
      if (guides.length === 0) {
        dev.settings.geometry.vertical = 0;
        dev.settings.geometry.horizontal = 0;
        dev.settings.geometry.rotate = 0;
        dev.settings.geometry.scale = 100;
        dev.settings.geometry.offsetX = 0;
        dev.settings.geometry.offsetY = 0;
      }
      syncControlsFromSettings();
      onSettingsChanged();
      drawHudOverlay();
      return;
    }
    const sol = solvePerspectiveFromGuides(guides, aspect, cAng, { robust: false });
    if (!sol) return;
    dev.settings.geometry.vertical = sol.vertical;
    dev.settings.geometry.horizontal = sol.horizontal;
    dev.settings.geometry.rotate = sol.rotate;
    if (dev.settings.geometry.autoScale !== false) {
      const fit = computeAutoFitScaleAndOffset(dev.settings.geometry, cAng, aspect);
      dev.settings.geometry.scale = fit.scale;
      dev.settings.geometry.offsetX = fit.offsetX;
      dev.settings.geometry.offsetY = fit.offsetY;
    } else {
      dev.settings.geometry.scale = 100;
      dev.settings.geometry.offsetX = 0;
      dev.settings.geometry.offsetY = 0;
    }
    syncControlsFromSettings();
    onSettingsChanged();
    drawHudOverlay();
    if (pushHist) pushHistory(`Prospettiva Guidata (${guides.length} guide)`);
  }

  function runAutoPerspective(mode = "auto") {
    if (!dev.baseCanvas || !dev.currentPath) return;
    const segs = detectAutoPerspectiveSegments(dev.baseCanvas);
    const vSegs = segs.filter((s) => s.isVert);
    const hSegs = segs.filter((s) => !s.isVert);
    if (!segs.length || (mode === "vertical" && vSegs.length < 1) || (mode === "level" && segs.length < 1)) {
      window.BagBridgeAPI?.showToast?.("Nessuna linea prospettica netta rilevata: usa «📐 Linee Guida» manualmente.", 2800);
      return;
    }
    const aspect = Math.max(0.1, (dev.imgW || dev.baseCanvas.width) / Math.max(1, dev.imgH || dev.baseCanvas.height));
    const cAng = Number(dev.settings.crop?.angle || 0);
    const modeOpts = {
      level:    { allowVert: false, allowHoriz: false, allowRot: true,  maxVert: 0,  maxHoriz: 0,  maxRot: 18, robust: true },
      vertical: { allowVert: vSegs.length >= 2, allowHoriz: false, allowRot: true, maxVert: 80, maxHoriz: 0, maxRot: 18, robust: true },
      auto:     { allowVert: vSegs.length >= 2, allowHoriz: hSegs.length >= 2, allowRot: true, maxVert: 68, maxHoriz: 48, maxRot: 18, robust: true, regVH: 3.5e-6 },
      full:     { allowVert: vSegs.length >= 2, allowHoriz: hSegs.length >= 2, allowRot: true, maxVert: 90, maxHoriz: 80, maxRot: 22, robust: true, regVH: 1.2e-6 },
    }[mode] || { allowVert: true, allowHoriz: true, allowRot: true, maxVert: 68, maxHoriz: 48, maxRot: 18, robust: true };

    const useSegs = mode === "vertical" ? vSegs : segs;
    const sol = solvePerspectiveFromGuides(useSegs, aspect, cAng, modeOpts);
    if (!sol) {
      window.BagBridgeAPI?.showToast?.("Impossibile calcolare la prospettiva automatica su questa immagine.", 2400);
      return;
    }
    if (!dev.settings.geometry) dev.settings.geometry = defaultAdjustSettings().geometry;
    dev.settings.geometry.guides = [];
    dev.settings.geometry.vertical = sol.vertical;
    dev.settings.geometry.horizontal = sol.horizontal;
    dev.settings.geometry.rotate = sol.rotate;
    if (dev.settings.geometry.autoScale !== false) {
      const fit = computeAutoFitScaleAndOffset(dev.settings.geometry, cAng, aspect);
      dev.settings.geometry.scale = fit.scale;
      dev.settings.geometry.offsetX = fit.offsetX;
      dev.settings.geometry.offsetY = fit.offsetY;
    } else {
      dev.settings.geometry.scale = 100;
      dev.settings.geometry.offsetX = 0;
      dev.settings.geometry.offsetY = 0;
    }
    syncControlsFromSettings();
    onSettingsChanged();
    drawHudOverlay();
    const lblMap = { auto: "Auto", level: "Livella", vertical: "Verticale", full: "Completa" };
    pushHistory(`Prospettiva ${lblMap[mode] || "Auto"}`);
    window.BagBridgeAPI?.showToast?.(
      `Prospettiva ${lblMap[mode] || "Auto"}: V ${sol.vertical >= 0 ? "+" : ""}${sol.vertical} · O ${sol.horizontal >= 0 ? "+" : ""}${sol.horizontal} · Rot ${sol.rotate.toFixed(1)}° · Scala ${dev.settings.geometry.scale}%`,
      2600
    );
  }

  function hitTestGeoGuide(stageX, stageY) {
    const guides = dev.settings?.geometry?.guides;
    const glC = $("#dev-gl-canvas");
    const stage = $("#dev-canvas-stage");
    if (!Array.isArray(guides) || !guides.length || !glC || !stage) return null;
    const cr = glC.getBoundingClientRect(), sr = stage.getBoundingClientRect();
    if (cr.width < 10 || cr.height < 10) return null;
    const aspect = Math.max(0.1, (dev.imgW || cr.width) / Math.max(1, dev.imgH || cr.height));
    const geo = dev.settings.geometry || {};
    const cAng = Number(dev.settings.crop?.angle || 0);
    const oxBase = cr.left - sr.left, oyBase = cr.top - sr.top;

    // 1. Prima controlla gli estremi A e B (raggio 13px)
    for (let i = 0; i < guides.length; i++) {
      const p1 = geoSrcToOut(guides[i].x1, guides[i].y1, geo, cAng, aspect);
      const p2 = geoSrcToOut(guides[i].x2, guides[i].y2, geo, cAng, aspect);
      if (!p1 || !p2) continue;
      const x1 = oxBase + p1.x * cr.width, y1 = oyBase + p1.y * cr.height;
      const x2 = oxBase + p2.x * cr.width, y2 = oyBase + p2.y * cr.height;
      if (Math.hypot(stageX - x1, stageY - y1) <= 13) return { idx: i, end: "a" };
      if (Math.hypot(stageX - x2, stageY - y2) <= 13) return { idx: i, end: "b" };
    }
    // 2. Poi controlla la distanza dal segmento (raggio 9px)
    for (let i = 0; i < guides.length; i++) {
      const p1 = geoSrcToOut(guides[i].x1, guides[i].y1, geo, cAng, aspect);
      const p2 = geoSrcToOut(guides[i].x2, guides[i].y2, geo, cAng, aspect);
      if (!p1 || !p2) continue;
      const x1 = oxBase + p1.x * cr.width, y1 = oyBase + p1.y * cr.height;
      const x2 = oxBase + p2.x * cr.width, y2 = oyBase + p2.y * cr.height;
      const dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
      if (l2 < 9) continue;
      const t = Math.max(0, Math.min(1, ((stageX - x1) * dx + (stageY - y1) * dy) / l2));
      const d = Math.hypot(stageX - (x1 + t * dx), stageY - (y1 + t * dy));
      if (d <= 9) return { idx: i, end: "line" };
    }
    return null;
  }

  // ============================================================================
  // STRUMENTO PENNA BÉZIER & TRACCIATI VETTORIALI (2048px MASCHERE & SCONTORNI)
  // ============================================================================
  function getVectorPaths() {
    if (!Array.isArray(dev.settings.paths)) dev.settings.paths = [];
    return dev.settings.paths;
  }

  function getActiveVectorPath() {
    const list = getVectorPaths();
    if (!list.length) return null;
    if (dev.activePathId) {
      const f = list.find((p) => p.id === dev.activePathId);
      if (f) return f;
    }
    dev.activePathId = list[0].id;
    return list[0];
  }

  function createNewVectorPath(selectNow = true) {
    const list = getVectorPaths();
    const isIt = window.BagBridgeI18n?.getLang?.() === "it";
    const np = {
      id: uid("path"),
      name: `${isIt ? "Tracciato" : "Path"} ${list.length + 1}`,
      closed: false,
      points: [],
    };
    list.push(np);
    if (selectNow) {
      dev.activePathId = np.id;
      dev.penSelPtIdx = -1;
    }
    renderPathsPanel();
    drawHudOverlay();
    return np;
  }

  function setPenMode(on) {
    dev.penMode = Boolean(on);
    dev.penDrag = null;
    dev.penHover = null;
    if (dev.penMode) {
      dev.zoomToolMode = false;
      dev.cropMode = false;
      dev.geoGuideMode = false;
      dev.wbPickMode = false; dev.cePickMode = false; dev.skinPickMode = false;
      dev.maskTool = "none";
      dev.retouchTool = "off";
      $("#dev-btn-zoom-tool")?.classList.remove("active");
      $("#dev-btn-crop-mode")?.classList.remove("active");
      $("#dev-geo-guide-btn")?.classList.remove("active");
      $("#dev-wb-picker")?.classList.remove("active");
      $("#dev-cpick-btn")?.classList.remove("active");
      $("#dev-skin-picker")?.classList.remove("active");
      $$("[data-mtool]").forEach((b) => b.classList.remove("active"));
      $$("[data-rtool]").forEach((b) => b.classList.toggle("active", b.dataset.rtool === "off"));
      if (!getVectorPaths().length) createNewVectorPath(true);
    }
    $("#dev-pen-toggle")?.classList.toggle("active", dev.penMode);
    $("#dev-pen-quick-btn")?.classList.toggle("active", dev.penMode);
    $("#dev-canvas-stage")?.classList.toggle("pen-tool-active", dev.penMode);
    applyZoomUi();
    renderPathsPanel();
    drawHudOverlay();
  }

  function renderPathsPanel() {
    const listEl = $("#dev-paths-list");
    const cntEl = $("#dev-pen-count");
    const closeBtn = $("#dev-pen-close");
    const paths = getVectorPaths();
    const active = getActiveVectorPath();
    const isIt = window.BagBridgeI18n?.getLang?.() === "it";
    if (cntEl) cntEl.textContent = `${paths.length} ${isIt ? (paths.length === 1 ? "tracciato" : "tracciati") : (paths.length === 1 ? "path" : "paths")}`;
    if (closeBtn) {
      closeBtn.textContent = active?.closed
        ? (isIt ? "◌ Apri" : "◌ Open")
        : (isIt ? "◯ Chiudi" : "◯ Close");
    }
    if (!listEl) return;
    if (!paths.length) {
      listEl.innerHTML = `<div class="dev-path-empty">${isIt ? "Nessun tracciato · Attiva la Penna (P) e clicca sulla foto" : "No paths yet · Enable Pen Tool (P) and click on the photo"}</div>`;
      return;
    }
    listEl.innerHTML = "";
    paths.forEach((p) => {
      const row = document.createElement("div");
      row.className = "dev-path-row" + (active && p.id === active.id ? " active" : "");
      const statusTxt = p.closed ? (isIt ? "Chiuso" : "Closed") : (isIt ? "Aperto" : "Open");
      row.innerHTML = `<span class="dev-path-name">${p.name}</span><span class="dev-path-meta">${(p.points || []).length} pt · ${statusTxt}</span>`;
      row.addEventListener("click", () => {
        dev.activePathId = p.id;
        dev.penSelPtIdx = -1;
        if (!dev.penMode) setPenMode(true);
        else { renderPathsPanel(); drawHudOverlay(); }
      });
      const renBtn = document.createElement("button");
      renBtn.className = "dev-path-act";
      renBtn.textContent = "✎";
      renBtn.title = isIt ? "Rinomina tracciato" : "Rename path";
      renBtn.onclick = (ev) => {
        ev.stopPropagation();
        const nn = window.prompt(isIt ? "Nome tracciato:" : "Path name:", p.name);
        if (nn && nn.trim()) {
          p.name = nn.trim();
          renderPathsPanel();
          scheduleSidecarSave();
        }
      };
      const delBtn = document.createElement("button");
      delBtn.className = "dev-path-act del";
      delBtn.textContent = "✕";
      delBtn.title = isIt ? "Elimina tracciato" : "Delete path";
      delBtn.onclick = (ev) => {
        ev.stopPropagation();
        const arr = getVectorPaths();
        const idx = arr.findIndex((x) => x.id === p.id);
        if (idx >= 0) arr.splice(idx, 1);
        if (dev.activePathId === p.id) dev.activePathId = arr[0]?.id || null;
        dev.penSelPtIdx = -1;
        renderPathsPanel();
        drawHudOverlay();
        scheduleSidecarSave();
        pushHistory(isIt ? `Elimina tracciato: ${p.name}` : `Delete path: ${p.name}`);
      };
      row.appendChild(renBtn);
      row.appendChild(delBtn);
      listEl.appendChild(row);
    });
  }

  function evalCubicPt(p0, p1, t) {
    const mt = 1 - t;
    const mt2 = mt * mt, t2 = t * t;
    const a = mt2 * mt, b = 3 * mt2 * t, c = 3 * mt * t2, d = t2 * t;
    return {
      x: a * p0.x + b * p0.outX + c * p1.inX + d * p1.x,
      y: a * p0.y + b * p0.outY + c * p1.inY + d * p1.y,
    };
  }

  function subdivideCubicAt(p0, p1, t) {
    const lerp = (a, b) => a + (b - a) * t;
    const q0x = lerp(p0.x, p0.outX), q0y = lerp(p0.y, p0.outY);
    const q1x = lerp(p0.outX, p1.inX), q1y = lerp(p0.outY, p1.inY);
    const q2x = lerp(p1.inX, p1.x), q2y = lerp(p1.inY, p1.y);
    const r0x = lerp(q0x, q1x), r0y = lerp(q0y, q1y);
    const r1x = lerp(q1x, q2x), r1y = lerp(q1y, q2y);
    const sx = lerp(r0x, r1x), sy = lerp(r0y, r1y);
    p0.outX = q0x; p0.outY = q0y;
    p1.inX = q2x; p1.inY = q2y;
    return { x: sx, y: sy, inX: r0x, inY: r0y, outX: r1x, outY: r1y, broken: false };
  }

  function penNormToStage(nx, ny, cr, sr) {
    return { x: (cr.left - sr.left) + nx * cr.width, y: (cr.top - sr.top) + ny * cr.height };
  }

  function hitTestPen(stageX, stageY) {
    const path = getActiveVectorPath();
    const glC = $("#dev-gl-canvas");
    const stage = $("#dev-canvas-stage");
    if (!path || !Array.isArray(path.points) || !path.points.length || !glC || !stage) return null;
    const cr = glC.getBoundingClientRect(), sr = stage.getBoundingClientRect();
    if (cr.width < 10 || cr.height < 10) return null;
    const pts = path.points;

    // 1. Controlla prima le maniglie dei nodi (priorità al nodo selezionato o adiacenti)
    for (let i = pts.length - 1; i >= 0; i--) {
      const pt = pts[i];
      const showH = (i === dev.penSelPtIdx || i === pts.length - 1 || Math.abs(i - dev.penSelPtIdx) <= 1);
      if (!showH) continue;
      if (Math.hypot(pt.outX - pt.x, pt.outY - pt.y) > 1e-4) {
        const s = penNormToStage(pt.outX, pt.outY, cr, sr);
        if (Math.hypot(stageX - s.x, stageY - s.y) <= 10) return { type: "out", idx: i };
      }
      if (Math.hypot(pt.inX - pt.x, pt.inY - pt.y) > 1e-4) {
        const s = penNormToStage(pt.inX, pt.inY, cr, sr);
        if (Math.hypot(stageX - s.x, stageY - s.y) <= 10) return { type: "in", idx: i };
      }
    }

    // 2. Controlla i punti di ancoraggio (priorità al punto 0 per chiusura rapida!)
    if (!path.closed && pts.length >= 3) {
      const s0 = penNormToStage(pts[0].x, pts[0].y, cr, sr);
      if (Math.hypot(stageX - s0.x, stageY - s0.y) <= 12) return { type: "anchor", idx: 0, isCloseSnap: true };
    }
    for (let i = pts.length - 1; i >= 0; i--) {
      const s = penNormToStage(pts[i].x, pts[i].y, cr, sr);
      if (Math.hypot(stageX - s.x, stageY - s.y) <= 10) return { type: "anchor", idx: i };
    }

    // 3. Controlla i segmenti Bézier (per inserire nuovi nodi lungo la curva!)
    const segCount = path.closed ? pts.length : pts.length - 1;
    let bestSeg = null;
    for (let i = 0; i < segCount; i++) {
      const p0 = pts[i], p1 = pts[(i + 1) % pts.length];
      for (let step = 1; step < 24; step++) {
        const t = step / 24;
        const ep = evalCubicPt(p0, p1, t);
        const s = penNormToStage(ep.x, ep.y, cr, sr);
        const d = Math.hypot(stageX - s.x, stageY - s.y);
        if (d <= 8 && (!bestSeg || d < bestSeg.dist)) {
          bestSeg = { type: "curve", idx: i, t, dist: d };
        }
      }
    }
    return bestSeg;
  }

  function strokeVectorPathOnCtx(ctx, path, mapX, mapY) {
    const pts = path?.points || [];
    if (pts.length < 2) return;
    ctx.beginPath();
    ctx.moveTo(mapX(pts[0].x), mapY(pts[0].y));
    const segCount = path.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < segCount; i++) {
      const p0 = pts[i], p1 = pts[(i + 1) % pts.length];
      ctx.bezierCurveTo(
        mapX(p0.outX), mapY(p0.outY),
        mapX(p1.inX), mapY(p1.inY),
        mapX(p1.x), mapY(p1.y)
      );
    }
    if (path.closed) ctx.closePath();
  }

  function drawPenHud(g, W, H) {
    const glC = $("#dev-gl-canvas");
    const stage = $("#dev-canvas-stage");
    if (!glC || !stage) return;
    const cr = glC.getBoundingClientRect(), sr = stage.getBoundingClientRect();
    if (cr.width < 10 || cr.height < 10) return;
    const ox = cr.left - sr.left, oy = cr.top - sr.top;
    const mapX = (nx) => ox + nx * cr.width;
    const mapY = (ny) => oy + ny * cr.height;

    const paths = getVectorPaths();
    const active = getActiveVectorPath();

    // 1. Tracciati inattivi (discreti tratteggiati)
    paths.forEach((p) => {
      if (active && p.id === active.id) return;
      if ((p.points || []).length < 2) return;
      g.save();
      g.strokeStyle = "rgba(148, 163, 184, 0.55)";
      g.lineWidth = 1.2;
      g.setLineDash([4, 4]);
      strokeVectorPathOnCtx(g, p, mapX, mapY);
      g.stroke();
      g.restore();
    });

    if (!active) return;
    const pts = active.points || [];

    // 2. Curva principale attiva (alone scuro + ciano brillante ad alto contrasto)
    if (pts.length >= 2) {
      g.save();
      g.strokeStyle = "rgba(0, 0, 0, 0.78)";
      g.lineWidth = 3.2;
      strokeVectorPathOnCtx(g, active, mapX, mapY);
      g.stroke();
      g.strokeStyle = "#38BDF8";
      g.lineWidth = 1.7;
      strokeVectorPathOnCtx(g, active, mapX, mapY);
      g.stroke();
      if (active.closed) {
        g.fillStyle = "rgba(56, 189, 248, 0.09)";
        g.fill();
      }
      g.restore();
    }

    // 3. Anteprima rubber-band verso il cursore se il tracciato è aperto
    if (!active.closed && pts.length >= 1 && dev.hudMouse && !dev.penDrag && !dev.spaceDown) {
      const last = pts[pts.length - 1];
      const lx = mapX(last.x), ly = mapY(last.y);
      const lox = mapX(last.outX), loy = mapY(last.outY);
      const snapClose = dev.penHover?.isCloseSnap && pts.length >= 3;
      const tx = snapClose ? mapX(pts[0].x) : dev.hudMouse.x;
      const ty = snapClose ? mapY(pts[0].y) : dev.hudMouse.y;
      g.save();
      g.strokeStyle = snapClose ? "rgba(16, 185, 129, 0.85)" : "rgba(56, 189, 248, 0.55)";
      g.lineWidth = 1.25;
      g.setLineDash([5, 4]);
      g.beginPath();
      g.moveTo(lx, ly);
      g.bezierCurveTo(lox, loy, tx, ty, tx, ty);
      g.stroke();
      g.restore();
    }

    // 4. Maniglie tangenti Bézier & punti di ancoraggio
    pts.forEach((pt, idx) => {
      const ax = mapX(pt.x), ay = mapY(pt.y);
      const isSel = idx === dev.penSelPtIdx;
      const isHov = dev.penHover?.type === "anchor" && dev.penHover.idx === idx;
      const showHandles = isSel || idx === pts.length - 1 || (dev.penSelPtIdx >= 0 && Math.abs(idx - dev.penSelPtIdx) <= 1);

      if (showHandles) {
        [["in", pt.inX, pt.inY], ["out", pt.outX, pt.outY]].forEach(([kind, hxN, hyN]) => {
          if (Math.hypot(hxN - pt.x, hyN - pt.y) < 1e-4) return;
          const hx = mapX(hxN), hy = mapY(hyN);
          const hot = (dev.penDrag?.type === kind && dev.penDrag.idx === idx) || (dev.penHover?.type === kind && dev.penHover.idx === idx);
          g.save();
          g.strokeStyle = "rgba(0, 0, 0, 0.72)"; g.lineWidth = 2.4;
          g.beginPath(); g.moveTo(ax, ay); g.lineTo(hx, hy); g.stroke();
          g.strokeStyle = pt.broken ? "#F59E0B" : "#38BDF8"; g.lineWidth = 1.25;
          g.beginPath(); g.moveTo(ax, ay); g.lineTo(hx, hy); g.stroke();
          g.fillStyle = hot ? "#FFFFFF" : (pt.broken ? "#F59E0B" : "#38BDF8");
          g.strokeStyle = "#0F172A"; g.lineWidth = 1.5;
          g.beginPath(); g.arc(hx, hy, hot ? 4.8 : 3.8, 0, Math.PI * 2); g.fill(); g.stroke();
          g.restore();
        });
      }

      // Nodo quadrato stile studio (verde sul punto 0 se pronto a chiudere!)
      const isCloseHot = !active.closed && pts.length >= 3 && idx === 0 && dev.penHover?.isCloseSnap;
      g.save();
      if (isCloseHot) {
        g.strokeStyle = "#10B981"; g.lineWidth = 2.2;
        g.beginPath(); g.arc(ax, ay, 10, 0, Math.PI * 2); g.stroke();
      }
      const r = (isSel || isHov || isCloseHot) ? 4.8 : 3.8;
      g.fillStyle = isCloseHot ? "#10B981" : (isSel ? "#38BDF8" : "#FFFFFF");
      g.strokeStyle = isSel ? "#FFFFFF" : "#0F172A";
      g.lineWidth = 1.6;
      g.fillRect(ax - r, ay - r, r * 2, r * 2);
      g.strokeRect(ax - r, ay - r, r * 2, r * 2);
      g.restore();
    });

    // 5. Segnaposto punto su curva quando passi sopra un segmento per aggiungere un nodo
    if (dev.penHover?.type === "curve" && !dev.penDrag && pts.length >= 2) {
      const p0 = pts[dev.penHover.idx], p1 = pts[(dev.penHover.idx + 1) % pts.length];
      if (p0 && p1) {
        const ep = evalCubicPt(p0, p1, dev.penHover.t);
        const sx = mapX(ep.x), sy = mapY(ep.y);
        g.save();
        g.fillStyle = "#10B981"; g.strokeStyle = "#FFFFFF"; g.lineWidth = 1.5;
        g.beginPath(); g.arc(sx, sy, 4.5, 0, Math.PI * 2); g.fill(); g.stroke();
        g.restore();
      }
    }

    // 6. Lente d'ingrandimento 4x di precisione mentre trascini un ancoraggio o una maniglia!
    if (dev.penDrag && dev.hudMouse && glC.width > 10 && glC.height > 10) {
      const mx = dev.hudMouse.x, my = dev.hudMouse.y;
      const u = (mx - ox) / cr.width, v = (my - oy) / cr.height;
      if (u >= -0.05 && u <= 1.05 && v >= -0.05 && v <= 1.05) {
        const lr = 54;
        let lx = mx + lr + 24, ly = my - lr - 18;
        if (lx + lr + 8 > W) lx = mx - lr - 24;
        if (ly - lr < 8) ly = my + lr + 22;
        lx = Math.max(lr + 8, Math.min(W - lr - 8, lx));
        ly = Math.max(lr + 8, Math.min(H - lr - 8, ly));
        const zoom = 4.0;
        const patchW = (lr * 2) / zoom * (glC.width / cr.width);
        const patchH = (lr * 2) / zoom * (glC.height / cr.height);
        const sx = u * glC.width - patchW * 0.5;
        const sy = v * glC.height - patchH * 0.5;
        g.save();
        g.beginPath(); g.arc(lx, ly, lr, 0, Math.PI * 2); g.closePath();
        g.fillStyle = "#0A0A0D"; g.fill();
        g.clip();
        try {
          g.imageSmoothingEnabled = false;
          g.drawImage(glC, sx, sy, patchW, patchH, lx - lr, ly - lr, lr * 2, lr * 2);
        } catch (_) {}
        g.strokeStyle = "rgba(0,0,0,0.75)"; g.lineWidth = 2.4;
        g.beginPath(); g.moveTo(lx - lr, ly); g.lineTo(lx + lr, ly); g.moveTo(lx, ly - lr); g.lineTo(lx, ly + lr); g.stroke();
        g.strokeStyle = "#38BDF8"; g.lineWidth = 1.2;
        g.beginPath(); g.moveTo(lx - lr, ly); g.lineTo(lx + lr, ly); g.moveTo(lx, ly - lr); g.lineTo(lx, ly + lr); g.stroke();
        g.restore();
        g.save();
        g.strokeStyle = "#38BDF8"; g.lineWidth = 2.2;
        g.beginPath(); g.arc(lx, ly, lr, 0, Math.PI * 2); g.stroke();
        g.restore();
      }
    }
  }

  function applyActivePathToMask(withRgbRefine = false) {
    const path = getActiveVectorPath();
    const isIt = window.BagBridgeI18n?.getLang?.() === "it";
    if (!path || (path.points || []).length < 3) {
      window.BagBridgeAPI?.showToast?.(
        isIt ? "Disegna almeno 3 punti con la Penna per creare una maschera!" : "Draw at least 3 points with the Pen Tool to create a mask!",
        2600
      );
      return;
    }
    if (!path.closed) {
      path.closed = true;
      renderPathsPanel();
    }

    const featherPx = Math.max(0, Math.min(60, Number($("#dev-pen-feather")?.value ?? 1.5)));
    const mode = $("#dev-pen-mask-op")?.value || "replace";
    const invert = Boolean($("#dev-pen-invert")?.checked);

    // Se nessun livello è attivo, crea automaticamente un nuovo livello di regolazione dedicato al tracciato!
    if (!dev.activeLayerId) {
      addLayer("adjust", `${isIt ? "Tracciato" : "Path"} · ${path.name}`, false);
    }
    const targetLid = dev.activeLayerId;
    if (!targetLid) return;

    // 1. Rasterizza la curva Bézier a piena risoluzione 2048x2048 con anti-aliasing sub-pixel
    const rawC = document.createElement("canvas");
    rawC.width = MASK_RES; rawC.height = MASK_RES;
    const rg = rawC.getContext("2d", { willReadFrequently: true });
    rg.fillStyle = invert ? "#FFFFFF" : "#000000";
    rg.fillRect(0, 0, MASK_RES, MASK_RES);
    rg.fillStyle = invert ? "#000000" : "#FFFFFF";
    rg.imageSmoothingEnabled = true;
    strokeVectorPathOnCtx(rg, path, (nx) => nx * MASK_RES, (ny) => ny * MASK_RES);
    rg.fill("nonzero");

    // 2. Eventuale sfumatura calibrata in pixel su 2048px
    let shapeC = rawC;
    if (featherPx > 0.05) {
      shapeC = document.createElement("canvas");
      shapeC.width = MASK_RES; shapeC.height = MASK_RES;
      const fg = shapeC.getContext("2d", { willReadFrequently: true });
      fg.fillStyle = invert ? "#FFFFFF" : "#000000";
      fg.fillRect(0, 0, MASK_RES, MASK_RES);
      fg.filter = `blur(${(featherPx * 1.4).toFixed(2)}px)`;
      fg.drawImage(rawC, 0, 0, MASK_RES, MASK_RES);
    }

    // 3. Opzionale: RGB Trimap Auto-Refine 2048px sui bordi della foto
    if (withRgbRefine && dev.baseCanvas) {
      applyTrimapAutoRefine(shapeC, shapeC, dev.baseCanvas, { bandRadius: 6, radius: 10, contrast: 76 });
    }

    // 4. Compositing esatto pixel-per-pixel sulla maschera 2048x2048 del livello attivo
    const mc = ensureLayerMaskCanvas(targetLid);
    const mg = mc.getContext("2d", { willReadFrequently: true });
    if (mode === "replace") {
      mg.clearRect(0, 0, MASK_RES, MASK_RES);
      mg.drawImage(shapeC, 0, 0, MASK_RES, MASK_RES);
    } else {
      const dstImg = mg.getImageData(0, 0, MASK_RES, MASK_RES);
      const srcData = shapeC.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, MASK_RES, MASK_RES).data;
      const dd = dstImg.data;
      for (let i = 0; i < dd.length; i += 4) {
        const a = dd[i], b = srcData[i];
        let v = a;
        if (mode === "add") v = a > b ? a : b;
        else if (mode === "subtract") v = Math.max(0, a - b);
        else if (mode === "intersect") v = a < b ? a : b;
        dd[i] = v; dd[i + 1] = v; dd[i + 2] = v; dd[i + 3] = 255;
      }
      mg.putImageData(dstImg, 0, 0);
    }

    dev.refineBaseSnapshot = null;
    if (!dev.showMaskOverlay) {
      dev.showMaskOverlay = true;
      $("#dev-btn-mask-ov")?.classList.add("active");
    }
    renderLayersPanel();
    scheduleRender(true);
    saveLayerMaskToDisk(targetLid);
    scheduleSidecarSave();
    pushHistory(withRgbRefine ? `Maschera Penna + RGB (${path.name})` : `Maschera Penna (${path.name})`);
    window.BagBridgeAPI?.showToast?.(
      isIt ? `Maschera 2048px creata da «${path.name}» (premi M per nascondere l'overlay rosso)` : `2048px mask created from "${path.name}" (press M to toggle red overlay)`,
      2800
    );
  }

  // ============================================================================
  // CURVE LUMA & RGB + 3 RUOTE COLORE
  // ============================================================================
  const CURVE_CHANNELS = {
    lumaCurve: { label: "Luma", color: "#38BDF8", ring: "#0EA5E9" },
    rgbCurve:  { label: "RGB",  color: "#E4E4E7", ring: "#A1A1AA" },
    rCurve:    { label: "R",    color: "#EF4444", ring: "#DC2626" },
    gCurve:    { label: "G",    color: "#22C55E", ring: "#16A34A" },
    bCurve:    { label: "B",    color: "#3B82F6", ring: "#2563EB" },
  };

  function isIdentityCurve(pts) {
    if (!Array.isArray(pts) || pts.length < 2) return true;
    if (Math.abs(pts[0][0]) > 0.002 || Math.abs(pts[pts.length - 1][0] - 1) > 0.002) return false;
    return pts.every((p) => Math.abs(p[0] - p[1]) <= 0.002);
  }

  function getCurvePoints(s, chan = dev.activeCurveChannel) {
    if (!Array.isArray(s[chan]) || s[chan].length < 2) {
      s[chan] = [[0, 0], [1, 1]];
    } else if (s[chan].length > 2 && isIdentityCurve(s[chan])) {
      // Semplifica vecchie curve neutre con 3 punti pre-vincolati in curva libera a 2 estremi
      s[chan] = [[0, 0], [1, 1]];
    }
    return s[chan];
  }

  function isCurveModified(pts) {
    if (!Array.isArray(pts) || pts.length < 2) return false;
    if (pts[0][0] > 0.005 || pts[pts.length - 1][0] < 0.995) return true;
    return pts.some((p) => Math.abs(p[0] - p[1]) > 0.005);
  }

  function drawLumaCurveEditor() {
    const c = $("#dev-luma-curve");
    if (!c) return;
    const s = getActiveTargetSettings();
    const activeChan = dev.activeCurveChannel || "lumaCurve";
    const meta = CURVE_CHANNELS[activeChan] || CURVE_CHANNELS.lumaCurve;
    const ctx = c.getContext("2d");
    const W = c.width, H = c.height;
    ctx.fillStyle = "#050507"; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "rgba(255,255,255,0.08)"; ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      ctx.beginPath(); ctx.moveTo((W * i) / 4, 0); ctx.lineTo((W * i) / 4, H); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, (H * i) / 4); ctx.lineTo(W, (H * i) / 4); ctx.stroke();
    }
    ctx.strokeStyle = "rgba(255,255,255,0.16)";
    ctx.beginPath(); ctx.moveTo(0, H); ctx.lineTo(W, 0); ctx.stroke();

    // Aggiorna i pallini "modified" sulle schede curve e disegna le curve fantasma degli altri canali modificati
    Object.keys(CURVE_CHANNELS).forEach((ch) => {
      const pts = getCurvePoints(s, ch);
      const mod = isCurveModified(pts);
      const tabBtn = $(`.dev-curve-tab[data-cchan="${ch}"]`);
      if (tabBtn) {
        tabBtn.classList.toggle("active", ch === activeChan);
        tabBtn.classList.toggle("modified", mod);
      }
      if (ch !== activeChan && mod) {
        const gLut = evalCurve1D(pts);
        ctx.save();
        ctx.globalAlpha = 0.36;
        ctx.strokeStyle = CURVE_CHANNELS[ch].color;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        for (let i = 0; i < 256; i++) {
          const x = (i / 255) * W, y = H - (gLut[i] / 255) * H;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.restore();
      }
    });

    const activePts = getCurvePoints(s, activeChan);
    const previewPts = (dev.curveDragOutIdx > 0 && dev.curveDragOutIdx < activePts.length - 1)
      ? activePts.filter((_, i) => i !== dev.curveDragOutIdx)
      : activePts;
    const lut = evalCurve1D(previewPts);
    ctx.strokeStyle = meta.color; ctx.lineWidth = 2; ctx.beginPath();
    for (let i = 0; i < 256; i++) {
      const x = (i / 255) * W, y = H - (lut[i] / 255) * H;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();

    activePts.forEach((pt, idx) => {
      const px = pt[0] * W, py = H - pt[1] * H;
      const isDropping = idx === dev.curveDragOutIdx;
      const isSel = idx === dev.curveSelIdx;
      const isHov = idx === dev.curveHoverIdx;
      if ((isSel || isHov) && !isDropping) {
        ctx.save();
        ctx.strokeStyle = meta.color;
        ctx.globalAlpha = 0.42;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(px, py, 7.2, 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
      }
      ctx.save();
      if (isDropping) {
        ctx.globalAlpha = 0.45;
        ctx.fillStyle = "#EF4444";
        ctx.strokeStyle = "#FCA5A5";
      } else {
        ctx.fillStyle = isSel ? meta.color : "#FFFFFF";
        ctx.strokeStyle = isSel ? "#FFFFFF" : meta.ring;
      }
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(px, py, (isSel || isHov) ? 4.8 : 4.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    });

    const infoIdx = dev.curveHoverIdx >= 0 ? dev.curveHoverIdx : dev.curveSelIdx;
    if (infoIdx >= 0 && infoIdx < activePts.length) {
      const p = activePts[infoIdx];
      const txt = dev.curveDragOutIdx === infoIdx
        ? "Rilascia per rimuovere"
        : `In ${Math.round(p[0] * 255)} · Out ${Math.round(p[1] * 255)}`;
      ctx.save();
      ctx.font = "10px -apple-system, BlinkMacSystemFont, sans-serif";
      ctx.fillStyle = dev.curveDragOutIdx === infoIdx ? "rgba(248,113,113,0.92)" : "rgba(228,228,231,0.72)";
      ctx.textAlign = "right";
      ctx.fillText(txt, W - 6, H - 6);
      ctx.restore();
    }
  }

  function initLumaCurveInteraction() {
    const c = $("#dev-luma-curve");
    if (!c) return;
    let dragIdx = -1;
    let dragMoved = false;
    const getPos = (e) => {
      const r = c.getBoundingClientRect();
      const rawX = (e.clientX - r.left) / r.width;
      const rawY = 1 - (e.clientY - r.top) / r.height;
      const outside = (e.clientX < r.left - 24 || e.clientX > r.right + 24 || e.clientY < r.top - 24 || e.clientY > r.bottom + 24);
      return [Math.max(0, Math.min(1, rawX)), Math.max(0, Math.min(1, rawY)), outside];
    };
    const findHit = (pts, nx, ny, tol = 0.068) => {
      let best = -1, bestD = tol;
      for (let i = 0; i < pts.length; i++) {
        const d = Math.hypot(pts[i][0] - nx, pts[i][1] - ny);
        if (d < bestD) { bestD = d; best = i; }
      }
      return best;
    };

    document.addEventListener("mousedown", (e) => {
      if (!e.target?.closest?.("#dev-luma-curve") && dev.curveSelIdx >= 0) {
        dev.curveSelIdx = -1;
        drawLumaCurveEditor();
      }
    });

    c.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const s = getActiveTargetSettings();
      const [nx, ny] = getPos(e);
      const pts = getCurvePoints(s);
      const hit = findHit(pts, nx, ny, 0.08);
      if (hit > 0 && hit < pts.length - 1) {
        pts.splice(hit, 1);
        dev.curveSelIdx = -1; dev.curveHoverIdx = -1;
        drawLumaCurveEditor(); onSettingsChanged();
        pushHistory(`Curva ${CURVE_CHANNELS[dev.activeCurveChannel]?.label || "Luma"}`);
      } else if (hit === 0) {
        pts[0] = [0, 0];
        drawLumaCurveEditor(); onSettingsChanged();
        pushHistory(`Curva ${CURVE_CHANNELS[dev.activeCurveChannel]?.label || "Luma"}`);
      } else if (hit === pts.length - 1) {
        pts[hit] = [1, 1];
        drawLumaCurveEditor(); onSettingsChanged();
        pushHistory(`Curva ${CURVE_CHANNELS[dev.activeCurveChannel]?.label || "Luma"}`);
      }
    });

    c.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      const s = getActiveTargetSettings();
      const [nx, ny] = getPos(e);
      const pts = getCurvePoints(s);
      const hit = findHit(pts, nx, ny, 0.068);
      dragMoved = false;
      dev.curveDragOutIdx = -1;
      if (hit >= 0) {
        dragIdx = hit;
        dev.curveSelIdx = hit;
        drawLumaCurveEditor();
      } else if (pts.length < 16) {
        // Curva completamente libera: clicca o trascina ovunque per aggiungere un nuovo punto di controllo!
        const minX = pts[0][0] + 0.015;
        const maxX = pts[pts.length - 1][0] - 0.015;
        const cx = Math.max(minX, Math.min(maxX, nx));
        pts.push([cx, ny]);
        pts.sort((a, b) => a[0] - b[0]);
        dragIdx = pts.findIndex((p) => p[0] === cx && p[1] === ny);
        dev.curveSelIdx = dragIdx;
        dragMoved = true;
        drawLumaCurveEditor(); onSettingsChanged();
      }
    });

    c.addEventListener("mousemove", (e) => {
      if (dragIdx >= 0) return;
      const s = getActiveTargetSettings();
      const [nx, ny] = getPos(e);
      const pts = getCurvePoints(s);
      const hit = findHit(pts, nx, ny, 0.068);
      if (hit !== dev.curveHoverIdx) {
        dev.curveHoverIdx = hit;
        c.style.cursor = hit >= 0 ? "grab" : "crosshair";
        drawLumaCurveEditor();
      }
    });

    c.addEventListener("mouseleave", () => {
      if (dragIdx < 0 && dev.curveHoverIdx >= 0) {
        dev.curveHoverIdx = -1;
        drawLumaCurveEditor();
      }
    });

    window.addEventListener("mousemove", (e) => {
      if (dragIdx < 0) return;
      const s = getActiveTargetSettings();
      const [nx, ny, outside] = getPos(e);
      const pts = getCurvePoints(s);
      dragMoved = true;
      if (dragIdx === 0) {
        const maxX = Math.max(0, (pts[1]?.[0] ?? 1) - 0.02);
        const sx = nx < 0.025 ? 0 : Math.min(maxX, nx);
        const sy = ny < 0.025 ? 0 : ny;
        pts[0] = [sx, sy];
        dev.curveDragOutIdx = -1;
      } else if (dragIdx === pts.length - 1) {
        const minX = Math.min(1, (pts[dragIdx - 1]?.[0] ?? 0) + 0.02);
        const sx = nx > 0.975 ? 1 : Math.max(minX, nx);
        const sy = ny > 0.975 ? 1 : ny;
        pts[dragIdx] = [sx, sy];
        dev.curveDragOutIdx = -1;
      } else {
        if (outside) {
          dev.curveDragOutIdx = dragIdx;
        } else {
          dev.curveDragOutIdx = -1;
          const minX = pts[dragIdx - 1][0] + 0.012;
          const maxX = pts[dragIdx + 1][0] - 0.012;
          pts[dragIdx] = [Math.max(minX, Math.min(maxX, nx)), ny];
        }
      }
      dev.curveSelIdx = dragIdx;
      dev.curveHoverIdx = dragIdx;
      drawLumaCurveEditor();
      if (dev.curveDragOutIdx < 0) onSettingsChanged();
    });

    window.addEventListener("mouseup", () => {
      if (dragIdx < 0) return;
      const s = getActiveTargetSettings();
      const pts = getCurvePoints(s);
      if (dev.curveDragOutIdx > 0 && dev.curveDragOutIdx < pts.length - 1) {
        pts.splice(dev.curveDragOutIdx, 1);
        dev.curveSelIdx = -1;
        dev.curveHoverIdx = -1;
        dev.curveDragOutIdx = -1;
        dragIdx = -1;
        drawLumaCurveEditor(); onSettingsChanged();
        pushHistory(`Curva ${CURVE_CHANNELS[dev.activeCurveChannel]?.label || "Luma"}`);
        return;
      }
      dev.curveDragOutIdx = -1;
      dragIdx = -1;
      if (dragMoved) {
        const lbl = CURVE_CHANNELS[dev.activeCurveChannel]?.label || "Luma";
        pushHistory(`Curva ${lbl}`);
      }
    });

    c.addEventListener("dblclick", (e) => {
      const s = getActiveTargetSettings();
      const [nx, ny] = getPos(e);
      const pts = getCurvePoints(s);
      const hit = findHit(pts, nx, ny, 0.08);
      if (hit > 0 && hit < pts.length - 1) {
        pts.splice(hit, 1);
        dev.curveSelIdx = -1; dev.curveHoverIdx = -1;
        drawLumaCurveEditor(); onSettingsChanged();
        pushHistory(`Curva ${CURVE_CHANNELS[dev.activeCurveChannel]?.label || "Luma"}`);
      } else if (hit === 0) {
        pts[0] = [0, 0];
        drawLumaCurveEditor(); onSettingsChanged();
        pushHistory(`Curva ${CURVE_CHANNELS[dev.activeCurveChannel]?.label || "Luma"}`);
      } else if (hit === pts.length - 1) {
        pts[hit] = [1, 1];
        drawLumaCurveEditor(); onSettingsChanged();
        pushHistory(`Curva ${CURVE_CHANNELS[dev.activeCurveChannel]?.label || "Luma"}`);
      }
    });

    window.addEventListener("keydown", (e) => {
      if (dev.workspace !== "develop") return;
      if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.tagName === "SELECT")) return;
      if ((e.key === "Backspace" || e.key === "Delete") && dev.curveSelIdx > 0) {
        const s = getActiveTargetSettings();
        const pts = getCurvePoints(s);
        if (dev.curveSelIdx < pts.length - 1) {
          e.preventDefault();
          pts.splice(dev.curveSelIdx, 1);
          dev.curveSelIdx = -1; dev.curveHoverIdx = -1;
          drawLumaCurveEditor(); onSettingsChanged();
          pushHistory(`Curva ${CURVE_CHANNELS[dev.activeCurveChannel]?.label || "Luma"}`);
        }
      }
    });
  }

  function drawColorWheel(canvas, wheelObj) {
    const ctx = canvas.getContext("2d");
    const W = canvas.width, H = canvas.height, cx = W / 2, cy = H / 2, R = W / 2 - 4;
    ctx.clearRect(0, 0, W, H);
    for (let deg = 0; deg < 360; deg += 3) {
      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, R);
      grad.addColorStop(0, "#232329"); grad.addColorStop(1, `hsl(${deg}, 80%, 52%)`);
      ctx.fillStyle = grad; ctx.beginPath(); ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, R, ((deg - 2) * Math.PI) / 180, ((deg + 3) * Math.PI) / 180);
      ctx.closePath(); ctx.fill();
    }
    ctx.strokeStyle = "rgba(255,255,255,0.18)"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
    const ang = Number(wheelObj?.h || 0) * Math.PI * 2;
    const rad = Math.max(0, Math.min(1, Number(wheelObj?.s || 0))) * R;
    ctx.fillStyle = "#FFFFFF"; ctx.strokeStyle = "#111"; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.arc(cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad, 4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }

  function initColorWheels() {
    $$(".dev-wheel-canvas").forEach((canvas) => {
      const key = canvas.dataset.wheel;
      let dragging = false;
      const updateFromEvent = (e) => {
        const s = getActiveTargetSettings();
        const r = canvas.getBoundingClientRect();
        const cx = r.width / 2, cy = r.height / 2, R = r.width / 2 - 4;
        const dx = e.clientX - r.left - cx, dy = e.clientY - r.top - cy;
        let h = Math.atan2(dy, dx) / (Math.PI * 2); if (h < 0) h += 1;
        s.colorBalance[key].h = h;
        s.colorBalance[key].s = Math.min(1, Math.hypot(dx, dy) / R);
        drawColorWheel(canvas, s.colorBalance[key]);
        onSettingsChanged();
      };
      canvas.addEventListener("mousedown", (e) => { dragging = true; updateFromEvent(e); });
      window.addEventListener("mousemove", (e) => { if (dragging) updateFromEvent(e); });
      window.addEventListener("mouseup", () => { if (dragging) { dragging = false; pushHistory(`Bilanciamento ${key}`); } });
      canvas.addEventListener("dblclick", () => {
        const s = getActiveTargetSettings();
        s.colorBalance[key] = { h: 0, s: 0, l: 0 };
        const li = $(`[data-wheel-luma="${key}"]`); if (li) li.value = "0";
        drawColorWheel(canvas, s.colorBalance[key]); onSettingsChanged(); pushHistory(`Reset ${key}`);
      });
    });
    $$(".dev-wheel-luma").forEach((inp) => {
      const key = inp.dataset.wheelLuma;
      inp.addEventListener("input", () => { getActiveTargetSettings().colorBalance[key].l = Number(inp.value); onSettingsChanged(); });
      inp.addEventListener("change", () => pushHistory(`Luminosità ${key}`));
      inp.addEventListener("dblclick", () => { inp.value = "0"; getActiveTargetSettings().colorBalance[key].l = 0; onSettingsChanged(); pushHistory(`Reset ${key}`); });
    });
  }

  // ============================================================================
  // SYNC CONTROLLI UI <-> TARGET ATTIVO (SFONDO O LIVELLO SELEZIONATO)
  // ============================================================================
  function syncControlsFromSettings() {
    const s = getActiveTargetSettings();
    const root = dev.settings;

    const fc = $("#dev-film-curve"); if (fc) fc.value = root.filmCurve || "sigmoid";
    const cpCfg = root.cameraProfile || { auto: true, profile: "auto", strength: 100 };
    const camAuto = $("#dev-cam-auto"); if (camAuto) camAuto.checked = cpCfg.auto !== false;
    const camSel = $("#dev-cam-profile"); if (camSel) camSel.value = cpCfg.profile || "auto";
    const camStrEl = $("#dev-cam-strength");
    if (camStrEl) {
      const sv = Math.round(Number(cpCfg.strength ?? 100));
      camStrEl.value = String(sv);
      if ($("#dev-cam-strength-v")) $("#dev-cam-strength-v").textContent = String(sv);
    }
    const camBadge = $("#dev-cam-match-badge");
    const camSrcTag = $("#dev-cam-source-tag");
    if (camBadge || camSrcTag) {
      const cm = dev.cameraProfileMatch;
      let resolvedId = cpCfg.profile || "auto";
      if (resolvedId === "auto") resolvedId = (cpCfg.auto !== false && cm?.profileId) ? cm.profileId : "none";
      const profObj = CAMERA_PROFILES[resolvedId] || null;
      if (camBadge) {
        const lbl = profObj ? profObj.name : "Neutro";
        camBadge.textContent = lbl.length > 22 ? lbl.slice(0, 20) + "…" : lbl;
        camBadge.title = profObj ? `Profilo attivo: ${profObj.name}` : "Nessun profilo fotocamera applicato";
      }
      if (camSrcTag) {
        if (cm?.source === "makernote") {
          camSrcTag.textContent = `RAW: ${cm.detectedName}`;
          camSrcTag.title = `Letto dai MakerNotes nativi del file: ${cm.detectedName}`;
        } else if (cm?.source === "exif_camera") {
          camSrcTag.textContent = `EXIF: ${cm.brand}`;
          camSrcTag.title = `Profilo abbinato dalla fotocamera EXIF (${cm.detectedName})`;
        } else {
          camSrcTag.textContent = "Manuale";
          camSrcTag.title = "Nessun MakerNote fotocamera rilevato";
        }
      }
    }
    $$("[data-dkey]").forEach((inp) => {
      const k = inp.dataset.dkey, val = Number(s[k] || 0);
      inp.value = String(val);
      const out = $(`[data-dval="${k}"]`);
      if (out) out.textContent = k === "exposure" ? val.toFixed(2) : String(Math.round(val));
    });
    const dn = s.denoise || defaultAdjustSettings().denoise;
    $$("[data-ddenoise]").forEach((inp) => {
      const k = inp.dataset.ddenoise;
      const defV = (k === "lumaDetail" || k === "chromaDetail") ? 50 : 0;
      const val = Number(dn[k] ?? defV);
      inp.value = String(val);
      const out = $(`[data-ddenoisev="${k}"]`);
      if (out) out.textContent = String(Math.round(val));
    });
    const lEn = $("#dev-lens-enabled"); if (lEn) lEn.checked = Boolean(root.lens?.enabled);
    const lAuto = $("#dev-lens-auto"); if (lAuto) lAuto.checked = root.lens?.auto !== false;
    const lProf = $("#dev-lens-profile"); if (lProf && root.lens?.profile != null) lProf.value = root.lens.profile || "";
    const lBadge = $("#dev-lens-match-badge");
    const lHint = $("#dev-lens-hint");
    const isItLens = window.BagBridgeI18n?.getLang?.() === "it";
    if (lBadge) {
      if (root.lens?.profile) {
        const found = dev.lensProfiles.find((p) => p.id === root.lens.profile);
        lBadge.textContent = found ? (found.name.length > 22 ? found.name.slice(0, 20) + "…" : found.name) : root.lens.profile;
      } else if (dev.lensMatch) {
        lBadge.textContent = `EXIF: ${dev.lensMatch.brand}`;
      } else {
        lBadge.textContent = isItLens ? "Manuale" : "Manual";
      }
    }
    if (lHint) {
      const usingLibRaw = (dev.rawEngineInfo?.active || "libraw") === "libraw";
      if (root.lens?.enabled) {
        lHint.textContent = isItLens
          ? "Profilo ottico Lensfun attivo (poly3 calibrato, zero bordi neri)."
          : "Lensfun optical profile active (calibrated poly3, zero black borders).";
      } else if (dev.lensMatch) {
        if (usingLibRaw) {
          lHint.textContent = isItLens
            ? `Rilevato da EXIF (${dev.lensMatch.name}) · Con LibRaw il profilo Lensfun lavora 1:1 senza doppie correzioni.`
            : `Auto-matched from EXIF (${dev.lensMatch.name}) · With LibRaw, Lensfun applies 1:1 with zero double-correction.`;
        } else {
          lHint.textContent = isItLens
            ? `Rilevato da EXIF (${dev.lensMatch.name}) · Spunta «Abilita» solo se il RAW non è già corretto da CoreImage.`
            : `Auto-matched from EXIF (${dev.lensMatch.name}) · Check Enable only if RAW was not vendor-corrected by CoreImage.`;
        }
      } else {
        lHint.textContent = usingLibRaw
          ? (isItLens ? "Catalogo ottico Lensfun (827+ lenti) · LibRaw Unificato (1:1 Mac = Windows)." : "Lensfun optical catalog (827+ lenses) · Unified LibRaw (1:1 Mac = Windows).")
          : (isItLens ? "Catalogo ottico Lensfun (827+ lenti) · Abilita solo se il RAW non è già corretto." : "Lensfun optical catalog (827+ lenses) · Enable only if RAW was not already vendor-corrected.");
      }
    }
    $$("[data-dlens]").forEach((inp) => {
      const k = inp.dataset.dlens, val = Number(root.lens?.[k] || 0);
      inp.value = String(val);
      const out = $(`[data-dlensval="${k}"]`); if (out) out.textContent = String(val);
    });
    $$("[data-dgeo]").forEach((inp) => {
      const k = inp.dataset.dgeo, defV = k === "scale" ? 100 : 0;
      const val = Number(root.geometry?.[k] != null ? root.geometry[k] : defV);
      inp.value = String(val);
      const out = $(`[data-dgeoval="${k}"]`);
      if (out) out.textContent = k === "rotate" ? `${val.toFixed(1)}°` : String(Math.round(val));
    });
    syncGeoGuideUi();
    $$("[data-dcp]").forEach((inp) => {
      const k = inp.dataset.dcp;
      const defV = k === "hueRange" ? 18 : k === "feather" ? 35 : k === "satMin" ? 5 : k === "satMax" ? 100 : 0;
      const val = Number(s.colorPick?.[k] ?? defV);
      inp.value = String(val);
      const out = $(`[data-dcpv="${k}"]`); if (out) out.textContent = String(Math.round(val));
    });
    drawColorEditorWheel();
    const sw = $("#dev-cpick-swatch");
    if (sw) {
      sw.style.background = s.colorPick?.enabled
        ? `hsl(${Math.round(Number(s.colorPick.targetHue || 0) * 360)}, ${Math.round(Number(s.colorPick.targetSat || 0.7) * 100)}%, ${Math.round(Number(s.colorPick.targetLuma || 0.5) * 100)}%)`
        : "transparent";
    }
    const sk = s.skinTone || defaultAdjustSettings().skinTone;
    const skEn = $("#dev-skin-enabled"); if (skEn) skEn.checked = Boolean(sk.enabled);
    const skSw = $("#dev-skin-swatch");
    if (skSw) {
      skSw.style.background = `hsl(${Math.round(Number(sk.targetHue ?? 0.055) * 360)}, ${Math.round(Number(sk.targetSat ?? 0.36) * 100)}%, ${Math.round(Number(sk.targetLuma ?? 0.62) * 100)}%)`;
    }
    $$("[data-dskin]").forEach((inp) => {
      const k = inp.dataset.dskin;
      const defV = k === "hueRange" ? 24 : k === "feather" ? 42 : 0;
      const val = Number(sk[k] ?? defV);
      inp.value = String(val);
      const out = $(`[data-dskinv="${k}"]`); if (out) out.textContent = String(Math.round(val));
    });
    const bw = s.bw || defaultAdjustSettings().bw;
    const bwEn = $("#dev-bw-enabled"); if (bwEn) bwEn.checked = Boolean(bw.enabled);
    $$("[data-dbw]").forEach((inp) => {
      const k = inp.dataset.dbw;
      const defV = k === "hiHue" ? 42 : k === "shHue" ? 215 : 0;
      const val = Number(bw[k] ?? defV);
      inp.value = String(val);
      const out = $(`[data-dbwv="${k}"]`);
      if (out) out.textContent = (k === "hiHue" || k === "shHue") ? `${Math.round(val)}°` : String(Math.round(val));
    });
    const fpSel = $("#dev-film-preset"); if (fpSel) fpSel.value = s.filmSim?.preset || "none";
    const fpInt = $("#dev-film-int"); if (fpInt) { fpInt.value = String(s.filmSim?.intensity ?? 100); $("#dev-film-int-v").textContent = String(Math.round(s.filmSim?.intensity ?? 100)); }
    const lutNm = $("#dev-lut-name"); if (lutNm) lutNm.textContent = s.lut?.name || "Nessuna LUT";
    const lutInt = $("#dev-lut-int"); if (lutInt) { lutInt.value = String(s.lut?.intensity ?? 100); $("#dev-lut-int-v").textContent = String(Math.round(s.lut?.intensity ?? 100)); }

    const gType = $("#dev-grain-type"); if (gType) gType.value = s.grain?.type || "fine";
    $$("[data-dgrain]").forEach((inp) => {
      const k = inp.dataset.dgrain;
      const defV = k === "granularity" ? 35 : (k === "seed" ? 1 : 0);
      const val = Number(s.grain?.[k] ?? defV);
      inp.value = String(val);
      const out = $(`[data-dgrainv="${k}"]`); if (out) out.textContent = String(Math.round(val));
    });
    $$("[data-dvig]").forEach((inp) => {
      const k = inp.dataset.dvig, defV = (k === "midpoint" || k === "feather") ? 50 : 0;
      const val = Number(s.vignettePro?.[k] ?? defV);
      inp.value = String(val);
      const out = $(`[data-dvigv="${k}"]`); if (out) out.textContent = String(Math.round(val));
    });

    const angInp = $("#dev-crop-angle");
    if (angInp) { angInp.value = String(Number(root.crop?.angle || 0)); $("#dev-crop-angle-val").textContent = `${Number(root.crop?.angle || 0).toFixed(1)}°`; }
    const aspSel = $("#dev-crop-aspect"); if (aspSel) aspSel.value = root.crop?.aspect || "free";
    const dpiSel = $("#dev-crop-dpi"); if (dpiSel) dpiSel.value = String(root.crop?.dpi || 300);
    updateCropReadout();
    const rc = $("#dev-retouch-count"); if (rc) rc.textContent = `${(root.retouch || []).length} punti`;

    renderPathsPanel();
    drawLumaCurveEditor();
    $$(".dev-wheel-canvas").forEach((c) => drawColorWheel(c, s.colorBalance?.[c.dataset.wheel]));
    $$(".dev-wheel-luma").forEach((inp) => { inp.value = String(Number(s.colorBalance?.[inp.dataset.wheelLuma]?.l || 0)); });
    syncColorEditorBandUi();
  }

  function syncColorEditorBandUi() {
    const s = getActiveTargetSettings();
    const b = dev.activeBand;
    const bd = s.colorEditor?.[b] || { h: 0, s: 0, l: 0 };
    $("#dev-ce-h").value = String(bd.h || 0); $("#dev-ce-hv").textContent = String(Math.round(bd.h || 0));
    $("#dev-ce-s").value = String(bd.s || 0); $("#dev-ce-sv").textContent = String(Math.round(bd.s || 0));
    $("#dev-ce-l").value = String(bd.l || 0); $("#dev-ce-lv").textContent = String(Math.round(bd.l || 0));
    $$(".dev-ce-dot").forEach((btn) => {
      const bk = btn.dataset.band, v = s.colorEditor?.[bk] || {};
      btn.classList.toggle("active", bk === b);
      btn.classList.toggle("modified", Math.abs(v.h || 0) > 0.1 || Math.abs(v.s || 0) > 0.1 || Math.abs(v.l || 0) > 0.1);
    });
    drawColorEditorWheel();
  }

  // ============================================================================
  // RUOTA COLOR EDITOR A SPICCHIO INTERATTIVA (STILE CAPTURE ONE!)
  // ============================================================================
  let _ceWheelBgCanvas = null;
  function getCeWheelBackground(size) {
    if (_ceWheelBgCanvas && _ceWheelBgCanvas.width === size) return _ceWheelBgCanvas;
    const c = document.createElement("canvas");
    c.width = size; c.height = size;
    const ctx = c.getContext("2d");
    const cx = size / 2, cy = size / 2, R = size / 2 - 6;
    ctx.fillStyle = "#141418";
    ctx.fillRect(0, 0, size, size);
    for (let deg = 0; deg < 360; deg += 1) {
      const a0 = ((deg - 0.8) * Math.PI) / 180;
      const a1 = ((deg + 1.2) * Math.PI) / 180;
      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, R);
      grad.addColorStop(0, "#2A2A32");
      grad.addColorStop(0.55, `hsl(${deg}, 55%, 48%)`);
      grad.addColorStop(1, `hsl(${deg}, 92%, 52%)`);
      ctx.fillStyle = grad;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, R, a0, a1); ctx.closePath(); ctx.fill();
    }
    // Cerchi concentrici saturazione (25%, 50%, 75%, 100%) + croce neutra
    ctx.strokeStyle = "rgba(255,255,255,0.14)"; ctx.lineWidth = 1;
    [0.25, 0.5, 0.75, 1.0].forEach((f) => { ctx.beginPath(); ctx.arc(cx, cy, R * f, 0, Math.PI * 2); ctx.stroke(); });
    ctx.beginPath(); ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy); ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R); ctx.stroke();
    _ceWheelBgCanvas = c;
    return c;
  }

  function drawColorEditorWheel() {
    const c = $("#dev-ce-wheel");
    if (!c) return;
    const ctx = c.getContext("2d");
    const W = c.width, H = c.height, cx = W / 2, cy = H / 2, R = W / 2 - 6;
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(getCeWheelBackground(W), 0, 0);

    const s = getActiveTargetSettings();
    const cp = s.colorPick || {};
    const usePick = Boolean(cp.enabled);
    const centerHue = usePick ? Number(cp.targetHue || 0) : (BAND_HUES[dev.activeBand] ?? 0);
    const rangeDeg = usePick ? Number(cp.hueRange || 18) : 22;
    const feathPct = usePick ? Number(cp.feather || 35) / 100 : 0.35;
    const rMin = (usePick ? Number(cp.satMin ?? 5) : 12) / 100 * R;
    const rMax = (usePick ? Number(cp.satMax ?? 100) : 100) / 100 * R;

    const aMid = centerHue * Math.PI * 2;
    const halfA = (rangeDeg * Math.PI) / 180;
    const feathA = halfA * (0.2 + feathPct * 1.4);

    // 1. Zona sfumatura (spicchio tratteggiato esterno stile Capture One)
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, Math.min(R, rMax + 3), aMid - halfA - feathA, aMid + halfA + feathA);
    ctx.arc(cx, cy, Math.max(0, rMin - 3), aMid + halfA + feathA, aMid - halfA - feathA, true);
    ctx.closePath();
    ctx.fillStyle = "rgba(255, 255, 255, 0.10)";
    ctx.fill();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    // 2. Spicchio principale selezionato (Pie-Slice Capture One!)
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, rMax, aMid - halfA, aMid + halfA);
    ctx.arc(cx, cy, rMin, aMid + halfA, aMid - halfA, true);
    ctx.closePath();
    ctx.fillStyle = usePick ? "rgba(255, 255, 255, 0.18)" : "rgba(56, 189, 248, 0.18)";
    ctx.fill();
    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = 1.8;
    ctx.stroke();

    // Maniglie sui 2 bordi angolari dello spicchio
    const rMid = (rMin + rMax) * 0.5;
    [aMid - halfA, aMid + halfA].forEach((ang) => {
      ctx.fillStyle = "#FFFFFF"; ctx.strokeStyle = "#0B0B0D"; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.arc(cx + Math.cos(ang) * rMid, cy + Math.sin(ang) * rMid, 3.6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    });

    // Pallino del tono campionato / selezionato al centro dello spicchio
    const dotR = usePick ? Math.max(rMin, Math.min(rMax, Number(cp.targetSat || 0.65) * R)) : rMid;
    ctx.fillStyle = `hsl(${Math.round(centerHue * 360)}, 90%, 55%)`;
    ctx.strokeStyle = "#FFFFFF"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(cx + Math.cos(aMid) * dotR, cy + Math.sin(aMid) * dotR, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  function initColorEditorWheelInteraction() {
    const c = $("#dev-ce-wheel");
    if (!c) return;
    let mode = null; // "hue" | "range" | "satMin" | "satMax"
    const polarFromEvt = (e) => {
      const r = c.getBoundingClientRect();
      const cx = r.width / 2, cy = r.height / 2, R = r.width / 2 - 6;
      const dx = e.clientX - r.left - cx, dy = e.clientY - r.top - cy;
      let hue = Math.atan2(dy, dx) / (Math.PI * 2);
      if (hue < 0) hue += 1;
      const sat = Math.max(0, Math.min(1, Math.hypot(dx, dy) / R));
      return { hue, sat };
    };
    const angDist = (a, b) => { let d = Math.abs(a - b); return Math.min(d, 1 - d); };

    c.addEventListener("mousedown", (e) => {
      const { hue, sat } = polarFromEvt(e);
      const s = getActiveTargetSettings();
      const cp = s.colorPick;
      if (cp.enabled) {
        const halfN = Number(cp.hueRange || 18) / 360;
        const dH = angDist(hue, Number(cp.targetHue || 0));
        const sMin = Number(cp.satMin ?? 5) / 100, sMax = Number(cp.satMax ?? 100) / 100;
        if (Math.abs(dH - halfN) < 0.032 && sat >= sMin - 0.08 && sat <= sMax + 0.08) mode = "range";
        else if (dH <= halfN + 0.03 && Math.abs(sat - sMin) < 0.09) mode = "satMin";
        else if (dH <= halfN + 0.03 && Math.abs(sat - sMax) < 0.09 && sMax < 0.96) mode = "satMax";
        else mode = "hue";
      } else {
        cp.enabled = true;
        mode = "hue";
      }
      applyDrag(e);
    });

    const applyDrag = (e) => {
      if (!mode) return;
      const { hue, sat } = polarFromEvt(e);
      const cp = getActiveTargetSettings().colorPick;
      if (mode === "hue") {
        cp.targetHue = hue;
        cp.targetSat = Math.max(0.1, sat);
      } else if (mode === "range") {
        const dDeg = Math.round(angDist(hue, Number(cp.targetHue || 0)) * 360);
        cp.hueRange = Math.max(4, Math.min(90, dDeg));
      } else if (mode === "satMin") {
        cp.satMin = Math.max(0, Math.min(Number(cp.satMax ?? 100) - 8, Math.round(sat * 100)));
      } else if (mode === "satMax") {
        cp.satMax = Math.max(Number(cp.satMin ?? 5) + 8, Math.min(100, Math.round(sat * 100)));
      }
      syncControlsFromSettings();
      onSettingsChanged();
    };

    window.addEventListener("mousemove", (e) => { if (mode) applyDrag(e); });
    window.addEventListener("mouseup", () => { if (mode) { mode = null; pushHistory("Ruota Color Editor"); } });
  }

  function onSettingsChanged(reuploadBase = false) {
    if (reuploadBase && dev.imgEl && dev.ctx) {
      dev.baseCanvas = prepareOrientedBaseCanvas(dev.imgEl, dev.settings.crop?.rot90 || 0, dev.settings.crop, !dev.cropMode);
      const dim = uploadBaseToGL(dev.ctx, dev.baseCanvas, dev.settings.retouch);
      dev.imgW = dim.w; dev.imgH = dim.h;
      applyZoomUi();
    }
    scheduleRender(true);
    scheduleSidecarSave();
  }

  function refreshFilmstripThumb(path, devMtime) {
    const strip = $("#dev-filmstrip");
    const thumbFn = window.BagBridgeAPI?.thumbUrl;
    if (!strip || !thumbFn) return;
    strip.querySelectorAll(".dev-fs-item").forEach((el) => {
      if (el.dataset.path === path) {
        const im = el.querySelector("img");
        if (im) im.src = thumbFn(path, 220, "", devMtime || Date.now());
      }
    });
  }

  async function captureAndUploadCurrentThumb(targetPath) {
    if (!targetPath || dev.currentPath !== targetPath || !dev.ctx || !dev.imgW || !dev.imgH) return;
    const glC = $("#dev-gl-canvas");
    if (!glC || glC.width < 16 || glC.height < 16) return;
    try {
      // Assicura che il frame WebGL sia pulito senza maschere/overlay di editing
      if (dev.showBefore || dev.splitMode || dev.expWarn || dev.focusMask || dev.showMaskOverlay) {
        renderPipelineToContext(dev.ctx, dev.imgW, dev.imgH, dev.settings, {
          showBefore: false, splitMode: false, expWarn: false, focusMask: false, showMask: false,
          camMatch: dev.cameraProfileMatch,
        });
      }
      const maxEdge = 960;
      const sc = Math.min(1, maxEdge / Math.max(glC.width, glC.height));
      const tw = Math.max(32, Math.round(glC.width * sc));
      const th = Math.max(32, Math.round(glC.height * sc));
      const c2 = document.createElement("canvas");
      c2.width = tw; c2.height = th;
      const g2 = c2.getContext("2d");
      g2.imageSmoothingEnabled = true;
      g2.imageSmoothingQuality = "high";
      g2.drawImage(glC, 0, 0, tw, th);
      const dataUrl = c2.toDataURL("image/jpeg", 0.90);
      if (dev.showBefore || dev.splitMode || dev.expWarn || dev.focusMask || dev.showMaskOverlay) {
        scheduleRender(false);
      }
      const up = await fetch("/api/develop/thumb", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: targetPath, jpegBase64: dataUrl }),
      }).then((r) => r.json());
      if (up.ok) {
        window.BagBridgeAPI?.refreshItemThumb?.(targetPath, up.devMtime, true);
        refreshFilmstripThumb(targetPath, up.devMtime);
      }
    } catch (_) {}
  }

  async function renderSingleSessionThumbOffscreen(photoPath) {
    try {
      const got = await fetch(`/api/develop/settings?path=${encodeURIComponent(photoPath)}`).then((r) => r.json());
      if (!got.ok || !got.hasDevelop || !got.settings) return;
      const pSettings = got.settings;

      const im = new Image();
      im.crossOrigin = "anonymous";
      await new Promise((res, rej) => {
        im.onload = res; im.onerror = rej;
        im.src = `/api/develop/source?path=${encodeURIComponent(photoPath)}&size=1024`;
      });

      // Carica eventuali maschere PNG dalla sottocartella BagBridge/Masks/
      const pMasks = new Map();
      for (const lyr of (pSettings.layers || [])) {
        const mc = document.createElement("canvas");
        mc.width = MASK_RES; mc.height = MASK_RES;
        const g = mc.getContext("2d", { willReadFrequently: true });
        if (lyr.kind === "film") { g.fillStyle = "#FFFFFF"; g.fillRect(0, 0, MASK_RES, MASK_RES); }
        if (lyr.maskFile) {
          await new Promise((res) => {
            const mi = new Image();
            mi.crossOrigin = "anonymous";
            mi.onload = () => { g.clearRect(0, 0, MASK_RES, MASK_RES); g.drawImage(mi, 0, 0, MASK_RES, MASK_RES); res(); };
            mi.onerror = res;
            mi.src = `/api/develop/mask?path=${encodeURIComponent(photoPath)}&file=${encodeURIComponent(lyr.maskFile)}&t=${Date.now()}`;
          });
        }
        pMasks.set(lyr.id, mc);
      }

      if (!_cmpOffCanvas) {
        _cmpOffCanvas = document.createElement("canvas");
        _cmpOffCtx = initWebGL(_cmpOffCanvas);
      }
      if (!_cmpOffCtx) return;

      const prevMasks = dev.maskCanvases;
      dev.maskCanvases = pMasks;
      try {
        const base = prepareOrientedBaseCanvas(im, pSettings.crop?.rot90 || 0, pSettings.crop, true);
        const dim = uploadBaseToGL(_cmpOffCtx, base, pSettings.retouch);
        renderPipelineToContext(_cmpOffCtx, dim.w, dim.h, pSettings, {
          showBefore: false, splitMode: false, expWarn: false, focusMask: false, showMask: false,
          camMatch: got.cameraProfileMatch || null,
        });
      } finally {
        dev.maskCanvases = prevMasks;
      }

      const maxEdge = 960;
      const sc = Math.min(1, maxEdge / Math.max(_cmpOffCanvas.width, _cmpOffCanvas.height));
      const tw = Math.max(32, Math.round(_cmpOffCanvas.width * sc));
      const th = Math.max(32, Math.round(_cmpOffCanvas.height * sc));
      const c2 = document.createElement("canvas");
      c2.width = tw; c2.height = th;
      const g2 = c2.getContext("2d");
      g2.imageSmoothingEnabled = true;
      g2.imageSmoothingQuality = "high";
      g2.drawImage(_cmpOffCanvas, 0, 0, tw, th);
      const dataUrl = c2.toDataURL("image/jpeg", 0.90);

      const up = await fetch("/api/develop/thumb", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: photoPath, jpegBase64: dataUrl }),
      }).then((r) => r.json());
      if (up.ok) {
        window.BagBridgeAPI?.refreshItemThumb?.(photoPath, up.devMtime, true);
        refreshFilmstripThumb(photoPath, up.devMtime);
      }
    } catch (_) {}
  }

  function renderPendingSessionThumbs(paths = []) {
    if (!Array.isArray(paths) || !paths.length) return;
    const seen = new Set(dev.sessionThumbQueue);
    paths.forEach((p) => {
      if (p && !seen.has(p)) {
        seen.add(p);
        dev.sessionThumbQueue.push(p);
      }
    });
    if (dev.sessionThumbRunning) return;
    dev.sessionThumbRunning = true;
    const runSeq = ++dev.sessionThumbSeq;
    (async () => {
      try {
        while (dev.sessionThumbQueue.length > 0 && runSeq === dev.sessionThumbSeq) {
          const nextPath = dev.sessionThumbQueue.shift();
          await renderSingleSessionThumbOffscreen(nextPath);
          await new Promise((r) => setTimeout(r, 24));
        }
      } finally {
        if (runSeq === dev.sessionThumbSeq) dev.sessionThumbRunning = false;
      }
    })();
  }

  function scheduleSidecarSave() {
    if (!dev.currentPath) return;
    const pill = $("#dev-save-pill");
    if (pill) pill.textContent = "Salvataggio…";
    clearTimeout(dev.saveTimer);
    const targetPath = dev.currentPath;
    const snapshot = deepClone(dev.settings);
    dev.saveTimer = setTimeout(async () => {
      try {
        const res = await fetch("/api/develop/save", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: targetPath, settings: snapshot }),
        }).then((r) => r.json());
        if (res.ok) {
          if (pill && dev.currentPath === targetPath) pill.textContent = res.hasDevelop ? "Sidecar ✓" : "";
          window.BagBridgeAPI?.markItemDevelop?.(targetPath, res.hasDevelop);
          updateFilmstripDot(targetPath, res.hasDevelop);
          if (res.hasDevelop) {
            captureAndUploadCurrentThumb(targetPath);
          } else {
            window.BagBridgeAPI?.refreshItemThumb?.(targetPath, Date.now(), false);
            refreshFilmstripThumb(targetPath, Date.now());
          }
        }
      } catch (_) {}
    }, 420);
  }

  // ============================================================================
  // CARICAMENTO IMMAGINE + MASCHERE DA DISCO + FILMSTRIP
  // ============================================================================
  function getDevelopableItems() {
    const items = window.BagBridgeAPI?.getFilteredItems?.() || [];
    return items.filter((it) => !it.isDir && (it.kind === "image" || it.kind === "raw" || it.kind === "hdr"));
  }

  function updateBrowserSelectionUi() {
    const list = getDevelopableItems();
    const validSet = new Set(list.map((it) => it.path));
    for (const p of Array.from(dev.selectedPaths)) {
      if (!validSet.has(p)) dev.selectedPaths.delete(p);
    }
    if (dev.currentPath && validSet.has(dev.currentPath) && dev.selectedPaths.size === 0) {
      dev.selectedPaths.add(dev.currentPath);
    }
    const selCount = dev.selectedPaths.size;
    const badge = $("#dev-browser-sel-badge");
    if (badge) {
      badge.textContent = selCount > 1 ? `${selCount} sel. / ${list.length}` : `${list.length} foto`;
    }
    $$("#dev-filmstrip .dev-fs-item").forEach((n) => {
      n.classList.toggle("active", n.dataset.path === dev.currentPath);
      n.classList.toggle("selected", dev.selectedPaths.has(n.dataset.path));
    });
    const applyBtn = $("#dev-btn-apply");
    if (applyBtn) {
      applyBtn.textContent = selCount > 1 ? `Incolla (${selCount})` : "Incolla";
    }
    const expSelOpt = $("#dev-exp-scope-sel");
    if (expSelOpt) {
      expSelOpt.textContent = `Foto selezionate nel browser (${Math.max(1, selCount)})`;
    }
    renderCompareGrid();
  }

  function renderFilmstrip() {
    const strip = $("#dev-filmstrip");
    if (!strip) return;
    const list = getDevelopableItems();
    strip.innerHTML = "";
    const thumbFn = window.BagBridgeAPI?.thumbUrl;
    list.forEach((it, idx) => {
      const el = document.createElement("div");
      el.className = "dev-fs-item"
        + (it.path === dev.currentPath ? " active" : "")
        + (dev.selectedPaths.has(it.path) ? " selected" : "");
      el.dataset.path = it.path;
      const src = thumbFn ? thumbFn(it.path, 320, it.mtimeNs || "", it.devMtime || "") : "";
      el.innerHTML = `<img loading="lazy" src="${src}" alt=""><div class="dev-fs-name" title="${it.name}">${it.name}</div><span class="dev-fs-chk" title="Selezionata">✓</span>${it.isVirtualCopy ? `<span class="dev-fs-vc-badge" title="Copia Virtuale">VC ${it.vcId || "1"}</span>` : ""}${it.hasDevelop ? `<span class="dev-fs-devdot" title="Sviluppato"></span>` : ""}`;
      el.onclick = (ev) => {
        const mod = ev.metaKey || ev.ctrlKey;
        if (ev.shiftKey && dev.selectionAnchor) {
          const aIdx = list.findIndex((x) => x.path === dev.selectionAnchor);
          if (aIdx >= 0) {
            if (!mod) dev.selectedPaths.clear();
            const lo = Math.min(aIdx, idx), hi = Math.max(aIdx, idx);
            for (let k = lo; k <= hi; k++) dev.selectedPaths.add(list[k].path);
            if (it.path !== dev.currentPath) loadDevelopImage(it.path, true);
            else updateBrowserSelectionUi();
            return;
          }
        }
        if (mod) {
          if (dev.selectedPaths.has(it.path) && dev.selectedPaths.size > 1) {
            dev.selectedPaths.delete(it.path);
          } else {
            dev.selectedPaths.add(it.path);
            dev.selectionAnchor = it.path;
          }
          if (!dev.currentPath || it.path !== dev.currentPath) {
            if (dev.selectedPaths.has(it.path)) loadDevelopImage(it.path, true);
            else updateBrowserSelectionUi();
          } else {
            updateBrowserSelectionUi();
          }
          return;
        }
        dev.selectedPaths.clear();
        dev.selectedPaths.add(it.path);
        dev.selectionAnchor = it.path;
        loadDevelopImage(it.path, true);
      };
      el.oncontextmenu = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (!dev.selectedPaths.has(it.path)) {
          dev.selectedPaths.clear();
          dev.selectedPaths.add(it.path);
          dev.selectionAnchor = it.path;
          loadDevelopImage(it.path, true);
        }
        showDevelopContextMenu(ev.clientX, ev.clientY, it.path);
      };
      strip.appendChild(el);
    });
    updateBrowserSelectionUi();
    const act = strip.querySelector(".dev-fs-item.active");
    if (act) act.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function updateFilmstripDot(path, hasDev) {
    const strip = $("#dev-filmstrip");
    if (!strip) return;
    const el = $$(".dev-fs-item", strip).find((n) => n.dataset.path === path);
    if (!el) return;
    let dot = el.querySelector(".dev-fs-devdot");
    if (hasDev && !dot) { dot = document.createElement("span"); dot.className = "dev-fs-devdot"; el.appendChild(dot); }
    else if (!hasDev && dot) dot.remove();
  }

  async function loadDevelopImage(path, keepSelection = false) {
    if (!path) return;
    dev.currentPath = path;
    if (!keepSelection) {
      dev.selectedPaths.clear();
      dev.selectedPaths.add(path);
      dev.selectionAnchor = path;
    } else if (!dev.selectedPaths.has(path)) {
      dev.selectedPaths.add(path);
    }
    dev.activeLayerId = null;
    dev.cropMode = false;
    dev.geoGuideDrag = null; dev.geoGuideHover = null;
    dev.curveSelIdx = -1; dev.curveHoverIdx = -1;
    $("#dev-btn-crop-mode")?.classList.remove("active");
    $("#dev-crop-toggle-card")?.classList.remove("active");
    if ($("#dev-crop-apply-btn")) $("#dev-crop-apply-btn").style.display = "none";
    dev.maskCanvases.clear();
    dev.retouchSource = null;
    $("#dev-empty-state").style.display = "none";
    $("#dev-canvas-stage").style.display = "flex";
    const loader = $("#dev-loading-badge"); if (loader) loader.style.display = "block";
    updateBrowserSelectionUi();

    try {
      const meta = await fetch(`/api/develop/settings?path=${encodeURIComponent(path)}`).then((r) => r.json());
      if (!meta.ok) throw new Error(meta.error || "Errore caricamento metadati");
      dev.currentName = meta.name || "";
      dev.currentExif = meta.exif || {};
      dev.lensMatch = meta.lensMatch || null;
      dev.cameraProfileMatch = meta.cameraProfileMatch || null;
      dev.settings = meta.settings || defaultAdjustSettings();
      if (!dev.settings.cameraProfile) dev.settings.cameraProfile = { auto: true, profile: "auto", strength: 100 };
      // Se il profilo automatico è attivo e la foto non ha ancora un profilo manuale salvato, pre-compila da EXIF!
      if (dev.lensMatch && dev.settings.lens?.auto !== false && !dev.settings.lens?.profile && !meta.hasDevelop) {
        dev.settings.lens.profile = dev.lensMatch.id;
        dev.settings.lens.distortion = dev.lensMatch.distortion;
        dev.settings.lens.vignette = dev.lensMatch.vignette;
        dev.settings.lens.ca = dev.lensMatch.ca;
      }

      $("#dev-filename").textContent = dev.currentName;
      const exParts = [];
      if (dev.currentExif.camera) exParts.push(dev.currentExif.camera);
      if (dev.currentExif.lens) exParts.push(dev.currentExif.lens);
      if (dev.currentExif.width && dev.currentExif.height) exParts.push(`${dev.currentExif.width}×${dev.currentExif.height}`);
      if (dev.currentExif.focalLength) exParts.push(dev.currentExif.focalLength);
      if (dev.currentExif.aperture) exParts.push(dev.currentExif.aperture);
      if (dev.currentExif.shutter) exParts.push(dev.currentExif.shutter);
      if (dev.currentExif.iso) exParts.push(`ISO ${dev.currentExif.iso}`);
      if (dev.currentExif.colorProfile) exParts.push(dev.currentExif.colorProfile);
      $("#dev-exif-pill").textContent = exParts.join(" · ") || "Pronto per sviluppo GPU";
      $("#dev-save-pill").textContent = meta.hasDevelop ? "Salvato ✓" : "";

      // Carica eventuali maschere PNG dei livelli salvati in BagBridge/Masks/
      dev.maskSnapCache.clear();
      await Promise.all((dev.settings.layers || []).map((lyr) => new Promise((res) => {
        const mc = ensureLayerMaskCanvas(lyr.id, lyr.kind === "film");
        if (!lyr.maskFile) { res(); return; }
        const im = new Image();
        im.onload = () => {
          const g = mc.getContext("2d");
          g.clearRect(0, 0, MASK_RES, MASK_RES);
          g.drawImage(im, 0, 0, MASK_RES, MASK_RES);
          dev.maskSnapCache.set(lyr.id, mc.toDataURL("image/png"));
          res();
        };
        im.onerror = res;
        im.src = `/api/develop/mask?path=${encodeURIComponent(path)}&file=${encodeURIComponent(lyr.maskFile)}&t=${Date.now()}`;
      })));

      renderRightExifPanel();
      renderLayersPanel();
      syncControlsFromSettings();

      const img = new Image();
      img.crossOrigin = "anonymous";
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error("Impossibile decodificare l'immagine sorgente"));
        img.src = `/api/develop/source?path=${encodeURIComponent(path)}&size=0&r=${dev.reloadNonce}`;
      });

      if (dev.currentPath !== path) return;
      dev.imgEl = img;
      if (ensureMainGL()) {
        dev.baseCanvas = prepareOrientedBaseCanvas(img, dev.settings.crop?.rot90 || 0, dev.settings.crop, !dev.cropMode);
        const dim = uploadBaseToGL(dev.ctx, dev.baseCanvas, dev.settings.retouch);
        uploadLutToGL(dev.ctx);
        dev.imgW = dim.w; dev.imgH = dim.h;
        updateCropReadout();
        dev.zoomFit = true; dev.panX = 0; dev.panY = 0;
        applyZoomUi();
        scheduleRender(true);
      }
      // Inizializza storico pulito per questa foto
      dev.history = []; dev.historyIdx = -1;
      pushHistory(meta.hasDevelop ? "Caricato da BagBridge/Settings" : "Apertura Originale");
    } catch (err) {
      window.BagBridgeAPI?.showToast?.(err.message || "Errore apertura in Sviluppo");
    } finally {
      if (loader) loader.style.display = "none";
    }
  }

  // ============================================================================
  // ZOOM & PAN PRO (LOGARITMICO + SENSIBILITÀ + SPACE / MIDDLE CLICK)
  // ============================================================================
  function getFitScale() {
    const stage = $("#dev-canvas-stage");
    if (!stage || !dev.imgW || !dev.imgH) return 1;
    return Math.min(Math.max(100, stage.clientWidth - 20) / dev.imgW, Math.max(100, stage.clientHeight - 20) / dev.imgH);
  }
  function clampPan(scale) {
    const stage = $("#dev-canvas-stage");
    if (!stage || !dev.imgW || !dev.imgH) return;
    const maxX = Math.max(0, (dev.imgW * scale - stage.clientWidth) * 0.5 + 48);
    const maxY = Math.max(0, (dev.imgH * scale - stage.clientHeight) * 0.5 + 48);
    dev.panX = Math.max(-maxX, Math.min(maxX, dev.panX));
    dev.panY = Math.max(-maxY, Math.min(maxY, dev.panY));
  }
  function scaleToSlider(sc) { return (Math.log(Math.max(0.1, Math.min(4.0, sc)) / 0.1) / Math.log(40)) * 100; }
  function sliderToScale(val) { return 0.1 * Math.pow(40, Math.max(0, Math.min(100, Number(val))) / 100); }

  function setZoomAtPoint(targetScale, clientX = null, clientY = null) {
    const stage = $("#dev-canvas-stage");
    if (!stage || !dev.imgW || !dev.imgH) return;
    const fit = getFitScale();
    const prevScale = dev.zoomFit ? fit : dev.zoomScale;
    const nextScale = Math.max(Math.min(0.15, fit * 0.6), Math.min(4.0, targetScale));
    if (Math.abs(nextScale - fit) < 0.015 && targetScale <= fit + 0.015) {
      dev.zoomFit = true; dev.zoomScale = fit; dev.panX = 0; dev.panY = 0; applyZoomUi(); return;
    }
    if (clientX !== null && clientY !== null) {
      const r = stage.getBoundingClientRect();
      const mx = clientX - (r.left + r.width * 0.5), my = clientY - (r.top + r.height * 0.5);
      const ratio = nextScale / Math.max(0.001, prevScale);
      dev.panX = mx - (mx - dev.panX) * ratio;
      dev.panY = my - (my - dev.panY) * ratio;
    } else {
      const ratio = nextScale / Math.max(0.001, prevScale);
      dev.panX *= ratio; dev.panY *= ratio;
    }
    dev.zoomFit = false; dev.zoomScale = nextScale; clampPan(nextScale); applyZoomUi();
  }

  function applyZoomUi() {
    const c = $("#dev-gl-canvas"), stage = $("#dev-canvas-stage");
    if (!c || !stage || !dev.imgW || !dev.imgH) return;
    const fit = getFitScale();
    const scale = dev.zoomFit ? fit : dev.zoomScale;
    if (dev.zoomFit) { dev.zoomScale = fit; dev.panX = 0; dev.panY = 0; } else clampPan(scale);
    c.style.width = `${dev.imgW}px`; c.style.height = `${dev.imgH}px`;
    c.style.transform = `translate(${dev.panX.toFixed(1)}px, ${dev.panY.toFixed(1)}px) scale(${scale.toFixed(4)})`;
    const toolActive = dev.penMode || dev.zoomToolMode || (dev.activeLayerId && dev.maskTool !== "none") || dev.retouchTool !== "off" || dev.wbPickMode || dev.cePickMode || dev.skinPickMode;
    stage.classList.toggle("pannable", dev.spaceDown || (!toolActive && !dev.zoomFit && scale > fit + 0.008));
    stage.classList.toggle("zoom-tool-active", Boolean(dev.zoomToolMode) && !dev.spaceDown);
    stage.classList.toggle("pen-tool-active", Boolean(dev.penMode) && !dev.spaceDown);
    const zBtn = $("#dev-btn-zoom"), pctNum = Math.round(scale * 100);
    if (zBtn) zBtn.textContent = `${pctNum}%`;
    const zSlider = $("#dev-zoom-slider"); if (zSlider) zSlider.value = scaleToSlider(scale).toFixed(1);
    $$("[data-dzoom]").forEach((b) => {
      const dz = b.dataset.dzoom;
      b.classList.toggle("active", dz === "fit" ? dev.zoomFit : (!dev.zoomFit && Math.abs(scale - Number(dz)) < 0.03));
    });
    if (dev.splitMode) {
      const splitBar = $("#dev-split-bar"), cr = c.getBoundingClientRect(), sr = stage.getBoundingClientRect();
      if (splitBar && cr.width > 0) splitBar.style.left = `${cr.left - sr.left + dev.splitPos * cr.width}px`;
    }
    drawHudOverlay();
  }

  function applyTetherZoomUi() {
    const panLayer = $("#tether-pan-layer"), vp = $("#tether-viewport");
    if (!panLayer || !vp) return;
    const sc = dev.tZoomFit ? 1.0 : dev.tZoomScale;
    if (dev.tZoomFit) { dev.tPanX = 0; dev.tPanY = 0; }
    panLayer.style.transform = `translate(${dev.tPanX.toFixed(1)}px, ${dev.tPanY.toFixed(1)}px) scale(${sc.toFixed(4)})`;
    vp.classList.toggle("pannable", dev.spaceDown || (!dev.tZoomFit && sc > 1.01));
    const pctEl = $("#tether-zoom-pct"); if (pctEl) pctEl.textContent = dev.tZoomFit ? "Adatta" : `${Math.round(sc * 100)}%`;
    const sl = $("#tether-zoom-slider"); if (sl) sl.value = scaleToSlider(sc).toFixed(1);
    $$("[data-tzoom]").forEach((b) => {
      const tz = b.dataset.tzoom;
      b.classList.toggle("active", tz === "fit" ? dev.tZoomFit : (!dev.tZoomFit && Math.abs(sc - Number(tz)) < 0.03));
    });
    drawTetherGrid();
    drawTetherNavigator();
  }

  // ============================================================================
  // ESPORTAZIONE RAPIDA & FORMULE PERSONALIZZATE (STILE CAPTURE ONE)
  // ============================================================================
  const FALLBACK_EXPORT_RECIPES = [
    { id: "jpeg_full", name: "JPEG Massima Qualità", enabled: true, format: "jpg", bitDepth: 8, quality: 96, scaleMode: "none", scaleVal: 4096, iccProfile: "srgb", dpi: 300, subfolder: "JPEG_HQ", nameFormat: "{name}" },
    { id: "web_2048", name: "Web & Portfolio 2048px", enabled: false, format: "jpg", bitDepth: 8, quality: 88, scaleMode: "long", scaleVal: 2048, iccProfile: "srgb", dpi: 72, subfolder: "Web_2048", nameFormat: "{name}_web" },
    { id: "tiff_print", name: "TIFF 16-bit Stampa (Adobe RGB)", enabled: false, format: "tiff", bitDepth: 16, quality: 100, scaleMode: "none", scaleVal: 4096, iccProfile: "adobe_rgb", dpi: 300, subfolder: "Stampa_TIFF", nameFormat: "{name}_print" },
    { id: "psd_edit", name: "PSD 16-bit Editing (Adobe RGB)", enabled: false, format: "psd", bitDepth: 16, quality: 100, scaleMode: "none", scaleVal: 4096, iccProfile: "adobe_rgb", dpi: 300, subfolder: "PSD_16bit", nameFormat: "{name}_edit" },
    { id: "webp_fast", name: "WebP Leggero 1600px", enabled: false, format: "webp", bitDepth: 8, quality: 86, scaleMode: "long", scaleVal: 1600, iccProfile: "srgb", dpi: 72, subfolder: "WebP", nameFormat: "{name}_{recipe}" },
  ];

  async function loadExportRecipes() {
    try {
      const r = await fetch("/api/export-recipes").then((x) => x.json());
      if (r.ok && Array.isArray(r.recipes) && r.recipes.length) {
        dev.exportRecipes = r.recipes;
      } else {
        dev.exportRecipes = deepClone(FALLBACK_EXPORT_RECIPES);
      }
    } catch (_) {
      dev.exportRecipes = deepClone(FALLBACK_EXPORT_RECIPES);
    }
    if (!dev.activeRecipeId || !dev.exportRecipes.some((x) => x.id === dev.activeRecipeId)) {
      dev.activeRecipeId = dev.exportRecipes[0]?.id || "";
    }
    renderExportRecipeList();
    syncExportRecipeEditor();
  }

  function scheduleSaveExportRecipes() {
    clearTimeout(dev.recipeSaveTimer);
    dev.recipeSaveTimer = setTimeout(() => {
      fetch("/api/export-recipes/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipes: dev.exportRecipes }),
      }).catch(() => {});
    }, 320);
  }

  function getActiveExportRecipe() {
    return dev.exportRecipes.find((r) => r.id === dev.activeRecipeId) || dev.exportRecipes[0] || null;
  }

  function formatExportTokenPreview(rec) {
    if (!rec) return "";
    const stem = (dev.currentName || "IMG_0001.NEF").replace(/\.[^.]+$/, "");
    const folder = (dev.currentPath || "").split(/[\\/]/).slice(-2, -1)[0] || "Cartella";
    const safeRec = (rec.name || "Formula").replace(/[^\w-]+/g, "_").replace(/^_+|_+$/g, "") || "Formula";
    const fmt = String(rec.format || "jpg").toLowerCase();
    const ext = fmt === "tiff" ? "tif" : fmt;
    const today = new Date().toISOString().slice(0, 10);
    const tpl = (rec.nameFormat || "{name}").trim() || "{name}";
    const base = tpl
      .replace(/\{name\}/gi, stem)
      .replace(/\{recipe\}/gi, safeRec)
      .replace(/\{format\}/gi, fmt.toUpperCase())
      .replace(/\{date\}/gi, today)
      .replace(/\{counter\}/gi, "001")
      .replace(/\{folder\}/gi, folder);
    const sub = (rec.subfolder || "").trim();
    return (sub ? `${sub}/` : "") + `${base}.${ext}`;
  }

  function renderExportRecipeList() {
    const list = $("#dev-exp-recipe-list");
    if (!list) return;
    list.innerHTML = "";
    const scaleLbl = { none: "Orig.", long: "L.Lungo", short: "L.Corto", width: "Largh.", height: "Alt." };
    dev.exportRecipes.forEach((rec) => {
      const row = document.createElement("div");
      row.className = "exp-recipe-item" + (rec.id === dev.activeRecipeId ? " active" : "");
      const szTxt = rec.scaleMode === "none" ? "Originale" : `${scaleLbl[rec.scaleMode] || ""} ${rec.scaleVal}px`;
      const fmtL = String(rec.format || "jpg").toLowerCase();
      const bitTxt = ["tiff", "psd", "psb"].includes(fmtL) ? ` ${rec.bitDepth || 16}-bit` : "";
      const iccTxt = rec.iccProfile === "adobe_rgb" ? "Adobe RGB" : (rec.iccProfile === "display_p3" ? "P3" : "sRGB");
      row.innerHTML = `
        <input type="checkbox" ${rec.enabled ? "checked" : ""} title="Includi questa formula nell'esportazione">
        <div class="exp-recipe-info">
          <div class="exp-recipe-name">${rec.name || "Formula"}</div>
          <div class="exp-recipe-meta">${fmtL.toUpperCase()}${bitTxt} · ${iccTxt} · ${szTxt} · ${rec.dpi || 300} DPI</div>
        </div>
      `;
      const chk = row.querySelector("input");
      chk.addEventListener("click", (e) => e.stopPropagation());
      chk.addEventListener("change", () => {
        rec.enabled = chk.checked;
        scheduleSaveExportRecipes();
        updateExportButtonLabel();
      });
      row.addEventListener("click", () => {
        dev.activeRecipeId = rec.id;
        renderExportRecipeList();
        syncExportRecipeEditor();
      });
      list.appendChild(row);
    });
    updateExportButtonLabel();
  }

  function updateExportButtonLabel() {
    const btn = $("#dev-exp-go");
    if (!btn) return;
    const cnt = dev.exportRecipes.filter((r) => r.enabled).length;
    btn.textContent = cnt > 1 ? `Esporta (${cnt} formule)` : (cnt === 1 ? "Esporta con formula selezionata" : "Esporta formula corrente");
  }

  function syncExportRecipeEditor() {
    const rec = getActiveExportRecipe();
    if (!rec) return;
    const fmt = String(rec.format || "jpg").toLowerCase();
    const isBitFmt = ["tiff", "psd", "psb"].includes(fmt);
    const isLossless = ["png", "tiff", "psd", "psb"].includes(fmt);
    $("#dev-exp-rname").value = rec.name || "";
    $("#dev-exp-subfolder").value = rec.subfolder || "";
    $("#dev-exp-fmt").value = fmt;
    const bdSel = $("#dev-exp-bitdepth");
    if (bdSel) {
      bdSel.style.display = isBitFmt ? "" : "none";
      bdSel.value = String(rec.bitDepth || 16);
    }
    $("#dev-exp-qual").style.display = isBitFmt ? "none" : "";
    $("#dev-exp-qual").value = String(rec.quality ?? 94);
    $("#dev-exp-qual-v").textContent = isBitFmt ? `${rec.bitDepth || 16}-bit Lossless` : (fmt === "png" ? "Lossless" : `${rec.quality ?? 94}%`);
    $("#dev-exp-qual").disabled = isLossless;
    $("#dev-exp-icc").value = rec.iccProfile || "srgb";
    $("#dev-exp-dpi").value = String(rec.dpi || 300);
    $("#dev-exp-scale-mode").value = rec.scaleMode || "none";
    $("#dev-exp-scale-val").value = String(rec.scaleVal || 2048);
    $("#dev-exp-scale-val").disabled = (rec.scaleMode || "none") === "none";
    $("#dev-exp-namefmt").value = rec.nameFormat || "{name}";
    $("#dev-exp-name-preview").textContent = formatExportTokenPreview(rec);
  }

  function computeRecipeDimensions(srcW, srcH, scaleMode, scaleVal) {
    const maxCap = 4096;
    let w = Math.max(1, srcW), h = Math.max(1, srcH);
    const val = Math.max(256, Math.min(maxCap, Number(scaleVal) || 2048));
    if (scaleMode === "long") {
      const m = Math.max(w, h);
      if (m > val) { const k = val / m; w = Math.round(w * k); h = Math.round(h * k); }
    } else if (scaleMode === "short") {
      const m = Math.min(w, h);
      if (m > val) { const k = val / m; w = Math.round(w * k); h = Math.round(h * k); }
    } else if (scaleMode === "width") {
      if (w > val) { const k = val / w; w = Math.round(w * k); h = Math.round(h * k); }
    } else if (scaleMode === "height") {
      if (h > val) { const k = val / h; w = Math.round(w * k); h = Math.round(h * k); }
    }
    const over = Math.max(w, h);
    if (over > maxCap) { const k = maxCap / over; w = Math.round(w * k); h = Math.round(h * k); }
    return { w: Math.max(1, w), h: Math.max(1, h) };
  }

  async function renderAndExportSinglePhoto(photoPath, photoSettings, maskMap, recipes, outDir, counterStart, onStep, camMatch = undefined) {
    const maxNeed = Math.max(2048, ...recipes.map((r) => (r.scaleMode === "none" ? 4096 : Math.min(4096, Number(r.scaleVal) || 2048))));
    const hiImg = new Image();
    hiImg.crossOrigin = "anonymous";
    await new Promise((resolve, reject) => {
      hiImg.onload = resolve;
      hiImg.onerror = () => reject(new Error(`Impossibile leggere ${photoPath.split(/[\\/]/).pop()}`));
      hiImg.src = `/api/develop/source?path=${encodeURIComponent(photoPath)}&size=${maxNeed}`;
    });
    const hiBase = prepareOrientedBaseCanvas(hiImg, photoSettings.crop?.rot90 || 0, photoSettings.crop, true);
    const retouchedBase = buildRetouchedCanvas(hiBase, photoSettings.retouch);

    // Temporarily swap dev.maskCanvases if batching a different photo
    const prevMasks = dev.maskCanvases;
    if (maskMap) dev.maskCanvases = maskMap;

    const exported = [];
    try {
      const offCanvas = document.createElement("canvas");
      const offCtx = initWebGL(offCanvas);
      if (!offCtx) throw new Error("WebGL non disponibile per l'esportazione");
      uploadLutToGL(offCtx);

      for (let ri = 0; ri < recipes.length; ri++) {
        const rec = recipes[ri];
        const dim = computeRecipeDimensions(retouchedBase.width, retouchedBase.height, rec.scaleMode || "none", rec.scaleVal || 2048);
        // Ridimensiona la sorgente esattamente alle dimensioni della formula prima del rendering GPU per nitidezza massima
        let targetSrc = retouchedBase;
        if (dim.w !== retouchedBase.width || dim.h !== retouchedBase.height) {
          const rs = document.createElement("canvas");
          rs.width = dim.w; rs.height = dim.h;
          const r2d = rs.getContext("2d");
          r2d.imageSmoothingEnabled = true;
          r2d.imageSmoothingQuality = "high";
          r2d.drawImage(retouchedBase, 0, 0, dim.w, dim.h);
          targetSrc = rs;
        }
        offCanvas.width = dim.w;
        offCanvas.height = dim.h;
        uploadBaseToGL(offCtx, targetSrc, []); // retouch già applicato sopra!
        renderPipelineToContext(offCtx, dim.w, dim.h, photoSettings, {
          showBefore: false, splitMode: false, expWarn: false, focusMask: false, showMask: false, camMatch,
        });

        const fmt = String(rec.format || "jpg").toLowerCase();
        const qual = Number(rec.quality ?? 94);
        const mime = ["png", "tiff", "psd", "psb"].includes(fmt) ? "image/png" : "image/jpeg";
        const dataUrl = offCanvas.toDataURL(mime, Math.max(0.5, Math.min(1, qual / 100)));

        const res = await fetch("/api/develop/export", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            path: photoPath,
            imageDataUrl: dataUrl,
            format: fmt,
            bitDepth: Number(rec.bitDepth || (["tiff", "psd", "psb"].includes(fmt) ? 16 : 8)),
            quality: qual,
            outputDir: outDir,
            subfolder: rec.subfolder || "",
            nameFormat: rec.nameFormat || "{name}",
            recipeName: rec.name || "Formula",
            iccProfile: rec.iccProfile || "srgb",
            dpi: Number(rec.dpi || 300),
            counter: counterStart,
            sameFolder: Boolean(rec.sameFolder),
            suffix: rec.suffix || "",
            openWithEditor: rec.openWithEditor || "",
          }),
        }).then((r) => r.json());
        if (!res.ok) throw new Error(res.error || "Errore salvataggio file esportato");
        exported.push(res.outputPath);
        if (onStep) onStep(rec, res.outputPath);
      }
    } finally {
      dev.maskCanvases = prevMasks;
    }
    return exported;
  }

  async function runDevelopExport() {
    if (!dev.currentPath) return;
    let chosenRecipes = dev.exportRecipes.filter((r) => r.enabled);
    if (!chosenRecipes.length) {
      const act = getActiveExportRecipe();
      if (act) chosenRecipes = [act];
    }
    if (!chosenRecipes.length) {
      window.BagBridgeAPI?.showToast?.("Seleziona almeno una formula di esportazione");
      return;
    }

    const scope = $("#dev-exp-scope")?.value || "current";
    const outDir = ($("#dev-exp-dir")?.value || "").trim();
    const statusEl = $("#dev-exp-status"), goBtn = $("#dev-exp-go");
    const progWrap = $("#dev-exp-progress-wrap"), progBar = $("#dev-exp-progress-bar");

    let targetPaths = [dev.currentPath];
    if (scope === "selected") {
      const sel = Array.from(dev.selectedPaths);
      if (sel.length) targetPaths = sel;
    } else if (scope === "developed") {
      const list = getDevelopableItems().filter((it) => it.hasDevelop).map((it) => it.path);
      if (list.length) targetPaths = list;
    } else if (scope === "all_folder") {
      const list = getDevelopableItems().map((it) => it.path);
      if (list.length) targetPaths = list;
    }

    const totalJobs = targetPaths.length * chosenRecipes.length;
    let doneJobs = 0;
    const allOutputs = [];
    goBtn.disabled = true;
    if (progWrap) progWrap.style.display = "block";
    if (progBar) progBar.style.width = "4%";

    try {
      for (let pi = 0; pi < targetPaths.length; pi++) {
        const p = targetPaths[pi];
        const fname = p.split(/[\\/]/).pop();
        statusEl.textContent = `Elaborazione ${pi + 1}/${targetPaths.length}: ${fname}…`;

        let pSettings = dev.settings;
        let pMasks = null;
        let pCamMatch = dev.cameraProfileMatch;
        if (p !== dev.currentPath) {
          const got = await fetch(`/api/develop/settings?path=${encodeURIComponent(p)}`).then((r) => r.json());
          pSettings = got.ok && got.settings ? got.settings : defaultAdjustSettings();
          pCamMatch = got.ok ? (got.cameraProfileMatch || null) : null;
          pMasks = new Map();
          for (const lyr of (pSettings.layers || [])) {
            const c = document.createElement("canvas");
            c.width = MASK_RES; c.height = MASK_RES;
            const g = c.getContext("2d", { willReadFrequently: true });
            g.fillStyle = lyr.kind === "film" ? "#FFFFFF" : "#000000";
            g.fillRect(0, 0, MASK_RES, MASK_RES);
            if (lyr.maskFile) {
              try {
                const mi = new Image();
                mi.crossOrigin = "anonymous";
                await new Promise((res) => {
                  mi.onload = () => { g.clearRect(0, 0, MASK_RES, MASK_RES); g.drawImage(mi, 0, 0, MASK_RES, MASK_RES); res(); };
                  mi.onerror = res;
                  mi.src = `/api/develop/mask?path=${encodeURIComponent(p)}&file=${encodeURIComponent(lyr.maskFile)}&t=${Date.now()}`;
                });
              } catch (_) {}
            }
            pMasks.set(lyr.id, c);
          }
        }

        const outs = await renderAndExportSinglePhoto(p, pSettings, pMasks, chosenRecipes, outDir, pi + 1, (rec) => {
          doneJobs++;
          if (progBar) progBar.style.width = `${Math.round((doneJobs / totalJobs) * 100)}%`;
          statusEl.textContent = `Esportato (${doneJobs}/${totalJobs}): ${fname} → ${rec.name}`;
        }, pCamMatch);
        allOutputs.push(...outs);
      }
      window.BagBridgeAPI?.showToast?.(
        allOutputs.length === 1
          ? `Esportato: ${allOutputs[0]}`
          : `Esportati ${allOutputs.length} file (${targetPaths.length} foto × ${chosenRecipes.length} formule) · Originali intatti!`,
        4200
      );
      $("#dev-export-modal").style.display = "none";
    } catch (err) {
      statusEl.textContent = err.message || "Errore durante l'esportazione";
    } finally {
      goBtn.disabled = false;
      setTimeout(() => { if (progWrap) progWrap.style.display = "none"; if (progBar) progBar.style.width = "0%"; }, 400);
    }
  }

  // ============================================================================
  // TETHER STUDIO PRO: FOTOCAMERA USB PTP, LIVE VIEW, ISTOGRAMMA, GRIGLIA & OVERLAY
  // ============================================================================
  function getActiveTetherImgEl() {
    const lv = $("#tether-lv-img"), main = $("#tether-main-img");
    if (dev.tetherLiveView && dev.tetherViewMode === "live" && lv && lv.style.display !== "none" && lv.naturalWidth > 0) return lv;
    if (main && main.style.display !== "none" && main.naturalWidth > 0) return main;
    if (lv && lv.style.display !== "none" && lv.naturalWidth > 0) return lv;
    return null;
  }

  function applyTetherVisualFilters() {
    const bright = 1 + (Number(dev.tetherLvBright || 0) / 100);
    const flt = `${dev.tetherBwPreview ? "grayscale(1) " : ""}brightness(${bright.toFixed(2)})`;
    const orient = Number(dev.tetherLvOrient || 0);
    const sx = dev.tetherLvMirror ? -1 : 1;
    const tr = `rotate(${orient}deg) scaleX(${sx})`;
    ["#tether-lv-img", "#tether-main-img"].forEach((sel) => {
      const el = $(sel);
      if (el) {
        el.style.filter = flt;
        el.style.transform = tr;
      }
    });
    $("#tether-tb-bw")?.classList.toggle("active", dev.tetherBwPreview);
    if ($("#tether-lv-bw")) $("#tether-lv-bw").checked = dev.tetherBwPreview;
    $("#tether-tb-focus")?.classList.toggle("active", dev.tetherFocusMask);
    if ($("#tether-focus-canvas")) $("#tether-focus-canvas").style.display = dev.tetherFocusMask ? "block" : "none";
  }

  function drawTetherGrid() {
    const c = $("#tether-grid-canvas"), vp = $("#tether-viewport");
    if (!c || !vp) return;
    const show = Boolean($("#tether-grid-show")?.checked);
    $("#tether-tb-grid")?.classList.toggle("active", show);
    if (!show) { c.style.display = "none"; return; }
    const rect = vp.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.round(rect.width * dpr), H = Math.round(rect.height * dpr);
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    c.style.display = "block";
    const ctx = c.getContext("2d");
    ctx.clearRect(0, 0, W, H);
    ctx.strokeStyle = dev.tetherGridColor || "#EF4444";
    ctx.lineWidth = Math.max(1, dpr * 1.15);
    ctx.globalAlpha = 0.82;
    const mode = $("#ov-grid")?.value || "rect";
    const cols = Math.max(2, Math.min(12, Number($("#tether-grid-cols")?.value || 3)));
    const rows = Math.max(2, Math.min(12, Number($("#tether-grid-rows")?.value || 3)));
    ctx.beginPath();
    if (mode === "rect") {
      for (let i = 1; i < cols; i++) { const x = Math.round((W * i) / cols) + 0.5; ctx.moveTo(x, 0); ctx.lineTo(x, H); }
      for (let j = 1; j < rows; j++) { const y = Math.round((H * j) / rows) + 0.5; ctx.moveTo(0, y); ctx.lineTo(W, y); }
    } else if (mode === "thirds") {
      for (let i = 1; i <= 2; i++) {
        const x = Math.round((W * i) / 3) + 0.5; ctx.moveTo(x, 0); ctx.lineTo(x, H);
        const y = Math.round((H * i) / 3) + 0.5; ctx.moveTo(0, y); ctx.lineTo(W, y);
      }
    } else if (mode === "golden") {
      [0.382, 0.618].forEach((f) => {
        const x = Math.round(W * f) + 0.5; ctx.moveTo(x, 0); ctx.lineTo(x, H);
        const y = Math.round(H * f) + 0.5; ctx.moveTo(0, y); ctx.lineTo(W, y);
      });
    } else if (mode === "center") {
      ctx.moveTo(Math.round(W / 2) + 0.5, 0); ctx.lineTo(Math.round(W / 2) + 0.5, H);
      ctx.moveTo(0, Math.round(H / 2) + 0.5); ctx.lineTo(W, Math.round(H / 2) + 0.5);
    } else if (mode === "diag") {
      ctx.moveTo(0, 0); ctx.lineTo(W, H);
      ctx.moveTo(W, 0); ctx.lineTo(0, H);
    }
    ctx.stroke();
  }

  let _tetherScratch = null;
  function drawTetherNavigator(srcImg = null) {
    const nav = $("#tether-nav-canvas");
    if (!nav) return;
    const cssW = Math.max(200, Math.round(nav.clientWidth || 280));
    if (Math.abs(nav.width - cssW) > 6) {
      nav.width = cssW;
      nav.height = Math.round(cssW * 0.58);
    }
    const img = srcImg || getActiveTetherImgEl();
    const ctx = nav.getContext("2d");
    const W = nav.width, H = nav.height;
    ctx.fillStyle = "#0A0A0D";
    ctx.fillRect(0, 0, W, H);
    if (!img || !img.naturalWidth) return;
    const ar = img.naturalWidth / Math.max(1, img.naturalHeight);
    let dw = W, dh = W / ar;
    if (dh > H) { dh = H; dw = H * ar; }
    const dx = (W - dw) * 0.5, dy = (H - dh) * 0.5;
    try { ctx.drawImage(img, dx, dy, dw, dh); } catch (_) { return; }
    const sc = dev.tZoomFit ? 1.0 : Math.max(0.2, dev.tZoomScale || 1.0);
    if (sc > 1.02) {
      const vp = $("#tether-viewport");
      const vr = vp ? vp.getBoundingClientRect() : { width: 800, height: 500 };
      const rw = dw / sc, rh = dh / sc;
      const rx = dx + (dw - rw) * 0.5 - (dev.tPanX / Math.max(1, vr.width)) * dw / sc;
      const ry = dy + (dh - rh) * 0.5 - (dev.tPanY / Math.max(1, vr.height)) * dh / sc;
      ctx.strokeStyle = "#38BDF8";
      ctx.lineWidth = 2;
      ctx.strokeRect(Math.max(dx, rx), Math.max(dy, ry), Math.min(dw, rw), Math.min(dh, rh));
    }
  }

  function updateTetherAnalysis() {
    if (dev.workspace !== "tether") return;
    const img = getActiveTetherImgEl();
    if (!img || !img.naturalWidth) return;
    drawTetherNavigator(img);

    if (!_tetherScratch) {
      _tetherScratch = document.createElement("canvas");
      _tetherScratch.width = 180; _tetherScratch.height = 120;
    }
    const sw = _tetherScratch.width, sh = _tetherScratch.height;
    const sctx = _tetherScratch.getContext("2d", { willReadFrequently: true });
    let data;
    try {
      sctx.drawImage(img, 0, 0, sw, sh);
      data = sctx.getImageData(0, 0, sw, sh).data;
    } catch (_) { return; }

    // 1. Istogramma RGB Live (Valutazione Esposizione)
    const rB = new Uint32Array(64), gB = new Uint32Array(64), bB = new Uint32Array(64);
    let sumL = 0, pixCnt = sw * sh;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      rB[r >> 2]++; gB[g >> 2]++; bB[b >> 2]++;
      sumL += 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
    const hc = $("#tether-exp-hist");
    if (hc) {
      const hctx = hc.getContext("2d");
      const W = hc.width, H = hc.height;
      hctx.fillStyle = "#0B0B0E"; hctx.fillRect(0, 0, W, H);
      hctx.strokeStyle = "rgba(255,255,255,0.06)"; hctx.lineWidth = 1;
      for (let k = 1; k < 4; k++) { const x = (W * k) / 4; hctx.beginPath(); hctx.moveTo(x, 0); hctx.lineTo(x, H); hctx.stroke(); }
      let mx = 1;
      for (let i = 1; i < 63; i++) mx = Math.max(mx, rB[i], gB[i], bB[i]);
      const drawCh = (bins, col) => {
        hctx.strokeStyle = col; hctx.lineWidth = 1.5; hctx.beginPath();
        for (let i = 0; i < 64; i++) {
          const x = (i / 63) * W;
          const y = H - Math.min(1, bins[i] / mx) * (H - 8) - 2;
          if (i === 0) hctx.moveTo(x, y); else hctx.lineTo(x, y);
        }
        hctx.stroke();
      };
      drawCh(rB, "rgba(248,113,113,0.9)");
      drawCh(gB, "rgba(74,222,128,0.9)");
      drawCh(bB, "rgba(96,165,250,0.9)");
    }

    // Esposimetro EV: usa EV camera se connessa o deviazione luminanza media
    const needle = $("#tether-ev-needle");
    if (needle) {
      const camEv = dev.tetherStatus?.lcd?.evNum;
      const meanL = (sumL / Math.max(1, pixCnt)) / 255;
      const evVal = (typeof camEv === "number" && Math.abs(camEv) > 0.02) ? camEv : ((meanL - 0.48) * 4.2);
      const pct = Math.max(2, Math.min(98, 50 + (evVal / 2.2) * 48));
      needle.style.left = `${pct.toFixed(1)}%`;
      if ($("#tether-exp-readout")) {
        $("#tether-exp-readout").textContent = dev.tetherLiveView ? "Live RGB" : "Scatto RGB";
      }
    }

    // 2. Focus Mask Live sul Monitor Tether
    if (dev.tetherFocusMask) {
      const fc = $("#tether-focus-canvas");
      if (fc) {
        if (fc.width !== sw || fc.height !== sh) { fc.width = sw; fc.height = sh; }
        const fctx = fc.getContext("2d");
        const out = fctx.createImageData(sw, sh);
        const od = out.data;
        const gray = new Float32Array(sw * sh);
        for (let i = 0, p = 0; i < data.length; i += 4, p++) gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        for (let y = 1; y < sh - 1; y++) {
          for (let x = 1; x < sw - 1; x++) {
            const p = y * sw + x;
            const lap = Math.abs(4 * gray[p] - gray[p - 1] - gray[p + 1] - gray[p - sw] - gray[p + sw]);
            if (lap > 24) {
              const o = p * 4;
              od[o] = 34; od[o + 1] = 225; od[o + 2] = 94;
              od[o + 3] = Math.min(220, Math.round((lap - 24) * 4.5));
            }
          }
        }
        fctx.putImageData(out, 0, 0);
      }
    }
  }

  function updateOverlayStyle() {
    const visible = Boolean($("#ov-visible")?.checked);
    $("#tether-tb-overlay")?.classList.toggle("active", Boolean(dev.overlayDataUrl && visible));
    const op = Number($("#ov-opacity")?.value || 35), sc = Number($("#ov-scale")?.value || 100);
    const ox = Number($("#ov-x")?.value || 0), oy = Number($("#ov-y")?.value || 0), rot = Number($("#ov-rot")?.value || 0);
    const blend = $("#ov-blend")?.value || "normal";
    if ($("#ov-opacity-v")) $("#ov-opacity-v").textContent = `${op}%`;
    if ($("#ov-scale-v")) $("#ov-scale-v").textContent = `${sc}%`;
    if ($("#ov-x-v")) $("#ov-x-v").textContent = `${ox}%`;
    if ($("#ov-y-v")) $("#ov-y-v").textContent = `${oy}%`;
    if ($("#ov-rot-v")) $("#ov-rot-v").textContent = `${rot}°`;
    const applyTo = (img) => {
      if (!img) return;
      if (!dev.overlayDataUrl || !visible) { img.style.display = "none"; return; }
      img.src = dev.overlayDataUrl; img.style.display = "block";
      img.style.opacity = String(op / 100); img.style.mixBlendMode = blend;
      img.style.transform = `translate(${ox}%, ${oy}%) scale(${sc / 100}) rotate(${rot}deg)`;
    };
    applyTo($("#tether-ov-img")); applyTo($("#dev-overlay-img"));
    const dz = $("#tether-ov-dropzone");
    if (dz) {
      dz.style.backgroundImage = dev.overlayDataUrl ? `url("${dev.overlayDataUrl}")` : "";
      if ($("#tether-ov-drop-lbl")) $("#tether-ov-drop-lbl").style.display = dev.overlayDataUrl ? "none" : "";
    }
    drawTetherGrid();
  }

  function updateTetherViewVisibility() {
    const lvImg = $("#tether-lv-img"), mainImg = $("#tether-main-img"), empty = $("#tether-empty");
    const showLive = dev.tetherLiveView && dev.tetherViewMode === "live";
    if (lvImg) lvImg.style.display = showLive ? "block" : "none";
    if (mainImg) mainImg.style.display = (!showLive && dev.tetherCurrentPath) ? "block" : "none";
    if (empty) empty.style.display = (showLive || dev.tetherCurrentPath) ? "none" : "block";
    const vmBtn = $("#tether-view-mode-btn");
    if (vmBtn) {
      vmBtn.textContent = showLive ? "Ultimo Scatto" : "Torna al Live";
      vmBtn.classList.toggle("active", !showLive && dev.tetherLiveView);
    }
    const badge = $("#tether-lv-badge");
    if (badge) {
      badge.style.display = dev.tetherLiveView ? "inline-block" : "none";
      badge.style.background = dev.tetherLiveView ? "rgba(239,68,68,0.22)" : "";
      badge.style.color = dev.tetherLiveView ? "#FCA5A5" : "";
    }
    applyTetherVisualFilters();
  }

  function showTetherImage(path, name = "", switchToShot = true) {
    if (!path) return;
    dev.tetherCurrentPath = path;
    const img = $("#tether-main-img");
    if (img) {
      img.onload = () => { updateTetherAnalysis(); applyTetherZoomUi(); };
      img.src = `/api/develop/source?path=${encodeURIComponent(path)}&size=0&t=${Date.now()}`;
    }
    if (switchToShot && !dev.tetherLiveView) dev.tetherViewMode = "shot";
    $("#tether-filename").textContent = name || path.split(/[\\/]/).pop();
    $("#tether-meta").textContent = path;
    updateTetherViewVisibility();
    updateOverlayStyle();
  }

  function updateTetherNamingPreview() {
    const pref = ($("#tether-name-prefix")?.value || "").trim();
    const cnt = Math.max(1, parseInt($("#tether-shot-counter")?.value || "1", 10) || 1);
    dev.tetherNamePrefix = pref;
    dev.tetherCounter = cnt;
    const ext = dev.tetherStatus?.brand === "sony" ? "arw" : dev.tetherStatus?.brand === "nikon" ? "nef" : dev.tetherStatus?.brand === "fuji" ? "raf" : dev.tetherStatus?.brand === "canon" ? "cr2" : "raw";
    const prev = $("#tether-name-preview");
    if (prev) {
      prev.textContent = pref
        ? `Esempio: ${pref}_${String(cnt).padStart(4, "0")}.${ext}`
        : "Esempio: nome originale fotocamera";
    }
    try {
      localStorage.setItem("bagbridge_tether_prefix", pref);
      localStorage.setItem("bagbridge_tether_counter", String(cnt));
    } catch (_) {}
  }

  async function syncTetherDaemonConfig() {
    const dest = getEffectiveTetherFolder();
    try {
      await fetch("/api/tether/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ destDir: dest, namePrefix: dev.tetherNamePrefix, counter: dev.tetherCounter }),
      });
    } catch (_) {}
  }

  function renderTetherRecentStrip() {
    const strip = $("#tether-recent-strip");
    if (!strip) return;
    if (!dev.tetherRecentShots.length) { strip.style.display = "none"; return; }
    strip.style.display = "flex";
    strip.innerHTML = "";
    dev.tetherRecentShots.slice(0, 20).forEach((s) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tether-recent-item" + (s.path === dev.tetherCurrentPath && dev.tetherViewMode === "shot" ? " active" : "");
      btn.title = `${s.name}\nClic: visualizza · Doppio clic: apri in Sviluppo`;
      btn.innerHTML = `<img src="/api/thumb?path=${encodeURIComponent(s.path)}&size=240" alt=""><span>${s.hasDevelop ? "✦ " : ""}${s.name}</span>`;
      btn.onclick = () => {
        dev.tetherViewMode = "shot";
        showTetherImage(s.path, s.name, true);
        renderTetherRecentStrip();
      };
      btn.ondblclick = () => {
        switchWorkspace("develop");
        loadDevelopImage(s.path, true);
      };
      strip.appendChild(btn);
    });
  }

  function renderTetherCameraStatus(st) {
    dev.tetherStatus = st || { connected: false };
    const conn = Boolean(st?.connected);
    dev.tetherConnected = conn;
    const badge = $("#tether-cam-badge");
    if (badge) {
      badge.textContent = conn ? `PTP · ${st.model || "Connessa"}` : "Sconnessa";
      badge.style.background = conn ? "rgba(34,197,94,0.18)" : "";
      badge.style.color = conn ? "#4ADE80" : "";
    }
    const cBtn = $("#tether-cam-connect");
    if (cBtn) {
      cBtn.textContent = conn ? "Disconnetti" : "Connetti";
      cBtn.classList.toggle("active", !conn);
    }
    const lcd = st?.lcd || {};
    if ($("#tlcd-mode")) $("#tlcd-mode").textContent = conn ? (lcd.mode || "M") : "--";
    if ($("#tlcd-shutter")) $("#tlcd-shutter").textContent = conn ? (lcd.shutter || "--") : "--";
    if ($("#tlcd-aperture")) $("#tlcd-aperture").textContent = conn ? (lcd.aperture || "--") : "--";
    if ($("#tlcd-iso")) $("#tlcd-iso").textContent = conn ? (lcd.iso || "--") : "--";
    if ($("#tlcd-ev")) $("#tlcd-ev").textContent = conn ? (lcd.ev || "±0.0") : "±0.0";
    if ($("#tlcd-batt")) $("#tlcd-batt").textContent = (conn && lcd.battery >= 0) ? `🔋 ${lcd.battery}%` : "🔋 --";
    if ($("#tlcd-wb")) $("#tlcd-wb").textContent = conn ? `☀ ${lcd.wb || "--"}` : "☀ --";
    if ($("#tlcd-quality")) $("#tlcd-quality").textContent = conn ? (lcd.quality || "RAW") : "RAW";
    if ($("#tlcd-drive")) $("#tlcd-drive").textContent = conn ? (lcd.drive || "Single") : "--";
    if ($("#tlcd-metering")) $("#tlcd-metering").textContent = conn ? (lcd.metering || "Multi") : "--";
    if ($("#tlcd-focus-mode")) $("#tlcd-focus-mode").textContent = conn ? (lcd.focusMode || "--") : "--";
    updateTetherNamingPreview();
    renderTetherSettingsList();
  }

  function renderTetherSettingsList() {
    const box = $("#tether-settings-list");
    if (!box) return;
    const list = dev.tetherStatus?.settings || [];
    if (!dev.tetherConnected || !list.length) {
      box.innerHTML = `<div class="dev-mini-hint">Collega una fotocamera USB (modalità <strong>PC Remote / PTP</strong>) e clicca <strong>Connetti</strong> per controllare i parametri in tempo reale.</div>`;
      return;
    }
    const q = ($("#tether-settings-search")?.value || "").trim().toLowerCase();
    box.innerHTML = "";
    let lastGrp = "";
    list.forEach((p) => {
      if (q && !`${p.label} ${p.group} ${p.display}`.toLowerCase().includes(q)) return;
      if (p.group !== lastGrp) {
        lastGrp = p.group;
        const gEl = document.createElement("div");
        gEl.className = "tset-group";
        gEl.textContent = p.group;
        box.appendChild(gEl);
      }
      const row = document.createElement("div");
      row.className = "tset-row";
      const lbl = document.createElement("span");
      lbl.className = "tset-label";
      lbl.textContent = p.label;
      lbl.title = p.label;
      const ctrl = document.createElement("div");
      ctrl.className = "tset-ctrl";

      if (p.kind === "step") {
        const bDn = document.createElement("button");
        bDn.type = "button"; bDn.className = "tlcd-step"; bDn.textContent = "−";
        bDn.onclick = () => stepTetherProp(p.code, -1);
        const val = document.createElement("span");
        val.className = "tset-step-val"; val.textContent = p.display;
        const bUp = document.createElement("button");
        bUp.type = "button"; bUp.className = "tlcd-step"; bUp.textContent = "+";
        bUp.onclick = () => stepTetherProp(p.code, 1);
        ctrl.append(val, bDn, bUp);
      } else if (p.kind === "enum" && Array.isArray(p.choices) && p.choices.length > 1) {
        const sel = document.createElement("select");
        sel.className = "sel-sm tset-sel";
        p.choices.forEach((ch) => {
          const opt = document.createElement("option");
          opt.value = String(ch.value);
          opt.textContent = ch.label;
          if (String(ch.value) === String(p.value)) opt.selected = true;
          sel.appendChild(opt);
        });
        sel.onchange = () => setTetherProp(p.code, Number(sel.value));
        ctrl.appendChild(sel);
      } else {
        const ro = document.createElement("span");
        ro.className = "tset-ro";
        ro.textContent = p.display;
        ro.title = p.display;
        ctrl.appendChild(ro);
      }
      row.append(lbl, ctrl);
      box.appendChild(row);
    });
  }

  async function refreshTetherCameras(autoConnect = false) {
    try {
      const r = await fetch("/api/tether/cameras").then((x) => x.json());
      if (!r.ok) return;
      dev.tetherCameras = r.cameras || [];
      const sel = $("#tether-cam-select");
      if (sel) {
        sel.innerHTML = "";
        if (!dev.tetherCameras.length) {
          sel.innerHTML = `<option value="">Nessuna fotocamera USB rilevata</option>`;
        } else {
          dev.tetherCameras.forEach((c) => {
            const opt = document.createElement("option");
            opt.value = String(c.index);
            opt.textContent = `${c.name} (${(c.brand || "PTP").toUpperCase()})`;
            if (c.connected) opt.selected = true;
            sel.appendChild(opt);
          });
        }
      }
      if (r.connected && r.status) {
        renderTetherCameraStatus(r.status);
        if (r.liveView && !dev.tetherLiveView) {
          dev.tetherLiveView = true;
          attachLiveViewStream();
        }
      } else if (autoConnect && dev.tetherCameras.length > 0 && !dev.tetherConnected) {
        await connectTetherCamera(0);
      } else if (!r.nativeAvailable && r.message && $("#tether-watch-status")) {
        $("#tether-watch-status").textContent = r.message;
      }
    } catch (_) {}
  }

  async function connectTetherCamera(idx = 0) {
    const cBtn = $("#tether-cam-connect");
    if (cBtn) { cBtn.disabled = true; cBtn.textContent = "Connessione…"; }
    try {
      const r = await fetch("/api/tether/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          index: idx,
          destDir: getEffectiveTetherFolder(),
          namePrefix: dev.tetherNamePrefix,
          counter: dev.tetherCounter,
        }),
      }).then((x) => x.json());
      if (!r.ok) {
        window.BagBridgeAPI?.showToast?.(r.error || "Impossibile connettere la fotocamera", 3200);
        renderTetherCameraStatus({ connected: false });
        return;
      }
      renderTetherCameraStatus(r.status || { connected: true });
      window.BagBridgeAPI?.showToast?.(`Fotocamera connessa: ${r.status?.model || "USB PTP"}`, 2400);
      startTetherPolling();
    } catch (err) {
      window.BagBridgeAPI?.showToast?.("Errore connessione Tether: " + (err.message || err));
    } finally {
      if (cBtn) cBtn.disabled = false;
    }
  }

  async function disconnectTetherCamera() {
    await setTetherLiveView(false);
    try { await fetch("/api/tether/disconnect", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }); } catch (_) {}
    renderTetherCameraStatus({ connected: false });
    window.BagBridgeAPI?.showToast?.("Fotocamera disconnessa", 1800);
  }

  function attachLiveViewStream() {
    const lvImg = $("#tether-lv-img");
    if (lvImg) {
      lvImg.src = `/api/tether/liveview.mjpg?t=${Date.now()}`;
    }
    const tbBtn = $("#tether-lv-toggle");
    if (tbBtn) { tbBtn.textContent = "⏸ Interrompi Live View"; tbBtn.classList.add("active"); }
    $("#tether-btn-lv-circle")?.classList.add("active");
    dev.tetherViewMode = "live";
    if ($("#tether-filename")) $("#tether-filename").textContent = `Live View · ${dev.tetherStatus?.model || "Fotocamera"}`;
    updateTetherViewVisibility();
    startTetherAnalysisLoop();
  }

  async function setTetherLiveView(enable) {
    if (enable && !dev.tetherConnected) {
      if (dev.tetherCameras.length > 0) {
        await connectTetherCamera(Number($("#tether-cam-select")?.value || 0));
      } else {
        await refreshTetherCameras(true);
      }
      if (!dev.tetherConnected) {
        window.BagBridgeAPI?.showToast?.("Collega prima una fotocamera USB PTP (es. Sony PC Remote / Nikon / Fuji / Canon)", 3000);
        return;
      }
    }
    try {
      const r = await fetch("/api/tether/liveview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enable: Boolean(enable) }),
      }).then((x) => x.json());
      if (!r.ok && enable) {
        window.BagBridgeAPI?.showToast?.(r.error || "Impossibile avviare Live View");
        return;
      }
      dev.tetherLiveView = Boolean(enable);
      if (dev.tetherLiveView) {
        attachLiveViewStream();
      } else {
        const lvImg = $("#tether-lv-img");
        if (lvImg) lvImg.src = "";
        const tbBtn = $("#tether-lv-toggle");
        if (tbBtn) { tbBtn.textContent = "▶ Avvia Live View"; tbBtn.classList.remove("active"); }
        $("#tether-btn-lv-circle")?.classList.remove("active");
        if (dev.tetherCurrentPath) dev.tetherViewMode = "shot";
        updateTetherViewVisibility();
      }
    } catch (err) {
      window.BagBridgeAPI?.showToast?.("Errore Live View: " + (err.message || err));
    }
  }

  async function stepTetherProp(code, delta) {
    if (!dev.tetherConnected || !code) return;
    try {
      const r = await fetch("/api/tether/step", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, delta }),
      }).then((x) => x.json());
      if (r.status) renderTetherCameraStatus(r.status);
    } catch (_) {}
  }

  async function setTetherProp(code, value) {
    if (!dev.tetherConnected || !code) return;
    try {
      const r = await fetch("/api/tether/set", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, value }),
      }).then((x) => x.json());
      if (r.status) renderTetherCameraStatus(r.status);
    } catch (_) {}
  }

  async function sendTetherFocus(action, delta = 0) {
    if (!dev.tetherConnected) {
      window.BagBridgeAPI?.showToast?.("Connetti prima la fotocamera");
      return;
    }
    try {
      await fetch("/api/tether/focus", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, delta }),
      });
    } catch (_) {}
  }

  function loadNextCapturePrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem("bagbridge_tether_next_adj") || "null");
      if (saved && typeof saved === "object") {
        if (saved.mode) dev.tetherNextAdjMode = saved.mode;
        if (typeof saved.includeLayers === "boolean") dev.tetherNextIncludeLayers = saved.includeLayers;
        if (typeof saved.includeCrop === "boolean") dev.tetherNextIncludeCrop = saved.includeCrop;
        if (typeof saved.autoOpenDev === "boolean") dev.tetherAutoOpenDev = saved.autoOpenDev;
      }
    } catch (_) {}
    if ($("#tether-next-adj-mode")) $("#tether-next-adj-mode").value = dev.tetherNextAdjMode;
    if ($("#tether-next-adj-layers")) $("#tether-next-adj-layers").checked = dev.tetherNextIncludeLayers;
    if ($("#tether-next-adj-crop")) $("#tether-next-adj-crop").checked = dev.tetherNextIncludeCrop;
    if ($("#tether-auto-open-dev")) $("#tether-auto-open-dev").checked = dev.tetherAutoOpenDev;
    updateNextCaptureUi();
  }

  function saveNextCapturePrefs() {
    try {
      localStorage.setItem("bagbridge_tether_next_adj", JSON.stringify({
        mode: dev.tetherNextAdjMode,
        includeLayers: dev.tetherNextIncludeLayers,
        includeCrop: dev.tetherNextIncludeCrop,
        autoOpenDev: dev.tetherAutoOpenDev,
      }));
    } catch (_) {}
    updateNextCaptureUi();
  }

  function updateNextCaptureUi() {
    const mode = dev.tetherNextAdjMode || "none";
    const badge = $("#tether-next-adj-badge");
    if (badge) {
      const active = mode !== "none";
      badge.textContent = active ? "Attivo" : "Spento";
      badge.style.background = active ? "rgba(34,197,94,0.18)" : "";
      badge.style.color = active ? "#4ADE80" : "";
    }
    const info = $("#tether-next-adj-info");
    if (!info) return;
    const baseName = (p) => (p ? p.split(/[\\/]/).pop() : "");
    if (mode === "none") {
      info.textContent = "Nessuna regolazione automatica: ogni scatto parte originale.";
    } else if (mode === "last_shot") {
      const src = dev.tetherLastShotPath || dev.tetherCurrentPath || dev.currentPath;
      info.textContent = src
        ? `Sorgente: ${baseName(src)} (copia automatica sidecar sullo scatto successivo)`
        : "Sorgente: ultimo scatto modificato (Sidecar-Only)";
    } else if (mode === "active_dev") {
      info.textContent = dev.currentPath
        ? `Sorgente fissa (Sviluppo): ${baseName(dev.currentPath)}`
        : "Apri una foto in Sviluppo per usarla come riferimento fisso";
    } else if (mode === "clipboard") {
      const nGrp = dev.clipboard?.groups?.length || 0;
      info.textContent = nGrp
        ? `Sorgente: Appunti (${nGrp} gruppi copiati con Copia…)`
        : "Usa «Copia…» in Sviluppo per scegliere quali regolazioni copiare";
    }
  }

  function buildClipboardNextCaptureSettings() {
    if (!dev.clipboard?.settings || !dev.clipboard?.groups?.length) return null;
    const map = {
      cameraProfile: ["cameraProfile", "filmCurve"],
      wb: ["wbTemp", "wbTint"],
      exposure: ["exposure", "contrast", "brightness", "saturation", "vibrance"],
      hdr: ["hdrHighlights", "hdrShadows", "hdrWhites", "hdrBlacks"],
      curves: ["lumaCurve", "rgbCurve", "rCurve", "gCurve", "bCurve"],
      colorBalance: ["colorBalance"],
      colorEditor: ["colorEditor", "colorPick"],
      skinTone: ["skinTone"],
      bw: ["bw"],
      filmLut: ["filmSim", "lut"],
      grain: ["grain"],
      vignettePro: ["vignettePro", "vignette"],
      detail: ["clarity", "structure", "sharpness"],
      denoise: ["denoise"],
      lensGeo: ["lens", "geometry"],
      crop: ["crop"],
      layers: ["layers"],
    };
    const out = defaultAdjustSettings();
    dev.clipboard.groups.forEach((g) => {
      (map[g] || []).forEach((k) => {
        if (dev.clipboard.settings[k] !== undefined) out[k] = deepClone(dev.clipboard.settings[k]);
      });
    });
    return out;
  }

  async function applyNextCaptureAdjustments(newShotPath) {
    const mode = dev.tetherNextAdjMode || "none";
    if (!newShotPath || mode === "none") return { applied: false };
    let sourcePath = "";
    let overrideSettings = null;

    if (mode === "last_shot") {
      const prev = dev.tetherLastShotPath || dev.tetherCurrentPath || dev.currentPath || "";
      if (!prev || prev === newShotPath) return { applied: false };
      sourcePath = prev;
      if (prev === dev.currentPath && dev.settings) {
        overrideSettings = deepClone(dev.settings);
      }
    } else if (mode === "active_dev") {
      if (!dev.currentPath || dev.currentPath === newShotPath) return { applied: false };
      sourcePath = dev.currentPath;
      overrideSettings = deepClone(dev.settings);
    } else if (mode === "clipboard") {
      overrideSettings = buildClipboardNextCaptureSettings();
      if (!overrideSettings) return { applied: false };
      sourcePath = dev.currentPath || "";
    }

    try {
      const r = await fetch("/api/develop/copy-sidecar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetPath: newShotPath,
          sourcePath,
          includeCrop: Boolean(dev.tetherNextIncludeCrop),
          includeLayers: Boolean(dev.tetherNextIncludeLayers),
          overrideSettings,
        }),
      }).then((x) => x.json());
      if (r.ok && r.applied) {
        window.BagBridgeAPI?.markItemDevelop?.(newShotPath, true);
        renderPendingSessionThumbs([newShotPath]);
        return { applied: true, copiedMasks: r.copiedMasks || 0 };
      }
    } catch (_) {}
    return { applied: false };
  }

  async function handleIncomingTetherShot(shot) {
    if (!shot || !shot.path) return;
    // 1. Applica subito le Regolazioni Prossima Acquisizione (Sidecar-Only) PRIMA di aggiornare tetherLastShotPath!
    const nextRes = await applyNextCaptureAdjustments(shot.path);
    dev.tetherLastShotPath = shot.path;
    dev.tetherShotCount += 1;
    updateTetherShotBadge();
    updateNextCaptureUi();
    if (shot.counter && $("#tether-shot-counter")) {
      $("#tether-shot-counter").value = String(shot.counter);
      updateTetherNamingPreview();
    }
    const shotEntry = { ...shot, hasDevelop: Boolean(nextRes.applied) };
    dev.tetherRecentShots = [shotEntry, ...dev.tetherRecentShots.filter((x) => x.path !== shot.path)].slice(0, 30);
    window.BagBridgeDevelop?.watchPreviewQueue?.();
    renderTetherRecentStrip();
    showTetherImage(shot.path, shot.name, !dev.tetherLiveView);
    const szMb = shot.size ? ` (${(shot.size / (1024 * 1024)).toFixed(1)} MB)` : "";
    const devNote = nextRes.applied
      ? (nextRes.copiedMasks > 0 ? ` · ✦ Regolazioni + ${nextRes.copiedMasks} maschere applicate` : " · ✦ Regolazioni applicate")
      : "";
    window.BagBridgeAPI?.showToast?.(`Scatto salvato: ${shot.name}${szMb}${devNote}`, 3200);
    if ($("#tether-sync-lib")?.checked !== false) {
      const dest = getEffectiveTetherFolder();
      if (dest && window.BagBridgeAPI?.getCurrentPath?.() === dest) {
        await window.BagBridgeAPI?.refreshFolder?.();
      }
    }
    // Se stai lavorando in Sviluppo (es. scatti con Cmd+K / pulsante camera), apri subito il nuovo scatto già sviluppato!
    if (dev.workspace === "develop" && dev.tetherAutoOpenDev) {
      renderFilmstrip();
      dev.selectedPaths.clear();
      dev.selectedPaths.add(shot.path);
      loadDevelopImage(shot.path, true);
    }
  }

  async function triggerTetherCapture() {
    if (dev.tetherCapturing) return;
    if (!dev.tetherConnected) {
      await refreshTetherCameras(true);
      if (!dev.tetherConnected) {
        window.BagBridgeAPI?.showToast?.("Collega prima una fotocamera USB PTP per scattare (Cmd/Ctrl+K)");
        return;
      }
    }
    await ensureInitialTetherFolder();
    let dest = getEffectiveTetherFolder();
    if (!dest || dest === "/") {
      const pick = await fetch("/api/dialog/pick-folder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Scegli la cartella dove salvare gli scatti" }),
      }).then((x) => x.json());
      if (!pick.ok || pick.canceled || !pick.folder) return;
      dest = pick.folder;
      await setTetherDestDir(dest, { persist: true, syncLib: true, restartIfWatching: false });
    }
    dev.tetherCapturing = true;
    $("#tether-btn-shutter-big")?.classList.add("capturing");
    const capBtn = $("#tether-capture-btn");
    if (capBtn) { capBtn.disabled = true; capBtn.textContent = "⏳ Acquisizione…"; }
    try {
      const r = await fetch("/api/tether/capture", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          destDir: dest,
          namePrefix: dev.tetherNamePrefix,
          counter: dev.tetherCounter,
        }),
      }).then((x) => x.json());
      if (!r.ok) {
        window.BagBridgeAPI?.showToast?.(r.error || "Errore durante lo scatto", 3400);
      } else if (r.path) {
        if (r.shotSeq) dev.tetherShotSeq = Math.max(dev.tetherShotSeq, r.shotSeq);
        await handleIncomingTetherShot(r);
      } else {
        window.BagBridgeAPI?.showToast?.("Comando scatto inviato alla fotocamera", 2000);
      }
    } catch (err) {
      window.BagBridgeAPI?.showToast?.("Errore scatto remoto: " + (err.message || err));
    } finally {
      dev.tetherCapturing = false;
      $("#tether-btn-shutter-big")?.classList.remove("capturing");
      if (capBtn) { capBtn.disabled = false; capBtn.textContent = "📷 Acquisisci"; }
    }
  }

  function startTetherPolling() {
    if (dev.tetherPollTimer) return;
    dev.tetherPollTimer = setInterval(async () => {
      if (!dev.tetherConnected || dev.tetherCapturing) return;
      try {
        const r = await fetch("/api/tether/status").then((x) => x.json());
        if (!r.ok) return;
        if (r.status && dev.workspace === "tether") renderTetherCameraStatus(r.status);
        const badge = $("#tether-lv-badge");
        if (badge && dev.tetherLiveView) {
          badge.textContent = r.fps > 0 ? `LIVE · ${Math.round(r.fps)} fps` : "LIVE";
        }
        if (r.shotSeq && r.shotSeq > dev.tetherShotSeq && Array.isArray(r.recentShots) && r.recentShots.length) {
          const fresh = r.recentShots.filter((s) => s.seq > dev.tetherShotSeq).reverse();
          dev.tetherShotSeq = r.shotSeq;
          for (const s of fresh) await handleIncomingTetherShot(s);
        }
      } catch (_) {}
    }, 1500);
  }

  function startTetherAnalysisLoop() {
    if (dev.tetherHistTimer) return;
    dev.tetherHistTimer = setInterval(() => {
      if (dev.workspace === "tether") updateTetherAnalysis();
    }, 280);
  }

  function getEffectiveTetherFolder() {
    const inpVal = ($("#tether-dest-dir")?.value || "").trim();
    const curLib = window.BagBridgeAPI?.getCurrentPath?.() || "";
    const pick = dev.tetherDestDir || inpVal || curLib;
    return (pick && pick !== "/") ? pick : "";
  }

  function updateTetherShotBadge() {
    const el = $("#tether-shot-count");
    if (el) el.textContent = dev.tetherShotCount === 1 ? "1 scatto" : `${dev.tetherShotCount} scatti`;
  }

  async function setTetherDestDir(folder, opts = {}) {
    const { persist = true, syncLib = true, restartIfWatching = true } = opts;
    const raw = String(folder || "").trim();
    const clean = raw === "/" ? "" : raw;
    dev.tetherDestDir = clean;
    const inp = $("#tether-dest-dir");
    if (inp) {
      inp.value = clean;
      inp.title = clean || "Scegli una cartella di destinazione per gli scatti";
    }
    if (persist) {
      try {
        if (clean) localStorage.setItem("bagbridge_tether_dest", clean);
        else localStorage.removeItem("bagbridge_tether_dest");
      } catch (_) {}
    }
    syncTetherDaemonConfig();
    if (clean && syncLib && $("#tether-sync-lib")?.checked !== false) {
      const curLib = window.BagBridgeAPI?.getCurrentPath?.() || "";
      if (curLib !== clean) {
        try { await window.BagBridgeAPI?.navigateTo?.(clean, true); } catch (_) {}
      }
    }
    const st = $("#tether-watch-status");
    if (dev.tetherWatchTimer && restartIfWatching) {
      clearInterval(dev.tetherWatchTimer);
      dev.tetherWatchTimer = null;
      await startTetherWatchOn(clean);
    } else if (st && !dev.tetherWatchTimer) {
      st.textContent = clean
        ? `Destinazione scatti: ${clean}`
        : "Pronto · Scegli una cartella di destinazione e collega la fotocamera USB PTP";
    }
  }

  async function ensureInitialTetherFolder() {
    try {
      const sp = localStorage.getItem("bagbridge_tether_prefix");
      const sc = localStorage.getItem("bagbridge_tether_counter");
      if (sp !== null && $("#tether-name-prefix") && !$("#tether-name-prefix").value) $("#tether-name-prefix").value = sp;
      if (sc && $("#tether-shot-counter")) $("#tether-shot-counter").value = sc;
      updateTetherNamingPreview();
    } catch (_) {}
    const curLib = window.BagBridgeAPI?.getCurrentPath?.() || "";
    if (!dev.tetherDestDir) {
      let saved = "";
      try { saved = localStorage.getItem("bagbridge_tether_dest") || ""; } catch (_) {}
      if (saved && saved !== "/") {
        try {
          const chk = await fetch(`/api/browse?path=${encodeURIComponent(saved)}`).then((r) => r.json());
          if (chk.ok) {
            await setTetherDestDir(saved, { persist: false, syncLib: false, restartIfWatching: false });
            return;
          }
        } catch (_) {}
      }
      if (curLib && curLib !== "/") {
        await setTetherDestDir(curLib, { persist: false, syncLib: false, restartIfWatching: false });
      }
    }
  }

  async function startTetherWatchOn(folder) {
    const btn = $("#tether-watch-toggle"), st = $("#tether-watch-status");
    if (!folder) return;
    dev.tetherKnownFiles = new Set();
    try {
      const initRes = await fetch(`/api/browse?path=${encodeURIComponent(folder)}`).then((r) => r.json());
      if (initRes.ok) {
        (initRes.items || []).forEach((x) => {
          if (!x.isDir && (x.kind === "image" || x.kind === "raw" || x.kind === "hdr")) dev.tetherKnownFiles.add(x.path);
        });
      }
    } catch (_) {}
    if (btn) btn.textContent = "⏹ Ferma Hot Folder";
    if (st) st.textContent = `Hot Folder attivo su: ${folder}`;
    dev.tetherWatchTimer = setInterval(async () => {
      try {
        const res = await fetch(`/api/browse?path=${encodeURIComponent(folder)}`).then((r) => r.json());
        if (!res.ok) return;
        const fresh = (res.items || []).filter(
          (x) => !x.isDir && (x.kind === "image" || x.kind === "raw" || x.kind === "hdr") && !dev.tetherKnownFiles.has(x.path)
        );
        if (fresh.length) {
          fresh.sort((a, b) => b.mtime - a.mtime);
          fresh.forEach((f) => dev.tetherKnownFiles.add(f.path));
          for (const f of fresh) {
            await handleIncomingTetherShot({ path: f.path, name: f.name, size: f.size || 0 });
          }
        }
      } catch (_) {}
    }, 1200);
  }

  async function toggleTetherWatch() {
    const btn = $("#tether-watch-toggle"), st = $("#tether-watch-status");
    if (dev.tetherWatchTimer) {
      clearInterval(dev.tetherWatchTimer);
      dev.tetherWatchTimer = null;
      if (btn) btn.textContent = "▶ Hot Folder";
      if (st) st.textContent = `Hot Folder in pausa · ${getEffectiveTetherFolder() || "nessuna cartella"}`;
      return;
    }
    let folder = getEffectiveTetherFolder();
    if (!folder) {
      try {
        const r = await fetch("/api/dialog/pick-folder", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: "Scegli la cartella di destinazione degli scatti Tether" }),
        }).then((x) => x.json());
        if (r.ok && r.folder) {
          folder = r.folder;
          await setTetherDestDir(folder, { persist: true, syncLib: true, restartIfWatching: false });
        }
      } catch (_) {}
    }
    if (!folder) {
      window.BagBridgeAPI?.showToast?.("Scegli prima una cartella di destinazione per gli scatti");
      return;
    }
    await startTetherWatchOn(folder);
  }

  // ============================================================================
  // SWITCH WORKSPACE (PRESERVA DISPLAY:GRID IN LIBRERIA!)
  // ============================================================================
  function switchWorkspace(ws) {
    dev.workspace = ws;
    document.body.dataset.workspace = ws;
    $$(".ws-tab").forEach((b) => b.classList.toggle("active", b.dataset.ws === ws));
    $("#workspace").style.display = ws === "library" ? "" : "none";
    $("#develop-workspace").style.display = ws === "develop" ? "flex" : "none";
    $("#tether-workspace").style.display = ws === "tether" ? "flex" : "none";
    if ($("#dev-floating-layer")) $("#dev-floating-layer").style.display = ws === "develop" ? "" : "none";
    if (ws === "develop") {
      const selImgs = (window.BagBridgeAPI?.getSelectedItems?.() || []).filter((it) => !it.isDir && (it.kind === "image" || it.kind === "raw" || it.kind === "hdr"));
      if (selImgs.length > 0) {
        dev.selectedPaths.clear();
        selImgs.forEach((it) => dev.selectedPaths.add(it.path));
        dev.selectionAnchor = selImgs[0].path;
        if (selImgs.length >= 2) dev.compareMode = true;
      }
      renderFilmstrip();
      const target = selImgs[0]?.path || dev.currentPath || getDevelopableItems()[0]?.path || "";
      if (target) loadDevelopImage(target, true); else requestAnimationFrame(() => applyZoomUi());
    } else if (ws === "tether") {
      ensureInitialTetherFolder();
      updateNextCaptureUi();
      refreshTetherCameras(true);
      startTetherPolling();
      startTetherAnalysisLoop();
      const sel = (window.BagBridgeAPI?.getSelectedItems?.() || []).find((it) => !it.isDir && (it.kind === "image" || it.kind === "raw" || it.kind === "hdr"));
      if (sel && !dev.tetherLiveView) showTetherImage(sel.path, sel.name, true);
      else if (dev.currentPath && !dev.tetherCurrentPath && !dev.tetherLiveView) showTetherImage(dev.currentPath, dev.currentName, true);
      renderTetherLayersMirror();
      requestAnimationFrame(() => { applyTetherZoomUi(); drawTetherGrid(); updateTetherAnalysis(); });
    }
  }

  // ============================================================================
  // BINDING EVENTI COMPLETI
  // ============================================================================
  function bindDevelopEvents() {
    $$(".ws-tab").forEach((btn) => btn.addEventListener("click", () => switchWorkspace(btn.dataset.ws)));

    // Categorie pannello Sviluppo: Scopes (#1) + Layers & Masks (#2) restano sempre visibili
    // in ogni scheda categoria (pur restando 100% spostabili/riordinabili liberamente!)
    $$(".dev-cat-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const cat = btn.dataset.dcat;
        $$(".dev-cat-tab").forEach((b) => b.classList.toggle("active", b === btn));
        $$("#dev-tools-scroll .dev-card, #dev-dock-left-scroll .dev-card").forEach((card) => {
          const alwaysVis = card.dataset.alwaysVisible === "1";
          card.style.display = (cat === "all" || alwaysVis || card.dataset.dsec === cat) ? "" : "none";
        });
      });
    });

    // Pulsanti rapidi Pannello Livelli in Tether (sotto Istogramma Esposizione)
    $("#tether-add-layer-btn")?.addEventListener("click", async (e) => {
      e.stopPropagation();
      const targetPath = dev.tetherCurrentPath || dev.currentPath;
      if (targetPath && targetPath !== dev.currentPath) {
        await loadDevelopImage(targetPath, false);
      }
      addNewLayer("adjust", false);
      window.BagBridgeAPI?.showToast?.("New adjustment layer added", 1600);
    });
    $("#tether-layers-open-dev")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const targetPath = dev.tetherCurrentPath || dev.currentPath;
      switchWorkspace("develop");
      if (targetPath && targetPath !== dev.currentPath) {
        loadDevelopImage(targetPath, true);
      }
    });

    // Maschere AI Offline (Soggetto, Sfondo, Cielo, Persona, Volto, Clicca Oggetto, Trova Oggetto Riquadro + Multi-Step Add/Sub)
    $$("#dev-ai-op-bar .dev-ai-op-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        setAiMaskOp(btn.dataset.aiop || "new");
      });
    });
    $$("#dev-ai-step-hud [data-hud-aiop]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        setAiMaskOp(btn.dataset.hudAiop || "add");
      });
    });
    $("#dev-ai-step-done")?.addEventListener("click", (e) => {
      e.stopPropagation();
      exitAiInteractiveModes(true);
    });
    $$("[data-aimask]").forEach((btn) => {
      btn.addEventListener("click", () => {
        exitAiInteractiveModes(false);
        runAiMaskAction(btn.dataset.aimask);
      });
    });
    $("#dev-ai-click-btn")?.addEventListener("click", () => {
      const nextOn = !dev.aiClickMode;
      dev.aiClickMode = nextOn;
      dev.aiBoxMode = false;
      $("#dev-ai-box-btn")?.classList.remove("active");
      if (dev.aiClickMode) {
        dev.wbPickMode = false; dev.cePickMode = false;
        $("#dev-wb-picker")?.classList.remove("active");
        $("#dev-ce-picker")?.classList.remove("active");
        setMaskTool("none");
        if (dev.penMode) setPenMode(false);
        dev.retouchTool = "off";
        $$("[data-rtool]").forEach((b) => b.classList.toggle("active", b.dataset.rtool === "off"));
        window.BagBridgeAPI?.showToast?.("Clicca le parti dell'oggetto una dopo l'altra (+ Aggiungi / Alt = Sottrai · Esc = Fine)", 3000);
      } else {
        dev.aiStepCount = 0;
      }
      $("#dev-ai-click-btn")?.classList.toggle("active", dev.aiClickMode);
      if ($("#dev-gl-canvas")) $("#dev-gl-canvas").style.cursor = dev.aiClickMode ? "crosshair" : "";
      updateAiStepHud();
    });
    $("#dev-ai-box-btn")?.addEventListener("click", () => {
      const nextOn = !dev.aiBoxMode;
      dev.aiBoxMode = nextOn;
      dev.aiClickMode = false;
      $("#dev-ai-click-btn")?.classList.remove("active");
      if (dev.aiBoxMode) {
        dev.wbPickMode = false; dev.cePickMode = false;
        $("#dev-wb-picker")?.classList.remove("active");
        $("#dev-ce-picker")?.classList.remove("active");
        setMaskTool("none");
        if (dev.penMode) setPenMode(false);
        dev.retouchTool = "off";
        $$("[data-rtool]").forEach((b) => b.classList.toggle("active", b.dataset.rtool === "off"));
        window.BagBridgeAPI?.showToast?.("AI Find Object multi-step: trascina riquadri (o clicca) sulle singole parti per costruire una maschera complessa (Alt = Sottrai · Esc = Fine)", 3600);
      } else {
        dev.aiStepCount = 0;
      }
      $("#dev-ai-box-btn")?.classList.toggle("active", dev.aiBoxMode);
      if ($("#dev-gl-canvas")) $("#dev-gl-canvas").style.cursor = dev.aiBoxMode ? "crosshair" : "";
      updateAiStepHud();
    });

    // Toggle Auto-Refine automatico su Soggetto/Sfondo/Persona + Tasto comando 1-clic "✦ Auto-Refine Maschera"
    try {
      const savedAr = localStorage.getItem("bagbridge_ai_autorefine");
      if (savedAr !== null) dev.aiAutoRefine = savedAr === "1";
    } catch (_) {}
    const aiArChk = $("#dev-ai-autorefine");
    if (aiArChk) {
      aiArChk.checked = dev.aiAutoRefine;
      aiArChk.addEventListener("change", (e) => {
        dev.aiAutoRefine = e.target.checked;
        try { localStorage.setItem("bagbridge_ai_autorefine", dev.aiAutoRefine ? "1" : "0"); } catch (_) {}
        window.BagBridgeAPI?.showToast?.(
          dev.aiAutoRefine ? "Auto-Refine automatico ATTIVO sulle nuove maschere Soggetto/Persona" : "Auto-Refine automatico disattivato",
          2400
        );
      });
    }
    $("#dev-ai-autorefine-now")?.addEventListener("click", () => {
      if (!dev.activeLayerId || !dev.baseCanvas) {
        window.BagBridgeAPI?.showToast?.("Seleziona prima un livello con maschera (es. Soggetto AI o Persona AI)");
        return;
      }
      const mc = ensureLayerMaskCanvas(dev.activeLayerId);
      const snap = document.createElement("canvas");
      snap.width = MASK_RES; snap.height = MASK_RES;
      snap.getContext("2d").drawImage(mc, 0, 0, MASK_RES, MASK_RES);
      dev.refineBaseSnapshot = { layerId: dev.activeLayerId, canvas: snap };
      applyTrimapAutoRefine(snap, mc, dev.baseCanvas, { bandRadius: 9, radius: 12, contrast: 74 });
      renderLayersPanel();
      scheduleRender(true);
      saveLayerMaskToDisk(dev.activeLayerId);
      pushHistory("Auto-Refine Maschera (Trimap RGB)");
      window.BagBridgeAPI?.showToast?.("Auto-Refine applicato sui bordi della maschera attiva (interno protetto)", 2600);
    });

    // Rifinisci Maschera Pro (Color Guided Filter RGB 3x3 — anteprima interattiva su snapshot base!)
    const ensureRefineSnapshot = () => {
      if (!dev.activeLayerId) return null;
      if (dev.refineBaseSnapshot && dev.refineBaseSnapshot.layerId === dev.activeLayerId) {
        return dev.refineBaseSnapshot.canvas;
      }
      const mc = ensureLayerMaskCanvas(dev.activeLayerId);
      const snap = document.createElement("canvas");
      snap.width = MASK_RES; snap.height = MASK_RES;
      snap.getContext("2d").drawImage(mc, 0, 0, MASK_RES, MASK_RES);
      dev.refineBaseSnapshot = { layerId: dev.activeLayerId, canvas: snap };
      return snap;
    };
    const getRefineOpts = () => ({
      radius: Number($("#dev-ref-radius")?.value || 16),
      contrast: Number($("#dev-ref-contrast")?.value || 68),
      shift: Number($("#dev-ref-shift")?.value || 0),
      feather: Number($("#dev-ref-feather")?.value || 0),
    });
    const runLiveMaskRefine = (commitHistory = false) => {
      if (!dev.activeLayerId || !dev.baseCanvas) return;
      const snap = ensureRefineSnapshot();
      const mc = ensureLayerMaskCanvas(dev.activeLayerId);
      applyColorGuidedRefine(snap, mc, dev.baseCanvas, getRefineOpts());
      renderLayersPanel();
      scheduleRender(true);
      if (commitHistory) {
        saveLayerMaskToDisk(dev.activeLayerId);
        pushHistory("Rifinisci Maschera (Bordi RGB)");
      }
    };

    $("#dev-mask-refine")?.addEventListener("click", () => {
      if (!dev.activeLayerId || !dev.baseCanvas) return;
      dev.refineBaseSnapshot = null;
      runLiveMaskRefine(true);
      window.BagBridgeAPI?.showToast?.("Maschera rifinita sui bordi RGB reali (regola i 4 cursori per perfezionare)", 2800);
    });
    $("#dev-mask-refine-reset")?.addEventListener("click", () => {
      [["#dev-ref-radius", "#dev-ref-radius-v", 16], ["#dev-ref-contrast", "#dev-ref-contrast-v", 68], ["#dev-ref-shift", "#dev-ref-shift-v", 0], ["#dev-ref-feather", "#dev-ref-feather-v", 0]].forEach(([id, vid, v]) => {
        if ($(id)) $(id).value = String(v);
        if ($(vid)) $(vid).textContent = String(v);
      });
      if (dev.activeLayerId && dev.refineBaseSnapshot && dev.refineBaseSnapshot.layerId === dev.activeLayerId) {
        const mc = ensureLayerMaskCanvas(dev.activeLayerId);
        mc.getContext("2d").drawImage(dev.refineBaseSnapshot.canvas, 0, 0, MASK_RES, MASK_RES);
        dev.refineBaseSnapshot = null;
        renderLayersPanel(); scheduleRender(true); saveLayerMaskToDisk(dev.activeLayerId);
      }
    });
    [["#dev-ref-radius", "#dev-ref-radius-v"], ["#dev-ref-contrast", "#dev-ref-contrast-v"], ["#dev-ref-shift", "#dev-ref-shift-v"], ["#dev-ref-feather", "#dev-ref-feather-v"]].forEach(([id, vid]) => {
      $(id)?.addEventListener("input", (e) => {
        if ($(vid)) $(vid).textContent = String(Math.round(Number(e.target.value)));
        clearTimeout(dev.refineTimer);
        dev.refineTimer = setTimeout(() => runLiveMaskRefine(false), 45);
      });
      $(id)?.addEventListener("change", () => {
        clearTimeout(dev.refineTimer);
        runLiveMaskRefine(true);
      });
    });

    $("#dev-mask-expand")?.addEventListener("click", () => {
      if (!dev.activeLayerId) return;
      dev.refineBaseSnapshot = null;
      morphMaskCanvas(ensureLayerMaskCanvas(dev.activeLayerId), "expand");
      renderLayersPanel(); scheduleRender(true); saveLayerMaskToDisk(dev.activeLayerId);
      pushHistory("Espandi maschera");
    });
    $("#dev-mask-contract")?.addEventListener("click", () => {
      if (!dev.activeLayerId) return;
      dev.refineBaseSnapshot = null;
      morphMaskCanvas(ensureLayerMaskCanvas(dev.activeLayerId), "contract");
      renderLayersPanel(); scheduleRender(true); saveLayerMaskToDisk(dev.activeLayerId);
      pushHistory("Contrai maschera");
    });
    $("#dev-mask-feather-btn")?.addEventListener("click", () => {
      if (!dev.activeLayerId) return;
      dev.refineBaseSnapshot = null;
      morphMaskCanvas(ensureLayerMaskCanvas(dev.activeLayerId), "feather");
      renderLayersPanel(); scheduleRender(true); saveLayerMaskToDisk(dev.activeLayerId);
      pushHistory("Sfuma maschera");
    });

    // Luma Range GPU live sul livello attivo
    const getActiveLyr = () => (dev.settings.layers || []).find((l) => l.id === dev.activeLayerId) || null;
    $("#dev-lr-enabled")?.addEventListener("change", (e) => {
      const lyr = getActiveLyr(); if (!lyr) return;
      if (!lyr.lumaRange) lyr.lumaRange = { enabled: false, min: 0, max: 100, feather: 18 };
      lyr.lumaRange.enabled = e.target.checked;
      scheduleRender(true); scheduleSidecarSave(); pushHistory("Luma Range");
    });
    [["#dev-lr-min", "#dev-lr-min-v", "min"], ["#dev-lr-max", "#dev-lr-max-v", "max"], ["#dev-lr-feather", "#dev-lr-feather-v", "feather"]].forEach(([id, vid, prop]) => {
      $(id)?.addEventListener("input", (e) => {
        const lyr = getActiveLyr(); if (!lyr) return;
        if (!lyr.lumaRange) lyr.lumaRange = { enabled: true, min: 0, max: 100, feather: 18 };
        lyr.lumaRange.enabled = true;
        if ($("#dev-lr-enabled")) $("#dev-lr-enabled").checked = true;
        const v = Number(e.target.value);
        lyr.lumaRange[prop] = v;
        $(vid).textContent = String(Math.round(v));
        scheduleRender(true); scheduleSidecarSave();
      });
      $(id)?.addEventListener("change", () => pushHistory(`Luma Range ${prop}`));
    });
    $("#dev-lr-reset")?.addEventListener("click", () => {
      const lyr = getActiveLyr(); if (!lyr) return;
      lyr.lumaRange = { enabled: false, min: 0, max: 100, feather: 18 };
      renderLayersPanel(); scheduleRender(true); scheduleSidecarSave(); pushHistory("Reset Luma Range");
    });

    // Auto-Bilanciamento AI (1 clic)
    $("#dev-btn-auto-ai")?.addEventListener("click", runAutoBalanceAI);

    // Livelli & Maschere
    $("#dev-add-layer")?.addEventListener("click", () => addLayer("adjust", "", false));
    $("#dev-btn-mask-ov")?.addEventListener("click", () => {
      dev.showMaskOverlay = !dev.showMaskOverlay;
      $("#dev-btn-mask-ov").classList.toggle("active", dev.showMaskOverlay);
      scheduleRender(false);
    });
    $("#dev-layer-opacity")?.addEventListener("input", (e) => {
      const lyr = (dev.settings.layers || []).find((l) => l.id === dev.activeLayerId);
      if (!lyr) return;
      lyr.opacity = Number(e.target.value);
      $("#dev-layer-opacity-v").textContent = String(Math.round(lyr.opacity));
      scheduleRender(true); scheduleSidecarSave();
    });
    $("#dev-layer-opacity")?.addEventListener("change", () => { renderLayersPanel(); pushHistory("Opacità livello"); });

    $$("[data-mtool]").forEach((btn) => btn.addEventListener("click", () => setMaskTool(btn.dataset.mtool)));
    $("#dev-mask-fill")?.addEventListener("click", () => {
      if (!dev.activeLayerId) return;
      dev.refineBaseSnapshot = null;
      const g = ensureLayerMaskCanvas(dev.activeLayerId).getContext("2d");
      g.fillStyle = "#FFFFFF"; g.fillRect(0, 0, MASK_RES, MASK_RES);
      renderLayersPanel(); scheduleRender(true); saveLayerMaskToDisk(dev.activeLayerId); pushHistory("Riempi maschera");
    });
    $("#dev-mask-clear")?.addEventListener("click", () => {
      if (!dev.activeLayerId) return;
      dev.refineBaseSnapshot = null;
      const g = ensureLayerMaskCanvas(dev.activeLayerId).getContext("2d");
      g.fillStyle = "#000000"; g.fillRect(0, 0, MASK_RES, MASK_RES);
      renderLayersPanel(); scheduleRender(true); saveLayerMaskToDisk(dev.activeLayerId); pushHistory("Svuota maschera");
    });
    $("#dev-mask-invert")?.addEventListener("click", () => {
      const lyr = (dev.settings.layers || []).find((l) => l.id === dev.activeLayerId);
      if (!lyr) return;
      lyr.inverted = !lyr.inverted;
      renderLayersPanel(); scheduleRender(true); scheduleSidecarSave(); pushHistory("Inverti maschera");
    });
    [["#dev-brush-size", "#dev-brush-size-v", "brushSize"], ["#dev-brush-feather", "#dev-brush-feather-v", "brushFeather"], ["#dev-brush-flow", "#dev-brush-flow-v", "brushFlow"]].forEach(([id, vid, prop]) => {
      $(id)?.addEventListener("input", (e) => { dev[prop] = Number(e.target.value); $(vid).textContent = String(dev[prop]); drawHudOverlay(); });
    });
    $("#dev-brush-autorefine")?.addEventListener("change", (e) => {
      dev.brushAutoRefine = e.target.checked;
      const hint = $("#dev-brush-ar-hint");
      if (hint) hint.textContent = dev.brushAutoRefine ? "Attivo" : "Libero";
      window.BagBridgeAPI?.showToast?.(
        dev.brushAutoRefine ? "Auto-Rifinisci (Bordi RGB) ATTIVO su Pennello e Gomma" : "Pennello e Gomma in modalità libera (Auto-Rifinisci spento)",
        2200
      );
    });

    // Ritocco (Polvere / Ripara / Clona)
    $$("[data-rtool]").forEach((btn) => {
      btn.addEventListener("click", () => {
        dev.retouchTool = btn.dataset.rtool;
        if (dev.retouchTool !== "off") setMaskTool("none");
        $$("[data-rtool]").forEach((b) => b.classList.toggle("active", b.dataset.rtool === dev.retouchTool));
        applyZoomUi();
      });
    });
    [["#dev-retouch-r", "#dev-retouch-rv", "retouchRadius"], ["#dev-retouch-f", "#dev-retouch-fv", "retouchFeather"], ["#dev-retouch-op", "#dev-retouch-opv", "retouchOpacity"]].forEach(([id, vid, prop]) => {
      $(id)?.addEventListener("input", (e) => { dev[prop] = Number(e.target.value); $(vid).textContent = String(dev[prop]); drawHudOverlay(); });
    });
    $("#dev-retouch-undo")?.addEventListener("click", () => {
      if (!dev.settings.retouch?.length) return;
      dev.settings.retouch.pop();
      syncControlsFromSettings(); onSettingsChanged(true); pushHistory("Rimosso ultimo ritocco");
    });
    $("#dev-retouch-clear")?.addEventListener("click", () => {
      if (!dev.settings.retouch?.length) return;
      dev.settings.retouch = [];
      syncControlsFromSettings(); onSettingsChanged(true); pushHistory("Puliti ritocchi");
    });

    // Sliders principali (agiscono sul Livello attivo o sullo Sfondo!)
    $$("[data-dkey]").forEach((inp) => {
      const k = inp.dataset.dkey;
      inp.addEventListener("input", () => {
        const v = Number(inp.value);
        getActiveTargetSettings()[k] = v;
        const out = $(`[data-dval="${k}"]`);
        if (out) out.textContent = k === "exposure" ? v.toFixed(2) : String(Math.round(v));
        onSettingsChanged();
      });
      inp.addEventListener("change", () => pushHistory(`${k} ${inp.value}`));
      inp.addEventListener("dblclick", () => {
        inp.value = "0"; getActiveTargetSettings()[k] = 0;
        const out = $(`[data-dval="${k}"]`); if (out) out.textContent = k === "exposure" ? "0.00" : "0";
        onSettingsChanged(); pushHistory(`Reset ${k}`);
      });
    });

    $("#dev-film-curve")?.addEventListener("change", (e) => { dev.settings.filmCurve = e.target.value; onSettingsChanged(); pushHistory(`Curva base: ${e.target.value}`); });

    // Caratteristiche Base & Profilo Fotocamera (37 profili + Auto MakerNotes RAW)
    $("#dev-cam-auto")?.addEventListener("change", (e) => {
      if (!dev.settings.cameraProfile) dev.settings.cameraProfile = { auto: true, profile: "auto", strength: 100 };
      dev.settings.cameraProfile.auto = e.target.checked;
      if (e.target.checked) dev.settings.cameraProfile.profile = "auto";
      else if (dev.settings.cameraProfile.profile === "auto") dev.settings.cameraProfile.profile = "none";
      syncControlsFromSettings(); onSettingsChanged();
      pushHistory(e.target.checked ? "Profilo fotocamera Auto" : "Profilo fotocamera Manuale");
    });
    $("#dev-cam-profile")?.addEventListener("change", (e) => {
      if (!dev.settings.cameraProfile) dev.settings.cameraProfile = { auto: true, profile: "auto", strength: 100 };
      const val = e.target.value;
      dev.settings.cameraProfile.profile = val;
      dev.settings.cameraProfile.auto = (val === "auto");
      syncControlsFromSettings(); onSettingsChanged();
      const lbl = CAMERA_PROFILES[val]?.name || (val === "auto" ? "Automatico" : "Neutro");
      pushHistory(`Profilo: ${lbl}`);
    });
    $("#dev-cam-strength")?.addEventListener("input", (e) => {
      if (!dev.settings.cameraProfile) dev.settings.cameraProfile = { auto: true, profile: "auto", strength: 100 };
      const v = Number(e.target.value);
      dev.settings.cameraProfile.strength = v;
      if ($("#dev-cam-strength-v")) $("#dev-cam-strength-v").textContent = String(Math.round(v));
      onSettingsChanged();
    });
    $("#dev-cam-strength")?.addEventListener("change", () => pushHistory("Intensità profilo fotocamera"));
    $("#dev-cam-strength")?.addEventListener("dblclick", (e) => {
      e.target.value = "100";
      if (!dev.settings.cameraProfile) dev.settings.cameraProfile = { auto: true, profile: "auto", strength: 100 };
      dev.settings.cameraProfile.strength = 100;
      if ($("#dev-cam-strength-v")) $("#dev-cam-strength-v").textContent = "100";
      onSettingsChanged(); pushHistory("Reset intensità profilo");
    });

    // Auto-griglia di guida mentre distorci/inclini/correggi prospettiva!
    const setAutoGuide = (on) => {
      const g = $("#dev-geo-grid"), chk = $("#dev-geo-grid-chk");
      if (g) g.style.display = (on || chk?.checked) ? "block" : "none";
    };

    // Correzione Lente con Profili Ottici (Lensfun-style)
    const parseFocalExif = () => {
      const m = String(dev.currentExif?.focalLength || "").match(/(\d+(?:\.\d+)?)/);
      return m ? parseFloat(m[1]) : 0;
    };
    const evalProfilePoints = (prof, focalMm) => {
      const pts = prof?.points || [[50, 0, 0, 0]];
      if (pts.length === 1 || focalMm <= 0 || focalMm <= pts[0][0]) return { distortion: pts[0][1], vignette: pts[0][2], ca: pts[0][3] };
      if (focalMm >= pts[pts.length - 1][0]) { const l = pts[pts.length - 1]; return { distortion: l[1], vignette: l[2], ca: l[3] }; }
      for (let i = 0; i < pts.length - 1; i++) {
        if (pts[i][0] <= focalMm && focalMm <= pts[i + 1][0]) {
          const t = (focalMm - pts[i][0]) / Math.max(1e-5, pts[i + 1][0] - pts[i][0]);
          return {
            distortion: Math.round((pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t) * 2) / 2,
            vignette: Math.round(pts[i][2] + (pts[i + 1][2] - pts[i][2]) * t),
            ca: Math.round((pts[i][3] + (pts[i + 1][3] - pts[i][3]) * t) * 2) / 2,
          };
        }
      }
      return { distortion: pts[0][1], vignette: pts[0][2], ca: pts[0][3] };
    };
    const populateLensSelect = (brandFilter = "", queryText = "") => {
      const sel = $("#dev-lens-profile");
      if (!sel) return;
      const curVal = dev.settings.lens?.profile || "";
      const q = String(queryText || "").trim().toLowerCase();
      const qTokens = q ? q.split(/\s+/).filter(Boolean) : [];
      const isItL = window.BagBridgeI18n?.getLang?.() === "it";
      sel.innerHTML = `<option value="">${isItL ? "— Nessun profilo (Manuale) —" : "— No profile (Manual) —"}</option>`;
      const filtered = dev.lensProfiles.filter((p) => {
        if (brandFilter && p.brand !== brandFilter) return false;
        if (qTokens.length) {
          const hay = `${p.brand} ${p.name}`.toLowerCase();
          if (!qTokens.every((t) => hay.includes(t))) return false;
        }
        return true;
      });
      filtered.forEach((p) => {
        const opt = document.createElement("option");
        opt.value = p.id; opt.textContent = p.name;
        sel.appendChild(opt);
      });
      // Keep active profile selectable even if filtered out
      if (curVal && !filtered.some((p) => p.id === curVal)) {
        const activeP = dev.lensProfiles.find((p) => p.id === curVal);
        if (activeP) {
          const opt = document.createElement("option");
          opt.value = activeP.id; opt.textContent = activeP.name;
          sel.appendChild(opt);
        }
      }
      if (curVal) sel.value = curVal;
    };
    const refreshLensFilter = () => populateLensSelect($("#dev-lens-brand")?.value || "", $("#dev-lens-search")?.value || "");
    fetch("/api/develop/lens-profiles").then((r) => r.json()).then((d) => {
      if (d.ok && Array.isArray(d.profiles)) {
        dev.lensProfiles = d.profiles;
        const allOpt = $("#dev-lens-brand option[value='']");
        if (allOpt) allOpt.textContent = (window.BagBridgeI18n?.getLang?.() === "it" ? `Tutte le marche (${d.profiles.length})` : `All brands (${d.profiles.length})`);
        refreshLensFilter();
      }
    }).catch(() => {});

    $("#dev-lens-brand")?.addEventListener("change", refreshLensFilter);
    $("#dev-lens-search")?.addEventListener("input", refreshLensFilter);
    $("#dev-lens-enabled")?.addEventListener("change", (e) => {
      dev.settings.lens.enabled = e.target.checked;
      if (e.target.checked && dev.settings.lens.auto && dev.lensMatch && !dev.settings.lens.profile) {
        dev.settings.lens.profile = dev.lensMatch.id;
        dev.settings.lens.distortion = dev.lensMatch.distortion;
        dev.settings.lens.vignette = dev.lensMatch.vignette;
        dev.settings.lens.ca = dev.lensMatch.ca;
        syncControlsFromSettings();
      }
      onSettingsChanged(); pushHistory(e.target.checked ? "Attiva profilo lente" : "Disattiva profilo lente");
    });
    $("#dev-lens-auto")?.addEventListener("change", (e) => {
      dev.settings.lens.auto = e.target.checked;
      if (e.target.checked && dev.lensMatch) {
        dev.settings.lens.enabled = true;
        dev.settings.lens.profile = dev.lensMatch.id;
        dev.settings.lens.distortion = dev.lensMatch.distortion;
        dev.settings.lens.vignette = dev.lensMatch.vignette;
        dev.settings.lens.ca = dev.lensMatch.ca;
        syncControlsFromSettings();
        onSettingsChanged();
        pushHistory(`Auto lente: ${dev.lensMatch.name}`);
      }
    });
    $("#dev-lens-profile")?.addEventListener("change", (e) => {
      const pid = e.target.value;
      dev.settings.lens.profile = pid;
      if (pid) {
        const prof = dev.lensProfiles.find((p) => p.id === pid);
        if (prof) {
          const vals = evalProfilePoints(prof, parseFocalExif());
          dev.settings.lens.enabled = true;
          dev.settings.lens.distortion = vals.distortion;
          dev.settings.lens.vignette = vals.vignette;
          dev.settings.lens.ca = vals.ca;
          syncControlsFromSettings();
          onSettingsChanged();
          pushHistory(`Profilo lente: ${prof.name}`);
        }
      } else {
        onSettingsChanged();
      }
    });

    $$("[data-dlens]").forEach((inp) => {
      const k = inp.dataset.dlens;
      inp.addEventListener("mousedown", () => setAutoGuide(k === "distortion"));
      inp.addEventListener("input", () => {
        dev.settings.lens.enabled = true;
        dev.settings.lens[k] = Number(inp.value);
        const en = $("#dev-lens-enabled"); if (en) en.checked = true;
        $(`[data-dlensval="${k}"]`).textContent = String(inp.value);
        onSettingsChanged();
      });
      inp.addEventListener("change", () => { setAutoGuide(false); pushHistory(`Lente ${k} ${inp.value}`); });
      inp.addEventListener("dblclick", () => { inp.value = "0"; dev.settings.lens[k] = 0; $(`[data-dlensval="${k}"]`).textContent = "0"; onSettingsChanged(); pushHistory(`Reset lente ${k}`); });
    });

    $$("[data-dgeo]").forEach((inp) => {
      const k = inp.dataset.dgeo, defV = k === "scale" ? 100 : 0;
      inp.addEventListener("mousedown", () => setAutoGuide(true));
      inp.addEventListener("input", () => {
        if (!dev.settings.geometry) dev.settings.geometry = defaultAdjustSettings().geometry;
        const v = Number(inp.value);
        dev.settings.geometry[k] = v;
        $(`[data-dgeoval="${k}"]`).textContent = k === "rotate" ? `${v.toFixed(1)}°` : String(Math.round(v));
        onSettingsChanged();
      });
      inp.addEventListener("change", () => { setAutoGuide(false); pushHistory(`Prospettiva ${k} ${inp.value}`); });
      inp.addEventListener("dblclick", () => {
        inp.value = String(defV); dev.settings.geometry[k] = defV;
        $(`[data-dgeoval="${k}"]`).textContent = k === "rotate" ? "0.0°" : String(defV);
        onSettingsChanged(); pushHistory(`Reset prospettiva ${k}`);
      });
    });
    $("#dev-geo-grid-chk")?.addEventListener("change", () => setAutoGuide(false));
    $("#dev-geo-autoscale-chk")?.addEventListener("change", (e) => {
      if (!dev.settings.geometry) dev.settings.geometry = defaultAdjustSettings().geometry;
      dev.settings.geometry.autoScale = Boolean(e.target.checked);
      const guides = dev.settings.geometry.guides || [];
      if (guides.length >= 2) {
        applyGuidedPerspectiveNow(true);
      } else if (dev.settings.geometry.autoScale && (dev.settings.geometry.vertical || dev.settings.geometry.horizontal || dev.settings.geometry.rotate)) {
        const aspect = Math.max(0.1, (dev.imgW || 1500) / Math.max(1, dev.imgH || 1000));
        const fit = computeAutoFitScaleAndOffset(dev.settings.geometry, Number(dev.settings.crop?.angle || 0), aspect);
        dev.settings.geometry.scale = fit.scale;
        dev.settings.geometry.offsetX = fit.offsetX;
        dev.settings.geometry.offsetY = fit.offsetY;
        syncControlsFromSettings(); onSettingsChanged(); pushHistory("Ritaglio bordi auto prospettiva");
      } else if (!dev.settings.geometry.autoScale) {
        dev.settings.geometry.scale = 100; dev.settings.geometry.offsetX = 0; dev.settings.geometry.offsetY = 0;
        syncControlsFromSettings(); onSettingsChanged(); pushHistory("Ritaglio bordi auto disattivo");
      }
    });
    $$("[data-dgeo-auto]").forEach((btn) => btn.addEventListener("click", () => {
      runAutoPerspective(btn.dataset.dgeoAuto || "auto");
    }));
    const setGeoGuideMode = (on) => {
      dev.geoGuideMode = Boolean(on);
      if (dev.geoGuideMode) {
        dev.wbPickMode = false; dev.cePickMode = false; dev.skinPickMode = false; dev.normPickMode = "off";
        dev.aiClickMode = false; dev.aiBoxMode = false;
        setMaskTool("none");
        dev.retouchTool = "off";
        $$("[data-rtool]").forEach((b) => b.classList.toggle("active", b.dataset.rtool === "off"));
        if (dev.cropMode) setCropMode(false, false);
        $("#dev-wb-picker")?.classList.remove("active");
        $("#dev-ce-picker")?.classList.remove("active");
        $("#dev-skin-picker")?.classList.remove("active");
        $("#dev-ai-click-btn")?.classList.remove("active");
        $("#dev-ai-box-btn")?.classList.remove("active");
      } else {
        dev.geoGuideDrag = null;
        dev.geoGuideHover = null;
      }
      if ($("#dev-gl-canvas")) $("#dev-gl-canvas").style.cursor = dev.geoGuideMode ? "crosshair" : "";
      syncGeoGuideUi();
      drawHudOverlay();
    };
    $("#dev-geo-guide-btn")?.addEventListener("click", () => setGeoGuideMode(!dev.geoGuideMode));
    $("#dev-geo-guide-clear")?.addEventListener("click", () => {
      if (!dev.settings.geometry) dev.settings.geometry = defaultAdjustSettings().geometry;
      dev.settings.geometry.guides = [];
      dev.settings.geometry.vertical = 0; dev.settings.geometry.horizontal = 0; dev.settings.geometry.rotate = 0;
      dev.settings.geometry.scale = 100; dev.settings.geometry.offsetX = 0; dev.settings.geometry.offsetY = 0;
      syncControlsFromSettings(); onSettingsChanged(); drawHudOverlay();
      pushHistory("Rimozione linee guida prospettiva");
    });

    // Color Editor 8 bande + Color Pick Capture One
    $$(".dev-ce-dot").forEach((btn) => btn.addEventListener("click", () => { dev.activeBand = btn.dataset.band; syncColorEditorBandUi(); }));
    [["#dev-ce-h", "#dev-ce-hv", "h"], ["#dev-ce-s", "#dev-ce-sv", "s"], ["#dev-ce-l", "#dev-ce-lv", "l"]].forEach(([id, vid, prop]) => {
      const el = $(id);
      el?.addEventListener("input", () => { getActiveTargetSettings().colorEditor[dev.activeBand][prop] = Number(el.value); $(vid).textContent = String(Math.round(Number(el.value))); syncColorEditorBandUi(); onSettingsChanged(); });
      el?.addEventListener("change", () => pushHistory(`Colore ${dev.activeBand}`));
      el?.addEventListener("dblclick", () => { el.value = "0"; getActiveTargetSettings().colorEditor[dev.activeBand][prop] = 0; $(vid).textContent = "0"; syncColorEditorBandUi(); onSettingsChanged(); });
    });

    $("#dev-ce-picker")?.addEventListener("click", () => {
      dev.cePickMode = !dev.cePickMode;
      dev.wbPickMode = false; dev.skinPickMode = false;
      $("#dev-wb-picker")?.classList.remove("active");
      $("#dev-skin-picker")?.classList.remove("active");
      $("#dev-ce-picker").classList.toggle("active", dev.cePickMode);
      $("#dev-gl-canvas").style.cursor = dev.cePickMode ? "crosshair" : "";
    });
    $("#dev-cpick-view")?.addEventListener("change", (e) => { dev.colorPickViewOnly = e.target.checked; scheduleRender(false); });

    // Tono Pelle (Ritratto: Campiona Pelle + Uniformita + Quantita + Levigatura)
    $("#dev-skin-enabled")?.addEventListener("change", (e) => {
      const s = getActiveTargetSettings();
      if (!s.skinTone) s.skinTone = defaultAdjustSettings().skinTone;
      s.skinTone.enabled = e.target.checked;
      onSettingsChanged(); pushHistory(e.target.checked ? "Attiva Tono Pelle" : "Disattiva Tono Pelle");
    });
    $("#dev-skin-picker")?.addEventListener("click", () => {
      dev.skinPickMode = !dev.skinPickMode;
      if (dev.skinPickMode) {
        dev.wbPickMode = false; dev.cePickMode = false; dev.normPickMode = "off";
        dev.aiClickMode = false; dev.aiBoxMode = false;
        $("#dev-wb-picker")?.classList.remove("active");
        $("#dev-ce-picker")?.classList.remove("active");
        $("#dev-norm-pick-ref")?.classList.remove("active");
        $("#dev-norm-pick-apply")?.classList.remove("active");
        $("#dev-ai-click-btn")?.classList.remove("active");
        $("#dev-ai-box-btn")?.classList.remove("active");
        setMaskTool("none");
        dev.retouchTool = "off";
        $$("[data-rtool]").forEach((b) => b.classList.toggle("active", b.dataset.rtool === "off"));
        window.BagBridgeAPI?.showToast?.("Clicca una zona di pelle ideale sul viso per campionare il riferimento", 2600);
      }
      $("#dev-skin-picker")?.classList.toggle("active", dev.skinPickMode);
      if ($("#dev-gl-canvas")) $("#dev-gl-canvas").style.cursor = dev.skinPickMode ? "crosshair" : "";
    });
    $("#dev-skin-view")?.addEventListener("change", (e) => { dev.skinViewOnly = e.target.checked; scheduleRender(false); });
    $$("[data-dskin]").forEach((inp) => {
      const k = inp.dataset.dskin;
      const defV = k === "hueRange" ? 24 : k === "feather" ? 42 : 0;
      inp.addEventListener("input", () => {
        const s = getActiveTargetSettings();
        if (!s.skinTone) s.skinTone = defaultAdjustSettings().skinTone;
        s.skinTone[k] = Number(inp.value);
        if (!s.skinTone.enabled && k !== "hueRange" && k !== "feather") {
          s.skinTone.enabled = true;
          if ($("#dev-skin-enabled")) $("#dev-skin-enabled").checked = true;
        }
        const out = $(`[data-dskinv="${k}"]`); if (out) out.textContent = String(Math.round(Number(inp.value)));
        onSettingsChanged();
      });
      inp.addEventListener("change", () => pushHistory(`Tono Pelle ${k}`));
      inp.addEventListener("dblclick", () => {
        const s = getActiveTargetSettings();
        if (!s.skinTone) s.skinTone = defaultAdjustSettings().skinTone;
        inp.value = String(defV); s.skinTone[k] = defV;
        const out = $(`[data-dskinv="${k}"]`); if (out) out.textContent = String(defV);
        onSettingsChanged();
      });
    });

    // Sviluppo Bianco & Nero (6 canali colore + Split Toning + Preset rapidi)
    const BW_PRESETS = {
      neutral:       { red: 0,   yellow: 0,   green: 0,   cyan: 0,   blue: 0,   magenta: 0,   hiHue: 42, hiSat: 0,  shHue: 215, shSat: 0  },
      red_filter:    { red: 42,  yellow: 24,  green: -22, cyan: -58, blue: -68, magenta: 10,  hiHue: 42, hiSat: 0,  shHue: 215, shSat: 0  },
      portrait:      { red: 28,  yellow: 18,  green: -8,  cyan: -12, blue: -16, magenta: 12,  hiHue: 40, hiSat: 0,  shHue: 215, shSat: 0  },
      high_contrast: { red: 30,  yellow: 20,  green: -14, cyan: -34, blue: -46, magenta: -8,  hiHue: 42, hiSat: 0,  shHue: 215, shSat: 0  },
      sepia:         { red: 16,  yellow: 12,  green: -4,  cyan: -18, blue: -24, magenta: 4,   hiHue: 38, hiSat: 34, shHue: 30,  shSat: 26 },
      selenium:      { red: 14,  yellow: 8,   green: -6,  cyan: -24, blue: -32, magenta: 8,   hiHue: 44, hiSat: 10, shHue: 238, shSat: 28 },
    };
    $("#dev-bw-enabled")?.addEventListener("change", (e) => {
      const s = getActiveTargetSettings();
      if (!s.bw) s.bw = defaultAdjustSettings().bw;
      s.bw.enabled = e.target.checked;
      onSettingsChanged(); pushHistory(e.target.checked ? "Attiva Bianco & Nero" : "Disattiva Bianco & Nero");
    });
    $$("[data-bwpreset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const p = BW_PRESETS[btn.dataset.bwpreset];
        if (!p) return;
        const s = getActiveTargetSettings();
        s.bw = { enabled: true, ...p };
        syncControlsFromSettings(); onSettingsChanged();
        pushHistory(`B&N: ${btn.textContent.trim()}`);
      });
    });
    $$("[data-dbw]").forEach((inp) => {
      const k = inp.dataset.dbw;
      const defV = k === "hiHue" ? 42 : k === "shHue" ? 215 : 0;
      inp.addEventListener("input", () => {
        const s = getActiveTargetSettings();
        if (!s.bw) s.bw = defaultAdjustSettings().bw;
        s.bw[k] = Number(inp.value);
        if (!s.bw.enabled) {
          s.bw.enabled = true;
          if ($("#dev-bw-enabled")) $("#dev-bw-enabled").checked = true;
        }
        const out = $(`[data-dbwv="${k}"]`);
        if (out) out.textContent = (k === "hiHue" || k === "shHue") ? `${Math.round(Number(inp.value))}°` : String(Math.round(Number(inp.value)));
        onSettingsChanged();
      });
      inp.addEventListener("change", () => pushHistory(`B&N ${k}`));
      inp.addEventListener("dblclick", () => {
        const s = getActiveTargetSettings();
        if (!s.bw) s.bw = defaultAdjustSettings().bw;
        inp.value = String(defV); s.bw[k] = defV;
        const out = $(`[data-dbwv="${k}"]`);
        if (out) out.textContent = (k === "hiHue" || k === "shHue") ? `${defV}°` : String(defV);
        onSettingsChanged();
      });
    });
    $$("[data-dcp]").forEach((inp) => {
      const k = inp.dataset.dcp;
      inp.addEventListener("input", () => {
        const s = getActiveTargetSettings();
        if (!s.colorPick) s.colorPick = defaultAdjustSettings().colorPick;
        s.colorPick[k] = Number(inp.value);
        $(`[data-dcpv="${k}"]`).textContent = String(Math.round(Number(inp.value)));
        drawColorEditorWheel();
        onSettingsChanged();
      });
      inp.addEventListener("change", () => pushHistory(`Selezione colore ${k}`));
      inp.addEventListener("dblclick", () => {
        const defV = k === "hueRange" ? 18 : k === "feather" ? 35 : k === "satMin" ? 5 : k === "satMax" ? 100 : 0;
        inp.value = String(defV); getActiveTargetSettings().colorPick[k] = defV;
        $(`[data-dcpv="${k}"]`).textContent = String(defV); drawColorEditorWheel(); onSettingsChanged();
      });
    });
    $("#dev-ce-to-layer")?.addEventListener("click", createLayerFromColorSelection);
    $("#dev-film-to-layer")?.addEventListener("click", () => {
      const chosen = $("#dev-film-preset")?.value;
      const preset = chosen && chosen !== "none" ? chosen : "portra400";
      const label = $(`#dev-film-preset option[value="${preset}"]`)?.textContent || "Film";
      addLayer("film", `Film · ${label}`, true, preset);
    });

    // Simulazione Pellicola & LUT (.cube)
    $("#dev-film-preset")?.addEventListener("change", (e) => {
      const s = getActiveTargetSettings();
      s.filmSim.preset = e.target.value;
      renderLayersPanel(); onSettingsChanged(); pushHistory(`Pellicola: ${e.target.selectedOptions[0]?.text || e.target.value}`);
    });
    $("#dev-film-int")?.addEventListener("input", (e) => {
      getActiveTargetSettings().filmSim.intensity = Number(e.target.value);
      $("#dev-film-int-v").textContent = String(Math.round(Number(e.target.value)));
      onSettingsChanged();
    });
    $("#dev-film-int")?.addEventListener("change", () => pushHistory("Intensità pellicola"));

    $("#dev-lut-load")?.addEventListener("click", () => $("#dev-lut-file")?.click());
    $("#dev-lut-file")?.addEventListener("change", (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        const parsed = parseCubeLut(String(reader.result || ""), f.name);
        if (!parsed) { window.BagBridgeAPI?.showToast?.("File .cube non valido"); return; }
        dev.lutData = parsed;
        uploadLutToGL(dev.ctx);
        getActiveTargetSettings().lut.name = f.name;
        $("#dev-lut-name").textContent = f.name;
        onSettingsChanged();
        pushHistory(`LUT: ${f.name}`);
        window.BagBridgeAPI?.showToast?.(`LUT 3D caricata (${parsed.size}³): ${f.name}`);
      };
      reader.readAsText(f);
    });
    $("#dev-lut-clear")?.addEventListener("click", () => {
      getActiveTargetSettings().lut.name = "";
      $("#dev-lut-name").textContent = "Nessuna LUT";
      onSettingsChanged(); pushHistory("Rimossa LUT");
    });
    $("#dev-lut-int")?.addEventListener("input", (e) => {
      getActiveTargetSettings().lut.intensity = Number(e.target.value);
      $("#dev-lut-int-v").textContent = String(Math.round(Number(e.target.value)));
      onSettingsChanged();
    });
    $("#dev-lut-int")?.addEventListener("change", () => pushHistory("Intensità LUT"));

    // Grana Pellicola (tipo, impatto, granularità, seed + randomizza)
    $("#dev-grain-type")?.addEventListener("change", (e) => { getActiveTargetSettings().grain.type = e.target.value; onSettingsChanged(); pushHistory(`Grana: ${e.target.value}`); });
    $$("[data-dgrain]").forEach((inp) => {
      const k = inp.dataset.dgrain, defV = k === "granularity" ? 35 : (k === "seed" ? 1 : 0);
      inp.addEventListener("input", () => { getActiveTargetSettings().grain[k] = Number(inp.value); $(`[data-dgrainv="${k}"]`).textContent = String(Math.round(Number(inp.value))); onSettingsChanged(); });
      inp.addEventListener("change", () => pushHistory(`Grana ${k}`));
      inp.addEventListener("dblclick", () => { inp.value = String(defV); getActiveTargetSettings().grain[k] = defV; $(`[data-dgrainv="${k}"]`).textContent = String(defV); onSettingsChanged(); });
    });
    $("#dev-grain-seed-rnd")?.addEventListener("click", () => {
      const target = getActiveTargetSettings();
      if (!target.grain) target.grain = defaultAdjustSettings().grain;
      let nextSeed = Math.floor(Math.random() * 999) + 1;
      if (nextSeed === Number(target.grain.seed || 1)) nextSeed = (nextSeed % 999) + 1;
      target.grain.seed = nextSeed;
      const inp = $('[data-dgrain="seed"]'); if (inp) inp.value = String(nextSeed);
      const valEl = $('[data-dgrainv="seed"]'); if (valEl) valEl.textContent = String(nextSeed);
      onSettingsChanged();
      pushHistory(`Seed grana ${nextSeed}`);
    });

    // Vignettatura Lightroom
    $$("[data-dvig]").forEach((inp) => {
      const k = inp.dataset.dvig, defV = (k === "midpoint" || k === "feather") ? 50 : 0;
      inp.addEventListener("input", () => { getActiveTargetSettings().vignettePro[k] = Number(inp.value); $(`[data-dvigv="${k}"]`).textContent = String(Math.round(Number(inp.value))); onSettingsChanged(); });
      inp.addEventListener("change", () => pushHistory(`Vignettatura ${k}`));
      inp.addEventListener("dblclick", () => { inp.value = String(defV); getActiveTargetSettings().vignettePro[k] = defV; $(`[data-dvigv="${k}"]`).textContent = String(defV); onSettingsChanged(); });
    });

    // Riduzione Rumore (Luminanza & Cromatico · Edge-Preserving GPU)
    $$("[data-ddenoise]").forEach((inp) => {
      const k = inp.dataset.ddenoise;
      const defV = (k === "lumaDetail" || k === "chromaDetail") ? 50 : 0;
      const ensureDn = () => {
        const tgt = getActiveTargetSettings();
        if (!tgt.denoise) tgt.denoise = defaultAdjustSettings().denoise;
        return tgt.denoise;
      };
      inp.addEventListener("input", () => {
        const dn = ensureDn();
        dn[k] = Number(inp.value);
        const out = $(`[data-ddenoisev="${k}"]`);
        if (out) out.textContent = String(Math.round(Number(inp.value)));
        onSettingsChanged();
      });
      inp.addEventListener("change", () => pushHistory(`Denoise ${k} ${Math.round(Number(inp.value))}`));
      inp.addEventListener("dblclick", () => {
        inp.value = String(defV);
        ensureDn()[k] = defV;
        const out = $(`[data-ddenoisev="${k}"]`);
        if (out) out.textContent = String(defV);
        onSettingsChanged();
        pushHistory(`Reset denoise ${k}`);
      });
    });

    // Scopes DaVinci Resolve tabs (Istogramma · Waveform · RGB Parade · Vectorscope)
    $$(".dev-scope-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        dev.scopeMode = btn.dataset.scope || "hist";
        $$(".dev-scope-tab").forEach((b) => b.classList.toggle("active", b === btn));
        drawHistogram();
      });
    });

    // Curve (Luma · RGB · R · G · B) tabs + presets + Ritaglio
    $$(".dev-curve-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        dev.activeCurveChannel = btn.dataset.cchan || "lumaCurve";
        dev.curveSelIdx = -1; dev.curveHoverIdx = -1;
        drawLumaCurveEditor();
      });
    });
    $$("[data-dcurve]").forEach((btn) => btn.addEventListener("click", () => {
      const s = getActiveTargetSettings();
      const ch = dev.activeCurveChannel || "lumaCurve";
      if (btn.dataset.dcurve === "s") s[ch] = [[0, 0], [0.25, 0.20], [0.75, 0.80], [1, 1]];
      else if (btn.dataset.dcurve === "matte") s[ch] = [[0, 0.06], [0.25, 0.23], [0.75, 0.78], [1, 0.96]];
      dev.curveSelIdx = -1; dev.curveHoverIdx = -1;
      drawLumaCurveEditor(); onSettingsChanged();
      pushHistory(`Preset ${btn.dataset.dcurve} (${CURVE_CHANNELS[ch]?.label || "Luma"})`);
    }));
    // Ritaglio Interattivo (px & cm live), Formati Comuni, Orientamento, DPI & Guide Composizione
    const setCropMode = (on, commit = false) => {
      const next = Boolean(on);
      if (dev.cropMode === next) return;
      dev.cropMode = next;
      if (next) {
        dev.wbPickMode = false; dev.cePickMode = false; dev.normPickMode = "off";
        dev.aiClickMode = false; dev.aiBoxMode = false;
        setMaskTool("none");
        dev.retouchTool = "off";
        $$("[data-rtool]").forEach((b) => b.classList.toggle("active", b.dataset.rtool === "off"));
        $("#dev-wb-picker")?.classList.remove("active");
        $("#dev-ce-picker")?.classList.remove("active");
        $("#dev-norm-pick-ref")?.classList.remove("active");
        $("#dev-norm-pick-apply")?.classList.remove("active");
        $("#dev-ai-click-btn")?.classList.remove("active");
        $("#dev-ai-box-btn")?.classList.remove("active");
      }
      $("#dev-btn-crop-mode")?.classList.toggle("active", dev.cropMode);
      $("#dev-crop-toggle-card")?.classList.toggle("active", dev.cropMode);
      if ($("#dev-crop-apply-btn")) $("#dev-crop-apply-btn").style.display = dev.cropMode ? "" : "none";
      if (dev.imgEl && dev.ctx) {
        dev.baseCanvas = prepareOrientedBaseCanvas(dev.imgEl, dev.settings.crop?.rot90 || 0, dev.settings.crop, !dev.cropMode);
        const dim = uploadBaseToGL(dev.ctx, dev.baseCanvas, dev.settings.retouch);
        dev.imgW = dim.w; dev.imgH = dim.h;
        dev.zoomFit = true; dev.panX = 0; dev.panY = 0;
        applyZoomUi();
        scheduleRender(true);
      }
      updateCropReadout();
      drawHudOverlay();
      renderCompareGrid();
      if (!dev.cropMode && commit) {
        scheduleSidecarSave();
        pushHistory("Ritaglio applicato");
      }
    };

    const setCompGuide = (gVal) => {
      dev.compGuide = gVal || "none";
      if ($("#dev-comp-guide")) $("#dev-comp-guide").value = dev.compGuide;
      if ($("#dev-comp-guide-card")) $("#dev-comp-guide-card").value = dev.compGuide;
      const canFlip = dev.compGuide === "spiral" || dev.compGuide === "diagonals";
      if ($("#dev-comp-flip-bar")) $("#dev-comp-flip-bar").style.display = canFlip ? "" : "none";
      drawHudOverlay();
    };
    const flipCompGuide = () => {
      dev.compFlip = (dev.compFlip + 1) % 4;
      drawHudOverlay();
    };
    $("#dev-comp-guide")?.addEventListener("change", (e) => setCompGuide(e.target.value));
    $("#dev-comp-guide-card")?.addEventListener("change", (e) => setCompGuide(e.target.value));
    $("#dev-comp-flip-bar")?.addEventListener("click", flipCompGuide);
    $("#dev-comp-flip-btn")?.addEventListener("click", flipCompGuide);

    $("#dev-btn-crop-mode")?.addEventListener("click", () => setCropMode(!dev.cropMode, dev.cropMode));
    $("#dev-crop-toggle-card")?.addEventListener("click", () => setCropMode(!dev.cropMode, dev.cropMode));
    $("#dev-crop-apply-btn")?.addEventListener("click", () => setCropMode(false, true));

    $("#dev-crop-angle")?.addEventListener("mousedown", () => setAutoGuide(true));
    $("#dev-crop-angle")?.addEventListener("input", (e) => { dev.settings.crop.angle = Number(e.target.value); $("#dev-crop-angle-val").textContent = `${Number(e.target.value).toFixed(1)}°`; onSettingsChanged(); });
    $("#dev-crop-angle")?.addEventListener("change", () => { setAutoGuide(false); pushHistory(`Raddrizza ${$("#dev-crop-angle").value}°`); });
    $("#dev-crop-angle")?.addEventListener("dblclick", (e) => { e.target.value = "0"; dev.settings.crop.angle = 0; $("#dev-crop-angle-val").textContent = "0.0°"; onSettingsChanged(); });
    $("#dev-rot-left")?.addEventListener("click", () => { dev.settings.crop.rot90 = ((dev.settings.crop.rot90 || 0) + 3) % 4; updateCropReadout(); onSettingsChanged(true); pushHistory("Ruota 90° SX"); });
    $("#dev-rot-right")?.addEventListener("click", () => { dev.settings.crop.rot90 = ((dev.settings.crop.rot90 || 0) + 1) % 4; updateCropReadout(); onSettingsChanged(true); pushHistory("Ruota 90° DX"); });
    $("#dev-crop-aspect")?.addEventListener("change", (e) => {
      const asp = e.target.value;
      dev.settings.crop.aspect = asp;
      const full = getFullOrientedDims();
      if (asp !== "free") fitCropRectToAspect(dev.settings.crop, asp, full.w || dev.imgW || 1000, full.h || dev.imgH || 1000);
      updateCropReadout();
      if (dev.cropMode) { drawHudOverlay(); scheduleSidecarSave(); }
      else onSettingsChanged(true);
      pushHistory(`Formato ritaglio: ${asp}`);
    });
    $("#dev-crop-flip-orient")?.addEventListener("click", () => {
      const swapMap = { "3:2": "2:3", "2:3": "3:2", "4:3": "3:4", "3:4": "4:3", "4:5": "5:4", "5:4": "4:5", "5:7": "7:5", "7:5": "5:7", "16:9": "9:16", "9:16": "16:9", "a4p": "a4l", "a4l": "a4p" };
      const cur = dev.settings.crop.aspect || "free";
      if (swapMap[cur]) {
        dev.settings.crop.aspect = swapMap[cur];
        if ($("#dev-crop-aspect")) $("#dev-crop-aspect").value = swapMap[cur];
        const full = getFullOrientedDims();
        fitCropRectToAspect(dev.settings.crop, swapMap[cur], full.w || 1000, full.h || 1000);
      } else {
        const c = dev.settings.crop;
        const full = getFullOrientedDims();
        const imgR = (full.w || 1) / Math.max(1, full.h || 1);
        const curPixW = (c.w ?? 1) * imgR, curPixH = (c.h ?? 1);
        const cx = (c.x ?? 0) + (c.w ?? 1) * 0.5, cy = (c.y ?? 0) + (c.h ?? 1) * 0.5;
        let nw = Math.min(1, curPixH / imgR), nh = Math.min(1, curPixW);
        c.w = Math.max(0.05, nw); c.h = Math.max(0.05, nh);
        c.x = Math.max(0, Math.min(1 - c.w, cx - c.w * 0.5));
        c.y = Math.max(0, Math.min(1 - c.h, cy - c.h * 0.5));
      }
      updateCropReadout();
      if (dev.cropMode) { drawHudOverlay(); scheduleSidecarSave(); }
      else onSettingsChanged(true);
      pushHistory("Inverti orientamento ritaglio");
    });
    $("#dev-crop-dpi")?.addEventListener("change", (e) => {
      dev.settings.crop.dpi = Number(e.target.value || 300);
      updateCropReadout(); drawHudOverlay(); scheduleSidecarSave();
    });

    // Browser Sinistro: Selezione Multipla (Tutte / Solo attiva)
    $("#dev-sel-all")?.addEventListener("click", () => {
      const list = getDevelopableItems();
      dev.selectedPaths.clear();
      list.forEach((it) => dev.selectedPaths.add(it.path));
      updateBrowserSelectionUi();
      window.BagBridgeAPI?.showToast?.(`${dev.selectedPaths.size} immagini selezionate`, 1800);
    });
    $("#dev-sel-one")?.addEventListener("click", () => {
      dev.selectedPaths.clear();
      if (dev.currentPath) dev.selectedPaths.add(dev.currentPath);
      updateBrowserSelectionUi();
    });

    // Normalizza Colore (Campiona Riferimento -> Uniforma Colore WB + Esposizione su altre foto!)
    const rgbToHex = ([r, g, b]) => "#" + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("");
    const hexToRgb = (hx) => {
      const m = /^#?([0-9a-f]{6})$/i.exec(String(hx || "").trim());
      if (!m) return [200, 162, 138];
      const n = parseInt(m[1], 16);
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    };
    try {
      const savedNorm = JSON.parse(localStorage.getItem("bagbridge_norm_ref") || "null");
      if (Array.isArray(savedNorm) && savedNorm.length === 3) dev.normRefRgb = savedNorm.map(Number);
    } catch (_) {}
    const syncNormalizeUi = () => {
      const ref = dev.normRefRgb || [200, 162, 138];
      if ($("#dev-norm-ref-color")) $("#dev-norm-ref-color").value = rgbToHex(ref);
      if ($("#dev-norm-ref-rgb")) $("#dev-norm-ref-rgb").textContent = `${Math.round(ref[0])}, ${Math.round(ref[1])}, ${Math.round(ref[2])}`;
      if (dev.normSrcRgb) {
        if ($("#dev-norm-src-dot")) $("#dev-norm-src-dot").style.background = rgbToHex(dev.normSrcRgb);
        if ($("#dev-norm-src-rgb")) $("#dev-norm-src-rgb").textContent = `${Math.round(dev.normSrcRgb[0])}, ${Math.round(dev.normSrcRgb[1])}, ${Math.round(dev.normSrcRgb[2])}`;
      } else {
        if ($("#dev-norm-src-dot")) $("#dev-norm-src-dot").style.background = "#55555B";
        if ($("#dev-norm-src-rgb")) $("#dev-norm-src-rgb").textContent = "—";
      }
      $("#dev-norm-pick-ref")?.classList.toggle("active", dev.normPickMode === "ref");
      $("#dev-norm-pick-apply")?.classList.toggle("active", dev.normPickMode === "apply");
    };
    syncNormalizeUi();

    const setNormPickMode = (mode) => {
      dev.normPickMode = dev.normPickMode === mode ? "off" : mode;
      if (dev.normPickMode !== "off") {
        if (dev.cropMode) setCropMode(false, false);
        dev.wbPickMode = false; dev.cePickMode = false; dev.aiClickMode = false; dev.aiBoxMode = false;
        $("#dev-wb-picker")?.classList.remove("active");
        $("#dev-ce-picker")?.classList.remove("active");
        $("#dev-ai-click-btn")?.classList.remove("active");
        $("#dev-ai-box-btn")?.classList.remove("active");
        setMaskTool("none");
        dev.retouchTool = "off";
        $$("[data-rtool]").forEach((b) => b.classList.toggle("active", b.dataset.rtool === "off"));
        window.BagBridgeAPI?.showToast?.(
          dev.normPickMode === "ref"
            ? "Clicca un punto di riferimento sulla foto (es. pelle, grigio o fondale)"
            : "Clicca il punto corrispondente su questa foto per normalizzarne colore e luce",
          2600
        );
      }
      if ($("#dev-gl-canvas")) $("#dev-gl-canvas").style.cursor = dev.normPickMode !== "off" ? "crosshair" : "";
      syncNormalizeUi();
    };
    $("#dev-norm-pick-ref")?.addEventListener("click", () => setNormPickMode("ref"));
    $("#dev-norm-pick-apply")?.addEventListener("click", () => setNormPickMode("apply"));
    $("#dev-norm-ref-color")?.addEventListener("input", (e) => {
      dev.normRefRgb = hexToRgb(e.target.value);
      try { localStorage.setItem("bagbridge_norm_ref", JSON.stringify(dev.normRefRgb)); } catch (_) {}
      syncNormalizeUi();
    });
    $("#dev-norm-strength")?.addEventListener("input", (e) => {
      if ($("#dev-norm-strength-v")) $("#dev-norm-strength-v").textContent = String(Math.round(Number(e.target.value)));
    });
    $("#dev-norm-reset")?.addEventListener("click", () => {
      dev.normRefRgb = [200, 162, 138];
      dev.normSrcRgb = null;
      dev.normPickMode = "off";
      if ($("#dev-gl-canvas")) $("#dev-gl-canvas").style.cursor = "";
      try { localStorage.removeItem("bagbridge_norm_ref"); } catch (_) {}
      syncNormalizeUi();
    });

    const sampleCanvasPatchRgb = (canvas, nx, ny, half = 3) => {
      if (!canvas) return null;
      const S = 256;
      const tmp = document.createElement("canvas");
      tmp.width = S; tmp.height = S;
      const g = tmp.getContext("2d", { willReadFrequently: true });
      g.drawImage(canvas, 0, 0, S, S);
      const cx = Math.max(0, Math.min(S - 1, Math.round(nx * (S - 1))));
      const cy = Math.max(0, Math.min(S - 1, Math.round(ny * (S - 1))));
      const x0 = Math.max(0, cx - half), y0 = Math.max(0, cy - half);
      const w = Math.min(S - x0, half * 2 + 1), h = Math.min(S - y0, half * 2 + 1);
      const d = g.getImageData(x0, y0, w, h).data;
      let sr = 0, sg = 0, sb = 0, cnt = 0;
      for (let i = 0; i < d.length; i += 4) { sr += d[i]; sg += d[i + 1]; sb += d[i + 2]; cnt++; }
      return cnt ? [sr / cnt, sg / cnt, sb / cnt] : null;
    };

    const applyColorNormalizeFromSample = (srcRgb) => {
      const ref = dev.normRefRgb || [200, 162, 138];
      dev.normSrcRgb = srcRgb;
      const toLin = (v) => Math.pow(Math.max(0.008, v / 255), 2.2);
      const rS = toLin(srcRgb[0]), gS = toLin(srcRgb[1]), bS = toLin(srcRgb[2]);
      const rT = toLin(ref[0]), gT = toLin(ref[1]), bT = toLin(ref[2]);
      const yS = Math.max(0.006, 0.2126 * rS + 0.7152 * gS + 0.0722 * bS);
      const yT = Math.max(0.006, 0.2126 * rT + 0.7152 * gT + 0.0722 * bT);
      const kY = yT / yS;
      const nR = (rT / rS) / kY, nG = (gT / gS) / kY, nB = (bT / bS) / kY;
      const tShift = 0.5 * (nR - nB);
      const gShift = 0.5 * (nR + nB) - nG;
      const targetTemp = Math.max(-100, Math.min(100, (tShift / 0.32) * 100));
      const targetTint = Math.max(-100, Math.min(100, (gShift / 0.24) * 100));
      const targetExp = Math.max(-3.5, Math.min(3.5, Math.log2(Math.max(0.06, kY))));

      const str = Math.max(0.1, Math.min(1, Number($("#dev-norm-strength")?.value || 100) / 100));
      const doWb = $("#dev-norm-do-wb")?.checked !== false;
      const doExp = $("#dev-norm-do-exp")?.checked !== false;
      const s = getActiveTargetSettings();
      if (doWb) {
        s.wbTemp = Math.round(targetTemp * str);
        s.wbTint = Math.round(targetTint * str);
      }
      if (doExp) {
        s.exposure = Math.round((targetExp * str) * 20) / 20;
      }
      syncNormalizeUi();
      syncControlsFromSettings();
      onSettingsChanged();
      pushHistory("Normalizza Colore");
      window.BagBridgeAPI?.showToast?.("Colore ed esposizione normalizzati sul riferimento!", 2400);
    };

    // Contagocce WB
    $("#dev-wb-picker")?.addEventListener("click", () => {
      dev.wbPickMode = !dev.wbPickMode;
      dev.cePickMode = false; dev.skinPickMode = false; dev.normPickMode = "off";
      $("#dev-ce-picker")?.classList.remove("active");
      $("#dev-skin-picker")?.classList.remove("active");
      syncNormalizeUi();
      $("#dev-wb-picker").classList.toggle("active", dev.wbPickMode);
      $("#dev-gl-canvas").style.cursor = dev.wbPickMode ? "crosshair" : "";
    });

    // Reset per sezione
    $$("[data-dreset]").forEach((btn) => btn.addEventListener("click", (ev) => {
      const sec = btn.dataset.dreset, s = getActiveTargetSettings(), d = defaultAdjustSettings();
      if (sec === "wb") { s.wbTemp = 0; s.wbTint = 0; }
      else if (sec === "cameraProfile") { dev.settings.cameraProfile = deepClone(d.cameraProfile); dev.settings.filmCurve = d.filmCurve; }
      else if (sec === "exposure") { ["exposure", "contrast", "brightness", "saturation", "vibrance"].forEach((k) => { s[k] = 0; }); }
      else if (sec === "hdr") { ["hdrHighlights", "hdrShadows", "hdrWhites", "hdrBlacks"].forEach((k) => { s[k] = 0; }); }
      else if (sec === "curve") {
        if (ev.shiftKey) {
          ["lumaCurve", "rgbCurve", "rCurve", "gCurve", "bCurve"].forEach((ch) => { s[ch] = deepClone(d[ch]); });
        } else {
          const ch = dev.activeCurveChannel || "lumaCurve";
          s[ch] = deepClone(d[ch] || d.lumaCurve);
        }
        dev.curveSelIdx = -1; dev.curveHoverIdx = -1;
      }
      else if (sec === "colorBalance") s.colorBalance = d.colorBalance;
      else if (sec === "colorEditor") { s.colorEditor = d.colorEditor; s.colorPick = d.colorPick; }
      else if (sec === "skinTone") { s.skinTone = deepClone(d.skinTone); dev.skinViewOnly = false; if ($("#dev-skin-view")) $("#dev-skin-view").checked = false; }
      else if (sec === "bw") { s.bw = deepClone(d.bw); }
      else if (sec === "filmLut") { s.filmSim = d.filmSim; s.lut = d.lut; }
      else if (sec === "grain") s.grain = d.grain;
      else if (sec === "vignettePro") s.vignettePro = d.vignettePro;
      else if (sec === "detail") { ["clarity", "structure", "sharpness"].forEach((k) => { s[k] = 0; }); }
      else if (sec === "denoise") { s.denoise = deepClone(d.denoise); }
      else if (sec === "lens") dev.settings.lens = d.lens;
      else if (sec === "geometry") { dev.settings.geometry = deepClone(d.geometry); syncGeoGuideUi(); drawHudOverlay(); }
      else if (sec === "paths") { dev.settings.paths = []; dev.activePathId = null; dev.penSelPtIdx = -1; renderPathsPanel(); drawHudOverlay(); }
      else if (sec === "crop") { dev.settings.crop = deepClone(d.crop); updateCropReadout(); drawHudOverlay(); }
      syncControlsFromSettings(); onSettingsChanged(sec === "crop"); pushHistory(`Reset ${sec}`);
    }));

    // Toolbar Sviluppo (Undo, Redo, Prima/Dopo, Split, Warn, Zona a Fuoco Pro, Copy Selettiva, Incolla Batch, Reset, EXIF, Esporta)
    $("#dev-btn-undo")?.addEventListener("click", () => restoreHistoryIndex(dev.historyIdx - 1));
    $("#dev-btn-redo")?.addEventListener("click", () => restoreHistoryIndex(dev.historyIdx + 1));
    $("#dev-btn-before")?.addEventListener("click", () => {
      dev.showBefore = !dev.showBefore;
      if (dev.showBefore && dev.splitMode) {
        dev.splitMode = false;
        $("#dev-btn-split")?.classList.remove("active");
        if ($("#dev-split-bar")) $("#dev-split-bar").style.display = "none";
      }
      $("#dev-btn-before")?.classList.toggle("active", dev.showBefore);
      if ($("#dev-before-pill")) $("#dev-before-pill").style.display = dev.showBefore ? "block" : "none";
      scheduleRender(true);
    });
    $("#dev-btn-split")?.addEventListener("click", () => {
      dev.splitMode = !dev.splitMode;
      if (dev.splitMode && dev.showBefore) {
        dev.showBefore = false;
        $("#dev-btn-before")?.classList.remove("active");
        if ($("#dev-before-pill")) $("#dev-before-pill").style.display = "none";
      }
      $("#dev-btn-split")?.classList.toggle("active", dev.splitMode);
      if ($("#dev-split-bar")) $("#dev-split-bar").style.display = dev.splitMode ? "block" : "none";
      applyZoomUi(); scheduleRender(false);
    });
    $("#dev-btn-compare")?.addEventListener("click", () => {
      dev.compareMode = !dev.compareMode;
      if (dev.compareMode && dev.selectedPaths.size < 2) {
        window.BagBridgeAPI?.showToast?.("Seleziona 2 o più immagini nell'elenco a sinistra (Cmd/Ctrl+Clic o Shift+Clic) per affiancarle!", 3000);
      }
      renderCompareGrid();
      if (!isCompareGridActive()) requestAnimationFrame(() => applyZoomUi());
    });
    $("#dev-btn-warn")?.addEventListener("click", () => { dev.expWarn = !dev.expWarn; $("#dev-btn-warn").classList.toggle("active", dev.expWarn); scheduleRender(false); });
    $("#dev-btn-focus")?.addEventListener("click", () => {
      dev.focusMask = !dev.focusMask;
      $("#dev-btn-focus").classList.toggle("active", dev.focusMask);
      if ($("#dev-focus-controls")) $("#dev-focus-controls").style.display = dev.focusMask ? "inline-flex" : "none";
      scheduleRender(false);
    });
    $("#dev-focus-thresh")?.addEventListener("input", (e) => {
      dev.focusThresh = Number(e.target.value || 48);
      scheduleRender(false);
    });
    $$(".focus-col-dot").forEach((dot) => {
      dot.addEventListener("click", () => {
        dev.focusColor = dot.dataset.fcol || "green";
        $$(".focus-col-dot").forEach((d) => d.classList.toggle("active", d === dot));
        scheduleRender(false);
      });
    });

    // Apri/Chiudi colonna EXIF & Storico + drawer Storico (parte chiusa così a destra hai tutti gli strumenti)
    $("#dev-btn-right-pane")?.addEventListener("click", () => {
      const rp = $("#dev-right-panel"), rz = $("#dev-right-resizer");
      const hidden = rp.classList.toggle("hidden");
      if (rz) rz.style.display = hidden ? "none" : "";
      $("#dev-btn-right-pane").classList.toggle("active", !hidden);
      requestAnimationFrame(() => applyZoomUi());
    });
    $("#dev-history-toggle")?.addEventListener("click", () => $("#dev-history-drawer")?.classList.toggle("collapsed"));

    // Drawer Storico Modifiche Collassabile + Ridimensionabile nella colonna sinistra Sviluppo
    (() => {
      const drawer = $("#dev-left-history-drawer");
      const toggle = $("#dev-left-history-toggle");
      const rz = $("#dev-left-history-resizer");
      if (!drawer || !toggle) return;
      try {
        const savedOpen = localStorage.getItem("bagbridge_left_hist_open");
        if (savedOpen === "1") drawer.classList.remove("collapsed");
        const savedH = Number(localStorage.getItem("bagbridge_left_hist_h") || 0);
        if (savedH >= 96 && savedH <= 460) {
          document.documentElement.style.setProperty("--dev-left-hist-h", savedH + "px");
        }
      } catch (_) {}
      toggle.addEventListener("click", () => {
        const collapsed = drawer.classList.toggle("collapsed");
        try { localStorage.setItem("bagbridge_left_hist_open", collapsed ? "0" : "1"); } catch (_) {}
      });
      if (rz) {
        rz.addEventListener("mousedown", (e) => {
          e.preventDefault();
          if (drawer.classList.contains("collapsed")) drawer.classList.remove("collapsed");
          rz.classList.add("dragging");
          const startY = e.clientY;
          const startH = drawer.getBoundingClientRect().height || 180;
          const onMove = (ev) => {
            const h = Math.max(96, Math.min(460, Math.round(startH + (startY - ev.clientY))));
            document.documentElement.style.setProperty("--dev-left-hist-h", h + "px");
          };
          const onUp = () => {
            rz.classList.remove("dragging");
            document.removeEventListener("mousemove", onMove);
            document.removeEventListener("mouseup", onUp);
            try {
              const cur = parseInt(getComputedStyle(document.documentElement).getPropertyValue("--dev-left-hist-h"), 10);
              if (cur) localStorage.setItem("bagbridge_left_hist_h", String(cur));
              localStorage.setItem("bagbridge_left_hist_open", "1");
            } catch (_) {}
          };
          document.addEventListener("mousemove", onMove);
          document.addEventListener("mouseup", onUp);
        });
      }
    })();

    // Split bar drag
    const splitBar = $("#dev-split-bar"); let draggingSplit = false;
    splitBar?.addEventListener("mousedown", (e) => { e.preventDefault(); draggingSplit = true; });
    window.addEventListener("mousemove", (e) => {
      if (!draggingSplit) return;
      const c = $("#dev-gl-canvas"), r = c.getBoundingClientRect(), sr = $("#dev-canvas-stage").getBoundingClientRect();
      dev.splitPos = Math.max(0.02, Math.min(0.98, (e.clientX - r.left) / r.width));
      splitBar.style.left = `${r.left - sr.left + dev.splitPos * r.width}px`;
      scheduleRender(false);
    });
    window.addEventListener("mouseup", () => { draggingSplit = false; });

    // ========================================================================
    // COPIA SELETTIVA & INCOLLA IMPOSTAZIONI (ANCHE IN BATCH SU SELEZIONE MULTIPLA!)
    // ========================================================================
    const COPY_GROUP_KEYS = {
      cameraProfile: ["cameraProfile", "filmCurve"],
      wb: ["wbTemp", "wbTint"],
      exposure: ["exposure", "contrast", "brightness", "saturation", "vibrance"],
      hdr: ["hdrHighlights", "hdrShadows", "hdrWhites", "hdrBlacks"],
      curves: ["lumaCurve", "rgbCurve", "rCurve", "gCurve", "bCurve"],
      colorBalance: ["colorBalance"],
      colorEditor: ["colorEditor", "colorPick"],
      skinTone: ["skinTone"],
      bw: ["bw"],
      filmLut: ["filmSim", "lut"],
      grain: ["grain"],
      vignettePro: ["vignettePro", "vignette"],
      detail: ["clarity", "structure", "sharpness"],
      denoise: ["denoise"],
      lensGeo: ["lens", "geometry"],
      crop: ["crop"],
      layers: ["layers"],
    };

    const isGroupModified = (settings, gKey) => {
      const def = defaultAdjustSettings();
      const keys = COPY_GROUP_KEYS[gKey] || [];
      return keys.some((k) => JSON.stringify(settings?.[k]) !== JSON.stringify(def[k]));
    };

    const mergeCopiedGroups = (targetSettings, copiedSettings, groups) => {
      const out = deepClone(targetSettings || defaultAdjustSettings());
      groups.forEach((gKey) => {
        const keys = COPY_GROUP_KEYS[gKey] || [];
        keys.forEach((k) => {
          if (k === "layers") {
            out.layers = deepClone(copiedSettings.layers || []).map((l) => ({ ...l, id: uid("l"), maskFile: "" }));
          } else if (copiedSettings[k] !== undefined) {
            out[k] = deepClone(copiedSettings[k]);
          }
        });
      });
      return out;
    };

    const openSelectiveCopyModal = () => {
      if (!dev.currentPath) return;
      const modal = $("#dev-copy-modal");
      if (!modal) return;
      let modCount = 0;
      $$("#dev-copy-grid .copy-chk-item").forEach((lbl) => {
        const gKey = lbl.dataset.cg;
        const mod = isGroupModified(dev.settings, gKey);
        if (mod) modCount++;
        lbl.classList.toggle("modified", mod);
        let dot = lbl.querySelector(".copy-mod-dot");
        if (mod && !dot) { dot = document.createElement("span"); dot.className = "copy-mod-dot"; lbl.appendChild(dot); }
        else if (!mod && dot) dot.remove();
        const chk = lbl.querySelector("input");
        if (chk) chk.checked = mod;
      });
      // Se nessuna modifica è ancora stata fatta, spunta di default i gruppi principali
      if (modCount === 0) {
        $$("#dev-copy-grid input").forEach((chk) => {
          chk.checked = !["crop", "lensGeo", "layers"].includes(chk.value);
        });
      }
      modal.style.display = "flex";
    };

    const closeCopyModal = () => { if ($("#dev-copy-modal")) $("#dev-copy-modal").style.display = "none"; };
    $("#dev-copy-close")?.addEventListener("click", closeCopyModal);
    $("#dev-copy-cancel")?.addEventListener("click", closeCopyModal);
    $("#dev-copy-modal")?.addEventListener("click", (e) => { if (e.target.id === "dev-copy-modal") closeCopyModal(); });
    $("#dev-copy-sel-all")?.addEventListener("click", () => $$("#dev-copy-grid input").forEach((c) => { c.checked = true; }));
    $("#dev-copy-sel-none")?.addEventListener("click", () => $$("#dev-copy-grid input").forEach((c) => { c.checked = false; }));
    $("#dev-copy-sel-mod")?.addEventListener("click", () => {
      $$("#dev-copy-grid .copy-chk-item").forEach((lbl) => {
        const chk = lbl.querySelector("input");
        if (chk) chk.checked = lbl.classList.contains("modified");
      });
    });
    $("#dev-copy-confirm")?.addEventListener("click", () => {
      const groups = $$("#dev-copy-grid input:checked").map((c) => c.value);
      if (!groups.length) { window.BagBridgeAPI?.showToast?.("Seleziona almeno un gruppo da copiare"); return; }
      dev.clipboard = { settings: deepClone(dev.settings), groups };
      $("#dev-btn-apply").disabled = false;
      closeCopyModal();
      window.BagBridgeAPI?.showToast?.(`Copiati ${groups.length} gruppi di impostazioni`, 2200);
    });

    $("#dev-btn-copy")?.addEventListener("click", openSelectiveCopyModal);

    $("#dev-btn-apply")?.addEventListener("click", async () => {
      if (!dev.clipboard || !dev.clipboard.groups?.length) return;
      const { settings: srcSet, groups } = dev.clipboard;
      const targets = dev.selectedPaths.size > 0 ? Array.from(dev.selectedPaths) : (dev.currentPath ? [dev.currentPath] : []);
      if (!targets.length) return;
      const needReupload = groups.includes("crop") || groups.includes("layers");

      // 1. Applica subito alla foto attualmente aperta
      if (dev.currentPath && targets.includes(dev.currentPath)) {
        dev.settings = mergeCopiedGroups(dev.settings, srcSet, groups);
        renderLayersPanel(); syncControlsFromSettings(); onSettingsChanged(needReupload);
        pushHistory(`Incolla (${groups.length} gruppi)`);
      }

      // 2. Se ci sono più immagini selezionate nel browser a sinistra, incolla in batch su tutte!
      const others = targets.filter((p) => p !== dev.currentPath);
      if (others.length > 0) {
        let okCount = targets.includes(dev.currentPath) ? 1 : 0;
        for (const p of others) {
          try {
            const got = await fetch(`/api/develop/settings?path=${encodeURIComponent(p)}`).then((r) => r.json());
            const baseSet = (got.ok && got.settings) ? got.settings : defaultAdjustSettings();
            const merged = mergeCopiedGroups(baseSet, srcSet, groups);
            const saved = await fetch("/api/develop/save", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ path: p, settings: merged }),
            }).then((r) => r.json());
            if (saved.ok) {
              okCount++;
              dev.compareCache.delete(p);
              window.BagBridgeAPI?.markItemDevelop?.(p, saved.hasDevelop);
              updateFilmstripDot(p, saved.hasDevelop);
            }
          } catch (_) {}
        }
        renderCompareGrid();
        renderPendingSessionThumbs(others);
        window.BagBridgeAPI?.showToast?.(`Impostazioni incollate su ${okCount} immagini selezionate!`, 2800);
      } else {
        window.BagBridgeAPI?.showToast?.(`Incollati ${groups.length} gruppi di impostazioni`, 2000);
      }
    });

    const resetTargetsToOriginal = async (targetPaths) => {
      const list = (targetPaths || []).filter(Boolean);
      if (!list.length) return;
      const msg = list.length > 1
        ? `Ripristinare ${list.length} immagini all'originale privo di tutte le modifiche, livelli e maschere?`
        : "Ripristinare questa immagine all'originale privo di tutte le modifiche, livelli e maschere?";
      if (!window.confirm(msg)) return;
      if (dev.cropMode) setCropMode(false, false);

      await fetch("/api/develop/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paths: list }),
      });

      list.forEach((p) => {
        dev.compareCache.delete(p);
        window.BagBridgeAPI?.markItemDevelop?.(p, false);
        window.BagBridgeAPI?.refreshItemThumb?.(p, Date.now(), false);
        updateFilmstripDot(p, false);
        refreshFilmstripThumb(p, Date.now());
      });

      if (dev.currentPath && list.includes(dev.currentPath)) {
        dev.settings = defaultAdjustSettings();
        dev.activeLayerId = null;
        dev.maskCanvases.clear();
        dev.lutData = null;
        dev.retouchSource = null;
        if ($("#dev-lut-name")) $("#dev-lut-name").textContent = "Nessuna LUT";
        renderLayersPanel();
        syncControlsFromSettings();
        if (dev.imgEl && dev.ctx) {
          dev.baseCanvas = prepareOrientedBaseCanvas(dev.imgEl, 0, dev.settings.crop, true);
          const dim = uploadBaseToGL(dev.ctx, dev.baseCanvas, []);
          dev.imgW = dim.w; dev.imgH = dim.h;
          dev.zoomFit = true; dev.panX = 0; dev.panY = 0;
          applyZoomUi();
        }
        scheduleRender(true);
        $("#dev-save-pill").textContent = "";
        pushHistory("Ripristina Originale");
      }
      renderCompareGrid();
      window.BagBridgeAPI?.showToast?.(
        list.length > 1 ? `Ripristinate ${list.length} immagini all'originale` : "File ripristinato all'originale (tutte le modifiche rimosse)",
        2600
      );
    };

    $("#dev-btn-reset")?.addEventListener("click", () => {
      const list = dev.selectedPaths.size > 1 ? Array.from(dev.selectedPaths) : (dev.currentPath ? [dev.currentPath] : []);
      resetTargetsToOriginal(list);
    });

    // Resizable column handles with smooth delta drag + double-click reset to default width
    const wireColResizer = (resizerId, panelSel, cssVar, storageKey, minW, maxW, fromRight, onResizeCb, defaultW = null) => {
      const r = $(resizerId); if (!r) return;
      try { const saved = Number(localStorage.getItem(storageKey) || 0); if (saved >= minW && saved <= maxW) document.documentElement.style.setProperty(cssVar, saved + "px"); } catch (_) {}
      if (defaultW) {
        r.addEventListener("dblclick", () => {
          document.documentElement.style.setProperty(cssVar, defaultW + "px");
          try { localStorage.setItem(storageKey, String(defaultW)); } catch (_) {}
          if (onResizeCb) onResizeCb();
        });
      }
      r.addEventListener("mousedown", (e) => {
        e.preventDefault(); r.classList.add("dragging");
        const startX = e.clientX;
        const panelEl = $(panelSel);
        const startW = panelEl ? panelEl.getBoundingClientRect().width : (parseInt(getComputedStyle(document.documentElement).getPropertyValue(cssVar), 10) || defaultW || minW);
        const onMove = (ev) => {
          const dx = fromRight ? (startX - ev.clientX) : (ev.clientX - startX);
          const w = Math.max(minW, Math.min(maxW, Math.round(startW + dx)));
          document.documentElement.style.setProperty(cssVar, w + "px");
          if (onResizeCb) onResizeCb();
        };
        const onUp = () => {
          r.classList.remove("dragging");
          document.removeEventListener("mousemove", onMove); document.removeEventListener("mouseup", onUp);
          try { const cur = parseInt(getComputedStyle(document.documentElement).getPropertyValue(cssVar), 10); if (cur) localStorage.setItem(storageKey, String(cur)); } catch (_) {}
        };
        document.addEventListener("mousemove", onMove); document.addEventListener("mouseup", onUp);
      });
    };
    wireColResizer("#dev-browser-resizer", "#dev-browser-panel", "--dev-browser-w", "bagbridge_dev_browser_w", 132, 390, false, () => { applyZoomUi(); renderCompareGrid(); }, 198);
    wireColResizer("#dev-dock-left-resizer", "#dev-dock-left-panel", "--dev-dock-left-w", "bagbridge_dev_dock_left_w", 236, 440, false, () => { applyZoomUi(); renderCompareGrid(); }, 284);
    wireColResizer("#dev-left-resizer", "#dev-tools-panel", "--dev-tools-w", "bagbridge_dev_tools_w", 248, 480, true, () => { applyZoomUi(); renderCompareGrid(); }, 304);
    wireColResizer("#dev-right-resizer", "#dev-right-panel", "--dev-right-w", "bagbridge_dev_right_w", 200, 420, true, () => { applyZoomUi(); renderCompareGrid(); }, 256);
    wireColResizer("#tether-left-resizer", "#tether-tools-panel", "--tether-left-w", "bagbridge_tether_left_w_v2", 320, 580, false, () => { applyTetherZoomUi(); drawTetherNavigator(); }, 368);
    wireColResizer("#tether-right-resizer", "#tether-right-panel", "--tether-right-w", "bagbridge_tether_right_w_v2", 268, 560, true, () => { applyTetherZoomUi(); drawTetherNavigator(); }, 328);

    // Maniglia ridimensionamento verticale lista Livelli & Maschere
    (() => {
      const rz = $("#dev-layers-resizer");
      const list = $("#dev-layers-list");
      if (!rz || !list) return;
      try {
        const savedH = Number(localStorage.getItem("bagbridge_layers_h") || 0);
        if (savedH >= 76 && savedH <= 620) document.documentElement.style.setProperty("--dev-layers-h", savedH + "px");
      } catch (_) {}
      rz.addEventListener("mousedown", (e) => {
        e.preventDefault();
        rz.classList.add("dragging");
        const startY = e.clientY;
        const startH = list.getBoundingClientRect().height || 148;
        const onMove = (ev) => {
          const nh = Math.max(76, Math.min(620, Math.round(startH + (ev.clientY - startY))));
          document.documentElement.style.setProperty("--dev-layers-h", nh + "px");
        };
        const onUp = () => {
          rz.classList.remove("dragging");
          document.removeEventListener("mousemove", onMove);
          document.removeEventListener("mouseup", onUp);
          try {
            const cur = parseInt(getComputedStyle(document.documentElement).getPropertyValue("--dev-layers-h"), 10);
            if (cur) localStorage.setItem("bagbridge_layers_h", String(cur));
          } catch (_) {}
        };
        document.addEventListener("mousemove", onMove);
        document.addEventListener("mouseup", onUp);
      });
    })();

    // Sensibilità Zoom
    const sensInp = $("#dev-zoom-sens");
    try { const s = Number(localStorage.getItem("bagbridge_zoom_sens") || 5); if (s >= 1 && s <= 10) dev.zoomSensitivity = s; } catch (_) {}
    if (sensInp) {
      sensInp.value = String(dev.zoomSensitivity); $("#dev-zoom-sens-val").textContent = String(dev.zoomSensitivity);
      sensInp.addEventListener("input", () => { dev.zoomSensitivity = Number(sensInp.value); $("#dev-zoom-sens-val").textContent = String(dev.zoomSensitivity); try { localStorage.setItem("bagbridge_zoom_sens", String(dev.zoomSensitivity)); } catch (_) {} });
    }

    // Controlli Strumento Penna Bézier & Tracciati Vettoriali
    $("#dev-pen-toggle")?.addEventListener("click", () => setPenMode(!dev.penMode));
    $("#dev-pen-quick-btn")?.addEventListener("click", () => setPenMode(!dev.penMode));
    $("#dev-pen-new")?.addEventListener("click", () => {
      createNewVectorPath(true);
      if (!dev.penMode) setPenMode(true);
      scheduleSidecarSave();
    });
    $("#dev-pen-close")?.addEventListener("click", () => {
      const p = getActiveVectorPath();
      if (!p || (p.points || []).length < 2) return;
      p.closed = !p.closed;
      renderPathsPanel(); drawHudOverlay(); scheduleSidecarSave();
      pushHistory(p.closed ? `Chiudi tracciato (${p.name})` : `Apri tracciato (${p.name})`);
    });
    $("#dev-pen-undo-pt")?.addEventListener("click", () => {
      const p = getActiveVectorPath();
      if (!p || !p.points?.length) return;
      p.points.pop();
      if (p.points.length < 3) p.closed = false;
      dev.penSelPtIdx = p.points.length - 1;
      renderPathsPanel(); drawHudOverlay(); scheduleSidecarSave();
      pushHistory("Rimuovi punto tracciato");
    });
    $("#dev-pen-feather")?.addEventListener("input", (e) => {
      const el = $("#dev-pen-feather-v");
      if (el) el.textContent = String(Number(e.target.value));
    });
    $("#dev-pen-to-mask")?.addEventListener("click", () => applyActivePathToMask(false));
    $("#dev-pen-to-mask-refine")?.addEventListener("click", () => applyActivePathToMask(true));

    // Barra Zoom Sviluppo + Strumento Puntatore Zoom Interattivo (Z · Clic / Alt+Clic / Scrubby Zoom)
    const setZoomToolMode = (on) => {
      dev.zoomToolMode = Boolean(on);
      if (dev.zoomToolMode) {
        dev.wbPickMode = false; dev.cePickMode = false; dev.skinPickMode = false;
        dev.retouchTool = "off";
        $("#dev-wb-picker")?.classList.remove("active");
        $("#dev-cpick-btn")?.classList.remove("active");
        $("#dev-skin-picker")?.classList.remove("active");
        $$("[data-rtool]").forEach((b) => b.classList.toggle("active", b.dataset.rtool === "off"));
      }
      $("#dev-btn-zoom-tool")?.classList.toggle("active", dev.zoomToolMode);
      applyZoomUi();
    };
    $("#dev-btn-zoom-tool")?.addEventListener("click", () => setZoomToolMode(!dev.zoomToolMode));
    $("#dev-btn-zoom")?.addEventListener("click", () => { if (dev.zoomFit) setZoomAtPoint(1.0); else { dev.zoomFit = true; applyZoomUi(); } });
    $("#dev-zoom-slider")?.addEventListener("input", (e) => setZoomAtPoint(sliderToScale(e.target.value)));
    $$("[data-dzoom]").forEach((btn) => btn.addEventListener("click", () => {
      const dz = btn.dataset.dzoom;
      if (dz === "fit") { dev.zoomFit = true; dev.panX = 0; dev.panY = 0; applyZoomUi(); } else setZoomAtPoint(Number(dz));
    }));
    $("#dev-btn-zin")?.addEventListener("click", () => setZoomAtPoint((dev.zoomFit ? getFitScale() : dev.zoomScale) * 1.28));
    $("#dev-btn-zout")?.addEventListener("click", () => setZoomAtPoint((dev.zoomFit ? getFitScale() : dev.zoomScale) / 1.28));

    // ========================================================================
    // INTERAZIONE CANVAS SVILUPPO: ZOOM, PAN (SPACE/MID), PENNELLO, GRADIENTE,
    // RITOCCO (POLVERE/RIPARA/CLONA) & CONTAGOCCE WB/COLORE
    // ========================================================================
    const stageEl = $("#dev-canvas-stage");
    let panActive = false, panSX = 0, panSY = 0, panOX = 0, panOY = 0;
    let paintingMask = false;

    const clientToNormImage = (clientX, clientY) => {
      const cr = $("#dev-gl-canvas")?.getBoundingClientRect();
      if (!cr || cr.width < 4) return null;
      const nx = (clientX - cr.left) / cr.width;
      const ny = (clientY - cr.top) / cr.height;
      if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return null;
      return { nx, ny };
    };

    stageEl?.addEventListener("wheel", (e) => {
      if (!dev.imgW || dev.workspace !== "develop") return;
      e.preventDefault();
      const cur = dev.zoomFit ? getFitScale() : dev.zoomScale;
      const clampedDy = Math.max(-140, Math.min(140, e.deltaY));
      const speed = 0.00055 * (0.4 + dev.zoomSensitivity * 0.45);
      setZoomAtPoint(cur * Math.exp(-clampedDy * speed), e.clientX, e.clientY);
    }, { passive: false });

    stageEl?.addEventListener("auxclick", (e) => { if (e.button === 1) e.preventDefault(); });

    stageEl?.addEventListener("mousedown", (e) => {
      const isRight = e.button === 2, isMid = e.button === 1, isLeft = e.button === 0;

      // 0. Ridimensionamento interattivo pennello: Ctrl+Opt+Trascina (macOS) oppure Alt+TastoDestro+Trascina (Windows/macOS)
      const bKind = isAnyBrushActive();
      if (bKind && ((isLeft && e.ctrlKey && e.altKey) || (isRight && e.altKey))) {
        e.preventDefault();
        hideBrushContextMenu();
        const sr = stageEl.getBoundingClientRect();
        const curSize = bKind === "mask" ? dev.brushSize : dev.retouchRadius;
        const curFeath = bKind === "mask" ? dev.brushFeather : dev.retouchFeather;
        dev.brushDrag = {
          kind: bKind,
          startX: e.clientX,
          startY: e.clientY,
          origSize: curSize,
          origFeath: curFeath,
          moved: false,
        };
        dev.hudMouse = { x: e.clientX - sr.left, y: e.clientY - sr.top };
        drawHudOverlay();
        return;
      }

      if (!isMid && !isLeft) return;
      hideBrushContextMenu();
      if (isLeft && e.target.closest("#dev-split-bar") && !dev.spaceDown) return;

      // 1. Priorità assoluta: Pan con tasto centrale o Barra Spaziatrice (stile Photoshop!)
      if (isMid || dev.spaceDown) {
        e.preventDefault();
        panActive = true; panSX = e.clientX; panSY = e.clientY; panOX = dev.panX; panOY = dev.panY;
        stageEl.classList.add("panning");
        return;
      }

      // 1a-bis. Strumento Penna Bézier Interattivo (P): clic angolo, trascina curva, Alt+trascina spezza maniglia, clic su curva inserisce nodo!
      if (isLeft && dev.penMode) {
        e.preventDefault();
        const sr = stageEl.getBoundingClientRect();
        const sxStage = e.clientX - sr.left, syStage = e.clientY - sr.top;
        dev.hudMouse = { x: sxStage, y: syStage };
        let path = getActiveVectorPath();
        const hit = hitTestPen(sxStage, syStage);

        if (hit && (hit.type === "in" || hit.type === "out") && path) {
          dev.penSelPtIdx = hit.idx;
          dev.penDrag = { type: hit.type, idx: hit.idx, moved: false };
          drawHudOverlay();
          return;
        }
        if (hit && hit.type === "anchor" && path) {
          const pt = path.points[hit.idx];
          if (hit.isCloseSnap && !path.closed && path.points.length >= 3) {
            path.closed = true;
            dev.penSelPtIdx = 0;
            renderPathsPanel(); drawHudOverlay(); scheduleSidecarSave();
            pushHistory(`Chiudi tracciato (${path.name})`);
            return;
          }
          if (e.altKey) {
            // Alt+Clic su un nodo: converte Curva <-> Spigolo netto
            const hasH = Math.hypot(pt.outX - pt.x, pt.outY - pt.y) > 1e-4 || Math.hypot(pt.inX - pt.x, pt.inY - pt.y) > 1e-4;
            if (hasH) {
              pt.inX = pt.x; pt.inY = pt.y; pt.outX = pt.x; pt.outY = pt.y; pt.broken = false;
            } else {
              const prev = path.points[(hit.idx - 1 + path.points.length) % path.points.length];
              const next = path.points[(hit.idx + 1) % path.points.length];
              const tx = ((next?.x ?? pt.x) - (prev?.x ?? pt.x)) * 0.22;
              const ty = ((next?.y ?? pt.y) - (prev?.y ?? pt.y)) * 0.22;
              pt.outX = pt.x + tx; pt.outY = pt.y + ty;
              pt.inX = pt.x - tx; pt.inY = pt.y - ty;
              pt.broken = false;
            }
            dev.penSelPtIdx = hit.idx;
            drawHudOverlay(); scheduleSidecarSave(); pushHistory("Converti nodo tracciato");
            return;
          }
          dev.penSelPtIdx = hit.idx;
          dev.penDrag = { type: "anchor", idx: hit.idx, startPt: { ...pt }, moved: false };
          drawHudOverlay();
          return;
        }
        if (hit && hit.type === "curve" && path) {
          const p0 = path.points[hit.idx];
          const p1 = path.points[(hit.idx + 1) % path.points.length];
          const newPt = subdivideCubicAt(p0, p1, hit.t);
          path.points.splice(hit.idx + 1, 0, newPt);
          dev.penSelPtIdx = hit.idx + 1;
          dev.penDrag = { type: "anchor", idx: hit.idx + 1, startPt: { ...newPt }, moved: true };
          renderPathsPanel(); drawHudOverlay();
          return;
        }

        // Clic su zona libera: aggiunge un nuovo punto di ancoraggio (se il tracciato attivo è chiuso, ne crea uno nuovo!)
        const ptN = clientToNormImage(e.clientX, e.clientY);
        if (!ptN) return;
        if (!path || path.closed) {
          path = createNewVectorPath(true);
        }
        const added = { x: ptN.nx, y: ptN.ny, inX: ptN.nx, inY: ptN.ny, outX: ptN.nx, outY: ptN.ny, broken: false };
        path.points.push(added);
        const newIdx = path.points.length - 1;
        dev.penSelPtIdx = newIdx;
        dev.penDrag = { type: "new", idx: newIdx, moved: false };
        renderPathsPanel(); drawHudOverlay();
        return;
      }

      // 1a. Strumento Puntatore Zoom Interattivo (Z): Clic +25%, Alt+Clic -25%, Trascina DX/SX = Scrubby Zoom fluido!
      if (isLeft && dev.zoomToolMode && !dev.cropMode && !dev.geoGuideMode) {
        e.preventDefault();
        const curSc = dev.zoomFit ? getFitScale() : dev.zoomScale;
        dev.zoomScrubDrag = {
          startX: e.clientX,
          startY: e.clientY,
          startScale: curSc,
          alt: e.altKey,
          moved: false,
        };
        return;
      }

      // 1b. Modalità Ritaglio Interattivo (trascina angoli, lati o sposta riquadro!)
      if (dev.cropMode) {
        const sr = stageEl.getBoundingClientRect();
        const handle = hitTestCropHandle(e.clientX - sr.left, e.clientY - sr.top);
        if (handle) {
          e.preventDefault();
          const c = dev.settings.crop;
          dev.cropDrag = {
            handle,
            startX: e.clientX, startY: e.clientY,
            orig: { x: Number(c.x || 0), y: Number(c.y || 0), w: Number(c.w ?? 1), h: Number(c.h ?? 1) },
          };
          return;
        }
      }

      // 1b-bis. Modalità Linee Guida Prospettiva (disegna 2-4 linee guida con lente 4x!)
      if (dev.geoGuideMode) {
        e.preventDefault();
        const sr = stageEl.getBoundingClientRect();
        const sxStage = e.clientX - sr.left, syStage = e.clientY - sr.top;
        if (!dev.settings.geometry) dev.settings.geometry = defaultAdjustSettings().geometry;
        if (!Array.isArray(dev.settings.geometry.guides)) dev.settings.geometry.guides = [];
        const hit = hitTestGeoGuide(sxStage, syStage);
        if (hit && (hit.end === "a" || hit.end === "b")) {
          dev.geoGuideDrag = { idx: hit.idx, end: hit.end };
          dev.hudMouse = { x: sxStage, y: syStage };
          drawHudOverlay();
          return;
        }
        const ptG = clientToNormImage(e.clientX, e.clientY);
        if (!ptG) return;
        if (dev.settings.geometry.guides.length >= 4) {
          window.BagBridgeAPI?.showToast?.("Massimo 4 linee guida attive: trascina un estremo o fai doppio clic / tasto destro per rimuoverne una.", 2600);
          return;
        }
        const aspect = Math.max(0.1, (dev.imgW || 1500) / Math.max(1, dev.imgH || 1000));
        const srcPt = geoOutToSrc(ptG.nx, ptG.ny, dev.settings.geometry, Number(dev.settings.crop?.angle || 0), aspect);
        if (!srcPt) return;
        const clamped = { x: Math.max(0, Math.min(1, srcPt.x)), y: Math.max(0, Math.min(1, srcPt.y)) };
        dev.settings.geometry.guides.push({ x1: clamped.x, y1: clamped.y, x2: clamped.x, y2: clamped.y });
        dev.geoGuideDrag = { idx: dev.settings.geometry.guides.length - 1, end: "b", isNew: true };
        dev.hudMouse = { x: sxStage, y: syStage };
        syncGeoGuideUi();
        drawHudOverlay();
        return;
      }

      const pt = clientToNormImage(e.clientX, e.clientY);
      if (!pt) return;

      // 1c. Contagocce Normalizza Colore (Campiona Riferimento / Applica su Punto)
      if (dev.normPickMode !== "off" && dev.baseCanvas) {
        e.preventDefault();
        const sampled = sampleCanvasPatchRgb(dev.baseCanvas, pt.nx, pt.ny, 3);
        if (sampled) {
          if (dev.normPickMode === "ref") {
            dev.normRefRgb = sampled.map(Math.round);
            try { localStorage.setItem("bagbridge_norm_ref", JSON.stringify(dev.normRefRgb)); } catch (_) {}
            dev.normPickMode = "off";
            if ($("#dev-gl-canvas")) $("#dev-gl-canvas").style.cursor = "";
            syncNormalizeUi();
            window.BagBridgeAPI?.showToast?.(`Riferimento salvato: RGB(${dev.normRefRgb.join(", ")})`, 2200);
          } else if (dev.normPickMode === "apply") {
            dev.normPickMode = "off";
            if ($("#dev-gl-canvas")) $("#dev-gl-canvas").style.cursor = "";
            applyColorNormalizeFromSample(sampled);
          }
        }
        return;
      }

      // 2. Trova Oggetto AI Multi-Step (Trascina riquadro o clicca parti → Meta SAM ViT-B Box/Point Prompt!)
      if (dev.aiBoxMode && dev.baseCanvas) {
        if (e.target.closest("#dev-ai-step-hud")) return;
        e.preventDefault();
        const sr = stageEl.getBoundingClientRect();
        dev.aiBoxDrag = {
          x0: pt.nx, y0: pt.ny, x1: pt.nx, y1: pt.ny,
          sx: e.clientX - sr.left, sy: e.clientY - sr.top,
          ex: e.clientX - sr.left, ey: e.clientY - sr.top,
          shiftAdd: Boolean(e.shiftKey),
          altSub: Boolean(e.altKey),
        };
        drawHudOverlay();
        return;
      }

      // 2a. Selezione Oggetto AI al clic (Multi-Step: rimane attiva e passa in + Add per costruire maschere a step!)
      if (dev.aiClickMode && dev.baseCanvas) {
        if (e.target.closest("#dev-ai-step-hud")) return;
        e.preventDefault();
        const opOv = e.altKey ? "sub" : (e.shiftKey ? "add" : dev.aiMaskOp);
        runAiMaskAction("click", pt.nx, pt.ny, null, opOv).then(() => {
          if (dev.aiClickMode && dev.aiMaskOp === "new" && dev.activeLayerId) {
            setAiMaskOp("add");
          }
        });
        return;
      }

      // 2b. Contagocce WB
      if (dev.wbPickMode && dev.baseCanvas) {
        const tmp = document.createElement("canvas"); tmp.width = 64; tmp.height = 64;
        const g = tmp.getContext("2d"); g.drawImage(dev.baseCanvas, 0, 0, 64, 64);
        const px = g.getImageData(Math.min(63, Math.floor(pt.nx * 64)), Math.min(63, Math.floor(pt.ny * 64)), 1, 1).data;
        const R = Math.max(1, px[0]), G = Math.max(1, px[1]), B = Math.max(1, px[2]), avg = (R + G + B) / 3;
        const s = getActiveTargetSettings();
        s.wbTemp = Math.max(-100, Math.min(100, Math.round(((B - R) / avg) * 140)));
        s.wbTint = Math.max(-100, Math.min(100, Math.round(((G - (R + B) * 0.5) / avg) * 180)));
        dev.wbPickMode = false; $("#dev-wb-picker")?.classList.remove("active"); $("#dev-gl-canvas").style.cursor = "";
        syncControlsFromSettings(); onSettingsChanged(); pushHistory("Contagocce WB");
        return;
      }

      // 3. Contagocce Selezione Tono Colore (Capture One!)
      if (dev.cePickMode && dev.baseCanvas) {
        const tmp = document.createElement("canvas"); tmp.width = 256; tmp.height = 256;
        const g = tmp.getContext("2d"); g.drawImage(dev.baseCanvas, 0, 0, 256, 256);
        const px = g.getImageData(Math.min(255, Math.floor(pt.nx * 256)), Math.min(255, Math.floor(pt.ny * 256)), 1, 1).data;
        const r = px[0] / 255, gr = px[1] / 255, b = px[2] / 255;
        const mx = Math.max(r, gr, b), mn = Math.min(r, gr, b), d = mx - mn;
        const l = (mx + mn) * 0.5;
        let h = 0, sat = 0;
        if (d > 1e-5) {
          sat = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
          if (mx === r) h = (gr - b) / d + (gr < b ? 6 : 0);
          else if (mx === gr) h = (b - r) / d + 2;
          else h = (r - gr) / d + 4;
          h /= 6;
        }
        const s = getActiveTargetSettings();
        s.colorPick.enabled = true; s.colorPick.targetHue = h; s.colorPick.targetSat = sat; s.colorPick.targetLuma = l;
        dev.cePickMode = false; $("#dev-ce-picker")?.classList.remove("active"); $("#dev-gl-canvas").style.cursor = "";
        syncControlsFromSettings(); onSettingsChanged(); pushHistory("Campiona Tono Colore");
        window.BagBridgeAPI?.showToast?.("Tono campionato! Regola Espandi/Sfumatura o crea un Livello Mascherato.");
        return;
      }

      // 3b. Contagocce Campiona Pelle (Tono Pelle Ritratto)
      if (dev.skinPickMode && dev.baseCanvas) {
        const sampled = sampleCanvasPatchRgb(dev.baseCanvas, pt.nx, pt.ny, 3);
        if (sampled) {
          const r = sampled[0] / 255, gr = sampled[1] / 255, b = sampled[2] / 255;
          const mx = Math.max(r, gr, b), mn = Math.min(r, gr, b), d = mx - mn;
          const l = (mx + mn) * 0.5;
          let h = 0.055, sat = 0.35;
          if (d > 1e-5) {
            sat = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
            if (mx === r) h = (gr - b) / d + (gr < b ? 6 : 0);
            else if (mx === gr) h = (b - r) / d + 2;
            else h = (r - gr) / d + 4;
            h /= 6;
          }
          const s = getActiveTargetSettings();
          if (!s.skinTone) s.skinTone = defaultAdjustSettings().skinTone;
          s.skinTone.enabled = true;
          s.skinTone.targetHue = h;
          s.skinTone.targetSat = sat;
          s.skinTone.targetLuma = l;
          dev.skinPickMode = false;
          $("#dev-skin-picker")?.classList.remove("active");
          $("#dev-gl-canvas").style.cursor = "";
          syncControlsFromSettings(); onSettingsChanged(); pushHistory("Campiona Tono Pelle");
          window.BagBridgeAPI?.showToast?.("Tono pelle di riferimento campionato! Regola Uniformità e Leviga Pelle.", 2600);
        }
        return;
      }

      // 4. Strumenti Ritocco (Polvere / Ripara / Clona)
      if (dev.retouchTool !== "off") {
        e.preventDefault();
        if (e.altKey) {
          dev.retouchSource = { x: pt.nx, y: pt.ny };
          drawHudOverlay();
          window.BagBridgeAPI?.showToast?.("Sorgente ritocco impostata");
          return;
        }
        let sx = pt.nx + 0.035, sy = pt.ny - 0.025;
        if (dev.retouchTool !== "dust") {
          if (!dev.retouchSource) {
            window.BagBridgeAPI?.showToast?.("Tieni premuto Alt + Clic per scegliere il punto sorgente!");
            return;
          }
          sx = dev.retouchSource.x; sy = dev.retouchSource.y;
        }
        if (sx > 0.96) sx = pt.nx - 0.035;
        if (sy < 0.04) sy = pt.ny + 0.025;
        dev.settings.retouch.push({
          id: uid("rt"), type: dev.retouchTool,
          x: pt.nx, y: pt.ny, sx, sy,
          r: dev.retouchRadius, feather: dev.retouchFeather, opacity: dev.retouchOpacity,
        });
        syncControlsFromSettings();
        onSettingsChanged(true);
        pushHistory(`Ritocco ${dev.retouchTool}`);
        return;
      }

      // 5. Strumenti Maschera sul livello attivo (Pennello / Gomma / Gradiente)
      if (dev.activeLayerId && dev.maskTool !== "none") {
        e.preventDefault();
        if (dev.maskTool === "brush" || dev.maskTool === "eraser") {
          paintingMask = true;
          paintMaskDab(dev.activeLayerId, pt.nx, pt.ny, dev.maskTool === "eraser", true);
          scheduleRender(true);
        } else if (dev.maskTool === "linear" || dev.maskTool === "radial") {
          const sr = stageEl.getBoundingClientRect();
          dev.gradDrag = {
            x0: pt.nx, y0: pt.ny, sx: e.clientX - sr.left, sy: e.clientY - sr.top,
            ex: e.clientX - sr.left, ey: e.clientY - sr.top, radial: dev.maskTool === "radial",
          };
        }
        return;
      }

      // 6. Altrimenti Pan diretto con tasto sinistro quando si è zoomati
      const fit = getFitScale();
      if (!dev.zoomFit && dev.zoomScale > fit + 0.008) {
        e.preventDefault();
        panActive = true; panSX = e.clientX; panSY = e.clientY; panOX = dev.panX; panOY = dev.panY;
        stageEl.classList.add("panning");
      }
    });

    stageEl?.addEventListener("mousemove", (e) => {
      const sr = stageEl.getBoundingClientRect();
      dev.hudMouse = { x: e.clientX - sr.left, y: e.clientY - sr.top };
      if (dev.penMode && !dev.penDrag) {
        const hitP = hitTestPen(dev.hudMouse.x, dev.hudMouse.y);
        dev.penHover = hitP;
        if (hitP) {
          stageEl.style.cursor = hitP.type === "curve" ? "copy" : "pointer";
        } else {
          stageEl.style.cursor = "crosshair";
        }
      }
      if (dev.geoGuideMode && !dev.geoGuideDrag) {
        const hit = hitTestGeoGuide(dev.hudMouse.x, dev.hudMouse.y);
        dev.geoGuideHover = hit;
        stageEl.style.cursor = hit ? (hit.end === "line" ? "pointer" : "grab") : "crosshair";
      }
      if (dev.geoGuideDrag) {
        const ptG = clientToNormImage(e.clientX, e.clientY);
        const guides = dev.settings?.geometry?.guides;
        if (ptG && Array.isArray(guides) && guides[dev.geoGuideDrag.idx]) {
          const aspect = Math.max(0.1, (dev.imgW || 1500) / Math.max(1, dev.imgH || 1000));
          const srcPt = geoOutToSrc(ptG.nx, ptG.ny, dev.settings.geometry, Number(dev.settings.crop?.angle || 0), aspect);
          if (srcPt) {
            const gd = guides[dev.geoGuideDrag.idx];
            const cx = Math.max(0, Math.min(1, srcPt.x)), cy = Math.max(0, Math.min(1, srcPt.y));
            if (dev.geoGuideDrag.end === "a") { gd.x1 = cx; gd.y1 = cy; }
            else { gd.x2 = cx; gd.y2 = cy; }
          }
        }
        drawHudOverlay();
        return;
      }
      if (dev.cropMode && !dev.cropDrag) {
        const h = hitTestCropHandle(dev.hudMouse.x, dev.hudMouse.y);
        const curMap = { nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize", n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize", move: "move" };
        stageEl.style.cursor = curMap[h] || "";
      }
      if (dev.geoGuideDrag) {
        const drg = dev.geoGuideDrag;
        dev.geoGuideDrag = null;
        const guides = dev.settings?.geometry?.guides;
        if (Array.isArray(guides) && guides[drg.idx]) {
          const gd = guides[drg.idx];
          if (Math.hypot(gd.x2 - gd.x1, gd.y2 - gd.y1) < 0.02) {
            guides.splice(drg.idx, 1);
            syncGeoGuideUi();
            drawHudOverlay();
          } else {
            syncGeoGuideUi();
            if (guides.length >= 2) {
              applyGuidedPerspectiveNow(true);
            } else {
              drawHudOverlay();
              window.BagBridgeAPI?.showToast?.("Prima linea guida tracciata: traccia la 2ª linea per raddrizzare la prospettiva!", 2200);
            }
          }
        }
      }
      if (dev.aiBoxDrag) {
        dev.aiBoxDrag.ex = e.clientX - sr.left;
        dev.aiBoxDrag.ey = e.clientY - sr.top;
        const cr = $("#dev-gl-canvas")?.getBoundingClientRect();
        if (cr && cr.width > 4) {
          dev.aiBoxDrag.x1 = Math.max(0, Math.min(1, (e.clientX - cr.left) / cr.width));
          dev.aiBoxDrag.y1 = Math.max(0, Math.min(1, (e.clientY - cr.top) / cr.height));
        }
      } else if (paintingMask && dev.activeLayerId) {
        // 1b-bis. Modalità Linee Guida Prospettiva (disegna 2-4 linee guida con lente 4x!)
      if (dev.geoGuideMode) {
        e.preventDefault();
        const sr = stageEl.getBoundingClientRect();
        const sxStage = e.clientX - sr.left, syStage = e.clientY - sr.top;
        if (!dev.settings.geometry) dev.settings.geometry = defaultAdjustSettings().geometry;
        if (!Array.isArray(dev.settings.geometry.guides)) dev.settings.geometry.guides = [];
        const hit = hitTestGeoGuide(sxStage, syStage);
        if (hit && (hit.end === "a" || hit.end === "b")) {
          dev.geoGuideDrag = { idx: hit.idx, end: hit.end };
          dev.hudMouse = { x: sxStage, y: syStage };
          drawHudOverlay();
          return;
        }
        const ptG = clientToNormImage(e.clientX, e.clientY);
        if (!ptG) return;
        if (dev.settings.geometry.guides.length >= 4) {
          window.BagBridgeAPI?.showToast?.("Massimo 4 linee guida attive: trascina un estremo o fai doppio clic / tasto destro per rimuoverne una.", 2600);
          return;
        }
        const aspect = Math.max(0.1, (dev.imgW || 1500) / Math.max(1, dev.imgH || 1000));
        const srcPt = geoOutToSrc(ptG.nx, ptG.ny, dev.settings.geometry, Number(dev.settings.crop?.angle || 0), aspect);
        if (!srcPt) return;
        const clamped = { x: Math.max(0, Math.min(1, srcPt.x)), y: Math.max(0, Math.min(1, srcPt.y)) };
        dev.settings.geometry.guides.push({ x1: clamped.x, y1: clamped.y, x2: clamped.x, y2: clamped.y });
        dev.geoGuideDrag = { idx: dev.settings.geometry.guides.length - 1, end: "b", isNew: true };
        dev.hudMouse = { x: sxStage, y: syStage };
        syncGeoGuideUi();
        drawHudOverlay();
        return;
      }

      const pt = clientToNormImage(e.clientX, e.clientY);
        if (pt) { paintMaskDab(dev.activeLayerId, pt.nx, pt.ny, dev.maskTool === "eraser"); scheduleRender(false); }
      } else if (dev.gradDrag && dev.activeLayerId) {
        dev.gradDrag.ex = e.clientX - sr.left; dev.gradDrag.ey = e.clientY - sr.top;
        // 1b-bis. Modalità Linee Guida Prospettiva (disegna 2-4 linee guida con lente 4x!)
      if (dev.geoGuideMode) {
        e.preventDefault();
        const sr = stageEl.getBoundingClientRect();
        const sxStage = e.clientX - sr.left, syStage = e.clientY - sr.top;
        if (!dev.settings.geometry) dev.settings.geometry = defaultAdjustSettings().geometry;
        if (!Array.isArray(dev.settings.geometry.guides)) dev.settings.geometry.guides = [];
        const hit = hitTestGeoGuide(sxStage, syStage);
        if (hit && (hit.end === "a" || hit.end === "b")) {
          dev.geoGuideDrag = { idx: hit.idx, end: hit.end };
          dev.hudMouse = { x: sxStage, y: syStage };
          drawHudOverlay();
          return;
        }
        const ptG = clientToNormImage(e.clientX, e.clientY);
        if (!ptG) return;
        if (dev.settings.geometry.guides.length >= 4) {
          window.BagBridgeAPI?.showToast?.("Massimo 4 linee guida attive: trascina un estremo o fai doppio clic / tasto destro per rimuoverne una.", 2600);
          return;
        }
        const aspect = Math.max(0.1, (dev.imgW || 1500) / Math.max(1, dev.imgH || 1000));
        const srcPt = geoOutToSrc(ptG.nx, ptG.ny, dev.settings.geometry, Number(dev.settings.crop?.angle || 0), aspect);
        if (!srcPt) return;
        const clamped = { x: Math.max(0, Math.min(1, srcPt.x)), y: Math.max(0, Math.min(1, srcPt.y)) };
        dev.settings.geometry.guides.push({ x1: clamped.x, y1: clamped.y, x2: clamped.x, y2: clamped.y });
        dev.geoGuideDrag = { idx: dev.settings.geometry.guides.length - 1, end: "b", isNew: true };
        dev.hudMouse = { x: sxStage, y: syStage };
        syncGeoGuideUi();
        drawHudOverlay();
        return;
      }

      const pt = clientToNormImage(e.clientX, e.clientY);
        if (pt) { applyMaskGradient(dev.activeLayerId, dev.gradDrag.x0, dev.gradDrag.y0, pt.nx, pt.ny, dev.gradDrag.radial); scheduleRender(false); }
      }
      drawHudOverlay();
    });

    stageEl?.addEventListener("mouseleave", () => { dev.hudMouse = null; drawHudOverlay(); });

    window.addEventListener("mousemove", (e) => {
      if (dev.penDrag) {
        const path = getActiveVectorPath();
        const pt = path?.points?.[dev.penDrag.idx];
        const cr = $("#dev-gl-canvas")?.getBoundingClientRect();
        const sr = stageEl?.getBoundingClientRect();
        if (pt && cr && cr.width > 4 && sr) {
          dev.hudMouse = { x: e.clientX - sr.left, y: e.clientY - sr.top };
          const nx = Math.max(-0.05, Math.min(1.05, (e.clientX - cr.left) / cr.width));
          const ny = Math.max(-0.05, Math.min(1.05, (e.clientY - cr.top) / cr.height));
          dev.penDrag.moved = true;
          if (dev.penDrag.type === "new") {
            pt.outX = nx; pt.outY = ny;
            pt.inX = pt.x * 2 - nx; pt.inY = pt.y * 2 - ny;
            pt.broken = false;
          } else if (dev.penDrag.type === "anchor") {
            const dx = nx - pt.x, dy = ny - pt.y;
            pt.x = nx; pt.y = ny;
            pt.inX += dx; pt.inY += dy;
            pt.outX += dx; pt.outY += dy;
          } else if (dev.penDrag.type === "out") {
            pt.outX = nx; pt.outY = ny;
            if (e.altKey) pt.broken = true;
            if (!pt.broken) {
              const inLen = Math.hypot(pt.inX - pt.x, pt.inY - pt.y);
              const outLen = Math.hypot(nx - pt.x, ny - pt.y);
              if (outLen > 1e-5) {
                const lenUse = inLen > 1e-4 ? inLen : outLen;
                pt.inX = pt.x - ((nx - pt.x) / outLen) * lenUse;
                pt.inY = pt.y - ((ny - pt.y) / outLen) * lenUse;
              }
            }
          } else if (dev.penDrag.type === "in") {
            pt.inX = nx; pt.inY = ny;
            if (e.altKey) pt.broken = true;
            if (!pt.broken) {
              const outLen = Math.hypot(pt.outX - pt.x, pt.outY - pt.y);
              const inLen = Math.hypot(nx - pt.x, ny - pt.y);
              if (inLen > 1e-5) {
                const lenUse = outLen > 1e-4 ? outLen : inLen;
                pt.outX = pt.x - ((nx - pt.x) / inLen) * lenUse;
                pt.outY = pt.y - ((ny - pt.y) / inLen) * lenUse;
              }
            }
          }
          drawHudOverlay();
        }
        return;
      }
      if (dev.zoomScrubDrag) {
        const dx = e.clientX - dev.zoomScrubDrag.startX;
        if (Math.abs(dx) > 4) dev.zoomScrubDrag.moved = true;
        if (dev.zoomScrubDrag.moved) {
          const factor = Math.exp(dx * 0.0085);
          setZoomAtPoint(dev.zoomScrubDrag.startScale * factor, dev.zoomScrubDrag.startX, dev.zoomScrubDrag.startY);
        }
        return;
      }
      if (dev.cropDrag) {
        const cr = $("#dev-gl-canvas")?.getBoundingClientRect();
        if (!cr || cr.width < 10 || cr.height < 10) return;
        const dx = (e.clientX - dev.cropDrag.startX) / cr.width;
        const dy = (e.clientY - dev.cropDrag.startY) / cr.height;
        const o = dev.cropDrag.orig;
        const h = dev.cropDrag.handle;
        const c = dev.settings.crop;
        const minS = 0.05;
        let x = o.x, y = o.y, w = o.w, hh = o.h;
        if (h === "move") {
          x = Math.max(0, Math.min(1 - w, o.x + dx));
          y = Math.max(0, Math.min(1 - hh, o.y + dy));
        } else {
          if (h.includes("w")) { const nx = Math.max(0, Math.min(o.x + o.w - minS, o.x + dx)); w = o.w + (o.x - nx); x = nx; }
          if (h.includes("e")) { w = Math.max(minS, Math.min(1 - o.x, o.w + dx)); }
          if (h.includes("n")) { const ny = Math.max(0, Math.min(o.y + o.h - minS, o.y + dy)); hh = o.h + (o.y - ny); y = ny; }
          if (h.includes("s")) { hh = Math.max(minS, Math.min(1 - o.y, o.h + dy)); }
          const full = getFullOrientedDims();
          const targetR = getCropAspectRatio(c.aspect, full.w || cr.width, full.h || cr.height);
          if (targetR) {
            const imgR = (full.w || cr.width) / Math.max(1, full.h || cr.height);
            if (h === "n" || h === "s") {
              w = (hh * targetR) / imgR;
              if (x + w > 1) { w = 1 - x; hh = (w * imgR) / targetR; }
            } else {
              hh = (w * imgR) / targetR;
              if (h.includes("n")) y = Math.max(0, o.y + o.h - hh);
              if (y + hh > 1) { hh = 1 - y; w = (hh * targetR) / imgR; if (h.includes("w")) x = Math.max(0, o.x + o.w - w); }
            }
          }
        }
        c.x = Math.max(0, Math.min(1 - minS, x));
        c.y = Math.max(0, Math.min(1 - minS, y));
        c.w = Math.max(minS, Math.min(1 - c.x, w));
        c.h = Math.max(minS, Math.min(1 - c.y, hh));
        updateCropReadout();
        drawHudOverlay();
        return;
      }
      if (!panActive) return;
      dev.panX = panOX + (e.clientX - panSX);
      dev.panY = panOY + (e.clientY - panSY);
      applyZoomUi();
    });

    window.addEventListener("mouseup", () => {
      if (dev.penDrag) {
        const pd = dev.penDrag;
        dev.penDrag = null;
        drawHudOverlay();
        scheduleSidecarSave();
        if (pd.type === "new" || pd.moved) {
          pushHistory(pd.type === "new" ? "Punto tracciato Penna" : "Modifica tracciato Penna");
        }
        return;
      }
      if (dev.zoomScrubDrag) {
        const zd = dev.zoomScrubDrag;
        dev.zoomScrubDrag = null;
        if (!zd.moved) {
          const mult = zd.alt ? (1 / 1.25) : 1.25;
          setZoomAtPoint(zd.startScale * mult, zd.startX, zd.startY);
        }
        return;
      }
      if (dev.cropDrag) {
        dev.cropDrag = null;
        if (stageEl) stageEl.style.cursor = "";
        updateCropReadout(); drawHudOverlay(); scheduleSidecarSave();
      }
      if (panActive) { panActive = false; stageEl?.classList.remove("panning"); }
      if (dev.geoGuideDrag) {
        const drg = dev.geoGuideDrag;
        dev.geoGuideDrag = null;
        const guides = dev.settings?.geometry?.guides;
        if (Array.isArray(guides) && guides[drg.idx]) {
          const gd = guides[drg.idx];
          if (Math.hypot(gd.x2 - gd.x1, gd.y2 - gd.y1) < 0.02) {
            guides.splice(drg.idx, 1);
            syncGeoGuideUi();
            drawHudOverlay();
          } else {
            syncGeoGuideUi();
            if (guides.length >= 2) {
              applyGuidedPerspectiveNow(true);
            } else {
              drawHudOverlay();
              window.BagBridgeAPI?.showToast?.("Prima linea guida tracciata: traccia la 2ª linea per raddrizzare la prospettiva!", 2200);
            }
          }
        }
      }
      if (dev.aiBoxDrag) {
        const box = dev.aiBoxDrag;
        dev.aiBoxDrag = null;
        drawHudOverlay();
        const bw = Math.abs(box.x1 - box.x0), bh = Math.abs(box.y1 - box.y0);
        const opOv = box.altSub ? "sub" : (box.shiftAdd ? "add" : dev.aiMaskOp);
        const prom = (bw < 0.015 && bh < 0.015)
          ? runAiMaskAction("click", box.x0, box.y0, null, opOv)
          : runAiMaskAction("box", 0.5, 0.5, { x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1 }, opOv);
        // Rimani in modalità Find Object e passa automaticamente a "+ Add" dopo il 1° step così l'utente può aggiungere parti multiple!
        prom.then(() => {
          if (dev.aiBoxMode && dev.aiMaskOp === "new" && dev.activeLayerId) {
            setAiMaskOp("add");
          }
        });
      }
      if (paintingMask && dev.activeLayerId) {
        paintingMask = false;
        dev.strokeRefRgb = null;
        renderLayersPanel(); scheduleRender(true); saveLayerMaskToDisk(dev.activeLayerId);
        pushHistory(dev.maskTool === "eraser" ? "Gomma maschera" : "Pennello maschera");
      }
      if (dev.gradDrag && dev.activeLayerId) {
        const wasRad = dev.gradDrag.radial;
        dev.gradDrag = null; drawHudOverlay();
        renderLayersPanel(); scheduleRender(true); saveLayerMaskToDisk(dev.activeLayerId);
        pushHistory(wasRad ? "Gradiente radiale" : "Gradiente lineare");
      }
    });

    stageEl?.addEventListener("dblclick", (e) => {
      if (dev.geoGuideMode) {
        const sr = stageEl.getBoundingClientRect();
        const hit = hitTestGeoGuide(e.clientX - sr.left, e.clientY - sr.top);
        const guides = dev.settings?.geometry?.guides;
        if (hit && Array.isArray(guides) && guides[hit.idx]) {
          guides.splice(hit.idx, 1);
          dev.geoGuideHover = null;
          applyGuidedPerspectiveNow(true);
        }
        return;
      }
      if (dev.cropMode) { setCropMode(false, true); return; }
      if (dev.penMode) return;
      if (dev.wbPickMode || dev.cePickMode || dev.skinPickMode || dev.normPickMode !== "off" || dev.spaceDown || dev.retouchTool !== "off" || (dev.activeLayerId && dev.maskTool !== "none") || e.target.closest("#dev-split-bar")) return;
      if (dev.zoomFit) setZoomAtPoint(1.0, e.clientX, e.clientY);
      else { dev.zoomFit = true; dev.panX = 0; dev.panY = 0; applyZoomUi(); }
    });

    // Export Modal (Formule di Esportazione stile Capture One)
    $("#dev-btn-export")?.addEventListener("click", async () => {
      if (!dev.currentPath) return;
      if (!dev.exportRecipes.length) await loadExportRecipes();
      renderExportRecipeList();
      syncExportRecipeEditor();
      $("#dev-exp-sub").textContent = `${dev.currentName} · Nessun autosalvataggio sui file originali (solo sidecar .xmp / BagBridge/Settings/)`;
      $("#dev-exp-status").textContent = "Esportazione manuale su richiesta · File sorgenti/RAW sempre intatti";
      $("#dev-export-modal").style.display = "flex";
    });
    $("#dev-exp-close")?.addEventListener("click", () => { $("#dev-export-modal").style.display = "none"; });
    $("#dev-exp-cancel")?.addEventListener("click", () => { $("#dev-export-modal").style.display = "none"; });

    const bindRecipeField = (sel, prop, transform = (v) => v, onExtra = null) => {
      const el = $(sel);
      if (!el) return;
      const upd = () => {
        const rec = getActiveExportRecipe();
        if (!rec) return;
        rec[prop] = transform(el.value);
        if (onExtra) onExtra(rec);
        $("#dev-exp-name-preview").textContent = formatExportTokenPreview(rec);
        renderExportRecipeList();
        scheduleSaveExportRecipes();
      };
      el.addEventListener("input", upd);
      el.addEventListener("change", upd);
    };
    bindRecipeField("#dev-exp-rname", "name", (v) => v);
    bindRecipeField("#dev-exp-subfolder", "subfolder", (v) => v.trim());
    bindRecipeField("#dev-exp-fmt", "format", (v) => v, (rec) => {
      if (["tiff", "psd", "psb"].includes(rec.format) && !rec.bitDepth) rec.bitDepth = 16;
      syncExportRecipeEditor();
    });
    bindRecipeField("#dev-exp-bitdepth", "bitDepth", (v) => Number(v || 16), () => syncExportRecipeEditor());
    bindRecipeField("#dev-exp-qual", "quality", (v) => Number(v || 94), (rec) => {
      $("#dev-exp-qual-v").textContent = `${rec.quality}%`;
    });
    bindRecipeField("#dev-exp-icc", "iccProfile", (v) => v);
    bindRecipeField("#dev-exp-dpi", "dpi", (v) => Number(v || 300));
    bindRecipeField("#dev-exp-scale-mode", "scaleMode", (v) => v, (rec) => {
      $("#dev-exp-scale-val").disabled = rec.scaleMode === "none";
    });
    bindRecipeField("#dev-exp-scale-val", "scaleVal", (v) => Math.max(256, Math.min(8192, Number(v || 2048))));
    bindRecipeField("#dev-exp-namefmt", "nameFormat", (v) => v);

    // Token cliccabili per Formula Nome File
    $$(".exp-token-pill").forEach((pill) => {
      pill.addEventListener("click", () => {
        const inp = $("#dev-exp-namefmt");
        const rec = getActiveExportRecipe();
        if (!inp || !rec) return;
        const tok = pill.dataset.etok || "";
        const start = inp.selectionStart ?? inp.value.length;
        const end = inp.selectionEnd ?? inp.value.length;
        const cur = inp.value;
        const sep = (start > 0 && !/[_\-.\s/]$/.test(cur.slice(0, start))) ? "_" : "";
        inp.value = cur.slice(0, start) + sep + tok + cur.slice(end);
        rec.nameFormat = inp.value;
        $("#dev-exp-name-preview").textContent = formatExportTokenPreview(rec);
        scheduleSaveExportRecipes();
        inp.focus();
      });
    });

    $("#dev-exp-add")?.addEventListener("click", () => {
      const rec = {
        id: uid("rec"), name: `Formula ${dev.exportRecipes.length + 1}`, enabled: true,
        format: "jpg", quality: 92, scaleMode: "long", scaleVal: 2048,
        iccProfile: "srgb", dpi: 300, subfolder: "Export", nameFormat: "{name}_{recipe}",
      };
      dev.exportRecipes.push(rec);
      dev.activeRecipeId = rec.id;
      renderExportRecipeList(); syncExportRecipeEditor(); scheduleSaveExportRecipes();
    });
    $("#dev-exp-dup")?.addEventListener("click", () => {
      const cur = getActiveExportRecipe();
      if (!cur) return;
      const copy = deepClone(cur);
      copy.id = uid("rec");
      copy.name = `${cur.name || "Formula"} Copia`;
      dev.exportRecipes.push(copy);
      dev.activeRecipeId = copy.id;
      renderExportRecipeList(); syncExportRecipeEditor(); scheduleSaveExportRecipes();
    });
    $("#dev-exp-del")?.addEventListener("click", () => {
      if (dev.exportRecipes.length <= 1) {
        window.BagBridgeAPI?.showToast?.("Deve rimanere almeno una formula di esportazione");
        return;
      }
      const idx = dev.exportRecipes.findIndex((r) => r.id === dev.activeRecipeId);
      if (idx >= 0) dev.exportRecipes.splice(idx, 1);
      dev.activeRecipeId = dev.exportRecipes[Math.max(0, idx - 1)]?.id || "";
      renderExportRecipeList(); syncExportRecipeEditor(); scheduleSaveExportRecipes();
    });
    $("#dev-exp-pick")?.addEventListener("click", async () => {
      const r = await fetch("/api/dialog/pick-folder", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "Scegli cartella base di esportazione" }) }).then((x) => x.json());
      if (r.ok && r.folder) $("#dev-exp-dir").value = r.folder;
    });
    $("#dev-exp-go")?.addEventListener("click", runDevelopExport);

    // ========================================================================
    // MENU CONTESTUALE PENNELLO (TASTO DESTRO) + SCORCIATOIE + ANTEPRIME RAW
    // ========================================================================
    const isAnyBrushActive = () => {
      if (dev.activeLayerId && (dev.maskTool === "brush" || dev.maskTool === "eraser")) return "mask";
      if (dev.retouchTool && dev.retouchTool !== "off") return "retouch";
      return null;
    };

    const hideBrushContextMenu = () => {
      if ($("#dev-brush-ctx")) $("#dev-brush-ctx").style.display = "none";
    };

    const drawBrushCtxPreview = () => {
      const c = $("#bctx-preview");
      if (!c) return;
      const ctx = c.getContext("2d");
      const W = c.width, H = c.height, cx = W / 2, cy = H / 2;
      ctx.clearRect(0, 0, W, H);
      // Scacchiera scura di sfondo
      const sq = 8;
      for (let y = 0; y < H; y += sq) {
        for (let x = 0; x < W; x += sq) {
          ctx.fillStyle = ((x / sq + y / sq) % 2 === 0) ? "#16181F" : "#0E1015";
          ctx.fillRect(x, y, sq, sq);
        }
      }
      const kind = isAnyBrushActive();
      const sz = kind === "retouch" ? dev.retouchRadius : dev.brushSize;
      const maxSz = kind === "retouch" ? 120 : 240;
      const feath = Math.max(0, Math.min(100, kind === "retouch" ? dev.retouchFeather : dev.brushFeather)) / 100;
      const flow = Math.max(5, Math.min(100, kind === "retouch" ? dev.retouchOpacity : dev.brushFlow)) / 100;
      const maxR = W * 0.44;
      const r = Math.max(4, Math.min(maxR, 4 + (sz / maxSz) * (maxR - 4)));
      const innerR = Math.max(0, r * (1 - feath));
      const rgb = kind === "retouch" ? "245,158,11" : (dev.maskTool === "eraser" ? "56,189,248" : "239,68,68");
      const grad = ctx.createRadialGradient(cx, cy, innerR, cx, cy, r);
      grad.addColorStop(0, `rgba(${rgb},${(0.85 * flow).toFixed(2)})`);
      grad.addColorStop(1, `rgba(${rgb},0)`);
      ctx.fillStyle = grad;
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,0.75)";
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
    };

    const syncAllBrushSliders = () => {
      if ($("#dev-brush-size")) $("#dev-brush-size").value = String(dev.brushSize);
      if ($("#dev-brush-size-v")) $("#dev-brush-size-v").textContent = String(Math.round(dev.brushSize));
      if ($("#dev-brush-feather")) $("#dev-brush-feather").value = String(dev.brushFeather);
      if ($("#dev-brush-feather-v")) $("#dev-brush-feather-v").textContent = String(Math.round(dev.brushFeather));
      if ($("#dev-brush-flow")) $("#dev-brush-flow").value = String(dev.brushFlow);
      if ($("#dev-brush-flow-v")) $("#dev-brush-flow-v").textContent = String(Math.round(dev.brushFlow));

      if ($("#dev-retouch-r")) $("#dev-retouch-r").value = String(dev.retouchRadius);
      if ($("#dev-retouch-rv")) $("#dev-retouch-rv").textContent = String(Math.round(dev.retouchRadius));
      if ($("#dev-retouch-f")) $("#dev-retouch-f").value = String(dev.retouchFeather);
      if ($("#dev-retouch-fv")) $("#dev-retouch-fv").textContent = String(Math.round(dev.retouchFeather));
      if ($("#dev-retouch-op")) $("#dev-retouch-op").value = String(dev.retouchOpacity);
      if ($("#dev-retouch-opv")) $("#dev-retouch-opv").textContent = String(Math.round(dev.retouchOpacity));

      const kind = isAnyBrushActive();
      const pop = $("#dev-brush-ctx");
      if (pop && pop.style.display !== "none" && kind) {
        const isMask = kind === "mask";
        const sz = isMask ? dev.brushSize : dev.retouchRadius;
        const feath = isMask ? dev.brushFeather : dev.retouchFeather;
        const hard = Math.max(0, Math.min(100, Math.round(100 - feath)));
        const flow = isMask ? dev.brushFlow : dev.retouchOpacity;
        if ($("#bctx-size")) { $("#bctx-size").max = isMask ? "240" : "120"; $("#bctx-size").value = String(Math.round(sz)); }
        if ($("#bctx-size-v")) $("#bctx-size-v").textContent = `${Math.round(sz)} px`;
        if ($("#bctx-hardness")) $("#bctx-hardness").value = String(hard);
        if ($("#bctx-hardness-v")) $("#bctx-hardness-v").textContent = `${hard}%`;
        if ($("#bctx-feather")) $("#bctx-feather").value = String(Math.round(feath));
        if ($("#bctx-feather-v")) $("#bctx-feather-v").textContent = `${Math.round(feath)}%`;
        if ($("#bctx-flow")) $("#bctx-flow").value = String(Math.round(flow));
        if ($("#bctx-flow-v")) $("#bctx-flow-v").textContent = `${Math.round(flow)}%`;
        if ($("#bctx-flow-lbl")) $("#bctx-flow-lbl").textContent = isMask ? "Flusso" : "Opacità";
        if ($("#bctx-autorefine")) $("#bctx-autorefine").checked = Boolean(dev.brushAutoRefine);
        drawBrushCtxPreview();
      }
      drawHudOverlay();
    };

    const adjustActiveBrushSize = (dir) => {
      const kind = isAnyBrushActive();
      if (!kind) return false;
      const cur = kind === "mask" ? dev.brushSize : dev.retouchRadius;
      const step = cur < 20 ? 2 : cur < 70 ? 6 : 14;
      const maxV = kind === "mask" ? 240 : 120;
      const nxt = Math.max(4, Math.min(maxV, Math.round(cur + dir * step)));
      if (kind === "mask") dev.brushSize = nxt; else dev.retouchRadius = nxt;
      syncAllBrushSliders();
      window.BagBridgeAPI?.showToast?.(`Dimensione pennello: ${nxt} px`, 900);
      return true;
    };

    const adjustActiveBrushHardness = (dir) => {
      const kind = isAnyBrushActive();
      if (!kind) return false;
      const curFeath = kind === "mask" ? dev.brushFeather : dev.retouchFeather;
      const curHard = Math.max(0, Math.min(100, 100 - curFeath));
      const nxtHard = Math.max(0, Math.min(100, Math.round(curHard + dir * 10)));
      const nxtFeath = 100 - nxtHard;
      if (kind === "mask") dev.brushFeather = nxtFeath; else dev.retouchFeather = nxtFeath;
      syncAllBrushSliders();
      window.BagBridgeAPI?.showToast?.(`Durezza: ${nxtHard}% · Sfumatura: ${nxtFeath}%`, 1000);
      return true;
    };

    const showBrushContextMenu = (x, y) => {
      const kind = isAnyBrushActive();
      const pop = $("#dev-brush-ctx");
      if (!kind || !pop) return;
      hideDevCtxMenu();
      dev.lastBrushCtxPos = { x, y };
      const isMask = kind === "mask";
      if ($("#bctx-title")) {
        $("#bctx-title").textContent = isMask
          ? (dev.maskTool === "eraser" ? "Gomma Maschera" : "Pennello Maschera")
          : (dev.retouchTool === "dust" ? "Pennello Polvere" : dev.retouchTool === "heal" ? "Pennello Ripara" : "Pennello Clona");
      }
      if ($("#bctx-ar-wrap")) $("#bctx-ar-wrap").style.display = isMask ? "inline-flex" : "none";
      const qt = $("#bctx-quick-tools");
      if (qt) {
        qt.innerHTML = "";
        const items = isMask
          ? [{ k: "brush", lbl: "✎ Pennello (B)", act: dev.maskTool === "brush" }, { k: "eraser", lbl: "⌫ Gomma (E)", act: dev.maskTool === "eraser" }]
          : [{ k: "dust", lbl: "● Polvere", act: dev.retouchTool === "dust" }, { k: "heal", lbl: "✦ Ripara", act: dev.retouchTool === "heal" }, { k: "clone", lbl: "⧉ Clona", act: dev.retouchTool === "clone" }];
        items.forEach((it) => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "btn-xs" + (it.act ? " btn-accent" : "");
          b.textContent = it.lbl;
          b.onclick = (ev) => {
            ev.stopPropagation();
            if (isMask) setMaskTool(it.k);
            else {
              dev.retouchTool = it.k;
              $$("[data-rtool]").forEach((rb) => rb.classList.toggle("active", rb.dataset.rtool === it.k));
            }
            showBrushContextMenu(dev.lastBrushCtxPos.x, dev.lastBrushCtxPos.y);
          };
          qt.appendChild(b);
        });
      }
      pop.style.display = "flex";
      syncAllBrushSliders();
      const rect = pop.getBoundingClientRect();
      pop.style.left = Math.max(8, Math.min(window.innerWidth - rect.width - 8, x)) + "px";
      pop.style.top = Math.max(8, Math.min(window.innerHeight - rect.height - 8, y)) + "px";
    };

    // Gestione interattiva Ctrl+Opt+Drag / Alt+Right-Drag sul canvas per ridimensionare il pennello
    window.addEventListener("mousemove", (e) => {
      if (!dev.brushDrag) return;
      const dx = e.clientX - dev.brushDrag.startX;
      const dy = e.clientY - dev.brushDrag.startY;
      if (Math.hypot(dx, dy) > 3) dev.brushDrag.moved = true;
      const maxSz = dev.brushDrag.kind === "mask" ? 240 : 120;
      const nSz = Math.max(4, Math.min(maxSz, Math.round(dev.brushDrag.origSize + dx * 0.55)));
      const nFeath = Math.max(0, Math.min(100, Math.round(dev.brushDrag.origFeath + dy * 0.45)));
      if (dev.brushDrag.kind === "mask") {
        dev.brushSize = nSz; dev.brushFeather = nFeath;
      } else {
        dev.retouchRadius = nSz; dev.retouchFeather = nFeath;
      }
      syncAllBrushSliders();
    });
    window.addEventListener("mouseup", () => {
      if (!dev.brushDrag) return;
      if (dev.brushDrag.moved) dev.suppressNextCtxMenu = true;
      const k = dev.brushDrag.kind;
      const sz = k === "mask" ? dev.brushSize : dev.retouchRadius;
      const hard = Math.round(100 - (k === "mask" ? dev.brushFeather : dev.retouchFeather));
      dev.brushDrag = null;
      window.BagBridgeAPI?.showToast?.(`Pennello: ${sz} px · Durezza ${hard}%`, 1100);
    });

    $("#dev-brush-ctx")?.addEventListener("click", (e) => e.stopPropagation());
    $("#dev-brush-ctx")?.addEventListener("mousedown", (e) => e.stopPropagation());
    $("#bctx-size")?.addEventListener("input", (e) => {
      const v = Number(e.target.value);
      if (isAnyBrushActive() === "mask") dev.brushSize = v; else dev.retouchRadius = v;
      syncAllBrushSliders();
    });
    $("#bctx-hardness")?.addEventListener("input", (e) => {
      const f = 100 - Number(e.target.value);
      if (isAnyBrushActive() === "mask") dev.brushFeather = f; else dev.retouchFeather = f;
      syncAllBrushSliders();
    });
    $("#bctx-feather")?.addEventListener("input", (e) => {
      const f = Number(e.target.value);
      if (isAnyBrushActive() === "mask") dev.brushFeather = f; else dev.retouchFeather = f;
      syncAllBrushSliders();
    });
    $("#bctx-flow")?.addEventListener("input", (e) => {
      const v = Number(e.target.value);
      if (isAnyBrushActive() === "mask") dev.brushFlow = v; else dev.retouchOpacity = v;
      syncAllBrushSliders();
    });
    $("#bctx-autorefine")?.addEventListener("change", (e) => {
      dev.brushAutoRefine = e.target.checked;
      if ($("#dev-brush-autorefine")) $("#dev-brush-autorefine").checked = dev.brushAutoRefine;
      try { localStorage.setItem("bagbridge_brush_autorefine", dev.brushAutoRefine ? "1" : "0"); } catch (_) {}
    });
    $("#bctx-open-photo-menu")?.addEventListener("click", (e) => {
      e.stopPropagation();
      hideBrushContextMenu();
      showDevelopContextMenu(dev.lastBrushCtxPos.x, dev.lastBrushCtxPos.y, dev.currentPath);
    });

    // ========================================================================
    // GESTIONE CODA ANTEPRIME ALTA RISOLUZIONE (BagBridge/Cache/Proxies/)
    // ========================================================================
    const updatePreviewPillUi = (st) => {
      if (st?.previewSize) dev.previewSize = Number(st.previewSize);
      const pill = $("#preview-job-pill");
      if (!pill) return;
      if (st?.running && st.total > 0) {
        pill.style.display = "block";
        const pct = Math.max(4, Math.min(100, Math.round((st.done / Math.max(1, st.total)) * 100)));
        const szLbl = st.targetSize >= 16000 ? "Full Res" : `${st.targetSize} px`;
        if ($("#pjp-label")) $("#pjp-label").textContent = `🖼 Anteprime RAW (${szLbl}) · ${st.currentName || "…"}`;
        if ($("#pjp-count")) $("#pjp-count").textContent = `${st.done}/${st.total}`;
        if ($("#pjp-bar")) $("#pjp-bar").style.width = `${pct}%`;
      } else {
        pill.style.display = "none";
      }
      // Se la foto aperta in Sviluppo ha appena completato una nuova anteprima più nitida, ricaricala in GPU!
      if (Array.isArray(st?.recentCompleted)) {
        st.recentCompleted.forEach((p) => {
          if (!dev.previewLastDoneSet.has(p)) {
            dev.previewLastDoneSet.add(p);
            if (dev.workspace === "develop" && dev.currentPath === p && !dev.cropMode) {
              dev.reloadNonce++;
              loadDevelopImage(p, true);
            }
          }
        });
      }
    };

    const watchPreviewQueue = () => {
      const pollOnce = async () => {
        try {
          const st = await fetch("/api/previews/status").then((r) => r.json());
          if (!st.ok) return;
          updatePreviewPillUi(st);
          if (!st.running && dev.previewPollTimer) {
            clearInterval(dev.previewPollTimer);
            dev.previewPollTimer = null;
          }
        } catch (_) {}
      };
      pollOnce();
      if (!dev.previewPollTimer) {
        dev.previewPollTimer = setInterval(pollOnce, 600);
      }
    };

    const regeneratePreviews = async (paths = [], size = 16384, setDefault = true) => {
      if (!paths.length) return;
      try {
        const res = await fetch("/api/previews/regenerate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ paths, size, setDefault, force: true }),
        }).then((r) => r.json());
        if (res.ok) {
          dev.previewSize = res.previewSize || size;
          paths.forEach((p) => dev.previewLastDoneSet.delete(p));
          updatePreviewPillUi(res);
          watchPreviewQueue();
          const szLbl = size >= 16000 ? "Full Resolution (100%)" : `${size} px`;
          window.BagBridgeAPI?.showToast?.(`Rigenerazione anteprime (${paths.length} foto · ${szLbl}) avviata in BagBridge/Cache/Proxies/`, 2800);
        }
      } catch (err) {
        window.BagBridgeAPI?.showToast?.("Errore rigenerazione anteprime: " + (err.message || err));
      }
    };

    const regenerateFolderPreviews = async (folder, size = 16384, setDefault = false) => {
      if (!folder) return;
      try {
        const res = await fetch("/api/previews/regenerate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ folder, size, setDefault, force: true }),
        }).then((r) => r.json());
        if (res.ok) {
          dev.previewSize = res.previewSize || size;
          dev.previewLastDoneSet.clear();
          updatePreviewPillUi(res);
          watchPreviewQueue();
          const szLbl = size >= 16000 ? "Full Resolution (100%)" : `${size} px`;
          window.BagBridgeAPI?.showToast?.(`Rigenerazione cartella avviata (${res.added || res.total || 0} file · ${szLbl})`, 2800);
        }
      } catch (err) {
        window.BagBridgeAPI?.showToast?.("Errore rigenerazione cartella: " + (err.message || err));
      }
    };

    const deletePreviews = async (paths = []) => {
      if (!paths.length) return;
      const res = await fetch("/api/previews/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paths }),
      }).then((r) => r.json()).catch(() => ({ ok: false }));
      if (res.ok) {
        window.BagBridgeAPI?.showToast?.(`Eliminate ${res.removed || 0} anteprime da BagBridge/Cache/Proxies/`, 2200);
      }
    };

    // ========================================================================
    // MENU CONTESTUALE TASTO DESTRO IN SVILUPPO + "MODIFICA CON..." ROUND-TRIP
    // ========================================================================
    const hideDevCtxMenu = () => {
      if ($("#dev-ctx-menu")) $("#dev-ctx-menu").style.display = "none";
      hideBrushContextMenu();
    };
    document.addEventListener("click", hideDevCtxMenu);

    $("#dev-canvas-stage")?.addEventListener("contextmenu", (e) => {
      if (!dev.currentPath) return;
      e.preventDefault();
      if (dev.penMode) {
        const sr = stageEl.getBoundingClientRect();
        const hitP = hitTestPen(e.clientX - sr.left, e.clientY - sr.top);
        const path = getActiveVectorPath();
        if (hitP && hitP.type === "anchor" && path && path.points?.[hitP.idx]) {
          path.points.splice(hitP.idx, 1);
          if (path.points.length < 3) path.closed = false;
          dev.penSelPtIdx = Math.min(hitP.idx, path.points.length - 1);
          dev.penHover = null;
          renderPathsPanel(); drawHudOverlay(); scheduleSidecarSave();
          pushHistory("Elimina punto tracciato");
        }
        return;
      }
      if (dev.geoGuideMode) {
        const sr = stageEl.getBoundingClientRect();
        const hit = hitTestGeoGuide(e.clientX - sr.left, e.clientY - sr.top);
        const guides = dev.settings?.geometry?.guides;
        if (hit && Array.isArray(guides) && guides[hit.idx]) {
          guides.splice(hit.idx, 1);
          dev.geoGuideHover = null;
          applyGuidedPerspectiveNow(true);
          window.BagBridgeAPI?.showToast?.("Linea guida rimossa", 1200);
          return;
        }
      }
      if (dev.brushDrag || (e.altKey && isAnyBrushActive())) return;
      if (dev.suppressNextCtxMenu) { dev.suppressNextCtxMenu = false; return; }
      if (isAnyBrushActive()) {
        showBrushContextMenu(e.clientX, e.clientY);
      } else {
        showDevelopContextMenu(e.clientX, e.clientY, dev.currentPath);
      }
    });

    $("#dev-ctx-menu")?.addEventListener("click", async (e) => {
      e.stopPropagation();
      const p = dev.devCtxTargetPath || dev.currentPath;
      const selList = (dev.selectedPaths.size > 0 && dev.selectedPaths.has(p)) ? Array.from(dev.selectedPaths) : (p ? [p] : []);
      const dprev = e.target.closest("[data-dprev]");
      if (dprev) {
        hideDevCtxMenu();
        if (selList.length) regeneratePreviews(selList, Number(dprev.dataset.dprev || 16384), true);
        return;
      }
      if (e.target.closest("[data-dprev-folder]")) {
        hideDevCtxMenu();
        const curF = window.BagBridgeAPI?.getCurrentPath?.() || "";
        if (curF) regenerateFolderPreviews(curF, dev.previewSize || 16384, false);
        return;
      }
      if (e.target.closest("[data-dprev-del]")) {
        hideDevCtxMenu();
        if (selList.length) deletePreviews(selList);
        return;
      }
      const act = e.target.closest("[data-dact]")?.dataset.dact;
      hideDevCtxMenu();
      if (!p || !act) return;
      if (act === "vc-clone" || act === "vc-blank") {
        await createDevelopVirtualCopies(selList, act === "vc-clone");
      } else if (act === "vc-delete") {
        await deleteDevelopVirtualCopies(selList);
      } else if (act === "edit-with") {
        openEditWithModal(selList);
      } else if (act === "copy") {
        $("#dev-btn-copy")?.click();
      } else if (act === "paste") {
        $("#dev-btn-apply")?.click();
      } else if (act === "reset-original") {
        await resetTargetsToOriginal(selList);
      } else if (act === "reveal") {
        fetch("/api/reveal", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: p }) }).catch(() => {});
      } else if (act === "reload") {
        dev.reloadNonce++;
        dev.compareCache.delete(p);
        await fetch("/api/cache/clear", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).catch(() => {});
        await window.BagBridgeAPI?.refreshFolder?.();
        renderFilmstrip();
        await loadDevelopImage(p, true);
        window.BagBridgeAPI?.showToast?.("Immagine ricaricata dal disco con le ultime modifiche!", 2200);
      }
    });

    const closeEwModal = () => { if ($("#dev-editwith-modal")) $("#dev-editwith-modal").style.display = "none"; };
    $("#ew-close")?.addEventListener("click", closeEwModal);
    $("#ew-cancel")?.addEventListener("click", closeEwModal);
    $("#dev-editwith-modal")?.addEventListener("click", (e) => { if (e.target.id === "dev-editwith-modal") closeEwModal(); });
    $("#ew-mode")?.addEventListener("change", (e) => {
      if ($("#ew-variant-opts")) $("#ew-variant-opts").style.display = e.target.value === "variant" ? "flex" : "none";
    });
    $("#ew-editor-pick")?.addEventListener("click", async () => {
      const r = await fetch("/api/editors/pick", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).then((x) => x.json());
      if (r.ok && Array.isArray(r.editors)) {
        dev.externalEditors = r.editors;
        populateExternalEditorSelect(r.picked?.path || "");
        window.BagBridgeAPI?.showToast?.(`Aggiunto programma: ${r.picked?.name || ""}`, 2000);
      }
    });
    $("#ew-go")?.addEventListener("click", runEditWithExternal);

    // Tether & Overlay + Cartella Destinazione Scatti + Zoom/Pan Tether
    $("#tether-pick-folder")?.addEventListener("click", async () => {
      try {
        const r = await fetch("/api/dialog/pick-folder", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: "Scegli la cartella in cui destinare gli scatti Tether",
            initialDir: getEffectiveTetherFolder(),
          }),
        }).then((x) => x.json());
        if (r.ok && !r.canceled && r.folder) {
          dev.tetherShotCount = 0;
          updateTetherShotBadge();
          await setTetherDestDir(r.folder, { persist: true, syncLib: true, restartIfWatching: true });
          window.BagBridgeAPI?.showToast?.(`Cartella Tether: ${r.folder.split(/[\\/]/).pop()}`, 2200);
        }
      } catch (err) {
        window.BagBridgeAPI?.showToast?.("Errore selezione cartella Tether: " + (err.message || err));
      }
    });
    $("#tether-new-subfolder")?.addEventListener("click", async () => {
      let base = getEffectiveTetherFolder();
      if (!base) {
        const pick = await fetch("/api/dialog/pick-folder", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: "Scegli la cartella padre per la nuova sessione Tether" }),
        }).then((x) => x.json());
        if (!pick.ok || pick.canceled || !pick.folder) return;
        base = pick.folder;
      }
      const d = new Date();
      const defName = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}_Sessione`;
      const name = window.prompt("Nome nuova cartella di sessione Tether:", defName);
      if (!name || !name.trim()) return;
      try {
        const res = await fetch("/api/tether/prepare-folder", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ baseDir: base, subfolder: name.trim() }),
        }).then((x) => x.json());
        if (!res.ok) {
          window.BagBridgeAPI?.showToast?.(res.error || "Impossibile creare la cartella sessione");
          return;
        }
        dev.tetherShotCount = 0;
        updateTetherShotBadge();
        await setTetherDestDir(res.path, { persist: true, syncLib: true, restartIfWatching: true });
        window.BagBridgeAPI?.showToast?.(
          res.created ? `Creata cartella sessione: ${name.trim()}` : `Selezionata cartella: ${name.trim()}`,
          2400
        );
      } catch (err) {
        window.BagBridgeAPI?.showToast?.("Errore creazione sessione: " + (err.message || err));
      }
    });
    $("#tether-use-current")?.addEventListener("click", async () => {
      const cur = window.BagBridgeAPI?.getCurrentPath?.() || "";
      if (!cur) {
        window.BagBridgeAPI?.showToast?.("Apri prima una cartella nella Libreria");
        return;
      }
      dev.tetherShotCount = 0;
      updateTetherShotBadge();
      await setTetherDestDir(cur, { persist: true, syncLib: false, restartIfWatching: true });
      window.BagBridgeAPI?.showToast?.(`Cartella Tether allineata alla Libreria: ${cur.split(/[\\/]/).pop()}`, 2200);
    });
    $("#tether-reveal-folder")?.addEventListener("click", async () => {
      const folder = getEffectiveTetherFolder();
      if (!folder) {
        window.BagBridgeAPI?.showToast?.("Nessuna cartella di destinazione selezionata");
        return;
      }
      await fetch("/api/reveal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: folder }),
      }).catch(() => {});
    });
    $("#tether-dest-dir")?.addEventListener("change", async (e) => {
      const raw = (e.target.value || "").trim();
      if (!raw) {
        await setTetherDestDir("", { persist: true, syncLib: false, restartIfWatching: false });
        return;
      }
      try {
        const res = await fetch("/api/tether/prepare-folder", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ baseDir: raw }),
        }).then((x) => x.json());
        if (res.ok && res.path) {
          dev.tetherShotCount = 0;
          updateTetherShotBadge();
          await setTetherDestDir(res.path, { persist: true, syncLib: true, restartIfWatching: true });
          window.BagBridgeAPI?.showToast?.(`Cartella destinazione impostata`, 1800);
        } else {
          window.BagBridgeAPI?.showToast?.(res.error || "Percorso cartella non valido");
          e.target.value = dev.tetherDestDir || "";
        }
      } catch (_) {}
    });
    $("#tether-watch-toggle")?.addEventListener("click", toggleTetherWatch);
    $("#tether-open-dev")?.addEventListener("click", () => { if (dev.tetherCurrentPath) { switchWorkspace("develop"); loadDevelopImage(dev.tetherCurrentPath); } });

    // Fotocamera USB PTP: Connessione, LCD, Scatto, Live View, Fuoco & Impostazioni
    $("#tether-cam-refresh")?.addEventListener("click", () => refreshTetherCameras(false));
    $("#tether-cam-connect")?.addEventListener("click", () => {
      if (dev.tetherConnected) disconnectTetherCamera();
      else connectTetherCamera(Number($("#tether-cam-select")?.value || 0));
    });
    $("#tether-settings-refresh")?.addEventListener("click", async () => {
      if (!dev.tetherConnected) { await refreshTetherCameras(true); return; }
      const r = await fetch("/api/tether/status").then((x) => x.json()).catch(() => null);
      if (r?.status) renderTetherCameraStatus(r.status);
    });
    $("#tether-settings-search")?.addEventListener("input", renderTetherSettingsList);

    $("#tlcd-shutter-dn")?.addEventListener("click", () => stepTetherProp(dev.tetherStatus?.lcd?.shutterCode || 0xD20D, -1));
    $("#tlcd-shutter-up")?.addEventListener("click", () => stepTetherProp(dev.tetherStatus?.lcd?.shutterCode || 0xD20D, 1));
    $("#tlcd-ap-dn")?.addEventListener("click", () => stepTetherProp(dev.tetherStatus?.lcd?.apertureCode || 0x5007, -1));
    $("#tlcd-ap-up")?.addEventListener("click", () => stepTetherProp(dev.tetherStatus?.lcd?.apertureCode || 0x5007, 1));
    $("#tlcd-iso-dn")?.addEventListener("click", () => stepTetherProp(dev.tetherStatus?.lcd?.isoCode || 0xD21E, -1));
    $("#tlcd-iso-up")?.addEventListener("click", () => stepTetherProp(dev.tetherStatus?.lcd?.isoCode || 0xD21E, 1));

    $("#tether-btn-shutter-big")?.addEventListener("click", triggerTetherCapture);
    $("#tether-capture-btn")?.addEventListener("click", triggerTetherCapture);
    $("#tether-lv-toggle")?.addEventListener("click", () => setTetherLiveView(!dev.tetherLiveView));
    $("#tether-btn-lv-circle")?.addEventListener("click", () => setTetherLiveView(!dev.tetherLiveView));
    $("#tether-view-mode-btn")?.addEventListener("click", () => {
      dev.tetherViewMode = (dev.tetherViewMode === "live" && dev.tetherCurrentPath) ? "shot" : "live";
      updateTetherViewVisibility();
      updateTetherAnalysis();
    });

    $("#tether-af-btn")?.addEventListener("click", () => sendTetherFocus("af", 0));
    $$("[data-tfocus]").forEach((btn) => btn.addEventListener("click", () => sendTetherFocus("step", Number(btn.dataset.tfocus || 0))));

    // Denominazione acquisizione
    $("#tether-name-prefix")?.addEventListener("input", () => { updateTetherNamingPreview(); syncTetherDaemonConfig(); });
    $("#tether-shot-counter")?.addEventListener("input", () => { updateTetherNamingPreview(); syncTetherDaemonConfig(); });
    $("#tether-counter-reset")?.addEventListener("click", () => {
      if ($("#tether-shot-counter")) $("#tether-shot-counter").value = "1";
      updateTetherNamingPreview(); syncTetherDaemonConfig();
    });

    // Regolazioni Prossima Acquisizione (Next Capture Adjustments)
    loadNextCapturePrefs();
    $("#tether-next-adj-mode")?.addEventListener("change", (e) => {
      dev.tetherNextAdjMode = e.target.value || "none";
      saveNextCapturePrefs();
    });
    $("#tether-next-adj-layers")?.addEventListener("change", (e) => {
      dev.tetherNextIncludeLayers = e.target.checked;
      saveNextCapturePrefs();
    });
    $("#tether-next-adj-crop")?.addEventListener("change", (e) => {
      dev.tetherNextIncludeCrop = e.target.checked;
      saveNextCapturePrefs();
    });
    $("#tether-auto-open-dev")?.addEventListener("change", (e) => {
      dev.tetherAutoOpenDev = e.target.checked;
      saveNextCapturePrefs();
    });

    // Toolbar Monitor Live View + Pannello Destro + Comandi LV + Griglia a colori + Dropzone Overlay
    $("#tether-btn-right-pane")?.addEventListener("click", () => {
      const rp = $("#tether-right-panel"), rz = $("#tether-right-resizer");
      const hidden = rp?.classList.toggle("hidden");
      if (rz) rz.style.display = hidden ? "none" : "";
      $("#tether-btn-right-pane")?.classList.toggle("active", !hidden);
      requestAnimationFrame(() => applyTetherZoomUi());
    });
    $("#tether-tb-overlay")?.addEventListener("click", () => {
      const chk = $("#ov-visible");
      if (chk) { chk.checked = !chk.checked; updateOverlayStyle(); }
    });
    $("#tether-tb-grid")?.addEventListener("click", () => {
      const chk = $("#tether-grid-show");
      if (chk) { chk.checked = !chk.checked; drawTetherGrid(); }
    });
    $("#tether-tb-bw")?.addEventListener("click", () => { dev.tetherBwPreview = !dev.tetherBwPreview; applyTetherVisualFilters(); });
    $("#tether-lv-bw")?.addEventListener("change", (e) => { dev.tetherBwPreview = e.target.checked; applyTetherVisualFilters(); });
    $("#tether-tb-focus")?.addEventListener("click", () => { dev.tetherFocusMask = !dev.tetherFocusMask; applyTetherVisualFilters(); updateTetherAnalysis(); });
    $("#tether-lv-orient")?.addEventListener("change", (e) => { dev.tetherLvOrient = Number(e.target.value || 0); applyTetherVisualFilters(); });
    $("#tether-lv-bright")?.addEventListener("input", (e) => {
      dev.tetherLvBright = Number(e.target.value || 0);
      if ($("#tether-lv-bright-v")) $("#tether-lv-bright-v").textContent = String(dev.tetherLvBright);
      applyTetherVisualFilters();
    });
    $("#tether-lv-bright")?.addEventListener("dblclick", (e) => {
      e.target.value = "0"; dev.tetherLvBright = 0;
      if ($("#tether-lv-bright-v")) $("#tether-lv-bright-v").textContent = "0";
      applyTetherVisualFilters();
    });
    $("#tether-lv-mirror")?.addEventListener("change", (e) => { dev.tetherLvMirror = e.target.checked; applyTetherVisualFilters(); });

    $("#tether-grid-show")?.addEventListener("change", drawTetherGrid);
    $("#tether-grid-cols")?.addEventListener("input", (e) => { if ($("#tether-grid-cols-v")) $("#tether-grid-cols-v").textContent = e.target.value; drawTetherGrid(); });
    $("#tether-grid-rows")?.addEventListener("input", (e) => { if ($("#tether-grid-rows-v")) $("#tether-grid-rows-v").textContent = e.target.value; drawTetherGrid(); });
    $$(".tether-gcol-dot").forEach((dot) => {
      dot.addEventListener("click", () => {
        dev.tetherGridColor = dot.dataset.gcol || "#EF4444";
        $$(".tether-gcol-dot").forEach((d) => d.classList.toggle("active", d === dot));
        if ($("#tether-grid-show") && !$("#tether-grid-show").checked) $("#tether-grid-show").checked = true;
        drawTetherGrid();
      });
    });

    $("#tether-nav-fit")?.addEventListener("click", () => { dev.tZoomFit = true; dev.tPanX = 0; dev.tPanY = 0; applyTetherZoomUi(); });
    const navCanvas = $("#tether-nav-canvas");
    let navDrag = false;
    const panFromNavEvent = (ev) => {
      if (!navCanvas || dev.tZoomFit || dev.tZoomScale <= 1.02) return;
      const r = navCanvas.getBoundingClientRect();
      const nx = Math.max(0, Math.min(1, (ev.clientX - r.left) / Math.max(1, r.width)));
      const ny = Math.max(0, Math.min(1, (ev.clientY - r.top) / Math.max(1, r.height)));
      const vp = $("#tether-viewport")?.getBoundingClientRect() || { width: 800, height: 500 };
      dev.tPanX = (0.5 - nx) * vp.width * dev.tZoomScale;
      dev.tPanY = (0.5 - ny) * vp.height * dev.tZoomScale;
      applyTetherZoomUi();
    };
    navCanvas?.addEventListener("mousedown", (ev) => { navDrag = true; panFromNavEvent(ev); });
    window.addEventListener("mousemove", (ev) => { if (navDrag) panFromNavEvent(ev); });
    window.addEventListener("mouseup", () => { navDrag = false; });

    const loadOverlayFile = (f) => {
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        dev.overlayDataUrl = String(reader.result || "");
        if ($("#ov-visible")) $("#ov-visible").checked = true;
        updateOverlayStyle();
        window.BagBridgeAPI?.showToast?.(`Sovrapposizione: ${f.name}`);
      };
      reader.readAsDataURL(f);
    };
    $("#ov-load-btn")?.addEventListener("click", () => $("#ov-file-input")?.click());
    const ovDz = $("#tether-ov-dropzone");
    ovDz?.addEventListener("click", () => $("#ov-file-input")?.click());
    ovDz?.addEventListener("dragover", (e) => { e.preventDefault(); ovDz.classList.add("drag-over"); });
    ovDz?.addEventListener("dragleave", () => ovDz.classList.remove("drag-over"));
    ovDz?.addEventListener("drop", (e) => {
      e.preventDefault(); ovDz.classList.remove("drag-over");
      const f = e.dataTransfer?.files?.[0];
      if (f && f.type.startsWith("image/")) loadOverlayFile(f);
    });
    $("#ov-file-input")?.addEventListener("change", (e) => loadOverlayFile(e.target.files?.[0]));
    $("#ov-clear")?.addEventListener("click", () => { dev.overlayDataUrl = ""; updateOverlayStyle(); });
    ["#ov-visible", "#ov-opacity", "#ov-scale", "#ov-x", "#ov-y", "#ov-rot", "#ov-blend", "#ov-grid"].forEach((id) => {
      $(id)?.addEventListener("input", updateOverlayStyle); $(id)?.addEventListener("change", updateOverlayStyle);
    });

    const tVp = $("#tether-viewport");
    let tPanActive = false, tPanSX = 0, tPanSY = 0, tPanOX = 0, tPanOY = 0;
    $("#tether-zoom-slider")?.addEventListener("input", (e) => { dev.tZoomFit = false; dev.tZoomScale = sliderToScale(e.target.value); applyTetherZoomUi(); });
    $("#tether-zoom-pct")?.addEventListener("click", () => { if (dev.tZoomFit) { dev.tZoomFit = false; dev.tZoomScale = 1.5; } else { dev.tZoomFit = true; dev.tPanX = 0; dev.tPanY = 0; } applyTetherZoomUi(); });
    $$("[data-tzoom]").forEach((btn) => btn.addEventListener("click", () => { const tz = btn.dataset.tzoom; if (tz === "fit") { dev.tZoomFit = true; dev.tPanX = 0; dev.tPanY = 0; } else { dev.tZoomFit = false; dev.tZoomScale = Number(tz); } applyTetherZoomUi(); }));
    $("#tether-btn-zin")?.addEventListener("click", () => { dev.tZoomFit = false; dev.tZoomScale = Math.min(4.0, (dev.tZoomScale || 1) * 1.28); applyTetherZoomUi(); });
    $("#tether-btn-zout")?.addEventListener("click", () => { dev.tZoomFit = false; dev.tZoomScale = Math.max(0.15, (dev.tZoomScale || 1) / 1.28); applyTetherZoomUi(); });
    tVp?.addEventListener("wheel", (e) => {
      if (dev.workspace !== "tether") return;
      e.preventDefault();
      const cur = dev.tZoomFit ? 1.0 : dev.tZoomScale;
      dev.tZoomFit = false;
      dev.tZoomScale = Math.max(0.15, Math.min(4.0, cur * Math.exp(-Math.max(-140, Math.min(140, e.deltaY)) * 0.00055 * (0.4 + dev.zoomSensitivity * 0.45))));
      applyTetherZoomUi();
    }, { passive: false });
    tVp?.addEventListener("mousedown", (e) => {
      const isMid = e.button === 1;
      if (!isMid && e.button !== 0) return;
      if (!isMid && !dev.spaceDown && (dev.tZoomFit || dev.tZoomScale <= 1.01)) return;
      e.preventDefault(); tPanActive = true; tPanSX = e.clientX; tPanSY = e.clientY; tPanOX = dev.tPanX; tPanOY = dev.tPanY; tVp.classList.add("panning");
    });
    window.addEventListener("mousemove", (e) => { if (!tPanActive) return; dev.tPanX = tPanOX + (e.clientX - tPanSX); dev.tPanY = tPanOY + (e.clientY - tPanSY); applyTetherZoomUi(); });
    window.addEventListener("mouseup", () => { if (tPanActive) { tPanActive = false; tVp?.classList.remove("panning"); } });

    const stepDevelopZoomPct = (deltaPct) => {
      const curPct = Math.round((dev.zoomFit ? getFitScale() : dev.zoomScale) * 100);
      const nextPct = Math.max(10, Math.min(400, curPct + deltaPct));
      setZoomAtPoint(nextPct / 100);
    };
    const stepTetherZoomPct = (deltaPct) => {
      const curPct = Math.round((dev.tZoomFit ? 1.0 : (dev.tZoomScale || 1.0)) * 100);
      const nextPct = Math.max(15, Math.min(400, curPct + deltaPct));
      dev.tZoomFit = false;
      dev.tZoomScale = nextPct / 100;
      applyTetherZoomUi();
    };

    // Helper: restituisce true SOLO se il focus è in un campo di testo (NON su slider range o checkbox!)
    const isTextEditingEl = (el) => {
      if (!el) return false;
      if (el.isContentEditable) return true;
      const t = (el.tagName || "").toLowerCase();
      if (t === "textarea") return true;
      if (t === "input") {
        const tp = (el.type || "text").toLowerCase();
        return ["text", "search", "number", "password", "email", "url", "tel"].includes(tp);
      }
      return false;
    };

    // Scorciatoie tastiera globali: Cmd/Ctrl+Z (Undo/Redo istantaneo), Cmd/Ctrl +/- (±10% zoom), G/D/T, Space (Mano), Z (Zoom Tool), M, B/E, O, F
    window.addEventListener("keydown", (e) => {
      const activeEl = document.activeElement;
      const tag = (activeEl?.tagName || "").toLowerCase();
      const inText = isTextEditingEl(activeEl);
      const k = e.key.toLowerCase();
      const mod = e.metaKey || e.ctrlKey;

      // Scatto remoto globale Cmd+K (macOS) / Ctrl+K (Windows) da qualsiasi area di lavoro!
      if (mod && !e.altKey && !e.shiftKey && k === "k") {
        e.preventDefault();
        triggerTetherCapture();
        return;
      }

      // Undo / Redo affidabile PRIMA del blocco input (funziona anche subito dopo aver trascinato uno slider!)
      if (!inText && dev.workspace === "develop") {
        if (mod && !e.altKey && k === "z" && !e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          restoreHistoryIndex(dev.historyIdx - 1);
          return;
        }
        if ((mod && !e.altKey && k === "z" && e.shiftKey) || (e.ctrlKey && !e.altKey && !e.metaKey && k === "y")) {
          e.preventDefault();
          e.stopPropagation();
          restoreHistoryIndex(dev.historyIdx + 1);
          return;
        }
        if (mod && e.shiftKey && k === "c") { e.preventDefault(); $("#dev-btn-copy")?.click(); return; }
        if (mod && e.shiftKey && k === "v") { e.preventDefault(); $("#dev-btn-apply")?.click(); return; }
      }

      // Zoom in/out del 10% per volta con Cmd+/Cmd- (macOS) e Ctrl+/Ctrl- (Windows) in TUTTE le viste (incluso Lightbox)!
      if (mod && !e.altKey) {
        const isPlus = e.key === "+" || e.key === "=" || e.code === "Equal" || e.code === "NumpadAdd";
        const isMinus = e.key === "-" || e.key === "_" || e.code === "Minus" || e.code === "NumpadSubtract";
        const isZero = e.key === "0" || e.code === "Digit0" || e.code === "Numpad0";
        if (isPlus || isMinus || isZero) {
          e.preventDefault();
          if (dev.workspace === "develop") {
            if (isZero) { dev.zoomFit = true; dev.panX = 0; dev.panY = 0; applyZoomUi(); }
            else stepDevelopZoomPct(isPlus ? 10 : -10);
          } else if (dev.workspace === "tether") {
            if (isZero) { dev.tZoomFit = true; dev.tPanX = 0; dev.tPanY = 0; applyTetherZoomUi(); }
            else stepTetherZoomPct(isPlus ? 10 : -10);
          } else if (window.BagBridgeAPI?.isLightboxOpen?.()) {
            window.BagBridgeAPI.stepLightboxZoom?.(isZero ? 0 : (isPlus ? 10 : -10));
          } else {
            const zSl = $("#zoom-slider");
            if (zSl) {
              const cur = Number(zSl.value || 50);
              const nxt = isZero ? 50 : Math.max(10, Math.min(100, cur + (isPlus ? 8 : -8)));
              zSl.value = String(nxt);
              zSl.dispatchEvent(new Event("input", { bubbles: true }));
            }
          }
          return;
        }
        // Cmd/Ctrl + ' in Sviluppo: crea Copia Virtuale dello scatto attivo (o selezionati)
        if (e.key === "'" && dev.workspace === "develop" && dev.currentPath) {
          e.preventDefault();
          const targets = dev.selectedPaths.size > 0 ? Array.from(dev.selectedPaths) : [dev.currentPath];
          createDevelopVirtualCopies(targets, true);
          return;
        }
      }

      if (inText || tag === "select") return;

      if (e.code === "Space" && (dev.workspace === "develop" || dev.workspace === "tether")) {
        e.preventDefault();
        if (!dev.spaceDown) { dev.spaceDown = true; if (dev.workspace === "develop") applyZoomUi(); else applyTetherZoomUi(); }
        return;
      }

      if (!mod && !e.altKey) {
        if (k === "g") { e.preventDefault(); switchWorkspace("library"); return; }
        if (k === "d") { e.preventDefault(); switchWorkspace("develop"); return; }
        if (k === "t") { e.preventDefault(); switchWorkspace("tether"); return; }
      }

      if (dev.workspace === "tether") {
        if (mod && k === "k") { e.preventDefault(); triggerTetherCapture(); return; }
        if (!mod && !e.altKey && k === "l") { e.preventDefault(); setTetherLiveView(!dev.tetherLiveView); return; }
        if (!mod && !e.altKey && k === "f") { e.preventDefault(); dev.tetherFocusMask = !dev.tetherFocusMask; applyTetherVisualFilters(); updateTetherAnalysis(); return; }
        return;
      }

      if (dev.workspace !== "develop") return;

      // Scorciatoie pennello [ / ] (Dimensione) e Shift + [ / ] (Durezza / Sfumatura):
      // Supporta tastiera US ([ / ]), tastiera Italiana fisica (è / +) e combinazioni Opt+è / Opt++ (macOS) o AltGr+è / AltGr++ (Windows)!
      if (!e.metaKey && isAnyBrushActive()) {
        const isBracketChar = e.key === "[" || e.key === "{" || e.key === "]" || e.key === "}";
        const isBracketPhys = !e.ctrlKey && !e.altKey && (e.code === "BracketLeft" || e.code === "BracketRight");
        if (isBracketChar || isBracketPhys) {
          e.preventDefault();
          const isInc = e.key === "]" || e.key === "}" || (!isBracketChar && e.code === "BracketRight");
          if (e.shiftKey || e.key === "{" || e.key === "}") {
            adjustActiveBrushHardness(isInc ? 1 : -1);
          } else {
            adjustActiveBrushSize(isInc ? 1 : -1);
          }
          return;
        }
      }

      if (!mod && !e.altKey) {
        if (e.key === "Escape") {
          hideBrushContextMenu(); hideDevCtxMenu();
          if (dev.aiBoxMode || dev.aiClickMode) exitAiInteractiveModes(true);
          if (dev.geoGuideMode) setGeoGuideMode(false);
          if (dev.zoomToolMode) setZoomToolMode(false);
          if (dev.penMode) setPenMode(false);
        }
        if ((e.key === "Backspace" || e.key === "Delete") && dev.penMode) {
          const path = getActiveVectorPath();
          if (path && dev.penSelPtIdx >= 0 && path.points?.[dev.penSelPtIdx]) {
            e.preventDefault();
            path.points.splice(dev.penSelPtIdx, 1);
            if (path.points.length < 3) path.closed = false;
            dev.penSelPtIdx = Math.min(dev.penSelPtIdx, path.points.length - 1);
            renderPathsPanel(); drawHudOverlay(); scheduleSidecarSave();
            pushHistory("Elimina punto tracciato");
            return;
          }
        }
        if (e.key === "Enter" && dev.penMode) {
          e.preventDefault();
          applyActivePathToMask(false);
          return;
        }
        if (k === "p") { e.preventDefault(); setPenMode(!dev.penMode); return; }
        if (k === "z") { e.preventDefault(); setZoomToolMode(!dev.zoomToolMode); return; }
        if (k === "m") { e.preventDefault(); $("#dev-btn-mask-ov")?.click(); return; }
        if (k === "b" && dev.activeLayerId) { e.preventDefault(); setMaskTool("brush"); return; }
        if (k === "e" && dev.activeLayerId) { e.preventDefault(); setMaskTool("eraser"); return; }
        if (k === "o") { e.preventDefault(); $("#dev-btn-warn")?.click(); return; }
        if (k === "f") { e.preventDefault(); $("#dev-btn-focus")?.click(); return; }
        if (k === "y") { e.preventDefault(); $("#dev-btn-split")?.click(); return; }
        if (k === "c") { e.preventDefault(); setCropMode(!dev.cropMode, dev.cropMode); return; }
        if (e.key === "Enter" && dev.cropMode) { e.preventDefault(); setCropMode(false, true); return; }
        if (e.key === "Escape" && dev.cropMode) { e.preventDefault(); setCropMode(false, false); return; }
        if (e.key === "\\") { e.preventDefault(); $("#dev-btn-before")?.click(); return; }
        if (e.key === "+" || e.key === "=") { e.preventDefault(); $("#dev-btn-zin")?.click(); return; }
        if (e.key === "-") { e.preventDefault(); $("#dev-btn-zout")?.click(); return; }
        if (e.key === "0") { e.preventDefault(); dev.zoomFit = true; dev.panX = 0; dev.panY = 0; applyZoomUi(); return; }
        if (e.key === "1") { e.preventDefault(); setZoomAtPoint(1.0); return; }
        if (e.key === "2") { e.preventDefault(); setZoomAtPoint(2.0); return; }
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          const list = getDevelopableItems(); if (!list.length) return;
          e.preventDefault();
          const idx = list.findIndex((x) => x.path === dev.currentPath);
          const nxt = Math.max(0, Math.min(list.length - 1, (idx < 0 ? 0 : idx) + (e.key === "ArrowRight" ? 1 : -1)));
          loadDevelopImage(list[nxt].path);
        }
      }
    });

    window.addEventListener("keyup", (e) => {
      if (e.code === "Space" && dev.spaceDown) {
        dev.spaceDown = false;
        if (dev.workspace === "develop") applyZoomUi();
        else if (dev.workspace === "tether") applyTetherZoomUi();
      }
    });

    window.addEventListener("resize", () => {
      if (dev.workspace === "develop") {
        if (isCompareGridActive()) renderCompareGrid();
        else if (dev.imgW) applyZoomUi();
      } else if (dev.workspace === "tether") applyTetherZoomUi();
    });

    // Esponi i metodi Anteprime & Undo/Redo su BagBridgeDevelop dopo il binding
    window.BagBridgeDevelop = Object.assign(window.BagBridgeDevelop || {}, {
      regeneratePreviews,
      regenerateFolderPreviews,
      deletePreviews,
      watchPreviewQueue,
      getPreviewSize: () => dev.previewSize || 16384,
      renderPendingSessionThumbs,
      undo: () => { if (dev.workspace === "develop" && dev.historyIdx > 0) restoreHistoryIndex(dev.historyIdx - 1); },
      redo: () => { if (dev.workspace === "develop" && dev.historyIdx < dev.history.length - 1) restoreHistoryIndex(dev.historyIdx + 1); },
    });
    watchPreviewQueue();
  }

  // ============================================================================
  // STRUMENTI RIORGANIZZABILI STILE CAPTURE ONE (SEMPRE ATTIVI VIA GRIP VISIBILE,
  // FLOTTANTI, AGGANCIO IN POSIZIONE ESATTA CON BARRA CIANO & TAB RIORDINABILI)
  // ============================================================================
  let devLayoutCtrl = null;
  let tetherLayoutCtrl = null;

  function initReorderableToolCards() {
    const rightContainer = $("#dev-tools-scroll");
    const toolsPanel = $("#dev-tools-panel");
    const leftDockPanel = $("#dev-dock-left-panel");
    const leftContainer = $("#dev-dock-left-scroll");
    const leftResizer = $("#dev-dock-left-resizer");
    const floatLayer = $("#dev-floating-layer");
    const catTabsBar = $("#dev-cat-tabs");
    if (!rightContainer) return;

    const ORD_KEY = "bagbridge_dev_card_order_v215";
    const DOCK_KEY = "bagbridge_dev_card_dock_v215";
    const TAB_KEY = "bagbridge_dev_tab_order_v215";
    const COL_KEY = "bagbridge_dev_card_collapsed";
    const LEGACY_ID_MAP = {
      card_0_scopes: "card-scopes",
      card_1_layers_masks: "card-layers",
    };
    const normCardId = (cid) => LEGACY_ID_MAP[cid] || cid;

    const allCards = $$(".dev-card", rightContainer);
    const defaultOrder = [];
    const cardMap = new Map();

    // Indicatore visivo di inserimento (barra ciano stile Capture One)
    const dropIndicator = document.createElement("div");
    dropIndicator.className = "dev-drop-indicator";
    const removeDropIndicator = () => {
      if (dropIndicator.parentElement) dropIndicator.parentElement.removeChild(dropIndicator);
      leftDockPanel?.classList.remove("dock-drop-active", "dock-preview-open");
      toolsPanel?.classList.remove("dock-drop-active");
      updateLeftDockVisibility();
    };

    const updateLeftDockVisibility = () => {
      if (!leftDockPanel || !leftContainer) return;
      const hasLeft = leftContainer.querySelectorAll(":scope > .dev-card").length > 0;
      leftDockPanel.style.display = hasLeft ? "flex" : "none";
      if (leftResizer) leftResizer.style.display = hasLeft ? "" : "none";
      requestAnimationFrame(() => {
        if (dev.workspace === "develop") {
          if (isCompareGridActive()) renderCompareGrid();
          else if (dev.imgW) applyZoomUi();
        }
      });
    };

    const getAllCards = () => Array.from(cardMap.values());

    const saveCardOrder = () => {
      try {
        const rightOrd = $$(".dev-card", rightContainer).map((c) => c.dataset.cardId);
        const leftOrd = leftContainer ? $$(".dev-card", leftContainer).map((c) => c.dataset.cardId) : [];
        localStorage.setItem(ORD_KEY, JSON.stringify({ right: rightOrd, left: leftOrd }));
      } catch (_) {}
    };

    const saveDockState = () => {
      try {
        const st = {};
        getAllCards().forEach((c) => {
          const cid = c.dataset.cardId;
          if (c.classList.contains("card-floating")) {
            st[cid] = {
              mode: "float",
              x: parseInt(c.style.left, 10) || 180,
              y: parseInt(c.style.top, 10) || 96,
              w: parseInt(c.style.width, 10) || 306,
              prevSide: c.dataset.prevDockSide || "right",
              prevNextId: c.dataset.prevNextId || "",
              prevIdx: Number(c.dataset.prevDockIdx ?? -1),
            };
          } else if (leftContainer && c.parentElement === leftContainer) {
            st[cid] = { mode: "left" };
          } else {
            st[cid] = { mode: "right" };
          }
        });
        localStorage.setItem(DOCK_KEY, JSON.stringify(st));
      } catch (_) {}
    };

    const saveCollapsedCards = () => {
      try {
        const col = getAllCards().filter((c) => c.classList.contains("card-collapsed")).map((c) => c.dataset.cardId);
        localStorage.setItem(COL_KEY, JSON.stringify(col));
      } catch (_) {}
    };

    const rememberCurrentSlot = (card) => {
      if (card.classList.contains("card-floating")) return;
      const parent = card.parentElement;
      if (parent !== rightContainer && parent !== leftContainer) return;
      const side = parent === leftContainer ? "left" : "right";
      const siblings = Array.from(parent.querySelectorAll(":scope > .dev-card"));
      const idx = siblings.indexOf(card);
      const nextEl = idx >= 0 && idx + 1 < siblings.length ? siblings[idx + 1] : null;
      card.dataset.prevDockSide = side;
      card.dataset.prevDockIdx = String(idx);
      card.dataset.prevNextId = nextEl ? (nextEl.dataset.cardId || "") : "";
    };

    const updateCardDockButtons = (card) => {
      const dockBtn = $(".dev-btn-dock-left", card);
      const floatBtn = $(".dev-btn-float-card", card);
      const isFloat = card.classList.contains("card-floating");
      const isLeft = !isFloat && leftContainer && card.parentElement === leftContainer;
      if (dockBtn) {
        dockBtn.classList.toggle("active", isLeft);
        dockBtn.textContent = isLeft ? "◨" : "◧";
        dockBtn.title = isLeft ? "Move back to right column" : "Dock to second left column (next to Library)";
      }
      if (floatBtn) {
        floatBtn.classList.toggle("active", isFloat);
        floatBtn.textContent = isFloat ? "↙" : "❐";
        floatBtn.title = isFloat ? "Redock into column (restores previous position)" : "Detach as floating panel (drag handle to drop anywhere)";
      }
    };

    const dockCard = (card, side = "right", persist = true, beforeEl = undefined) => {
      const target = (side === "left" && leftContainer) ? leftContainer : rightContainer;
      card.classList.remove("card-floating");
      card.style.left = ""; card.style.top = ""; card.style.width = ""; card.style.height = ""; card.style.zIndex = "";
      card.style.display = "";

      if (beforeEl === "restore") {
        // Ripristina la posizione esatta che il pannello aveva prima di essere scollegato!
        const prevNextId = card.dataset.prevNextId || "";
        const prevIdx = Number(card.dataset.prevDockIdx ?? -1);
        const anchor = prevNextId ? cardMap.get(prevNextId) : null;
        const siblings = Array.from(target.querySelectorAll(":scope > .dev-card")).filter((c) => c !== card);
        if (anchor && anchor.parentElement === target && anchor !== card) {
          target.insertBefore(card, anchor);
        } else if (prevIdx >= 0 && prevIdx < siblings.length) {
          target.insertBefore(card, siblings[prevIdx]);
        } else {
          // Fallback: rispetta l'ordine predefinito invece di buttarlo in fondo a caso
          const defPos = defaultOrder.indexOf(card.dataset.cardId);
          const nextDef = siblings.find((s) => defaultOrder.indexOf(s.dataset.cardId) > defPos);
          if (nextDef) target.insertBefore(card, nextDef);
          else target.appendChild(card);
        }
      } else if (beforeEl && beforeEl.parentElement === target && beforeEl !== card) {
        target.insertBefore(card, beforeEl);
      } else if (beforeEl === null) {
        target.appendChild(card);
      } else {
        target.appendChild(card);
      }

      card.draggable = false;
      // Rispetta il filtro categoria attivo se non siamo su "all" (Scopes + Layers restano visibili ovunque!)
      const activeCat = $(".dev-cat-tab.active")?.dataset.dcat || "all";
      const alwaysVis = card.dataset.alwaysVisible === "1";
      if (activeCat !== "all" && !alwaysVis && card.dataset.dsec !== activeCat) card.style.display = "none";
      updateCardDockButtons(card);
      updateLeftDockVisibility();
      if (persist) { saveCardOrder(); saveDockState(); }
    };

    const floatCard = (card, x = null, y = null, w = null, persist = true) => {
      if (!floatLayer) return;
      rememberCurrentSlot(card);
      const rect = card.getBoundingClientRect();
      const fx = x !== null ? x : Math.max(24, Math.min(window.innerWidth - 340, rect.left > 40 ? rect.left - 24 : 260));
      const fy = y !== null ? y : Math.max(64, Math.min(window.innerHeight - 260, rect.top > 56 ? rect.top : 96));
      card.classList.add("card-floating");
      card.classList.remove("card-collapsed");
      card.style.display = "";
      card.style.left = `${Math.max(12, Math.min(window.innerWidth - 260, fx))}px`;
      card.style.top = `${Math.max(48, Math.min(window.innerHeight - 120, fy))}px`;
      if (w) card.style.width = `${Math.max(256, Math.min(520, w))}px`;
      card.style.zIndex = String(++dev.floatingZ);
      card.draggable = false;
      floatLayer.appendChild(card);
      if (dev.workspace === "develop") floatLayer.style.display = "";
      updateCardDockButtons(card);
      updateLeftDockVisibility();
      if (persist) { saveCardOrder(); saveDockState(); }
    };

    // Calcola colonna bersaglio + card esatta prima della quale inserire (come Capture One!)
    const computeDropPlacement = (clientX, clientY, draggedCard) => {
      const browserPanel = $("#dev-browser-panel");
      const bRect = browserPanel?.getBoundingClientRect();
      const leftVisible = leftDockPanel && leftDockPanel.style.display !== "none";
      const leftZoneMin = bRect ? bRect.left : 0;
      const leftZoneMax = leftVisible
        ? leftDockPanel.getBoundingClientRect().right + 28
        : ((bRect ? bRect.right : 180) + 64);
      const rightZoneMin = toolsPanel ? toolsPanel.getBoundingClientRect().left - 28 : window.innerWidth - 320;

      let side = null;
      let container = null;
      if (clientX >= rightZoneMin) {
        side = "right";
        container = rightContainer;
      } else if (leftContainer && clientX >= leftZoneMin && clientX <= leftZoneMax) {
        side = "left";
        container = leftContainer;
      }
      if (!side || !container) return null;

      const visibleCards = Array.from(container.querySelectorAll(":scope > .dev-card")).filter((c) => {
        if (c === draggedCard) return false;
        if (c.style.display === "none") return false;
        const r = c.getBoundingClientRect();
        return r.height > 0;
      });

      let beforeCard = null;
      for (const c of visibleCards) {
        const r = c.getBoundingClientRect();
        const midY = r.top + r.height * 0.5;
        if (clientY < midY) {
          beforeCard = c;
          break;
        }
      }
      return { side, container, beforeCard };
    };

    const showDropPlacement = (placement) => {
      if (!placement) {
        removeDropIndicator();
        return;
      }
      if (placement.side === "left" && leftDockPanel && leftDockPanel.style.display === "none") {
        leftDockPanel.style.display = "flex";
        leftDockPanel.classList.add("dock-preview-open");
      } else if (placement.side !== "left" && leftDockPanel?.classList.contains("dock-preview-open")) {
        leftDockPanel.classList.remove("dock-preview-open");
        updateLeftDockVisibility();
      }
      leftDockPanel?.classList.toggle("dock-drop-active", placement.side === "left");
      toolsPanel?.classList.toggle("dock-drop-active", placement.side === "right");
      if (placement.beforeCard && placement.beforeCard.parentElement === placement.container) {
        placement.container.insertBefore(dropIndicator, placement.beforeCard);
      } else {
        placement.container.appendChild(dropIndicator);
      }
    };

    // Motore Drag & Drop Unificato (stile Capture One): funziona SEMPRE sia su pannelli agganciati sia su flottanti!
    const wireUnifiedCardDrag = (card, head, grip, colBtn) => {
      const startDragInteraction = (e, immediateFromGrip) => {
        if (e.button !== 0) return;
        const isFloat = card.classList.contains("card-floating");
        if (!immediateFromGrip && e.target.closest("button:not(.dev-card-collapse-btn), input, select, label")) return;

        if (isFloat) card.style.zIndex = String(++dev.floatingZ);

        const startX = e.clientX;
        const startY = e.clientY;
        const origL = parseInt(card.style.left, 10) || card.getBoundingClientRect().left;
        const origT = parseInt(card.style.top, 10) || card.getBoundingClientRect().top;
        const titleText = colBtn?.querySelector("span:last-child")?.textContent?.trim() || card.dataset.cardId || "Panel";
        const DRAG_THRESHOLD = immediateFromGrip ? 3 : 7;

        let dragStarted = false;
        let ghostEl = null;
        let lastPlacement = null;
        let lastEv = e;
        let scrollRaf = 0;

        const autoScrollTick = () => {
          if (!dragStarted) { scrollRaf = 0; return; }
          if (lastPlacement && lastPlacement.container) {
            const c = lastPlacement.container;
            const r = c.getBoundingClientRect();
            const edge = 44;
            if (lastEv.clientY < r.top + edge) c.scrollTop -= 9;
            else if (lastEv.clientY > r.bottom - edge) c.scrollTop += 9;
          }
          scrollRaf = requestAnimationFrame(autoScrollTick);
        };

        const beginDrag = (ev) => {
          dragStarted = true;
          document.body.classList.add("dev-panel-dragging");
          if (!isFloat) {
            card.classList.add("card-dragging-source");
            ghostEl = document.createElement("div");
            ghostEl.className = "dev-card-drag-ghost";
            ghostEl.innerHTML = `<span style="color:#38BDF8;font-size:13px;">⋮⋮</span><span>${titleText.replace(/</g, "&lt;")}</span><span class="ghost-hint">Drop in column or canvas</span>`;
            document.body.appendChild(ghostEl);
          }
          if (!scrollRaf) scrollRaf = requestAnimationFrame(autoScrollTick);
          updateMove(ev);
        };

        const updateMove = (ev) => {
          lastEv = ev;
          if (isFloat) {
            const nx = Math.max(8, Math.min(window.innerWidth - 180, origL + (ev.clientX - startX)));
            const ny = Math.max(44, Math.min(window.innerHeight - 60, origT + (ev.clientY - startY)));
            card.style.left = `${nx}px`;
            card.style.top = `${ny}px`;
          } else if (ghostEl) {
            ghostEl.style.left = `${Math.max(8, Math.min(window.innerWidth - 230, ev.clientX - 24))}px`;
            ghostEl.style.top = `${Math.max(44, Math.min(window.innerHeight - 44, ev.clientY - 16))}px`;
          }

          lastPlacement = computeDropPlacement(ev.clientX, ev.clientY, card);
          showDropPlacement(lastPlacement);

          if (ghostEl) {
            const hint = ghostEl.querySelector(".ghost-hint");
            if (hint) {
              if (lastPlacement) {
                hint.textContent = lastPlacement.side === "left" ? "Dock Left" : "Drop Here";
              } else {
                hint.textContent = "Float Panel";
              }
            }
          }
        };

        const onMove = (ev) => {
          if (!dragStarted) {
            if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD) return;
            beginDrag(ev);
            return;
          }
          ev.preventDefault();
          updateMove(ev);
        };

        const onUp = (ev) => {
          document.removeEventListener("mousemove", onMove);
          document.removeEventListener("mouseup", onUp);
          if (scrollRaf) { cancelAnimationFrame(scrollRaf); scrollRaf = 0; }
          document.body.classList.remove("dev-panel-dragging");
          card.classList.remove("card-dragging-source");
          if (ghostEl) { ghostEl.remove(); ghostEl = null; }
          removeDropIndicator();

          if (!dragStarted) return;

          // Sopprime il click sul bottone collapse subito dopo un drag dalla barra titolo
          card.dataset.justDraggedTs = String(Date.now());

          const placement = computeDropPlacement(ev.clientX, ev.clientY, card);
          if (placement) {
            const wasFloat = isFloat;
            dockCard(card, placement.side, true, placement.beforeCard);
            if (wasFloat) {
              window.BagBridgeAPI?.showToast?.(
                placement.side === "left" ? "Panel docked to left column" : "Panel docked in position",
                1600
              );
            }
          } else if (isFloat) {
            saveDockState();
          } else {
            // Trascinato fuori dalle colonne sul canvas -> stacca come pannello flottante!
            const fx = Math.max(24, Math.min(window.innerWidth - 330, ev.clientX - 150));
            const fy = Math.max(54, Math.min(window.innerHeight - 200, ev.clientY - 18));
            floatCard(card, fx, fy, null, true);
            window.BagBridgeAPI?.showToast?.("Panel detached (drag back to any slot to dock)", 1800);
          }
        };

        if (immediateFromGrip) e.preventDefault();
        document.addEventListener("mousemove", onMove);
        document.addEventListener("mouseup", onUp);
      };

      grip.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        startDragInteraction(e, true);
      });
      head.addEventListener("mousedown", (e) => {
        if (e.target.closest(".dev-card-drag-grip")) return;
        startDragInteraction(e, false);
      });
      card.addEventListener("mousedown", () => {
        if (card.classList.contains("card-floating")) card.style.zIndex = String(++dev.floatingZ);
      });
    };

    allCards.forEach((card, i) => {
      const head = $(".dev-card-head", card);
      const titleSpan = head?.querySelector(":scope > span");
      const cid = card.dataset.cardId || ("card_" + i + "_" + (titleSpan?.textContent || "").toLowerCase().replace(/[^a-z0-9]+/g, "_"));
      card.dataset.cardId = cid;
      defaultOrder.push(cid);
      cardMap.set(cid, card);

      if (head && titleSpan) {
        const grip = document.createElement("span");
        grip.className = "dev-card-drag-grip";
        grip.title = "Drag to reorder, move between columns, or detach";
        grip.setAttribute("role", "button");
        grip.setAttribute("aria-label", "Drag panel");
        grip.innerHTML = `<svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor" aria-hidden="true"><circle cx="3" cy="2.5" r="1.25"/><circle cx="7" cy="2.5" r="1.25"/><circle cx="3" cy="7" r="1.25"/><circle cx="7" cy="7" r="1.25"/><circle cx="3" cy="11.5" r="1.25"/><circle cx="7" cy="11.5" r="1.25"/></svg>`;

        const colBtn = document.createElement("button");
        colBtn.type = "button";
        colBtn.className = "dev-card-collapse-btn";
        colBtn.title = "Collapse / Expand tool (or drag to move)";
        colBtn.innerHTML = `<span class="card-chev">▾</span><span>${titleSpan.textContent}</span>`;
        colBtn.onclick = () => {
          const ts = Number(card.dataset.justDraggedTs || 0);
          if (Date.now() - ts < 220) return;
          card.classList.toggle("card-collapsed");
          saveCollapsedCards();
        };
        titleSpan.replaceWith(colBtn);
        head.insertBefore(grip, colBtn);

        const dockWrap = document.createElement("div");
        dockWrap.className = "dev-card-dock-btns";
        const btnLeft = document.createElement("button");
        btnLeft.type = "button";
        btnLeft.className = "dev-card-win-btn dev-btn-dock-left";
        btnLeft.textContent = "◧";
        btnLeft.onclick = (ev) => {
          ev.stopPropagation();
          const isLeft = !card.classList.contains("card-floating") && leftContainer && card.parentElement === leftContainer;
          dockCard(card, isLeft ? "right" : "left", true, isLeft ? "restore" : null);
        };
        const btnFloat = document.createElement("button");
        btnFloat.type = "button";
        btnFloat.className = "dev-card-win-btn dev-btn-float-card";
        btnFloat.textContent = "❐";
        btnFloat.onclick = (ev) => {
          ev.stopPropagation();
          if (card.classList.contains("card-floating")) {
            const targetSide = card.dataset.prevDockSide === "left" ? "left" : "right";
            dockCard(card, targetSide, true, "restore");
          } else {
            floatCard(card, null, null, null, true);
          }
        };
        dockWrap.appendChild(btnLeft);
        dockWrap.appendChild(btnFloat);
        head.appendChild(dockWrap);
        updateCardDockButtons(card);
        wireUnifiedCardDrag(card, head, grip, colBtn);
      }

      card.draggable = false;
    });

    $("#dev-dock-left-clear")?.addEventListener("click", () => {
      if (!leftContainer) return;
      $$(".dev-card", leftContainer).forEach((c) => dockCard(c, "right", false, "restore"));
      saveCardOrder(); saveDockState();
      window.BagBridgeAPI?.showToast?.("All tools moved back to right column", 2000);
    });

    // Tab categorie superiori (#dev-cat-tabs) riorganizzabili via Drag & Drop quando ⇅ è attivo!
    const catTabs = catTabsBar ? $$(".dev-cat-tab", catTabsBar) : [];
    const defaultTabOrder = catTabs.map((t) => t.dataset.dcat);
    const saveTabOrder = () => {
      if (!catTabsBar) return;
      try {
        const ord = $$(".dev-cat-tab", catTabsBar).map((t) => t.dataset.dcat);
        localStorage.setItem(TAB_KEY, JSON.stringify(ord));
      } catch (_) {}
    };
    catTabs.forEach((tab) => {
      tab.draggable = false;
      tab.addEventListener("dragstart", (e) => {
        if (!dev.reorderMode) { e.preventDefault(); return; }
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", "tab:" + tab.dataset.dcat);
      });
      tab.addEventListener("dragover", (e) => {
        if (!dev.reorderMode) return;
        e.preventDefault();
        tab.classList.add("tab-drag-over");
      });
      tab.addEventListener("dragleave", () => tab.classList.remove("tab-drag-over"));
      tab.addEventListener("drop", (e) => {
        if (!dev.reorderMode) return;
        const raw = e.dataTransfer.getData("text/plain") || "";
        if (!raw.startsWith("tab:")) return;
        e.preventDefault();
        tab.classList.remove("tab-drag-over");
        const srcTab = catTabsBar?.querySelector(`.dev-cat-tab[data-dcat="${raw.slice(4)}"]`);
        if (srcTab && srcTab !== tab) {
          catTabsBar.insertBefore(srcTab, tab);
          saveTabOrder();
        }
      });
    });
    // Ripristina ordine tab salvato
    try {
      const savedTabs = JSON.parse(localStorage.getItem(TAB_KEY) || "[]");
      const anchorBtn = $("#dev-toggle-reorder");
      if (catTabsBar && Array.isArray(savedTabs) && savedTabs.length) {
        savedTabs.forEach((dc) => {
          const t = catTabsBar.querySelector(`.dev-cat-tab[data-dcat="${dc}"]`);
          if (t && anchorBtn) catTabsBar.insertBefore(t, anchorBtn);
        });
      }
    } catch (_) {}

    const toggleReorderBtn = $("#dev-toggle-reorder");
    const applyReorderState = () => {
      rightContainer.classList.toggle("reorder-mode", dev.reorderMode);
      leftContainer?.classList.toggle("reorder-mode", dev.reorderMode);
      catTabsBar?.classList.toggle("reorder-tabs", dev.reorderMode);
      toggleReorderBtn?.classList.toggle("active", dev.reorderMode);
      $$(".dev-cat-tab", catTabsBar || document).forEach((t) => { t.draggable = dev.reorderMode; });
    };
    toggleReorderBtn?.addEventListener("click", () => {
      dev.reorderMode = !dev.reorderMode;
      applyReorderState();
      window.BagBridgeAPI?.showToast?.(
        dev.reorderMode ? "Tab reorder ON · Drag top category tabs (tool panels are always draggable via grip)" : "Top category tabs locked (tool panels remain draggable via grip)",
        2400
      );
    });
    applyReorderState();

    const readCssPx = (varName, fallback) => {
      const v = parseInt(getComputedStyle(document.documentElement).getPropertyValue(varName), 10);
      return Number.isFinite(v) && v > 0 ? v : fallback;
    };
    const setCssPx = (varName, storageKey, val, minV, maxV) => {
      const n = Number(val);
      if (!Number.isFinite(n)) return;
      const clamped = Math.max(minV, Math.min(maxV, Math.round(n)));
      document.documentElement.style.setProperty(varName, clamped + "px");
      try { if (storageKey) localStorage.setItem(storageKey, String(clamped)); } catch (_) {}
    };

    const applyDevDockAndOrder = (savedDock, savedOrd, savedCol, savedTabs, persist = false) => {
      // Prima riporta tutte le card nella colonna destra in ordine default per evitare residui
      defaultOrder.forEach((cid) => {
        const el = cardMap.get(cid);
        if (el) {
          el.classList.remove("card-collapsed", "card-floating");
          el.style.left = ""; el.style.top = ""; el.style.width = ""; el.style.height = ""; el.style.zIndex = "";
          el.style.display = "";
          rightContainer.appendChild(el);
          updateCardDockButtons(el);
        }
      });
      if (savedDock && typeof savedDock === "object") {
        Object.entries(savedDock).forEach(([rawCid, cfg]) => {
          const el = cardMap.get(normCardId(rawCid));
          if (!el || !cfg) return;
          if (cfg.mode === "left") dockCard(el, "left", false);
          else if (cfg.mode === "float") {
            if (cfg.prevSide) el.dataset.prevDockSide = cfg.prevSide;
            if (cfg.prevNextId) el.dataset.prevNextId = normCardId(cfg.prevNextId);
            if (cfg.prevIdx !== undefined) el.dataset.prevDockIdx = String(cfg.prevIdx);
            floatCard(el, cfg.x, cfg.y, cfg.w, false);
          }
        });
      }
      if (savedOrd && typeof savedOrd === "object") {
        const rightArr = (Array.isArray(savedOrd) ? savedOrd : (savedOrd.right || [])).map(normCardId);
        const leftArr = (Array.isArray(savedOrd) ? [] : (savedOrd.left || [])).map(normCardId);
        rightArr.forEach((cid) => {
          const el = cardMap.get(cid);
          if (el && el.parentElement === rightContainer) rightContainer.appendChild(el);
        });
        leftArr.forEach((cid) => {
          const el = cardMap.get(cid);
          if (el && leftContainer && el.parentElement === leftContainer) leftContainer.appendChild(el);
        });
      }
      if (Array.isArray(savedCol)) {
        savedCol.forEach((rawCid) => cardMap.get(normCardId(rawCid))?.classList.add("card-collapsed"));
      }
      const anchorBtn = $("#dev-toggle-reorder");
      if (catTabsBar && anchorBtn && Array.isArray(savedTabs) && savedTabs.length) {
        savedTabs.forEach((dc) => {
          const t = catTabsBar.querySelector(`.dev-cat-tab[data-dcat="${dc}"]`);
          if (t) catTabsBar.insertBefore(t, anchorBtn);
        });
      }
      // Ri-applica il filtro categoria attivo (mantenendo sempre visibili Scopes + Layers)
      const activeCat = $(".dev-cat-tab.active")?.dataset.dcat || "all";
      $$("#dev-tools-scroll .dev-card, #dev-dock-left-scroll .dev-card").forEach((card) => {
        const alwaysVis = card.dataset.alwaysVisible === "1";
        card.style.display = (activeCat === "all" || alwaysVis || card.dataset.dsec === activeCat) ? "" : "none";
      });
      updateLeftDockVisibility();
      if (persist) { saveCardOrder(); saveDockState(); saveCollapsedCards(); saveTabOrder(); }
    };

    // Ripristina ordine, dock sinistro, flottanti e stato collassato da localStorage
    try {
      const savedDock = JSON.parse(localStorage.getItem(DOCK_KEY) || "null");
      const savedOrd = JSON.parse(localStorage.getItem(ORD_KEY) || "null");
      const savedCol = JSON.parse(localStorage.getItem(COL_KEY) || "[]");
      const savedTabs = JSON.parse(localStorage.getItem(TAB_KEY) || "[]");
      if (savedDock || savedOrd || (Array.isArray(savedCol) && savedCol.length) || (Array.isArray(savedTabs) && savedTabs.length)) {
        applyDevDockAndOrder(savedDock, savedOrd, savedCol, savedTabs, false);
      }
    } catch (_) {}
    updateLeftDockVisibility();

    const resetDevelopLayout = (silent = false) => {
      applyDevDockAndOrder(null, null, [], defaultTabOrder, false);
      const allBtn = catTabsBar?.querySelector('.dev-cat-tab[data-dcat="all"]');
      if (allBtn) allBtn.click();
      const histTab = $(".dev-scope-tab[data-scope=\"hist\"]");
      if (histTab) histTab.click();
      // Ripristina larghezze colonne Sviluppo ai valori predefiniti
      setCssPx("--dev-browser-w", "bagbridge_dev_browser_w", 198, 132, 390);
      setCssPx("--dev-dock-left-w", "bagbridge_dev_dock_left_w", 284, 236, 440);
      setCssPx("--dev-tools-w", "bagbridge_dev_tools_w", 304, 248, 480);
      setCssPx("--dev-right-w", "bagbridge_dev_right_w", 256, 200, 420);
      document.documentElement.style.removeProperty("--dev-layers-h");
      const rp = $("#dev-right-panel"), rz = $("#dev-right-resizer");
      if (rp) rp.classList.add("hidden");
      if (rz) rz.style.display = "none";
      $("#dev-btn-right-pane")?.classList.remove("active");
      try {
        localStorage.removeItem(ORD_KEY);
        localStorage.removeItem(DOCK_KEY);
        localStorage.removeItem(TAB_KEY);
        localStorage.removeItem(COL_KEY);
        localStorage.removeItem("bagbridge_layers_h");
      } catch (_) {}
      updateLeftDockVisibility();
      if (!silent) window.BagBridgeAPI?.showToast?.("Default panel order and column layout restored");
    };

    devLayoutCtrl = {
      capture() {
        const dockState = {};
        getAllCards().forEach((c) => {
          const cid = c.dataset.cardId;
          if (c.classList.contains("card-floating")) {
            dockState[cid] = {
              mode: "float",
              x: parseInt(c.style.left, 10) || 180,
              y: parseInt(c.style.top, 10) || 96,
              w: parseInt(c.style.width, 10) || 306,
              prevSide: c.dataset.prevDockSide || "right",
              prevNextId: c.dataset.prevNextId || "",
              prevIdx: Number(c.dataset.prevDockIdx ?? -1),
            };
          } else if (leftContainer && c.parentElement === leftContainer) {
            dockState[cid] = { mode: "left" };
          } else {
            dockState[cid] = { mode: "right" };
          }
        });
        return {
          rightOrder: $$(".dev-card", rightContainer).map((c) => c.dataset.cardId),
          leftOrder: leftContainer ? $$(".dev-card", leftContainer).map((c) => c.dataset.cardId) : [],
          dockState,
          tabOrder: catTabsBar ? $$(".dev-cat-tab", catTabsBar).map((t) => t.dataset.dcat) : [...defaultTabOrder],
          collapsed: getAllCards().filter((c) => c.classList.contains("card-collapsed")).map((c) => c.dataset.cardId),
          activeCat: $(".dev-cat-tab.active")?.dataset.dcat || "all",
          activeScope: dev.scopeMode || "hist",
          rightPanelOpen: !$("#dev-right-panel")?.classList.contains("hidden"),
          cols: {
            browserW: readCssPx("--dev-browser-w", 198),
            dockLeftW: readCssPx("--dev-dock-left-w", 284),
            toolsW: readCssPx("--dev-tools-w", 304),
            rightW: readCssPx("--dev-right-w", 256),
            layersH: readCssPx("--dev-layers-h", 148),
          },
        };
      },
      apply(cfg) {
        if (!cfg || typeof cfg !== "object") return;
        if (cfg.cols) {
          if (cfg.cols.browserW) setCssPx("--dev-browser-w", "bagbridge_dev_browser_w", cfg.cols.browserW, 132, 390);
          if (cfg.cols.dockLeftW) setCssPx("--dev-dock-left-w", "bagbridge_dev_dock_left_w", cfg.cols.dockLeftW, 236, 440);
          if (cfg.cols.toolsW) setCssPx("--dev-tools-w", "bagbridge_dev_tools_w", cfg.cols.toolsW, 248, 480);
          if (cfg.cols.rightW) setCssPx("--dev-right-w", "bagbridge_dev_right_w", cfg.cols.rightW, 200, 420);
          if (cfg.cols.layersH) setCssPx("--dev-layers-h", "bagbridge_layers_h", cfg.cols.layersH, 76, 620);
        }
        if (typeof cfg.rightPanelOpen === "boolean") {
          const rp = $("#dev-right-panel"), rz = $("#dev-right-resizer");
          if (rp) rp.classList.toggle("hidden", !cfg.rightPanelOpen);
          if (rz) rz.style.display = cfg.rightPanelOpen ? "" : "none";
          $("#dev-btn-right-pane")?.classList.toggle("active", cfg.rightPanelOpen);
        }
        applyDevDockAndOrder(
          cfg.dockState || null,
          { right: cfg.rightOrder || [], left: cfg.leftOrder || [] },
          cfg.collapsed || [],
          cfg.tabOrder || defaultTabOrder,
          true
        );
        if (cfg.activeCat) {
          const catBtn = catTabsBar?.querySelector(`.dev-cat-tab[data-dcat="${cfg.activeCat}"]`);
          if (catBtn) catBtn.click();
        }
        if (cfg.activeScope) {
          const sBtn = $(`.dev-scope-tab[data-scope="${cfg.activeScope}"]`);
          if (sBtn) sBtn.click();
        }
      },
      reset: resetDevelopLayout,
    };

    $("#dev-reset-card-order")?.addEventListener("click", () => resetDevelopLayout(false));
  }

  // ============================================================================
  // PANNELLI TETHER RIORGANIZZABILI CON GRIP VISIBILE (STESSO MOTORE CAPTURE ONE)
  // Default: #1 Exposure Evaluation (Histogram) + #2 Layers & Masks in alto!
  // ============================================================================
  function initTetherReorderableCards() {
    const leftScroll = $("#tether-left-scroll");
    const rightScroll = $("#tether-right-scroll");
    const leftPanel = $("#tether-tools-panel");
    const rightPanel = $("#tether-right-panel");
    if (!leftScroll || !rightScroll) return;

    const T_ORD_KEY = "bagbridge_tether_card_order_v223";
    const T_COL_KEY = "bagbridge_tether_card_collapsed_v223";

    const cardMap = new Map();
    const defaultLeft = [];
    const defaultRight = [];

    const dropIndicator = document.createElement("div");
    dropIndicator.className = "dev-drop-indicator";
    const removeDropIndicator = () => {
      if (dropIndicator.parentElement) dropIndicator.parentElement.removeChild(dropIndicator);
      leftPanel?.classList.remove("dock-drop-active");
      rightPanel?.classList.remove("dock-drop-active");
    };

    const saveTetherOrder = () => {
      try {
        localStorage.setItem(T_ORD_KEY, JSON.stringify({
          left: $$(".dev-card", leftScroll).map((c) => c.dataset.cardId),
          right: $$(".dev-card", rightScroll).map((c) => c.dataset.cardId),
        }));
      } catch (_) {}
    };
    const saveTetherCollapsed = () => {
      try {
        const col = Array.from(cardMap.values()).filter((c) => c.classList.contains("card-collapsed")).map((c) => c.dataset.cardId);
        localStorage.setItem(T_COL_KEY, JSON.stringify(col));
      } catch (_) {}
    };

    const computeTetherDrop = (clientX, clientY, draggedCard) => {
      const lRect = leftPanel?.getBoundingClientRect();
      const rRect = rightPanel && !rightPanel.classList.contains("hidden") ? rightPanel.getBoundingClientRect() : null;
      let container = null;
      let side = null;
      if (lRect && clientX <= lRect.right + 32) {
        container = leftScroll; side = "left";
      } else if (rRect && clientX >= rRect.left - 32) {
        container = rightScroll; side = "right";
      }
      if (!container) return null;
      const visibleCards = Array.from(container.querySelectorAll(":scope > .dev-card")).filter((c) => {
        if (c === draggedCard || c.style.display === "none") return false;
        return c.getBoundingClientRect().height > 0;
      });
      let beforeCard = null;
      for (const c of visibleCards) {
        const r = c.getBoundingClientRect();
        if (clientY < r.top + r.height * 0.5) { beforeCard = c; break; }
      }
      return { side, container, beforeCard };
    };

    const wireTetherCard = (card, colName, idx) => {
      const head = $(".dev-card-head", card);
      const titleSpan = head?.querySelector(":scope > span");
      const cid = card.dataset.cardId || ("tether_" + colName + "_" + idx + "_" + (titleSpan?.textContent || "").toLowerCase().replace(/[^a-z0-9]+/g, "_"));
      card.dataset.cardId = cid;
      cardMap.set(cid, card);
      if (colName === "left") defaultLeft.push(cid); else defaultRight.push(cid);
      if (!head || !titleSpan) return;

      const grip = document.createElement("span");
      grip.className = "dev-card-drag-grip";
      grip.title = "Drag to reorder or move between Tether columns";
      grip.setAttribute("role", "button");
      grip.setAttribute("aria-label", "Drag panel");
      grip.innerHTML = `<svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor" aria-hidden="true"><circle cx="3" cy="2.5" r="1.25"/><circle cx="7" cy="2.5" r="1.25"/><circle cx="3" cy="7" r="1.25"/><circle cx="7" cy="7" r="1.25"/><circle cx="3" cy="11.5" r="1.25"/><circle cx="7" cy="11.5" r="1.25"/></svg>`;

      const colBtn = document.createElement("button");
      colBtn.type = "button";
      colBtn.className = "dev-card-collapse-btn";
      colBtn.title = "Collapse / Expand tool (or drag to move)";
      colBtn.innerHTML = `<span class="card-chev">▾</span><span>${titleSpan.textContent}</span>`;
      colBtn.onclick = () => {
        const ts = Number(card.dataset.justDraggedTs || 0);
        if (Date.now() - ts < 220) return;
        card.classList.toggle("card-collapsed");
        saveTetherCollapsed();
      };
      titleSpan.replaceWith(colBtn);
      head.insertBefore(grip, colBtn);

      const startDrag = (e, immediate) => {
        if (e.button !== 0) return;
        if (!immediate && e.target.closest("button:not(.dev-card-collapse-btn), input, select, label")) return;
        const startX = e.clientX, startY = e.clientY;
        const threshold = immediate ? 3 : 7;
        const titleText = colBtn.querySelector("span:last-child")?.textContent?.trim() || cid;
        let started = false, ghostEl = null, lastPlace = null, lastEv = e, raf = 0;

        const scrollTick = () => {
          if (!started) { raf = 0; return; }
          if (lastPlace?.container) {
            const c = lastPlace.container, r = c.getBoundingClientRect();
            if (lastEv.clientY < r.top + 44) c.scrollTop -= 9;
            else if (lastEv.clientY > r.bottom - 44) c.scrollTop += 9;
          }
          raf = requestAnimationFrame(scrollTick);
        };
        const update = (ev) => {
          lastEv = ev;
          if (ghostEl) {
            ghostEl.style.left = `${Math.max(8, Math.min(window.innerWidth - 230, ev.clientX - 24))}px`;
            ghostEl.style.top = `${Math.max(44, Math.min(window.innerHeight - 44, ev.clientY - 16))}px`;
          }
          lastPlace = computeTetherDrop(ev.clientX, ev.clientY, card);
          if (!lastPlace) { removeDropIndicator(); return; }
          leftPanel?.classList.toggle("dock-drop-active", lastPlace.side === "left");
          rightPanel?.classList.toggle("dock-drop-active", lastPlace.side === "right");
          if (lastPlace.beforeCard && lastPlace.beforeCard.parentElement === lastPlace.container) {
            lastPlace.container.insertBefore(dropIndicator, lastPlace.beforeCard);
          } else {
            lastPlace.container.appendChild(dropIndicator);
          }
        };
        const onMove = (ev) => {
          if (!started) {
            if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < threshold) return;
            started = true;
            document.body.classList.add("dev-panel-dragging");
            card.classList.add("card-dragging-source");
            ghostEl = document.createElement("div");
            ghostEl.className = "dev-card-drag-ghost";
            ghostEl.innerHTML = `<span style="color:#38BDF8;font-size:13px;">⋮⋮</span><span>${titleText.replace(/</g, "&lt;")}</span><span class="ghost-hint">Drop in column</span>`;
            document.body.appendChild(ghostEl);
            if (!raf) raf = requestAnimationFrame(scrollTick);
          }
          ev.preventDefault();
          update(ev);
        };
        const onUp = (ev) => {
          document.removeEventListener("mousemove", onMove);
          document.removeEventListener("mouseup", onUp);
          if (raf) { cancelAnimationFrame(raf); raf = 0; }
          document.body.classList.remove("dev-panel-dragging");
          card.classList.remove("card-dragging-source");
          if (ghostEl) { ghostEl.remove(); ghostEl = null; }
          removeDropIndicator();
          if (!started) return;
          card.dataset.justDraggedTs = String(Date.now());
          const place = computeTetherDrop(ev.clientX, ev.clientY, card);
          if (place) {
            if (place.beforeCard && place.beforeCard.parentElement === place.container) {
              place.container.insertBefore(card, place.beforeCard);
            } else {
              place.container.appendChild(card);
            }
            saveTetherOrder();
          }
        };
        if (immediate) e.preventDefault();
        document.addEventListener("mousemove", onMove);
        document.addEventListener("mouseup", onUp);
      };

      grip.addEventListener("mousedown", (e) => { e.stopPropagation(); startDrag(e, true); });
      head.addEventListener("mousedown", (e) => { if (!e.target.closest(".dev-card-drag-grip")) startDrag(e, false); });
    };

    $$(".dev-card", leftScroll).forEach((c, i) => wireTetherCard(c, "left", i));
    $$(".dev-card", rightScroll).forEach((c, i) => wireTetherCard(c, "right", i));

    const applyTetherOrder = (ord, col, persist = false) => {
      defaultLeft.forEach((cid) => { const el = cardMap.get(cid); if (el) { el.classList.remove("card-collapsed"); leftScroll.appendChild(el); } });
      defaultRight.forEach((cid) => { const el = cardMap.get(cid); if (el) { el.classList.remove("card-collapsed"); rightScroll.appendChild(el); } });
      if (ord && typeof ord === "object") {
        (ord.left || []).forEach((cid) => { const el = cardMap.get(cid); if (el) leftScroll.appendChild(el); });
        (ord.right || []).forEach((cid) => { const el = cardMap.get(cid); if (el) rightScroll.appendChild(el); });
      }
      if (Array.isArray(col)) col.forEach((cid) => cardMap.get(cid)?.classList.add("card-collapsed"));
      if (persist) { saveTetherOrder(); saveTetherCollapsed(); }
    };

    try {
      const savedOrd = JSON.parse(localStorage.getItem(T_ORD_KEY) || "null");
      const savedCol = JSON.parse(localStorage.getItem(T_COL_KEY) || "[]");
      if (savedOrd || (Array.isArray(savedCol) && savedCol.length)) applyTetherOrder(savedOrd, savedCol, false);
    } catch (_) {}

    const readPx = (v, fb) => {
      const n = parseInt(getComputedStyle(document.documentElement).getPropertyValue(v), 10);
      return Number.isFinite(n) && n > 0 ? n : fb;
    };
    const setPx = (v, k, val, mn, mx) => {
      const n = Number(val);
      if (!Number.isFinite(n)) return;
      const cl = Math.max(mn, Math.min(mx, Math.round(n)));
      document.documentElement.style.setProperty(v, cl + "px");
      try { if (k) localStorage.setItem(k, String(cl)); } catch (_) {}
    };

    tetherLayoutCtrl = {
      capture() {
        return {
          leftOrder: $$(".dev-card", leftScroll).map((c) => c.dataset.cardId),
          rightOrder: $$(".dev-card", rightScroll).map((c) => c.dataset.cardId),
          collapsed: Array.from(cardMap.values()).filter((c) => c.classList.contains("card-collapsed")).map((c) => c.dataset.cardId),
          rightPanelOpen: !rightPanel?.classList.contains("hidden"),
          cols: {
            leftW: readPx("--tether-left-w", 368),
            rightW: readPx("--tether-right-w", 328),
          },
        };
      },
      apply(cfg) {
        if (!cfg || typeof cfg !== "object") return;
        if (cfg.cols) {
          if (cfg.cols.leftW) setPx("--tether-left-w", "bagbridge_tether_left_w_v2", cfg.cols.leftW, 320, 580);
          if (cfg.cols.rightW) setPx("--tether-right-w", "bagbridge_tether_right_w_v2", cfg.cols.rightW, 268, 560);
        }
        if (typeof cfg.rightPanelOpen === "boolean") {
          const rz = $("#tether-right-resizer");
          rightPanel?.classList.toggle("hidden", !cfg.rightPanelOpen);
          if (rz) rz.style.display = cfg.rightPanelOpen ? "" : "none";
          $("#tether-btn-right-pane")?.classList.toggle("active", cfg.rightPanelOpen);
        }
        applyTetherOrder({ left: cfg.leftOrder || [], right: cfg.rightOrder || [] }, cfg.collapsed || [], true);
      },
      reset() {
        applyTetherOrder(null, [], false);
        setPx("--tether-left-w", "bagbridge_tether_left_w_v2", 368, 320, 580);
        setPx("--tether-right-w", "bagbridge_tether_right_w_v2", 328, 268, 560);
        rightPanel?.classList.remove("hidden");
        if ($("#tether-right-resizer")) $("#tether-right-resizer").style.display = "";
        $("#tether-btn-right-pane")?.classList.add("active");
        try {
          localStorage.removeItem(T_ORD_KEY);
          localStorage.removeItem(T_COL_KEY);
        } catch (_) {}
      },
    };
  }

  // ============================================================================
  // WORKSPACE MANAGER (CAPTURE ONE / PHOTOSHOP / CINEMA 4D STYLE)
  // Startup Workspace · Save · Load · Export .bagworkspace.json · Import · Reset
  // ============================================================================
  function initWorkspaceManager() {
    const wrap = $("#ws-menu-wrap");
    const btn = $("#btn-ws-menu");
    const dd = $("#ws-dropdown");
    const listEl = $("#ws-dd-list");
    const importInput = $("#ws-import-input");
    if (!wrap || !btn || !dd || !listEl) return;

    const STARTUP_LS_KEY = "bagbridge_startup_workspace_v1";
    let savedWorkspaces = [];
    let startupWorkspace = null;
    let lastActiveWsName = "";
    let startupApplied = false;

    const closeMenu = () => {
      dd.style.display = "none";
      btn.classList.remove("open");
    };
    const openMenu = () => {
      renderWorkspaceDropdown();
      dd.style.display = "flex";
      btn.classList.add("open");
    };

    const captureWorkspaceSnapshot = (name = "Custom Workspace") => ({
      format: "bagbridge-workspace-v1",
      appVersion: window.BagBridgeAPI?.getState?.()?.info?.version || "2.22.3",
      exportedAt: new Date().toISOString(),
      name,
      activeWorkspace: dev.workspace || "library",
      theme: window.BagBridgeAPI?.getTheme?.() || "dark",
      lang: window.BB_I18N?.lang || "en",
      library: window.BagBridgeAPI?.getLibraryLayout?.() || {},
      develop: devLayoutCtrl?.capture?.() || {},
      tether: tetherLayoutCtrl?.capture?.() || {},
    });

    const applyWorkspaceSnapshot = (rawSnap, { switchTab = true } = {}) => {
      if (!rawSnap || typeof rawSnap !== "object") return false;
      const snap = (rawSnap.layout && typeof rawSnap.layout === "object") ? rawSnap.layout : rawSnap;
      if (snap.theme) window.BagBridgeAPI?.applyTheme?.(snap.theme);
      if (snap.lang === "en" || snap.lang === "it") {
        window.BB_I18N?.setLang?.(snap.lang, false);
      }
      if (snap.library) window.BagBridgeAPI?.applyLibraryLayout?.(snap.library);
      if (snap.develop) devLayoutCtrl?.apply?.(snap.develop);
      if (snap.tether) tetherLayoutCtrl?.apply?.(snap.tether);
      if (switchTab && ["library", "develop", "tether"].includes(snap.activeWorkspace)) {
        switchWorkspace(snap.activeWorkspace);
      }
      requestAnimationFrame(() => {
        if (dev.workspace === "develop") {
          if (isCompareGridActive()) renderCompareGrid();
          else if (dev.imgW) applyZoomUi();
        } else if (dev.workspace === "tether") {
          applyTetherZoomUi();
          drawTetherNavigator();
        }
      });
      return true;
    };

    const refreshFromServer = async () => {
      try {
        const res = await fetch("/api/workspaces/list").then((r) => r.json());
        if (res.ok) {
          savedWorkspaces = Array.isArray(res.workspaces) ? res.workspaces : [];
          startupWorkspace = res.startupWorkspace && typeof res.startupWorkspace === "object" ? res.startupWorkspace : null;
          try {
            if (startupWorkspace) localStorage.setItem(STARTUP_LS_KEY, JSON.stringify(startupWorkspace));
            else localStorage.removeItem(STARTUP_LS_KEY);
          } catch (_) {}
          renderWorkspaceDropdown();
        }
      } catch (_) {}
    };

    const setStartupWorkspace = async (name, layoutObj) => {
      const payload = { name: name || "Startup Workspace", layout: layoutObj };
      const res = await fetch("/api/workspaces/set-startup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ startupWorkspace: payload }),
      }).then((r) => r.json());
      if (res.ok) {
        startupWorkspace = res.startupWorkspace || payload;
        try { localStorage.setItem(STARTUP_LS_KEY, JSON.stringify(startupWorkspace)); } catch (_) {}
        renderWorkspaceDropdown();
        window.BagBridgeAPI?.showToast?.(`Startup workspace set: ${startupWorkspace.name}`, 2400);
      }
    };

    const saveNamedWorkspace = async (name, layoutObj) => {
      const res = await fetch("/api/workspaces/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, layout: layoutObj }),
      }).then((r) => r.json());
      if (res.ok) {
        savedWorkspaces = Array.isArray(res.workspaces) ? res.workspaces : savedWorkspaces;
        lastActiveWsName = name;
        renderWorkspaceDropdown();
        return true;
      }
      return false;
    };

    const deleteNamedWorkspace = async (name, id = "") => {
      const res = await fetch("/api/workspaces/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, name }),
      }).then((r) => r.json());
      if (res.ok) {
        savedWorkspaces = Array.isArray(res.workspaces) ? res.workspaces : [];
        startupWorkspace = res.startupWorkspace && typeof res.startupWorkspace === "object" ? res.startupWorkspace : null;
        try {
          if (startupWorkspace) localStorage.setItem(STARTUP_LS_KEY, JSON.stringify(startupWorkspace));
          else localStorage.removeItem(STARTUP_LS_KEY);
        } catch (_) {}
        renderWorkspaceDropdown();
        window.BagBridgeAPI?.showToast?.(`Workspace deleted: ${name}`, 2000);
      }
    };

    const resetToFactoryWorkspace = async () => {
      try {
        await fetch("/api/workspaces/set-startup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ startupWorkspace: null }),
        });
      } catch (_) {}
      startupWorkspace = null;
      lastActiveWsName = "";
      try { localStorage.removeItem(STARTUP_LS_KEY); } catch (_) {}
      window.BagBridgeAPI?.applyLibraryLayout?.({
        leftW: 278, rightW: 306, viewMode: "grid", thumbSize: 200, sortBy: "name", sortAsc: true,
      });
      devLayoutCtrl?.reset?.(true);
      tetherLayoutCtrl?.reset?.();
      renderWorkspaceDropdown();
      window.BagBridgeAPI?.showToast?.("Default workspace restored (Scopes + Layers at top)", 2600);
    };

    const renderWorkspaceDropdown = () => {
      btn.classList.toggle("has-startup", Boolean(startupWorkspace && startupWorkspace.layout));
      listEl.innerHTML = "";
      const startupName = startupWorkspace?.name || "";
      const hasCustomStartup = Boolean(startupWorkspace?.layout) && !savedWorkspaces.some((w) => w.name === startupName);

      if (hasCustomStartup) {
        const row = document.createElement("div");
        row.className = "ws-dd-ws-row";
        const loadBtn = document.createElement("button");
        loadBtn.type = "button";
        loadBtn.className = "ws-dd-ws-btn";
        loadBtn.innerHTML = `<span class="ws-dd-ws-name">${startupName.replace(/</g, "&lt;")}</span><span class="ws-dd-startup-badge">Startup</span>`;
        loadBtn.onclick = () => {
          applyWorkspaceSnapshot(startupWorkspace.layout, { switchTab: true });
          closeMenu();
          window.BagBridgeAPI?.showToast?.(`Workspace loaded: ${startupName}`, 2000);
        };
        row.appendChild(loadBtn);
        listEl.appendChild(row);
      }

      if (!savedWorkspaces.length && !hasCustomStartup) {
        const empty = document.createElement("div");
        empty.className = "ws-dd-empty";
        empty.textContent = "No saved workspaces yet";
        listEl.appendChild(empty);
        return;
      }

      savedWorkspaces.forEach((ws) => {
        const isStartup = Boolean(startupWorkspace && startupWorkspace.name === ws.name);
        const row = document.createElement("div");
        row.className = "ws-dd-ws-row";

        const loadBtn = document.createElement("button");
        loadBtn.type = "button";
        loadBtn.className = "ws-dd-ws-btn";
        loadBtn.title = "Load this workspace layout";
        loadBtn.innerHTML = `<span class="ws-dd-ws-name">${String(ws.name || "Workspace").replace(/</g, "&lt;")}</span>`
          + (isStartup ? `<span class="ws-dd-startup-badge">Startup</span>` : "");
        loadBtn.onclick = () => {
          lastActiveWsName = ws.name;
          applyWorkspaceSnapshot(ws.layout, { switchTab: true });
          closeMenu();
          window.BagBridgeAPI?.showToast?.(`Workspace loaded: ${ws.name}`, 2000);
        };

        const starBtn = document.createElement("button");
        starBtn.type = "button";
        starBtn.className = "ws-dd-star-btn" + (isStartup ? " active" : "");
        starBtn.textContent = isStartup ? "★" : "☆";
        starBtn.title = isStartup ? "Active Startup Workspace" : "Set as Startup Workspace";
        starBtn.onclick = (e) => {
          e.stopPropagation();
          setStartupWorkspace(ws.name, ws.layout);
        };

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "ws-dd-del";
        delBtn.textContent = "✕";
        delBtn.title = "Delete workspace";
        delBtn.onclick = (e) => {
          e.stopPropagation();
          if (window.confirm(`Delete saved workspace "${ws.name}"?`)) {
            deleteNamedWorkspace(ws.name, ws.id || "");
          }
        };

        row.append(loadBtn, starBtn, delBtn);
        listEl.appendChild(row);
      });
    };

    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (dd.style.display === "none" || !dd.style.display) openMenu();
      else closeMenu();
    });
    document.addEventListener("click", (e) => {
      if (!wrap.contains(e.target)) closeMenu();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && dd.style.display !== "none") closeMenu();
    });

    $("#ws-act-set-startup")?.addEventListener("click", async () => {
      closeMenu();
      const wsName = "Startup Workspace";
      const snap = captureWorkspaceSnapshot(wsName);
      await setStartupWorkspace(wsName, snap);
    });

    $("#ws-act-save")?.addEventListener("click", async () => {
      closeMenu();
      const suggested = lastActiveWsName || "Studio Workspace";
      const name = window.prompt("Workspace name:", suggested);
      if (!name || !name.trim()) return;
      const cleanName = name.trim().slice(0, 80);
      const snap = captureWorkspaceSnapshot(cleanName);
      const ok = await saveNamedWorkspace(cleanName, snap);
      if (ok) window.BagBridgeAPI?.showToast?.(`Workspace saved: ${cleanName}`, 2200);
    });

    $("#ws-act-export")?.addEventListener("click", () => {
      closeMenu();
      const suggested = lastActiveWsName || "BagBridge_Workspace";
      const name = window.prompt("Export workspace name:", suggested);
      if (!name || !name.trim()) return;
      const cleanName = name.trim().slice(0, 80);
      const payload = {
        format: "bagbridge-workspace-v1",
        name: cleanName,
        exportedAt: new Date().toISOString(),
        layout: captureWorkspaceSnapshot(cleanName),
      };
      const safeFile = cleanName.replace(/[^a-zA-Z0-9._-]+/g, "_") + ".bagworkspace.json";
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = safeFile;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      window.BagBridgeAPI?.showToast?.(`Workspace exported: ${safeFile}`, 2400);
    });

    $("#ws-act-import")?.addEventListener("click", () => {
      closeMenu();
      if (importInput) { importInput.value = ""; importInput.click(); }
    });

    importInput?.addEventListener("change", async () => {
      const file = importInput.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        const layout = (parsed && parsed.layout && typeof parsed.layout === "object") ? parsed.layout : parsed;
        if (!layout || typeof layout !== "object" || (!layout.develop && !layout.library && !layout.tether)) {
          window.BagBridgeAPI?.showToast?.("Invalid workspace file (.bagworkspace.json)", 2800);
          return;
        }
        const fallbackName = file.name.replace(/\.bagworkspace\.json$/i, "").replace(/\.json$/i, "") || "Imported Workspace";
        const wsName = String(parsed.name || layout.name || fallbackName).trim().slice(0, 80);
        await saveNamedWorkspace(wsName, layout);
        applyWorkspaceSnapshot(layout, { switchTab: true });
        window.BagBridgeAPI?.showToast?.(`Workspace imported: ${wsName}`, 2600);
      } catch (err) {
        window.BagBridgeAPI?.showToast?.("Error importing workspace: " + (err.message || err), 3000);
      }
    });

    $("#ws-act-reset-default")?.addEventListener("click", async () => {
      closeMenu();
      if (!window.confirm("Reset workspace layout to factory default (Scopes + Layers at top) and clear Startup Workspace?")) return;
      await resetToFactoryWorkspace();
    });

    // Applicazione automatica dello Startup Workspace + sincronizzazione selettore Motore RAW (macOS)
    const syncRawEngineUi = (rawInfo) => {
      if (rawInfo && typeof rawInfo === "object") dev.rawEngineInfo = rawInfo;
      const ri = dev.rawEngineInfo || {};
      const sel = $("#dev-raw-engine-sel");
      const badge = $("#dev-raw-engine-badge");
      if (sel && badge) {
        if (ri.canSwitch) {
          sel.style.display = "";
          badge.style.display = "none";
          sel.value = ri.active === "apple" ? "apple" : "libraw";
        } else {
          sel.style.display = "none";
          badge.style.display = "";
          const ver = ri.librawVersion ? ` ${ri.librawVersion}` : "";
          badge.textContent = ri.active === "apple" ? "macOS CoreImage" : `LibRaw${ver} · Unified`;
        }
      }
      if (dev.currentPath) syncControlsFromSettings();
    };

    $("#dev-raw-engine-sel")?.addEventListener("change", async (e) => {
      const nextEng = e.target.value === "apple" ? "apple" : "libraw";
      try {
        const res = await fetch("/api/prefs/save", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rawEngine: nextEng }),
        }).then((r) => r.json());
        if (res.ok && res.rawEngine) syncRawEngineUi(res.rawEngine);
        const isIt = window.BagBridgeI18n?.getLang?.() === "it";
        const engName = nextEng === "apple" ? "macOS CoreImage (Metal GPU)" : "LibRaw Unificato (Mac = Windows · X-Trans)";
        window.BagBridgeAPI?.showToast?.(
          isIt ? `Motore RAW: ${engName}` : `RAW Engine: ${engName}`,
          2600
        );
        if (dev.currentPath) {
          dev.reloadNonce = Date.now();
          await loadDevelopImage(dev.currentPath, true);
        }
      } catch (_) {}
    });

    const onInfoReady = (info) => {
      if (!info) return;
      if (info.rawEngine) syncRawEngineUi(info.rawEngine);
      savedWorkspaces = Array.isArray(info.workspaces) ? info.workspaces : [];
      startupWorkspace = info.startupWorkspace && typeof info.startupWorkspace === "object" ? info.startupWorkspace : null;
      try {
        if (startupWorkspace) localStorage.setItem(STARTUP_LS_KEY, JSON.stringify(startupWorkspace));
        else localStorage.removeItem(STARTUP_LS_KEY);
      } catch (_) {}
      renderWorkspaceDropdown();
      if (!startupApplied && startupWorkspace && startupWorkspace.layout) {
        startupApplied = true;
        lastActiveWsName = startupWorkspace.name || "";
        applyWorkspaceSnapshot(startupWorkspace.layout, { switchTab: true });
      }
    };

    window.addEventListener("bagbridge:ready", (ev) => onInfoReady(ev?.detail?.info));
    const existingInfo = window.BagBridgeAPI?.getState?.()?.info;
    if (existingInfo && existingInfo.version) {
      onInfoReady(existingInfo);
    } else {
      refreshFromServer();
    }

    window.BagBridgeWorkspaces = {
      capture: captureWorkspaceSnapshot,
      apply: applyWorkspaceSnapshot,
      reset: resetToFactoryWorkspace,
      refresh: refreshFromServer,
    };
  }

  async function createDevelopVirtualCopies(paths, cloneEdits = true) {
    const clean = (paths || []).filter(Boolean);
    if (!clean.length) return;
    // Salva eventuali modifiche non ancora scritte sullo scatto attivo prima di clonare!
    if (dev.currentPath && clean.includes(dev.currentPath)) {
      try {
        await fetch("/api/develop/save", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: dev.currentPath, settings: dev.settings }),
        });
      } catch (_) {}
    }
    const r = await fetch("/api/virtual-copy/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paths: clean, cloneEdits }),
    }).then((x) => x.json());
    if (r.ok && Array.isArray(r.created) && r.created.length) {
      await window.BagBridgeAPI?.refreshFolder?.();
      const newPaths = r.created.map((c) => c.path);
      if (newPaths.length === 1 && dev.currentPath) {
        // Aggiunge la nuova copia virtuale alla selezione o la apre subito per lavorare sulla variante!
        dev.selectedPaths.clear();
        dev.selectedPaths.add(newPaths[0]);
        dev.selectionAnchor = newPaths[0];
        renderFilmstrip();
        await loadDevelopImage(newPaths[0], true);
      } else {
        dev.selectedPaths.clear();
        newPaths.forEach((p) => dev.selectedPaths.add(p));
        dev.selectionAnchor = newPaths[0];
        renderFilmstrip();
        await loadDevelopImage(newPaths[0], true);
      }
      window.BagBridgeAPI?.showToast?.(
        cloneEdits
          ? (newPaths.length > 1 ? `Create ${newPaths.length} Copie Virtuali (modifiche clonate)` : `Copia Virtuale creata (${r.created[0].vcLabel})`)
          : (newPaths.length > 1 ? `Create ${newPaths.length} Copie Virtuali pulite` : `Copia Virtuale pulita creata (${r.created[0].vcLabel})`),
        2800
      );
    } else {
      window.BagBridgeAPI?.showToast?.(r.errors?.[0] || r.error || "Errore creazione Copia Virtuale", 2800);
    }
  }

  async function deleteDevelopVirtualCopies(paths) {
    const vcs = (paths || []).filter((p) => /::vc[A-Za-z0-9_-]+$/.test(String(p || "")));
    if (!vcs.length) return;
    const msg = vcs.length > 1
      ? `Eliminare ${vcs.length} Copie Virtuali? (I file RAW/foto originali su disco NON saranno toccati.)`
      : "Eliminare questa Copia Virtuale? (Il file originale su disco NON sarà toccato.)";
    if (!window.confirm(msg)) return;
    const r = await fetch("/api/virtual-copy/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paths: vcs }),
    }).then((x) => x.json());
    if (r.ok) {
      vcs.forEach((p) => { dev.selectedPaths.delete(p); dev.compareCache.delete(p); });
      await window.BagBridgeAPI?.refreshFolder?.();
      renderFilmstrip();
      const remaining = Array.from(dev.selectedPaths);
      const fallbackMaster = vcs[0].replace(/::vc[A-Za-z0-9_-]+$/, "");
      const nextPath = remaining[0] || fallbackMaster || getDevelopableItems()[0]?.path || "";
      if (nextPath) await loadDevelopImage(nextPath, remaining.length > 1);
      window.BagBridgeAPI?.showToast?.(vcs.length > 1 ? `Eliminate ${vcs.length} Copie Virtuali` : "Copia Virtuale eliminata", 2400);
    }
  }

  function showDevelopContextMenu(x, y, targetPath) {
    const m = $("#dev-ctx-menu");
    if (!m) return;
    dev.devCtxTargetPath = targetPath || dev.currentPath;
    const selList = (dev.selectedPaths.size > 0 && dev.selectedPaths.has(dev.devCtxTargetPath))
      ? Array.from(dev.selectedPaths)
      : (dev.devCtxTargetPath ? [dev.devCtxTargetPath] : []);
    const vcCount = selList.filter((p) => /::vc[A-Za-z0-9_-]+$/.test(String(p || ""))).length;
    const vcCloneBtn = $("#dctx-vc-clone");
    if (vcCloneBtn) {
      vcCloneBtn.textContent = selList.length > 1
        ? `⧉ Crea Copie Virtuali (${selList.length} · Clona modifiche)`
        : "⧉ Crea Copia Virtuale (Clona modifiche)";
    }
    const vcBlankBtn = $("#dctx-vc-blank");
    if (vcBlankBtn) {
      vcBlankBtn.textContent = selList.length > 1
        ? `📄 Crea Copie Virtuali Pulite (${selList.length})`
        : "📄 Crea Copia Virtuale Pulita (Originale)";
    }
    const vcDelBtn = $("#dctx-vc-del");
    if (vcDelBtn) {
      vcDelBtn.style.display = vcCount > 0 ? "block" : "none";
      vcDelBtn.textContent = vcCount > 1 ? `🗑 Elimina ${vcCount} Copie Virtuali` : "🗑 Elimina Copia Virtuale";
    }
    const pasteBtn = $("#dctx-paste");
    if (pasteBtn) {
      pasteBtn.disabled = !dev.clipboard || !dev.clipboard.groups?.length;
      pasteBtn.textContent = dev.selectedPaths.size > 1 ? `Incolla impostazioni (${dev.selectedPaths.size} foto)` : "Incolla impostazioni";
    }
    const rstBtn = $("#dctx-reset-orig");
    if (rstBtn) {
      const cnt = (dev.selectedPaths.size > 1 && dev.selectedPaths.has(dev.devCtxTargetPath)) ? dev.selectedPaths.size : 1;
      rstBtn.textContent = cnt > 1 ? `↺ Ripristina Originale (${cnt} foto)` : "↺ Ripristina Originale";
    }
    const ewBtn = $("#dctx-edit-with");
    if (ewBtn) {
      const cnt = (dev.selectedPaths.size > 1 && dev.selectedPaths.has(dev.devCtxTargetPath)) ? dev.selectedPaths.size : 1;
      ewBtn.textContent = cnt > 1 ? `✎ Modifica con… (${cnt} foto)` : "✎ Modifica con…";
    }
    const dpBtn = $("#dctx-previews-btn");
    if (dpBtn) {
      const cnt = (dev.selectedPaths.size > 1 && dev.selectedPaths.has(dev.devCtxTargetPath)) ? dev.selectedPaths.size : 1;
      dpBtn.innerHTML = cnt > 1 ? `🖼 Anteprime (${cnt} foto) <span>▸</span>` : `🖼 Genera / Rigenera Anteprima <span>▸</span>`;
    }
    $("#dctx-previews-wrap")?.querySelectorAll("[data-dprev]").forEach((b) => {
      b.classList.toggle("is-def-prev", Number(b.dataset.dprev) === Number(dev.previewSize || 16384));
    });
    m.style.display = "flex";
    const rect = m.getBoundingClientRect();
    const leftPos = Math.min(window.innerWidth - rect.width - 8, x);
    m.style.left = leftPos + "px";
    m.style.top = Math.min(window.innerHeight - rect.height - 8, y) + "px";
    $("#dctx-previews-wrap")?.classList.toggle("flip-left", leftPos + rect.width + 255 > window.innerWidth);
  }

  function populateExternalEditorSelect(preferredPath = "") {
    const sel = $("#ew-editor-sel");
    if (!sel) return;
    sel.innerHTML = "";
    if (!dev.externalEditors.length) {
      sel.innerHTML = `<option value="">Nessun editor rilevato — clicca «Sfoglia…»</option>`;
      return;
    }
    dev.externalEditors.forEach((ed) => {
      const opt = document.createElement("option");
      opt.value = ed.path;
      opt.textContent = ed.name;
      sel.appendChild(opt);
    });
    let savedEd = preferredPath;
    if (!savedEd) {
      try { savedEd = localStorage.getItem("bagbridge_last_editor") || ""; } catch (_) {}
    }
    if (savedEd && dev.externalEditors.some((e) => e.path === savedEd)) {
      sel.value = savedEd;
    }
  }

  async function openEditWithModal(paths = []) {
    const clean = (paths || []).filter(Boolean);
    if (!clean.length) return;
    dev.editWithPaths = clean;

    const modal = $("#dev-editwith-modal");
    if (!modal) return;
    const first = clean[0];
    const fname = first.split(/[\\/]/).pop();
    const isAlreadyEditFmt = /\.(psd|psb|tif|tiff)$/i.test(fname);
    const hasCurrentEdits = clean.some((p) => {
      if (p === dev.currentPath) {
        const def = defaultAdjustSettings();
        return JSON.stringify(dev.settings) !== JSON.stringify(def);
      }
      const it = (window.BagBridgeAPI?.getState?.()?.items || window.BagBridgeAPI?.getFilteredItems?.() || []).find((x) => x.path === p);
      return Boolean(it?.hasDevelop);
    });
    const preferVariant = !isAlreadyEditFmt || hasCurrentEdits;

    // Ripristina preferenze formato/bit/spazio colore salvate
    try {
      const savedFmt = localStorage.getItem("bagbridge_ew_fmt");
      const savedBits = localStorage.getItem("bagbridge_ew_bits");
      const savedIcc = localStorage.getItem("bagbridge_ew_icc");
      const savedDpi = localStorage.getItem("bagbridge_ew_dpi");
      if (savedFmt && $("#ew-fmt")) $("#ew-fmt").value = savedFmt;
      if (savedBits && $("#ew-bits")) $("#ew-bits").value = savedBits;
      if (savedIcc && $("#ew-icc")) $("#ew-icc").value = savedIcc;
      if (savedDpi && $("#ew-dpi")) $("#ew-dpi").value = savedDpi;
    } catch (_) {}

    if ($("#ew-sub")) {
      $("#ew-sub").textContent = clean.length > 1
        ? `${clean.length} immagini selezionate · Esporta TIFF / PSD / PSB 8 o 16 bit con tutte le regolazioni BagBridge applicate`
        : `${fname} · Esporta TIFF / PSD / PSB 8 o 16 bit con tutte le regolazioni BagBridge applicate`;
    }
    if ($("#ew-mode")) {
      $("#ew-mode").value = preferVariant ? "variant" : "original";
      if ($("#ew-variant-opts")) $("#ew-variant-opts").style.display = preferVariant ? "flex" : "none";
    }
    if ($("#ew-status")) {
      $("#ew-status").textContent = preferVariant
        ? "Le regolazioni BagBridge (inclusi livelli, maschere, B&N e colore) saranno applicate al file esportato."
        : "Pronto";
    }
    modal.style.display = "flex";

    try {
      const r = await fetch("/api/editors/list").then((x) => x.json());
      if (r.ok && Array.isArray(r.editors)) {
        dev.externalEditors = r.editors;
        populateExternalEditorSelect();
      }
    } catch (_) {}
  }

  async function runEditWithExternal() {
    const edPath = $("#ew-editor-sel")?.value || "";
    const edName = $("#ew-editor-sel")?.selectedOptions?.[0]?.textContent || "Editor esterno";
    if (!edPath) {
      window.BagBridgeAPI?.showToast?.("Scegli prima un programma di editing esterno con «Sfoglia…»");
      return;
    }
    const mode = $("#ew-mode")?.value || "variant";
    const fmt = $("#ew-fmt")?.value || "psd";
    const bitDepth = Number($("#ew-bits")?.value || 16);
    const iccProfile = $("#ew-icc")?.value || "adobe_rgb";
    const dpi = Number($("#ew-dpi")?.value || 300);

    try {
      localStorage.setItem("bagbridge_last_editor", edPath);
      localStorage.setItem("bagbridge_ew_fmt", fmt);
      localStorage.setItem("bagbridge_ew_bits", String(bitDepth));
      localStorage.setItem("bagbridge_ew_icc", iccProfile);
      localStorage.setItem("bagbridge_ew_dpi", String(dpi));
    } catch (_) {}

    const goBtn = $("#ew-go"), stEl = $("#ew-status");
    if (goBtn) goBtn.disabled = true;

    try {
      const targets = dev.editWithPaths || [];
      if (mode === "original") {
        for (let i = 0; i < targets.length; i++) {
          if (stEl) stEl.textContent = `Apertura ${i + 1}/${targets.length} in ${edName}…`;
          const r = await fetch("/api/editors/open", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ path: targets[i], editorPath: edPath }),
          }).then((x) => x.json());
          if (!r.ok) throw new Error(r.error || "Errore apertura file nell'editor esterno");
        }
        $("#dev-editwith-modal").style.display = "none";
        window.BagBridgeAPI?.showToast?.(`Aperto in ${edName} (${targets.length} ${targets.length === 1 ? "file" : "file"})`, 2800);
        return;
      }

      // Modalità Variante Sviluppata: renderizza in GPU a piena risoluzione, salva TIFF/PSD/PSB 8/16-bit + ICC nella stessa cartella e apri!
      const createdPaths = [];
      const recipe = {
        id: "ew_roundtrip", name: "Edit", enabled: true,
        format: fmt, bitDepth, quality: 100, scaleMode: "none", scaleVal: 4096,
        iccProfile, dpi, subfolder: "", nameFormat: "", sameFolder: true, suffix: "_Edit",
        openWithEditor: edPath,
      };
      for (let i = 0; i < targets.length; i++) {
        const p = targets[i];
        const fname = p.split(/[\\/]/).pop();
        if (stEl) stEl.textContent = `Creazione ${fmt.toUpperCase()} ${bitDepth}-bit (${i + 1}/${targets.length}): ${fname}…`;
        let pSettings = (p === dev.currentPath) ? dev.settings : null;
        let pMasks = null;
        let pCamMatch = (p === dev.currentPath) ? dev.cameraProfileMatch : null;
        if (!pSettings) {
          const got = await fetch(`/api/develop/settings?path=${encodeURIComponent(p)}`).then((r) => r.json());
          pSettings = (got.ok && got.settings) ? got.settings : defaultAdjustSettings();
          pCamMatch = got.ok ? (got.cameraProfileMatch || null) : null;
          pMasks = new Map();
          for (const lyr of (pSettings.layers || [])) {
            const c = document.createElement("canvas");
            c.width = MASK_RES; c.height = MASK_RES;
            const g = c.getContext("2d", { willReadFrequently: true });
            g.fillStyle = lyr.kind === "film" ? "#FFFFFF" : "#000000";
            g.fillRect(0, 0, MASK_RES, MASK_RES);
            if (lyr.maskFile) {
              try {
                const mi = new Image(); mi.crossOrigin = "anonymous";
                await new Promise((res) => {
                  mi.onload = () => { g.clearRect(0, 0, MASK_RES, MASK_RES); g.drawImage(mi, 0, 0, MASK_RES, MASK_RES); res(); };
                  mi.onerror = res;
                  mi.src = `/api/develop/mask?path=${encodeURIComponent(p)}&file=${encodeURIComponent(lyr.maskFile)}&t=${Date.now()}`;
                });
              } catch (_) {}
            }
            pMasks.set(lyr.id, c);
          }
        }
        const outs = await renderAndExportSinglePhoto(p, pSettings, pMasks, [recipe], "", i + 1, null, pCamMatch);
        createdPaths.push(...outs);
      }

      $("#dev-editwith-modal").style.display = "none";
      // Rinfresca Libreria e Sviluppo così il nuovo .tif/.psd/.psb compare subito accanto all'originale!
      await window.BagBridgeAPI?.refreshFolder?.();
      if (dev.workspace === "develop") renderFilmstrip();
      const firstName = (createdPaths[0] || "").split(/[\\/]/).pop();
      window.BagBridgeAPI?.showToast?.(`Creato ${firstName} (${bitDepth}-bit ${iccProfile === "adobe_rgb" ? "Adobe RGB" : iccProfile.toUpperCase()}) e aperto in ${edName}!`, 3800);
    } catch (err) {
      if (stEl) stEl.textContent = "Errore: " + (err.message || err);
      window.BagBridgeAPI?.showToast?.("Errore Modifica con: " + (err.message || err), 3200);
    } finally {
      if (goBtn) goBtn.disabled = false;
    }
  }

  window.BagBridgeTether = {
    capture: () => triggerTetherCapture(),
    toggleLiveView: () => setTetherLiveView(!dev.tetherLiveView),
  };

  window.BagBridgeDevelop = Object.assign(window.BagBridgeDevelop || {}, {
    openEditWithModal: (paths = []) => openEditWithModal(paths),
    handleCtrlWheel: (e) => {
      if (dev.workspace !== "develop") return;
      const dir = e.deltaY < 0 ? 1 : -1;
      const overBrowser = Boolean(e.target?.closest?.("#dev-browser-panel, #dev-filmstrip"));
      const overCompare = isCompareGridActive() && Boolean(e.target?.closest?.("#dev-compare-grid, #dev-canvas-wrap"));

      // 1. Se siamo in Confronto Multiplo (2+ foto selezionate affiancate): Ctrl/Cmd+rotella ingrandisce/riduce le miniature affiancate!
      if (overCompare) {
        const nextScale = Math.max(0.55, Math.min(2.2, Number((dev.compareTileScale || 1.0) + dir * 0.14)));
        if (Math.abs(nextScale - dev.compareTileScale) > 0.001) {
          dev.compareTileScale = nextScale;
          renderCompareGrid();
        }
        return;
      }

      // 2. Se il cursore è sulla colonna miniature sinistra OPPURE ci sono selezioni multiple in Sviluppo:
      //    Ctrl/Cmd+rotella ridimensiona la larghezza delle miniature della colonna sinistra!
      if (overBrowser || dev.selectedPaths.size >= 2) {
        const curW = parseInt(getComputedStyle(document.documentElement).getPropertyValue("--dev-browser-w"), 10) || 196;
        const nextW = Math.max(120, Math.min(340, curW + dir * 16));
        document.documentElement.style.setProperty("--dev-browser-w", nextW + "px");
        try { localStorage.setItem("bagbridge_dev_browser_w", String(nextW)); } catch (_) {}
        if (isCompareGridActive()) renderCompareGrid();
        return;
      }

      // 3. Singola foto su canvas Sviluppo: zooma la foto sul puntatore (MAI l'interfaccia!)
      if (dev.imgW && e.target?.closest?.("#dev-canvas-stage")) {
        const cur = dev.zoomFit ? getFitScale() : dev.zoomScale;
        const clampedDy = Math.max(-140, Math.min(140, e.deltaY));
        const speed = 0.00055 * (0.4 + dev.zoomSensitivity * 0.45);
        setZoomAtPoint(cur * Math.exp(-clampedDy * speed), e.clientX, e.clientY);
      }
    },
    openWithSelection: (paths = []) => {
      if (!Array.isArray(paths) || !paths.length) return;
      dev.selectedPaths.clear();
      paths.forEach((p) => dev.selectedPaths.add(p));
      dev.selectionAnchor = paths[0];
      if (paths.length >= 2) dev.compareMode = true;
      dev.workspace = "develop";
      document.body.dataset.workspace = "develop";
      $$(".ws-tab").forEach((b) => b.classList.toggle("active", b.dataset.ws === "develop"));
      $("#workspace").style.display = "none";
      $("#develop-workspace").style.display = "flex";
      $("#tether-workspace").style.display = "none";
      if ($("#dev-floating-layer")) $("#dev-floating-layer").style.display = "";
      renderFilmstrip();
      loadDevelopImage(paths[0], true);
    },
  });

  document.addEventListener("DOMContentLoaded", () => {
    document.body.dataset.workspace = "library";
    if ($("#dev-floating-layer")) $("#dev-floating-layer").style.display = "none";
    initReorderableToolCards();
    initTetherReorderableCards();
    initLumaCurveInteraction();
    initColorWheels();
    initColorEditorWheelInteraction();
    bindDevelopEvents();
    $("#dev-btn-new-vc")?.addEventListener("click", () => {
      if (!dev.currentPath) {
        window.BagBridgeAPI?.showToast?.("Seleziona prima uno scatto");
        return;
      }
      const targets = dev.selectedPaths.size > 0 ? Array.from(dev.selectedPaths) : [dev.currentPath];
      createDevelopVirtualCopies(targets, true);
    });
    initWorkspaceManager();
    loadAiCapabilities();
    renderLayersPanel();
    drawLumaCurveEditor();
    drawColorEditorWheel();
    $$(".dev-wheel-canvas").forEach((c) => drawColorWheel(c, { h: 0, s: 0, l: 0 }));
  });
})();
