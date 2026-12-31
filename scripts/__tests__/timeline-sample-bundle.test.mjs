import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { matchingExport } from "../lib/editor-packages.mjs";
import { bundleTimelineBrowser } from "../lib/timeline-browser-bundle.mjs";

it("shares the browser probe's MediaBunny module with the sequential decoder", async () => {
  const entry = new URL("../../web/tests/benchmarks/s6-webcodecs-entry.mjs", import.meta.url);
  const { metafile } = await bundleTimelineBrowser(entry);
  const outputs = Object.values(metafile.outputs);
  expect(outputs).toHaveLength(1);
  expect(outputs[0].imports).toEqual([]);
  expect(outputs[0].exports).toEqual(expect.arrayContaining([
    "Input", "Mp4InputFormat", "BlobSource", "EncodedPacketSink", "VideoSampleSink", "SequentialVideoSource"
  ]));
});

it.each([
  "../../packages/game-runtime/samples/sunrush-kart/tools/music-page.mjs",
  "../../web/tests/benchmarks/s6-browser-export-entry.mjs"
])("bundles %s without a dev server or web source aliases", async (entry) => {
  const { metafile, outputFiles } = await bundleTimelineBrowser(new URL(entry, import.meta.url));
  const inputs = Object.keys(metafile.inputs);
  expect(Object.values(metafile.outputs)[0].imports).toEqual([]);
  expect(inputs).toContainEqual(expect.stringContaining("timeline-editor/src/components/render/renderAudio.ts"));
  expect(inputs).not.toContainEqual(expect.stringMatching(/(?:^|\/)web\/src\//));
  const samples = inputs.filter((path) => /\.wav\?inline$/i.test(path));
  const worklets = inputs.filter((path) => /\.js\?url$/.test(path));
  expect(samples.length).toBeGreaterThan(0);
  expect(worklets.length).toBeGreaterThan(0);
  const manifest = new URL("../../packages/timeline-editor/package.json", import.meta.url);
  const { exports } = JSON.parse(readFileSync(manifest, "utf8"));
  for (const path of worklets) {
    const [, name] = path.match(/\/components\/(daw\/.+\.worklet)\.js\?url$/) ?? [];
    expect(name, path).toBeDefined();
    for (const prefix of ["./components/", "./views/"]) {
      expect(exports[matchingExport(exports, prefix + name)] ?? null).toBeNull();
      expect(exports[matchingExport(exports, prefix + name + ".js")] ?? null).toBeNull();
    }
  }
  expect(outputFiles).toHaveLength(1);
  const script = outputFiles[0].text;
  expect(script.match(/data:audio\/[\w-]+;base64,UklG/g)).toHaveLength(samples.length);
  expect(script.match(/data:(?:application|text)\/javascript/g)).toHaveLength(worklets.length);
  expect(script).not.toMatch(/new URL\(["'][^"']*worklet[^"']*\.js["']/);
  expect(script).not.toMatch(/\.(?:js|wav)\?(?:url|inline)\b/i);
});
