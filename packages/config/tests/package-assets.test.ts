/**
 * Tests for the guarded package-asset accessor.
 *
 * The resolver is the single choke point between two file layouts (dev
 * package resolution vs the flattened Electron bundle). What must hold:
 * unregistered refs fail loudly with the fix in the message, the
 * importer-relative fallback finds staged files, and failures name both
 * attempted locations.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  loadPackageAssetJson,
  loadPackageAssetBytes,
  registerPackageAssetJson,
  resolvePackageAssetPath,
  getPackageAssetResolutions
} from "../src/package-assets.js";
import {
  PACKAGE_RUNTIME_ASSETS,
  findPackageAsset
} from "../src/package-asset-registry.js";

describe("package asset registry", () => {
  it("has unique basenames — the packaged layout is flat", () => {
    const basenames = PACKAGE_RUNTIME_ASSETS.map((a) =>
      a.path.split("/").pop()
    );
    expect(new Set(basenames).size).toBe(basenames.length);
  });

  it("finds entries by exact pkg and path", () => {
    expect(
      findPackageAsset("@nodetool-ai/kie-nodes", "kie-manifest.json")
    ).toBeDefined();
    expect(
      findPackageAsset("@nodetool-ai/kie-nodes", "other.json")
    ).toBeUndefined();
  });
});

describe("resolvePackageAssetPath", () => {
  let tempDir: string;
  let importerUrl: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "nodetool-package-assets-"));
    // Simulates the packaged layout: the importing module and the staged
    // asset sit in the same flat directory.
    writeFileSync(join(tempDir, "importer.mjs"), "");
    importerUrl = pathToFileURL(join(tempDir, "importer.mjs")).href;
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("rejects unregistered assets with the registration fix", () => {
    expect(() =>
      resolvePackageAssetPath(
        { pkg: "@nodetool-ai/unknown", path: "unknown-manifest.json" },
        importerUrl
      )
    ).toThrow(/PACKAGE_RUNTIME_ASSETS/);
  });

  it("resolves a staged file next to the importer (flattened layout)", () => {
    const registry = [
      { pkg: "@nodetool-ai/fake", path: "sub/fake-manifest.json" }
    ];
    writeFileSync(join(tempDir, "fake-manifest.json"), '[{"id": 1}]');

    const resolved = resolvePackageAssetPath(
      { pkg: "@nodetool-ai/fake", path: "sub/fake-manifest.json" },
      importerUrl,
      registry
    );
    expect(resolved).toBe(join(tempDir, "fake-manifest.json"));
  });

  it("throws with both attempted locations when the file is nowhere", () => {
    const registry = [{ pkg: "@nodetool-ai/fake", path: "gone-manifest.json" }];
    expect(() =>
      resolvePackageAssetPath(
        { pkg: "@nodetool-ai/fake", path: "gone-manifest.json" },
        importerUrl,
        registry
      )
    ).toThrow(/@nodetool-ai\/fake\/gone-manifest\.json.*gone-manifest\.json/s);
  });

  it("records resolution outcomes for diagnostics", () => {
    const registry = [
      { pkg: "@nodetool-ai/fake", path: "diag-manifest.json" }
    ];
    writeFileSync(join(tempDir, "diag-manifest.json"), "[]");
    resolvePackageAssetPath(
      { pkg: "@nodetool-ai/fake", path: "diag-manifest.json" },
      importerUrl,
      registry
    );
    const entry = getPackageAssetResolutions().find(
      (r) => r.path === "diag-manifest.json"
    );
    expect(entry?.via).toBe("importer");
    expect(entry?.resolvedPath).toBe(join(tempDir, "diag-manifest.json"));
  });
});

describe("loadPackageAssetJson", () => {
  let tempDir: string;
  let importerUrl: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "nodetool-package-assets-"));
    writeFileSync(join(tempDir, "importer.mjs"), "");
    importerUrl = pathToFileURL(join(tempDir, "importer.mjs")).href;
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("loads and parses a staged JSON asset", () => {
    const registry = [
      { pkg: "@nodetool-ai/fake", path: "json-manifest.json" }
    ];
    writeFileSync(
      join(tempDir, "json-manifest.json"),
      '[{"endpointId": "a/b"}]'
    );
    const data = loadPackageAssetJson<{ endpointId: string }[]>(
      { pkg: "@nodetool-ai/fake", path: "json-manifest.json" },
      importerUrl,
      registry
    );
    expect(data).toEqual([{ endpointId: "a/b" }]);
  });

  it("returns registered embedded JSON assets without touching the filesystem", () => {
    const ref = { pkg: "@nodetool-ai/fake", path: "embedded-manifest.json" };
    const registry = [ref];
    const payload = [{ modelId: "fake/model-1" }];
    registerPackageAssetJson(ref, payload, registry);
    expect(loadPackageAssetJson(ref, "file:///nonexistent/bundle.mjs", registry)).toEqual(payload);
    expect(
      getPackageAssetResolutions().find((r) => r.path === "embedded-manifest.json")?.via
    ).toBe("embedded");
    expect(() => registerPackageAssetJson(ref, payload, [])).toThrow("not registered");
  });
});


describe("loadPackageAssetBytes", () => {
  it("reads binary bytes in the flattened layout without text conversion", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "nodetool-binary-assets-"));
    try {
      const importerUrl = pathToFileURL(join(tempDir, "server.mjs")).href;
      const ref = { pkg: "@nodetool-ai/fake", path: "data/nodes.ndjson.gz" };
      const bytes = new Uint8Array([0, 31, 139, 128, 255]);
      writeFileSync(join(tempDir, "nodes.ndjson.gz"), bytes);
      expect([...loadPackageAssetBytes(ref, importerUrl, [ref])]).toEqual([...bytes]);
      expect(() => loadPackageAssetBytes(ref, importerUrl, [])).toThrow("not registered");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

it("reports an unstaged optional native capability without claiming packaging failed", () => {
  const root = mkdtempSync(join(tmpdir(), "native-optional-asset-"));
  try {
    const ref = { pkg: "@nodetool-ai/fake-native", path: "absent-native-worker" };
    expect(() => resolvePackageAssetPath(ref, pathToFileURL(join(root, "server.mjs")).href,
      [{ ...ref, optional: true }])).toThrow("Optional native capability");
    expect(getPackageAssetResolutions()).toContainEqual(expect.objectContaining({ ...ref, resolvedPath: null }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
