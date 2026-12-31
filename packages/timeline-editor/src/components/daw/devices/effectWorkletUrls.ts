// Vite copies these processors as assets. The headless exporter bundles
// the same imports as data URLs for its single-module render page.
import pauto from "./param-automation.worklet.js?url";
import ott from "../fablesynth/engine/ott.worklet.js?url";
import lab from "../fablesynth/engine/lab.worklet.js?url";
import fx from "../fablesynth/fx/fx.worklet.js?url";

export const EFFECT_WORKLET_URLS = { pauto, ott, lab, fx } as const;
