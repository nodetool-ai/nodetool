import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { EMBEDDED_BLENDER_OPS } from "../src/embedded-ops.js";
import { resolveOpScriptDir } from "../src/runner.js";

async function collectDiskOps(
  root: string,
  dir = root,
  out: Record<string, string> = {}
): Promise<Record<string, string>> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === "tests" || entry.name === "__pycache__") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectDiskOps(root, full, out);
    } else if (entry.isFile() && entry.name.endsWith(".py")) {
      const rel = path.relative(root, full).split(path.sep).join("/");
      out[rel] = await readFile(full, "utf8");
    }
  }
  return out;
}

describe("EMBEDDED_BLENDER_OPS", () => {
  it("matches every runtime Python file in blender_ops/ byte for byte", async () => {
    const onDisk = await collectDiskOps(resolveOpScriptDir());
    expect(Object.keys(EMBEDDED_BLENDER_OPS).sort()).toEqual(
      Object.keys(onDisk).sort()
    );
    for (const [rel, content] of Object.entries(onDisk)) {
      expect(EMBEDDED_BLENDER_OPS[rel]).toBe(content);
    }
  });
});
