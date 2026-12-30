import { expect, it } from "vitest";
import { HEADLESS_RENDER_ENTRY } from "@nodetool-ai/timeline/render";
import { bundleTimelineRenderPage } from "../src/nodes/timeline/renderPage.js";

it("bundles the Timeline exporter with its drum samples and audio worklets", async () => {
  const script = await bundleTimelineRenderPage();
  expect(script).toContain(HEADLESS_RENDER_ENTRY);
  // Chromium receives a single module from the render server. There is no
  // development server to resolve Vite asset queries or worklet URLs.
  expect(script).toMatch(/data:audio\/[\w-]+;base64,UklG/);
  expect(script).toMatch(/data:(?:application|text)\/javascript/);
  expect(script).not.toMatch(/new URL\(["'][^"']*worklet[^"']*\.js["']/);
  expect(script).not.toMatch(/\.(?:js|wav)\?(?:url|inline)\b/i);
});
