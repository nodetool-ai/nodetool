import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPresetPacks, runtimePresetCatalog } from "../src/preset-catalog.js";

const roots: string[] = [];

function createStore(): string {
  const root = mkdtempSync(join(tmpdir(), "pack-core-presets-"));
  roots.push(root);
  return root;
}

const VALID_PACK = {
  manifest: {
    kind: "preset-pack",
    id: "test-moves",
    version: 1,
    presets: ["orbit.json"]
  },
  presets: [
    {
      id: "camera.community-orbit",
      version: 1,
      kind: "camera",
      name: "Community orbit",
      description: "A community camera move",
      author: "Fixture author",
      modes: ["video"],
      prompt: { default: "Orbit around the subject." },
      preview: {
        url: "https://example.com/orbit.mp4",
        poster: "https://example.com/orbit.jpg",
        run: "fixture"
      }
    }
  ]
};

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("preset-catalog", () => {
  it("skips .DS_Store, corrupt JSON, invalid schema, and id-mismatched files in readPresetPacks", () => {
    const store = createStore();
    writeFileSync(join(store, ".DS_Store"), "finder metadata");
    writeFileSync(join(store, "broken.json"), "{ not valid json");
    writeFileSync(join(store, "invalid-schema.json"), JSON.stringify({ manifest: { id: "invalid-schema" }, presets: [] }));
    writeFileSync(join(store, "wrong-name.json"), JSON.stringify(VALID_PACK));
    mkdirSync(join(store, "nested-dir.json"));
    writeFileSync(join(store, "test-moves.json"), JSON.stringify(VALID_PACK));

    const packs = readPresetPacks(store);
    expect(packs.map((pack) => pack.manifest.id)).toEqual(["test-moves"]);

    const catalog = runtimePresetCatalog(store);
    expect(catalog.getPreset("camera.dolly-in")).toBeDefined();
    expect(catalog.getPreset("camera.community-orbit")?.author).toBe("Fixture author");
  });
});
