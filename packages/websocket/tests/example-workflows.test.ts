import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it, expect } from "vitest";
import { buildExampleWorkflows } from "@nodetool-ai/project-services/example-catalog";
import {
  loadExampleGraph,
  resolveExampleJsonPath,
  defaultExamplePackageName,
  deriveExampleAssetsDir
} from "@nodetool-ai/project-services/example-workflows";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nt-examples-"));
  tempDirs.push(dir);
  return dir;
}

function writeExample(
  dir: string,
  fileName: string,
  data: Record<string, unknown>
): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, fileName), JSON.stringify(data), "utf8");
}

describe("example-workflows", () => {
  it("lists native Comfy examples with their mode and required cloud key", () => {
    const examplesDir = tempDir();
    writeExample(examplesDir, "native.json", {
      name: "Native Comfy",
      run_mode: "comfy",
      graph: { nodes: [{ id: "save", type: "comfy.SaveImage" }], edges: [] }
    });
    expect(buildExampleWorkflows({ examplesDir })).toEqual([
      expect.objectContaining({
        name: "Native Comfy",
        run_mode: "comfy",
        needs: { modelKinds: [], requiredSettings: ["COMFY_API_KEY"] }
      })
    ]);
  });
  it("does not resolve a ref that escapes the examples directory", () => {
    const root = tempDir();
    const examplesDir = path.join(root, "examples", "nodetool-base");
    writeExample(examplesDir, "hello-world.json", { name: "Hello World" });
    writeExample(root, "secret.json", { name: "secret" });
    fs.writeFileSync(path.join(root, "secret"), "{}", "utf8");

    expect(resolveExampleJsonPath(examplesDir, "../../secret")).toBeNull();
    expect(
      resolveExampleJsonPath(examplesDir, path.join(root, "secret"))
    ).toBeNull();
    expect(resolveExampleJsonPath(examplesDir, "..")).toBeNull();
    expect(loadExampleGraph("nodetool-base", "../../secret", { examplesDir }))
      .toBeNull();
  });

  it("resolves examples by filename", () => {
    const root = tempDir();
    const examplesDir = path.join(root, "examples", "nodetool-base");
    writeExample(examplesDir, "hello-world.json", {
      name: "Hello World",
      graph: { nodes: [{ id: "n1" }], edges: [] }
    });

    const resolved = resolveExampleJsonPath(examplesDir, "hello-world");
    expect(resolved).toBe(path.join(examplesDir, "hello-world.json"));
  });

  it("resolves examples by display name", () => {
    const root = tempDir();
    const examplesDir = path.join(root, "examples", "nodetool-base");
    writeExample(examplesDir, "movie_posters.json", {
      name: "Movie Posters",
      graph: { nodes: [{ id: "n1" }], edges: [] }
    });

    const resolved = resolveExampleJsonPath(examplesDir, "Movie Posters");
    expect(resolved).toBe(path.join(examplesDir, "movie_posters.json"));
  });

  it("loads graph data from configured examplesDir", () => {
    const root = tempDir();
    const examplesDir = path.join(root, "examples", "nodetool-base");
    writeExample(examplesDir, "demo.json", {
      name: "Demo",
      graph: {
        nodes: [{ id: "node-1", type: "nodetool.constant.String" }],
        edges: []
      }
    });

    const loaded = loadExampleGraph("nodetool-base", "demo", { examplesDir });
    expect(loaded?.graph).toEqual({
      nodes: [{ id: "node-1", type: "nodetool.constant.String" }],
      edges: []
    });
  });

  it("defaults package name from examplesDir basename", () => {
    const root = tempDir();
    const examplesDir = path.join(root, "examples", "nodetool-base");
    fs.mkdirSync(examplesDir, { recursive: true });
    expect(defaultExamplePackageName({ examplesDir })).toBe("nodetool-base");
  });

  it("falls back to bundled assets when examples are mounted elsewhere", () => {
    const root = tempDir();
    const examplesDir = path.join(root, "workspace", "examples", "nodetool-base");
    const bundledAssets = path.join(root, "bundled", "assets", "nodetool-base");
    fs.mkdirSync(examplesDir, { recursive: true });
    fs.mkdirSync(bundledAssets, { recursive: true });
    writeExample(examplesDir, "demo.json", { name: "Demo" });
    fs.writeFileSync(path.join(bundledAssets, "Demo.jpg"), "fake-jpg", "utf8");

    const resolved = deriveExampleAssetsDir(examplesDir, bundledAssets);
    expect(resolved).toBe(bundledAssets);
    expect(fs.existsSync(path.join(resolved, "Demo.jpg"))).toBe(true);
  });
});
