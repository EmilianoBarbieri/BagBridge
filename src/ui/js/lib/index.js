// BagBridge 3 — Library bootstrap (phase 4): registers tools, builds browser/viewer, opens the start folder.
import "/js/lib/strings.js";
import { api, reportError } from "/js/api.js";
import { initStore, openFolder, refresh, getFolderPath } from "/js/lib/store.js";
import { registerFolderTools } from "/js/lib/folders.js";
import { registerFilterTool, initBrowserBar } from "/js/lib/filters.js";
import { registerMetaTools } from "/js/lib/meta-tools.js";
import { registerPreviewTool } from "/js/lib/preview-tool.js";
import { initGrid } from "/js/lib/grid.js";
import { initViewer } from "/js/lib/viewer.js";
import { initGuides } from "/js/lib/guides.js";
import { initActions } from "/js/lib/actions.js";
import "/js/dev/strings.js";
import { registerDevTools } from "/js/dev/tools.js";
import "/js/dev/strings-look.js";
import "/js/dev/strings-color.js";
import { registerLookTools } from "/js/dev/tools-look.js";
import { registerColorTools } from "/js/dev/tools-color.js";
import "/js/dev/strings-detail.js";
import { registerDetailTools } from "/js/dev/tools-detail.js";
import { initCropTool } from "/js/dev/crop-tool.js";
import "/js/dev/cropops.js";
import "/js/dev/strings-layers.js";
import { registerLayerTools } from "/js/dev/tools-layers.js";
import { registerNormalizeTools } from "/js/dev/tools-normalize.js";
import { registerSkinTools } from "/js/dev/tools-skin.js";
import { registerRetouchTools } from "/js/dev/tools-retouch.js";
import { initSplitView } from "/js/dev/split-view.js";
import { registerHistoryTools } from "/js/dev/tools-history.js";
import { registerStylesTools } from "/js/dev/tools-styles.js";
import { initMaskTool } from "/js/dev/mask-tool.js";
import "/js/cap/strings-capture.js";
import { registerCaptureTools } from "/js/cap/tools-capture.js";
import { initLiveView } from "/js/cap/liveview.js";

let lastRefresh = 0;

async function openStart(info) {
  const last = info && info.prefs && info.prefs.lastPath;
  if (last) {
    try {
      await openFolder(last);
      return;
    } catch (e) {
      reportError("start folder not available", String(last) + "\n" + ((e && e.stack) || e));
    }
  }
  try {
    const roots = await api("/api/roots");
    const place = roots.quick.find((q) => q.icon === "pictures") || roots.quick[0];
    if (place) await openFolder(place.path);
  } catch (e) {
    reportError("could not open a start folder", e && e.message);
  }
}

export async function initLibrary(info) {
  try {
    initStore();
    registerFolderTools();
    registerFilterTool();
    registerMetaTools();
    registerPreviewTool();
    initGrid();
    initViewer();
    initGuides();
    initBrowserBar();
    initActions();
    registerDevTools();
    registerLookTools();
    registerColorTools();
    registerDetailTools();
    initCropTool();
    registerLayerTools();
    registerNormalizeTools();
    registerSkinTools();
    registerRetouchTools();
    initSplitView();
    registerHistoryTools();
    registerStylesTools();
    initMaskTool();
    registerCaptureTools();
    initLiveView();
  } catch (e) {
    reportError("library init failed", (e && e.stack) || String(e));
    return;
  }
  const onBack = () => {
    if (document.visibilityState !== "visible" || !getFolderPath()) return;
    if (Date.now() - lastRefresh < 3000) return;
    lastRefresh = Date.now();
    refresh().catch(() => {});
  };
  document.addEventListener("visibilitychange", onBack);
  window.addEventListener("focus", onBack);
  lastRefresh = Date.now();
  await openStart(info);
}
