import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ESLint } from "eslint";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  auditEditorDecoupling,
  compareBaselines,
  loadBaseBaseline,
  mergeScopedBaseline,
  validateBaseline
} from "../audit-editor-decoupling.mjs";
import { applyTextEdits } from "../lib/editor-ast.mjs";

let root;

function write(file, content) {
  const abs = join(root, file);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, typeof content === "string" ? content : JSON.stringify(content, null, 2));
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "decouple-audit-"));
  write("package.json", {
    workspaces: ["web", "packages/ui", "packages/editor-kit", "packages/timeline-editor", "packages/storyboard-editor"]
  });
  write("web/package.json", { name: "nodetool", nodetool: { layer: "F5" } });
  write("web/tsconfig.json", { compilerOptions: { moduleResolution: "bundler" } });
  write("packages/ui/package.json", { name: "@nodetool-ai/ui", nodetool: { layer: "F1" } });
  write("packages/ui/src/ui_primitives/muiReexports.ts", `
    export { Button, Fab, List } from "@mui/material";
    export type { ButtonProps } from "@mui/material";
  `);
  write("packages/editor-kit/package.json", { name: "@nodetool-ai/editor-kit", nodetool: { layer: "F2" } });
  write("packages/timeline-editor/package.json", {
    name: "@nodetool-ai/timeline-editor",
    nodetool: { layer: "F3" },
    exports: {
      ".": { "nodetool-dev": "./src/index.ts", import: "./dist/index.js" }
    }
  });
  write("packages/storyboard-editor/package.json", {
    name: "@nodetool-ai/storyboard-editor",
    nodetool: { layer: "F3" }
  });
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("auditEditorDecoupling", () => {
  it("tracks per-binding MUI/Emotion/sx/DOM/barrel/portal metrics and inherited tsconfigEmotion", () => {
    write("tsconfig.emotion.json", { compilerOptions: { jsxImportSource: "@emotion/react" } });
    write("packages/timeline-editor/tsconfig.json", { extends: "../../tsconfig.emotion.json" });
    write("packages/timeline-editor/src/Panel.tsx", `
      /** @jsxImportSource @emotion/react */
      import { css } from "@emotion/react";
      import { useTheme, type Theme, type SxProps } from "@mui/material/styles";
      import CloseIcon from "@mui/icons-material/Close";
      import type { SvgIconComponent } from "@mui/icons-material";
      import { createPortal } from "react-dom";
      import { Box, Fab } from "@nodetool-ai/ui";
      import type { Theme as LegacyTheme } from "@nodetool-ai/ui/legacy";

      const dynamicStyle: SxProps = { "& .MuiSlider-rail": { opacity: 1 } };
      export function Panel({ active, x }: { active: boolean; x: number }) {
        const theme: Theme | LegacyTheme = useTheme();
        const icon: SvgIconComponent | null = null;
        return createPortal(
          <Box
            css={css({ color: theme.palette.text.primary })}
            sx={{ p: 1, display: "flex" }}
            slotProps={{ paper: { sx: { p: 2 } } }}
            style={{ padding: 8, borderRadius: 4 }}
          >
            <Box
              sx={{ color: active ? "red" : "blue" }}
              paperSx={dynamicStyle}
              style={{ transform: \`translate(\${x}px, 0px)\`, "--nt-delay": "10ms" }}
            />
            <CloseIcon sx={{ fontSize: 16 }} />
            <Fab>{String(Boolean(icon))}</Fab>
          </Box>,
          document.body
        );
      }
    `);

    const report = auditEditorDecoupling(root);
    expect(report.violations).toEqual([]);
    expect(report.baseline.tsconfigEmotion).toEqual(["packages/timeline-editor/tsconfig.json"]);
    expect(report.baseline.files["packages/timeline-editor/src/Panel.tsx"]).toEqual({
      muiCoreBindings: 3,
      muiIconBindings: 2,
      emotionImports: 1,
      emotionPragmas: 1,
      sxStatic: 2,
      sxDynamic: 3,
      muiClassSelectors: 1,
      muiSlotProps: 3,
      rawBarrelImports: 1,
      staticInlineStyles: 1,
      rawPortals: 1,
      legacyUiImports: 1
    });
  });

  it("hard-bans F1-only UI/icon/positioning libraries (including @mui/* and @emotion/* in manifests) in F2 and F3", () => {
    write("packages/editor-kit/package.json", {
      name: "@nodetool-ai/editor-kit",
      nodetool: { layer: "F2" },
      peerDependencies: { "@mui/material": "^7.3.11" }
    });
    write("packages/storyboard-editor/package.json", {
      name: "@nodetool-ai/storyboard-editor",
      nodetool: { layer: "F3" },
      dependencies: { "@emotion/react": "^11.14.0" }
    });
    write("packages/editor-kit/src/bad.ts", 'import { Dialog } from "@base-ui/react"; export { Dialog };');
    write("packages/storyboard-editor/src/badIcon.ts", 'import { Plus } from "lucide-react"; export { Plus };');
    const report = auditEditorDecoupling(root);
    expect(report.violations).toEqual([
      "packages/editor-kit/package.json: F1-only UI/icon/positioning library declared in F2 (@mui/material)",
      "packages/editor-kit/src/bad.ts: F1-only UI/icon/positioning library imported in F2 (1)",
      "packages/storyboard-editor/package.json: F1-only UI/icon/positioning library declared in F3 (@emotion/react)",
      "packages/storyboard-editor/src/badIcon.ts: F1-only UI/icon/positioning library imported in F3 (1)"
    ]);
  });

  it("detects cross-editor-host (static, lazy, root-adapter), creative_canvas host refs, and shim-independent wildcard consumers", () => {
    write("packages/timeline-editor/package.json", {
      name: "@nodetool-ai/timeline-editor",
      nodetool: { layer: "F3" },
      exports: {
        ".": { "nodetool-dev": "./src/index.ts", import: "./dist/index.js" },
        "./stores/*": { "nodetool-dev": "./src/stores/*.ts" }
      }
    });
    write("web/src/editor_host/storyboard/Board.tsx", "export const Board = () => null;");
    write("web/src/editor_host/StoryboardPreview.tsx", 'export * from "./storyboard/Board";');
    write("web/src/editor_host/timeline/View.tsx", `
      import { Board } from "../storyboard/Board";
      import { Board as ViaRoot } from "../StoryboardPreview";
      const lazyBoard = () => import("../storyboard/Board");
      export { Board, ViaRoot, lazyBoard };
    `);
    write("web/src/components/creative_canvas/Strip.tsx", 'import { Board } from "../../editor_host/storyboard/Board"; export { Board };');
    // Zero shims exist under web/src/components/timeline/, yet wildcard refs in tests & benchmarks must still be caught.
    write("web/src/editor_host/timeline/useStore.ts", 'import "@nodetool-ai/timeline-editor/stores/TimelineStore";');
    write("web/src/components/timeline/__tests__/store.test.ts", `
      import "@nodetool-ai/timeline-editor/stores/TimelineStore";
      jest.mock("@nodetool-ai/timeline-editor/stores/TimelineUIStore");
      const actual = jest.requireActual("@nodetool-ai/timeline-editor/stores/TimelinePlaybackStore");
      type T = import("@nodetool-ai/timeline-editor/stores/TimelineStore").State;
      export type { T };
      export { actual };
    `);
    write("web/tests/benchmarks/timeline-bench.mjs", 'import "@nodetool-ai/timeline-editor/stores/TimelineStore";');

    const report = auditEditorDecoupling(root);
    expect(report.violations).toEqual([
      'packages/timeline-editor/package.json: dev-only wildcard export "./stores/*" is forbidden on F3 package @nodetool-ai/timeline-editor'
    ]);
    expect(report.baseline.files["web/src/editor_host/timeline/View.tsx"]).toEqual({ crossEditorHost: 3 });
    expect(report.baseline.files["web/src/components/creative_canvas/Strip.tsx"]).toEqual({ creativeCanvasHostRefs: 1 });
    expect(report.baseline.files["web/src/editor_host/timeline/useStore.ts"]).toEqual({ webOnlyAliasRefs: 1 });
    expect(report.baseline.files["web/src/components/timeline/__tests__/store.test.ts"]).toEqual({ webOnlyAliasRefs: 4 });
    expect(report.baseline.files["web/tests/benchmarks/timeline-bench.mjs"]).toEqual({ webOnlyAliasRefs: 1 });
  });
});

describe("baseline ratchet, B1 transfer, rename-aware moves, and validation", () => {
  it("permits B1 same-file transfer from muiCoreBindings to legacyUiImports when sums do not increase", () => {
    const prev = {
      version: 1,
      files: {
        "packages/sketch-editor/src/A.tsx": { muiCoreBindings: 3 }
      },
      tsconfigEmotion: []
    };
    const transferred = {
      version: 1,
      files: {
        "packages/sketch-editor/src/A.tsx": { muiCoreBindings: 1, legacyUiImports: 2 }
      },
      tsconfigEmotion: []
    };
    expect(compareBaselines(transferred, prev, { checkStale: false })).toEqual([]);

    // Growing legacyUiImports without decreasing muiCoreBindings must fail.
    const inflated = {
      version: 1,
      files: {
        "packages/sketch-editor/src/A.tsx": { muiCoreBindings: 2, legacyUiImports: 2 }
      },
      tsconfigEmotion: []
    };
    expect(compareBaselines(inflated, prev, { checkStale: false })).toEqual([
      "packages/sketch-editor/src/A.tsx: legacyUiImports grew (2 > 0)"
    ]);

    // Adding legacyUiImports on a file with no muiCoreBindings drop must fail.
    const unlisted = {
      version: 1,
      files: {
        "packages/sketch-editor/src/A.tsx": { muiCoreBindings: 1 },
        "packages/sketch-editor/src/B.tsx": { legacyUiImports: 1 }
      },
      tsconfigEmotion: []
    };
    expect(compareBaselines(unlisted, prev, { checkStale: false })).toEqual([
      "packages/sketch-editor/src/B.tsx: legacyUiImports grew (1 > 0)"
    ]);
  });

  it("supports rename-aware move transfers while rejecting brand-new non-moved files and over-budget moves", () => {
    const prev = {
      version: 1,
      files: {
        "web/src/editor_host/timeline/PianoRoll.tsx": { sxStatic: 4, muiCoreBindings: 2 }
      },
      tsconfigEmotion: []
    };
    const movedClean = {
      version: 1,
      files: {
        "packages/timeline-editor/src/PianoRoll.tsx": { sxStatic: 4, muiCoreBindings: 2 }
      },
      tsconfigEmotion: []
    };
    const renames = new Map([
      ["packages/timeline-editor/src/PianoRoll.tsx", "web/src/editor_host/timeline/PianoRoll.tsx"]
    ]);
    expect(compareBaselines(movedClean, prev, { checkStale: false, renames })).toEqual([]);

    // Without rename pairing, a brand-new file in F3 has allowance 0 even when total drops.
    expect(compareBaselines(movedClean, prev, { checkStale: false })).toEqual([
      "packages/timeline-editor/src/PianoRoll.tsx: sxStatic grew (4 > 0)",
      "packages/timeline-editor/src/PianoRoll.tsx: muiCoreBindings grew (2 > 0)"
    ]);

    // Increasing counts during a rename must still fail.
    const movedBloated = {
      version: 1,
      files: {
        "packages/timeline-editor/src/PianoRoll.tsx": { sxStatic: 5, muiCoreBindings: 2 }
      },
      tsconfigEmotion: []
    };
    expect(compareBaselines(movedBloated, prev, { checkStale: false, renames })).toEqual([
      "packages/timeline-editor/src/PianoRoll.tsx: sxStatic grew (5 > 0)"
    ]);
  });

  it("fails on stale baseline entries and invalid baseline schemas", () => {
    const checkedIn = {
      version: 1,
      files: {
        "packages/sketch-editor/src/A.tsx": { sxStatic: 2 },
        "packages/sketch-editor/src/Removed.tsx": { emotionImports: 1 }
      },
      tsconfigEmotion: ["packages/timeline-editor/tsconfig.json"]
    };
    const current = {
      version: 1,
      files: {
        "packages/sketch-editor/src/A.tsx": { sxStatic: 1 }
      },
      tsconfigEmotion: []
    };
    expect(compareBaselines(current, checkedIn, { checkStale: true })).toEqual([
      "stale baseline entry: packages/sketch-editor/src/A.tsx sxStatic (1 < 2)",
      "stale baseline entry: packages/sketch-editor/src/Removed.tsx (no remaining entries)",
      "stale tsconfigEmotion entry: packages/timeline-editor/tsconfig.json"
    ]);

    expect(() => validateBaseline({ version: 2, files: {}, tsconfigEmotion: [] })).toThrow(/version 1/);
    expect(() => validateBaseline({ version: 1, files: { "./bad.ts": { sxStatic: 1 } }, tsconfigEmotion: [] })).toThrow(/unnormalized/);
    expect(() => validateBaseline({ version: 1, files: { "a.ts": { sxStatic: 0 } }, tsconfigEmotion: [] })).toThrow(/positive integer/);
    expect(() => validateBaseline({ version: 1, files: { "a.ts": { bogus: 1 } }, tsconfigEmotion: [] })).toThrow(/unknown dimension/);
  });

  it("merges scoped baseline updates without touching other packages and fails closed on invalid --base", () => {
    const existing = {
      version: 1,
      files: {
        "packages/sketch-editor/src/A.tsx": { sxStatic: 2 },
        "packages/timeline-editor/src/B.tsx": { sxStatic: 3 }
      },
      tsconfigEmotion: ["packages/timeline-editor/tsconfig.json"]
    };
    const fresh = {
      version: 1,
      files: {
        "packages/sketch-editor/src/A.tsx": { sxStatic: 1 },
        "packages/timeline-editor/src/B.tsx": { sxStatic: 99 }
      },
      tsconfigEmotion: []
    };
    expect(mergeScopedBaseline(existing, fresh, "packages/sketch-editor")).toEqual({
      version: 1,
      files: {
        "packages/sketch-editor/src/A.tsx": { sxStatic: 1 },
        "packages/timeline-editor/src/B.tsx": { sxStatic: 3 }
      },
      tsconfigEmotion: ["packages/timeline-editor/tsconfig.json"]
    });

    expect(() => loadBaseBaseline(root, "nonexistent-ref-xyz")).toThrow(/Failed to resolve merge-base/);
  });

  it("applies UTF-16 offset edits cleanly around multi-byte characters and rejects overlaps", () => {
    const src = "// header — box ┌─┐\nimport { A } from '@mui/material';\n";
    const start = src.indexOf("@mui/material");
    const end = start + "@mui/material".length;
    const edited = applyTextEdits(src, [{ start, end, replacement: "@nodetool-ai/ui" }]);
    expect(edited).toBe("// header — box ┌─┐\nimport { A } from '@nodetool-ai/ui';\n");
    expect(() => applyTextEdits(src, [
      { start: 2, end: 8, replacement: "x" },
      { start: 5, end: 10, replacement: "y" }
    ])).toThrow(/Overlapping/);
  });

  it("enforces unbaselined @mui/*, @emotion/*, F1-only, dynamic imports, pragmas, inline styles, sx, and raw MUI in ESLint (W0-19/W0-20/W0-21)", async () => {
    const eslint = new ESLint({
      cwd: resolve("."),
      overrideConfigFile: "eslint.design.editors.config.mjs"
    });
    const [badReport] = await eslint.lintText(`
      /** @jsxImportSource @emotion/react */
      import { useTheme } from "@mui/material/styles";
      import { css } from "@emotion/react";
      import { Dialog } from "@base-ui/react";
      import { Plus } from "lucide-react";
      const lazyUtils = () => import("@mui/utils");
      export const Bad = () => (
        <div style={{ color: "red" }} {...{ sx: (t: unknown) => t }} className=".MuiButton-root">
          {String(Boolean(useTheme) && Boolean(css) && Boolean(Dialog) && Boolean(Plus) && Boolean(lazyUtils))}
        </div>
      );
    `, { filePath: "packages/script-editor/src/UnbaselinedNewFile.tsx" });
    const ruleIds = badReport.messages.filter((m) => m.severity === 2).map((m) => m.ruleId);
    expect(ruleIds.filter((id) => id === "editor-architecture/no-framework-imports")).toHaveLength(5);
    expect(ruleIds).toContain("editor-architecture/no-emotion-pragma");
    expect(ruleIds).toContain("editor-architecture/no-static-inline-style");
    expect(ruleIds).toContain("editor-architecture/no-dynamic-sx");
    expect(ruleIds).toContain("editor-architecture/no-mui-class-selector");

    // Even in a color-token-ignored & framework-baselined file (Model3DEditor.tsx),
    // raw @mui/material Button imports MUST still produce a design-tokens/no-raw-mui error.
    const [rawMuiInModel3d] = await eslint.lintText(`
      import { Button } from "@mui/material";
      export const X = () => <Button />;
    `, { filePath: "packages/model3d-editor/src/Model3DEditor.tsx" });
    expect(rawMuiInModel3d.messages.some((m) => m.ruleId === "design-tokens/no-raw-mui" && m.severity === 2)).toBe(true);

    const [cleanReport] = await eslint.lintText(`
      import { FlexRow, Text } from "@nodetool-ai/ui";
      export const View = () => <FlexRow><Text>ok</Text></FlexRow>;
    `, { filePath: "packages/script-editor/src/CleanNewFile.tsx" });
    expect(cleanReport.messages.filter((m) => m.severity === 2)).toEqual([]);

    // Web editor boundaries ESLint catches relative lazy cross-host, creative_canvas host refs, and dynamic F3 in ui_primitives (W0-21).
    const webEslint = new ESLint({
      cwd: resolve("web"),
      overrideConfigFile: "eslint.design.config.mjs"
    });
    const [lazyCrossHost] = await webEslint.lintText(`
      export const load = () => import("../timeline/TimelineStore");
    `, { filePath: resolve("web/src/editor_host/sketch/CleanNewSketchHost.tsx") });
    expect(lazyCrossHost.messages.some((m) => m.severity === 2 && m.message.includes("sibling editor host"))).toBe(true);

    const [canvasHostRef] = await webEslint.lintText(`
      export const load = () => import("../../editor_host/timeline/TimelineStore");
    `, { filePath: resolve("web/src/components/creative_canvas/CleanNewCanvas.tsx") });
    expect(canvasHostRef.messages.some((m) => m.severity === 2 && m.message.includes("Creative Canvas cannot import"))).toBe(true);

    const [uiPrimDynF3] = await webEslint.lintText(`
      export const load = () => import("@nodetool-ai/timeline-editor");
    `, { filePath: resolve("web/src/components/ui_primitives/CleanNewPrimitive.tsx") });
    expect(uiPrimDynF3.messages.some((m) => m.severity === 2 && m.message.includes("ui_primitives cannot import F3"))).toBe(true);
  });

  it("tracks all @mui/* dynamic imports, spreads, slotProps callbacks, non-nt vars, aliased portals, namespace barrel refs, multi-hop host chains, and uiDtsLeaks (W0-18/19/21/22/24)", () => {
    write("packages/storyboard-editor/src/Tricky.tsx", `
      import * as Ui from "@nodetool-ai/ui";
      import { createPortal as mount } from "react-dom";
      const loadUtils = () => import("@mui/utils");
      export function Tricky() {
        return mount(
          <Ui.Fab
            {...{ sx: (t: unknown) => t }}
            slotProps={{ root: () => ({ sx: (t: unknown) => t }) }}
          >
            <div {...{ style: { color: "red" } }} />
            <div style={{ "--foo": "red" } as React.CSSProperties} />
            <div style={{ "--nt-ok": "red" } as React.CSSProperties} />
            {String(Boolean(loadUtils))}
          </Ui.Fab>,
          document.body
        );
      }
    `);

    // Multi-hop transitive cross-host chain with cycle: sketch/A -> bridge -> again <-> bridge -> timeline/B
    write("web/src/editor_host/timeline/B.ts", "export const B = 1;");
    write("web/src/editor_host/again.ts", 'import "./bridge"; export { B } from "./timeline/B";');
    write("web/src/editor_host/bridge.ts", 'export { B } from "./again";');
    write("web/src/editor_host/sketch/A.ts", 'import { B } from "../bridge"; export { B };');

    // Emitted packages/ui/dist/**/*.d.ts leaks outside legacy (W0-24)
    write("packages/ui/dist/dialogStyles.d.ts", `
      import type { Theme } from "@mui/material/styles";
      import type { SerializedStyles } from "@emotion/react";
      export declare const styles: (t: Theme) => SerializedStyles;
    `);
    write("packages/ui/dist/legacy.d.ts", 'export type { Theme } from "@mui/material/styles";');

    const report = auditEditorDecoupling(root);
    expect(report.baseline.files["packages/storyboard-editor/src/Tricky.tsx"]).toEqual({
      muiCoreBindings: 1,
      sxDynamic: 2,
      muiSlotProps: 1,
      staticInlineStyles: 2,
      rawPortals: 1,
      rawBarrelImports: 1
    });
    expect(report.baseline.files["web/src/editor_host/sketch/A.ts"]).toEqual({
      crossEditorHost: 1
    });
    expect(report.summary.uiDtsBuilt).toBe(true);
    expect(report.summary.uiDtsLeaks).toBe(2);
    expect(report.uiDtsLeakFiles).toEqual({
      "packages/ui/dist/dialogStyles.d.ts": 2
    });
  });

  it("validates --check-baseline/--base before --json output and rejects --bootstrap-baseline overwrite or hard violations (W0-3/W0-4)", () => {
    const baselineFile = join(root, "baseline.json");
    writeFileSync(baselineFile, JSON.stringify({ version: 1, files: {}, tsconfigEmotion: [] }));

    const jsonBadBase = spawnSync(
      process.execPath,
      [
        resolve("scripts/audit-editor-decoupling.mjs"),
        "--root", root,
        "--baseline", baselineFile,
        "--json", "--check-baseline", "--base", "no-such-ref-xyz"
      ],
      { cwd: resolve("."), encoding: "utf8" }
    );
    expect(jsonBadBase.status).toBe(1);
    const parsed = JSON.parse(jsonBadBase.stdout);
    expect(parsed.errors.some((e) => e.includes("Failed to resolve merge-base"))).toBe(true);

    const bootstrapOverwrite = spawnSync(
      process.execPath,
      [
        resolve("scripts/audit-editor-decoupling.mjs"),
        "--root", root,
        "--bootstrap-baseline", "--baseline", baselineFile
      ],
      { cwd: resolve("."), encoding: "utf8" }
    );
    expect(bootstrapOverwrite.status).toBe(1);
    expect(bootstrapOverwrite.stderr).toContain("Refusing to overwrite existing baseline");

    // Hard violation blocks writing a brand-new baseline with --bootstrap-baseline.
    write("packages/storyboard-editor/src/bad.ts", 'import { Plus } from "lucide-react"; export { Plus };');
    const freshBaseline = join(root, "fresh-baseline.json");
    const bootstrapBlocked = spawnSync(
      process.execPath,
      [
        resolve("scripts/audit-editor-decoupling.mjs"),
        "--root", root,
        "--bootstrap-baseline", "--baseline", freshBaseline
      ],
      { cwd: resolve("."), encoding: "utf8" }
    );
    expect(bootstrapBlocked.status).toBe(1);
    expect(bootstrapBlocked.stderr).toContain("F1-only UI/icon/positioning library");
  }, 15000);

  it("catches parenthesized/asserted dynamic imports, shorthand slotProps callbacks, and .js/.mts + template-literal boundary imports (W0-19/W0-20/W0-21/W0-22)", async () => {
    write("packages/storyboard-editor/src/DynamicEscapes.tsx", `
      const root = () => ({ sx: (t: any) => t });
      function paper() { return { sx: { color: "red" } }; }
      export async function load() {
        await import(("@mui/material"));
        await import("@emotion/react" as const);
        return (
          <>
            <Box slotProps={{ root }} />
            <Box slotProps={{ paper }} />
          </>
        );
      }
    `);
    write("packages/storyboard-editor/src/legacy.js", `
      export const load = () => import("@mui/material");
    `);
    write("packages/storyboard-editor/src/typed.mts", `
      export const load = () => import(("@emotion/react" as const));
    `);

    const report = auditEditorDecoupling(root);
    expect(report.baseline.files["packages/storyboard-editor/src/DynamicEscapes.tsx"]).toEqual({
      muiCoreBindings: 1,
      emotionImports: 1,
      sxDynamic: 2,
      muiSlotProps: 2
    });
    expect(report.baseline.files["packages/storyboard-editor/src/legacy.js"]).toEqual({
      muiCoreBindings: 1
    });
    expect(report.baseline.files["packages/storyboard-editor/src/typed.mts"]).toEqual({
      emotionImports: 1
    });

    const { ESLint } = await import("eslint");
    const editorsEslint = new ESLint({
      cwd: resolve("."),
      overrideConfigFile: resolve("eslint.design.editors.config.mjs")
    });
    const [jsRes] = await editorsEslint.lintText(
      'export const x = () => import(("@mui/material" as const));\n',
      { filePath: resolve("packages/storyboard-editor/src/probe-w0-20.js") }
    );
    expect(jsRes.messages.some((m) => m.ruleId === "editor-architecture/no-framework-imports")).toBe(true);

    const [mtsRes] = await editorsEslint.lintText(
      'export const y = () => import(("@emotion/react" as const));\n',
      { filePath: resolve("packages/storyboard-editor/src/probe-w0-20.mts") }
    );
    expect(mtsRes.messages.some((m) => m.ruleId === "editor-architecture/no-framework-imports")).toBe(true);

    const [slotRes] = await editorsEslint.lintText(
      'const root = () => ({ sx: (t: any) => t });\nexport const C = () => <Box slotProps={{ root }} />;\n',
      { filePath: resolve("packages/storyboard-editor/src/probe-w0-22.tsx") }
    );
    expect(slotRes.messages.some((m) => m.ruleId === "editor-architecture/no-dynamic-sx")).toBe(true);

    const webEslint = new ESLint({
      cwd: resolve("web"),
      overrideConfigFile: resolve("web/eslint.design.config.mjs")
    });
    const [crossHostRes] = await webEslint.lintText(
      'export const x = () => import(`../timeline/TimelineStore`);\n',
      { filePath: resolve("web/src/editor_host/sketch/probe-w0-21.ts") }
    );
    expect(crossHostRes.messages.some((m) => m.ruleId === "no-restricted-syntax")).toBe(true);

    const [canvasRes] = await webEslint.lintText(
      'export const x = () => import(`../../editor_host/timeline/TimelineStore`);\n',
      { filePath: resolve("web/src/components/creative_canvas/probe-w0-21.ts") }
    );
    expect(canvasRes.messages.some((m) => m.ruleId === "no-restricted-syntax")).toBe(true);

    const [uiPrimRes] = await webEslint.lintText(
      'export const x = () => import(`@nodetool-ai/timeline-editor`);\n',
      { filePath: resolve("web/src/components/ui_primitives/probe-w0-21.ts") }
    );
    expect(uiPrimRes.messages.some((m) => m.ruleId === "no-restricted-syntax")).toBe(true);
  }, 20000);
});
