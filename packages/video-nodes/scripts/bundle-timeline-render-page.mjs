/**
 * Bundle the web host's headless render page and the timeline-editor
 * exporter into one ES module that RenderTimeline serves to Chromium.
 * The backend ships this bundle, including the worklets and samples.
 * Runs as part of `npm run build` after tsc, through the same function a
 * source checkout calls at render time (`src/nodes/timeline/renderPage.ts`).
 * The output is a registered package runtime asset (`PACKAGE_RUNTIME_ASSETS`
 * in @nodetool-ai/config), so the Electron and Docker bundles stage it.
 */
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { bundleTimelineRenderPage } from "../dist/nodes/timeline/renderPage.js";

const pkgRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

await writeFile(
  path.join(pkgRoot, "dist/timeline-render-page.js"),
  await bundleTimelineRenderPage()
);
