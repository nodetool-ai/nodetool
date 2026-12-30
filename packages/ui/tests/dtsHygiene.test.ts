import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, "..");
const distDir = join(pkgRoot, "dist");

describe("@nodetool-ai/ui declaration hygiene", () => {
  it("emits zero @mui or @emotion references across ALL built .d.ts files (including themes.d.ts)", () => {
    const dtsFiles = globSync("**/*.d.ts", { cwd: distDir }).sort();
    expect(dtsFiles.length, "Expected built .d.ts files under packages/ui/dist").toBeGreaterThan(0);
    expect(dtsFiles).toContain("index.d.ts");
    expect(dtsFiles).toContain("themes.d.ts");

    const offenders: string[] = [];
    for (const relPath of dtsFiles) {
      const content = readFileSync(join(distDir, relPath), "utf8");
      if (/@mui\b|@emotion\b/.test(content)) {
        offenders.push(relPath);
      }
    }
    expect(offenders, `Declaration files referencing @mui or @emotion: ${offenders.join(", ")}`).toEqual([]);
  });

  it("removes @nodetool-ai/ui/legacy and all @mui/@emotion peers from package.json", () => {
    expect(existsSync(join(pkgRoot, "src/legacy.ts"))).toBe(false);
    expect(existsSync(join(distDir, "legacy.d.ts"))).toBe(false);

    const pkg = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8")) as {
      exports?: Record<string, unknown>;
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    expect(pkg.exports?.["./legacy"]).toBeUndefined();
    const allDeps = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.peerDependencies ?? {})
    ];
    expect(allDeps.filter((dep) => dep.startsWith("@mui/") || dep.startsWith("@emotion/"))).toEqual([]);
  });
});
