import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, "..");
const distDir = join(pkgRoot, "dist");

const FRAMEWORK_FREE_DTS_FILES = [
  "tokens.d.ts",
  "icons.d.ts",
  "tokenSource.d.ts",
  "withAlpha.d.ts",
  "OverlayStack.d.ts",
  "PortalContainerContext.d.ts",
  "NodeToolThemeContext.d.ts",
  "EditorThemeScope.d.ts",
  "hooks/useBreakpointDown.d.ts",
  "hooks/useColorScheme.d.ts",
  "hooks/useDrawPalette.d.ts"
] as const;

describe("@nodetool-ai/ui declaration hygiene", () => {
  it("emits zero @mui or @emotion references in framework-free .d.ts entry points", () => {
    for (const relPath of FRAMEWORK_FREE_DTS_FILES) {
      const fullPath = join(distDir, relPath);
      expect(existsSync(fullPath), `Missing built declaration ${relPath}`).toBe(true);
      const content = readFileSync(fullPath, "utf8");
      expect(content, `${relPath} must not reference @mui`).not.toMatch(/@mui\b/);
      expect(content, `${relPath} must not reference @emotion`).not.toMatch(/@emotion\b/);
    }
  });

  it("isolates legacy theme/sx compatibility exports to @nodetool-ai/ui/legacy", () => {
    const legacyDts = readFileSync(join(distDir, "legacy.d.ts"), "utf8");
    expect(legacyDts).toContain("useTheme");
    expect(legacyDts).toContain("Theme");
    expect(legacyDts).toContain("SxProps");

    const indexDts = readFileSync(join(distDir, "index.d.ts"), "utf8");
    expect(indexDts).not.toContain("./legacy");
  });
});
