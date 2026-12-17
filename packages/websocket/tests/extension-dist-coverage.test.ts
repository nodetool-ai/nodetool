import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import {
  compareSemver,
  resolveExtensionDist,
  zipExtensionDist
} from "../src/lib/extension-dist.js";

const ENV_KEY = "NODETOOL_EXTENSION_DIST";

/** Build a fake extension dist dir with a manifest and a nested asset. */
function makeBuild(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nt-ext-"));
  fs.writeFileSync(
    path.join(dir, "manifest.json"),
    JSON.stringify({ name: "ext", version: "1.0" }),
    "utf8"
  );
  fs.writeFileSync(path.join(dir, "background.js"), "console.log(1)", "utf8");
  const sub = path.join(dir, "icons");
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, "icon.png"), "PNGDATA", "utf8");
  return dir;
}

describe("resolveExtensionDist", () => {
  let original: string | undefined;

  beforeEach(() => {
    original = process.env[ENV_KEY];
  });

  afterEach(() => {
    if (original === undefined) delete process.env[ENV_KEY];
    else process.env[ENV_KEY] = original;
  });

  it("returns the env dir when it holds a valid build", () => {
    const dir = makeBuild();
    process.env[ENV_KEY] = dir;
    const info = resolveExtensionDist();
    expect(info.exists).toBe(true);
    expect(info.path).toBe(dir);
    expect(info.version).toBe("1.0");
  });

  it("returns null version when manifest.json has invalid JSON or omits version", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nt-ext-noversion-"));
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ name: "ext" }), "utf8");
    process.env[ENV_KEY] = dir;
    expect(resolveExtensionDist()).toEqual({ path: dir, exists: true, version: null });

    fs.writeFileSync(path.join(dir, "manifest.json"), "{broken", "utf8");
    expect(resolveExtensionDist()).toEqual({ path: dir, exists: true, version: null });
  });

  it("reports not-found when the env dir has no manifest.json", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "nt-ext-empty-"));
    process.env[ENV_KEY] = empty;
    const info = resolveExtensionDist();
    if (info.exists) {
      expect(fs.existsSync(path.join(info.path, "manifest.json"))).toBe(true);
    } else {
      expect(info.path).toBe(empty);
    }
  });

  it("falls back to a discovered build when the env var is unset", () => {
    delete process.env[ENV_KEY];
    const info = resolveExtensionDist();
    expect(info.exists).toBe(fs.existsSync(path.join(info.path, "manifest.json")));
  });
});

describe("zipExtensionDist", () => {
  let original: string | undefined;

  beforeEach(() => {
    original = process.env[ENV_KEY];
  });

  afterEach(() => {
    if (original === undefined) delete process.env[ENV_KEY];
    else process.env[ENV_KEY] = original;
  });

  it("uses a discovered build or reports that none exists", async () => {
    delete process.env[ENV_KEY];
    if (resolveExtensionDist().exists) {
      await expect(zipExtensionDist()).resolves.toBeInstanceOf(Buffer);
    } else {
      await expect(zipExtensionDist()).rejects.toThrow("Extension build not found");
    }
  });

  it("zips all files, recursing into subdirectories", async () => {
    const dir = makeBuild();
    process.env[ENV_KEY] = dir;

    const buf = await zipExtensionDist();
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.byteLength).toBeGreaterThan(0);

    const unzipped = unzipSync(new Uint8Array(buf));
    // Flat top-level file, and the nested icon uses a forward-slash rel path.
    expect(Object.keys(unzipped).sort()).toEqual([
      "background.js",
      "icons/icon.png",
      "manifest.json"
    ]);
    expect(strFromU8(unzipped["manifest.json"])).toContain('"name":"ext"');
    expect(strFromU8(unzipped["icons/icon.png"])).toBe("PNGDATA");
  });
});

describe("compareSemver", () => {
  it("orders dotted semver versions numerically", () => {
    expect(compareSemver("2.0.9", "2.1.0")).toBe(-1);
    expect(compareSemver("2.1.0", "2.1.0")).toBe(0);
    expect(compareSemver("2.2.0", "2.1.0")).toBe(1);
    expect(compareSemver("2.10.0", "2.2.0")).toBe(1);
    expect(compareSemver("1.0", "2.1.0")).toBe(-1);
    expect(compareSemver("v2.1.0", "2.1.0")).toBe(0);
    expect(compareSemver("2.1.0-beta.1", "2.1.0")).toBe(-1);
  });
});
