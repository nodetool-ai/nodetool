import { build } from "vite";
import { describe, expect, it } from "vitest";

/** Retain the whole public API and inspect every output, including lazy chunks. */
async function browserOutput(entry) {
  const input = "virtual:editor-entry";
  const result = await build({
    configFile: false,
    logLevel: "error",
    resolve: { conditions: ["nodetool-dev", "browser", "module", "production"] },
    plugins: [{
      name: "editor-public-entry",
      resolveId: (id) => id === input ? id : undefined,
      load: (id) => id === input
        ? `import * as editor from "@nodetool-ai/${entry}"; globalThis.editor = editor;`
        : undefined
    }],
    build: {
      write: false,
      target: "esnext",
      assetsInlineLimit: 0,
      minify: false,
      reportCompressedSize: false,
      rolldownOptions: { input }
    }
  });
  return result.output;
}

function wasmAssets(files) {
  return files
    .filter((file) => file.type === "asset" && file.fileName.endsWith(".wasm"))
    .map((file) => file.names[0])
    .sort();
}

describe("document core assets in browser builds", () => {
  it.each([
    ["script-editor/live", ["script"]],
    ["storyboard-editor/live", ["storyboard"]],
    ["timeline-editor/live", ["timeline"]],
    ["editor-kit/extras", ["extras"]],
    ["document-cores-wasm/workflow", ["workflow"]],
    ["editor-host-memory/readOnly", []],
    ["editor-host-memory", ["extras", "script", "storyboard", "timeline", "workflow"]]
  ])("%s emits only its supported cores", async (entry, expected) => {
    expect(wasmAssets(await browserOutput(entry))).toEqual(expected.map((name) => name + ".wasm"));
  });
});

function audioProcessors(files) {
  return files
    .filter((file) => file.type === "asset" && file.names[0]?.endsWith(".worklet.js"))
    .map((file) => file.names[0])
    .sort();
}

const effectProcessors = [
  "fx.worklet.js", "lab.worklet.js", "ott.worklet.js", "param-automation.worklet.js"
];

it("keeps editing cores, other locales and the optional sampler out of the English viewer", async () => {
  const files = await browserOutput("timeline-editor/viewer");
  expect(wasmAssets(files)).toEqual([]);
  const modules = files.flatMap((file) => file.type === "chunk" ? Object.keys(file.modules) : []);
  for (const id of ["ui", "timeline-editor"]) {
    const locales = modules
      .map((path) => path.replaceAll("\\", "/").split("/packages/" + id + "/src/locales/")[1])
      .filter(Boolean);
    expect(locales).toEqual(["en.ts"]);
  }
  expect(audioProcessors(files)).toEqual(effectProcessors);
  expect(modules.filter((id) => /oneshotUrls|dr1Device\.|Dr1DeviceView\./.test(id))).toEqual([]);
});

it("keeps the instrument sampler available to the full Timeline editor", async () => {
  const files = await browserOutput("timeline-editor");
  expect(wasmAssets(files)).toEqual(["timeline.wasm"]);
  expect(audioProcessors(files)).toEqual([
    ...effectProcessors, "bl1.worklet.js", "dr1.worklet.js", "wt1.worklet.js"
  ].sort());
  const sampler = files.filter((file) => file.type === "chunk" &&
    Object.keys(file.modules).some((id) => id.endsWith("oneshotUrls.ts")));
  expect(sampler).toHaveLength(1);
  expect(sampler[0].isDynamicEntry).toBe(true);
});
