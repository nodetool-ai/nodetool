import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lintCssContent } from "../lint-package-css.mjs";
import { loadCanonicalNtVars, runMigrateSx } from "../migrate-sx.mjs";

let root;

function write(file, content) {
  const full = join(root, file);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content, null, 2));
}

function read(file) {
  return readFileSync(join(root, file), "utf8");
}

function assertOnlyCanonicalNtVars(cssText) {
  const canonical = loadCanonicalNtVars();
  for (const match of cssText.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)) {
    expect(canonical.has(match[1]), `Unexpected CSS var ${match[1]}`).toBe(true);
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "migrate-sx-"));
  write("package.json", { workspaces: ["packages/demo-editor"] });
  write("packages/demo-editor/package.json", {
    name: "@nodetool-ai/demo-editor",
    type: "module",
    nodetool: { layer: "F3" }
  });
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("migrate-sx (Pass 1 & reporting)", () => {
  it("converts static token-only sx on FlexRow, FlexColumn, Stack, and Box into direct primitive props", () => {
    const file = "packages/demo-editor/src/Layout.tsx";
    write(
      file,
      `import { Box, FlexColumn, FlexRow, GAP, PADDING, SPACING, Stack } from "@nodetool-ai/ui";

export function Layout() {
  return (
    <FlexColumn sx={{ gap: GAP.tight, p: PADDING.normal, width: "100%", height: "100%" }}>
      <FlexRow sx={{ alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", px: SPACING.md }}>
        <Stack sx={{ gap: SPACING.xs, width: "100%" }}>
          <Box sx={{ p: SPACING.sm, py: SPACING.xs, width: 120 }} />
        </Stack>
      </FlexRow>
    </FlexColumn>
  );
}
`
    );

    const report = runMigrateSx({ root, write: true });
    expect(report.summary.convertedSx).toBe(4);
    expect(report.summary.reportedSx).toBe(0);
    expect(report.summary.syntaxErrors).toBe(0);
    expect(report.summary.idempotencyErrors).toBe(0);

    const out = read(file);
    expect(out).toContain("<FlexColumn gap={GAP.tight} padding={PADDING.normal} fullWidth fullHeight>");
    expect(out).toContain('<FlexRow align="center" justify="space-between" wrap px={SPACING.md}>');
    expect(out).toContain("<Stack spacing={SPACING.xs} fullWidth>");
    expect(out).toContain("<Box p={SPACING.sm} py={SPACING.xs} width={120} />");
    expect(out).not.toContain("sx={{");

    const second = runMigrateSx({ root, write: false });
    expect(second.summary.changedFiles).toBe(0);
    expect(second.summary.convertedSx).toBe(0);
  });

  it("preserves sx and reports prop conflicts when target semantic prop already exists", () => {
    const file = "packages/demo-editor/src/Conflict.tsx";
    const src = `import { FlexRow, GAP } from "@nodetool-ai/ui";
export function Row() {
  return <FlexRow align="center" sx={{ alignItems: "flex-start", gap: GAP.tight }} />;
}
`;
    write(file, src);

    const report = runMigrateSx({ root, write: true });
    expect(report.summary.convertedSx).toBe(0);
    expect(report.summary.reportedSx).toBe(1);
    expect(report.reported[0].category).toBe("prop-conflict");
    expect(read(file)).toBe(src);
  });

  it("reports palette paths, pseudo-selectors, .Mui* selectors, dynamic callbacks, and repeated patterns with canonical --nt-* candidate CSS", () => {
    const fileA = "packages/demo-editor/src/ComplexA.tsx";
    const fileB = "packages/demo-editor/src/ComplexB.tsx";
    write(
      fileA,
      `import { Box, FlexRow, SPACING } from "@nodetool-ai/ui";
export function ComplexA() {
  return (
    <Box sx={{ bgcolor: "background.paper", borderColor: "divider", px: SPACING.md }}>
      <FlexRow sx={{ "&:hover": { color: "text.primary" } }} />
      <Box sx={{ "& .MuiSlider-rail": { opacity: 0.4 } }} />
      <Box sx={(theme) => ({ color: theme.vars.palette.primary.main })} />
    </Box>
  );
}
`
    );
    write(
      fileB,
      `import { Box, SPACING } from "@nodetool-ai/ui";
export function ComplexB() {
  return <Box sx={{ bgcolor: "background.paper", borderColor: "divider", px: SPACING.md }} />;
}
`
    );

    const report = runMigrateSx({ root, write: false });
    expect(report.summary.convertedSx).toBe(0);
    expect(report.summary.reportedSx).toBe(5);
    expect(report.summary.byCategory).toEqual({
      "palette-path": 2,
      "pseudo-or-media-selector": 1,
      "mui-selector": 1,
      "dynamic-callback": 1
    });
    expect(report.repeatedPatterns).toHaveLength(1);
    expect(report.repeatedPatterns[0].occurrences).toBe(2);

    const paletteItem = report.reported.find((r) => r.category === "palette-path");
    expect(paletteItem.candidateCss).toContain("@layer nt.editors");
    expect(paletteItem.candidateCss).toContain("background-color: var(--nt-color-surface);");
    expect(paletteItem.candidateCss).toContain("border-color: var(--nt-color-divider);");
    expect(paletteItem.candidateCss).toContain("padding-inline: var(--nt-space-md);");
    assertOnlyCanonicalNtVars(paletteItem.candidateCss);
  });

  // W0-13: Semantic prop conflicts & JSX spreads
  it("W0-13: defers semantic prop conflicts and JSX spreads to manual review without rewriting sx", () => {
    const file = "packages/demo-editor/src/SemanticConflicts.tsx";
    const src = `import { FlexColumn, FlexRow, GAP, SPACING, Stack } from "@nodetool-ai/ui";
export function Conflicts(props: Record<string, unknown>) {
  return (
    <div>
      <FlexRow fullWidth sx={{ width: 40 }} />
      <FlexColumn fullHeight sx={{ height: 100 }} />
      <FlexRow padding={2} sx={{ px: SPACING.md }} />
      <FlexRow sx={{ p: SPACING.sm, px: SPACING.md }} />
      <Stack divider={<hr />} sx={{ gap: SPACING.xs }} />
      <FlexRow {...props} sx={{ gap: GAP.tight }} />
    </div>
  );
}
`;
    write(file, src);

    const report = runMigrateSx({ root, write: true });
    expect(report.summary.convertedSx).toBe(0);
    expect(report.summary.reportedSx).toBe(6);
    expect(report.reported.every((r) => r.category === "prop-conflict")).toBe(true);
    expect(read(file)).toBe(src);

    const stackFile = "packages/demo-editor/src/StackSizing.tsx";
    const stackSrc = `import { Stack } from "@nodetool-ai/ui";
export function StackSizing() {
  return (
    <div>
      <Stack sx={{ width: 40 }} />
      <Stack sx={{ height: 40 }} />
      <Stack sx={{ width: "100%" }} />
    </div>
  );
}
`;
    write(stackFile, stackSrc);
    const stackReport = runMigrateSx({ root, write: true, files: [stackFile] });
    expect(stackReport.summary.convertedSx).toBe(1);
    const stackOut = read(stackFile);
    expect(stackOut).toContain("<Stack sx={{ width: 40 }} />");
    expect(stackOut).toContain("<Stack sx={{ height: 40 }} />");
    expect(stackOut).toContain("<Stack fullWidth />");
  });

  // W0-14: Lexical scoping
  it("W0-14: never rewrites shadowed layout primitives or shadowed token roots", () => {
    const file = "packages/demo-editor/src/Shadowed.tsx";
    write(
      file,
      `import { FlexRow, GAP } from "@nodetool-ai/ui";
export function Shadowed({ FlexRow }: { FlexRow: (p: { sx?: unknown }) => null }) {
  return <FlexRow sx={{ gap: GAP.tight }} />;
}
export function ShadowedToken() {
  const GAP = { tight: "12px" };
  return <FlexRow sx={{ gap: GAP.tight }} />;
}
export function Real() {
  return <FlexRow sx={{ gap: GAP.tight }} />;
}
`
    );

    const report = runMigrateSx({ root, write: true });
    expect(report.summary.convertedSx).toBe(1);
    const out = read(file);
    expect(out).toContain("export function Shadowed({ FlexRow }");
    expect(out).toContain("return <FlexRow sx={{ gap: GAP.tight }} />;");
    expect(out).toContain("return <FlexRow gap={GAP.tight} />;");
  });

  // W0-17: Package-unique deterministic class names, property-aware CSS units, recursive nested selectors
  it("W0-17: emits package-unique deterministic class names, property-aware units, and recursive nested selectors inside @media", () => {
    const fileA = "packages/demo-editor/src/a/Card.tsx";
    const fileB = "packages/demo-editor/src/b/Card.tsx";
    write(
      fileA,
      `import { Box } from "@nodetool-ai/ui";
export function CardA() {
  return (
    <Box
      sx={{
        width: 32,
        top: -4,
        zIndex: 10,
        opacity: 0.4,
        flexGrow: 1,
        fontWeight: 500,
        lineHeight: 1.5,
        p: 2,
        "@media (max-width: 600px)": {
          width: 24,
          "&:focus-visible": {
            outline: "2px solid currentColor"
          }
        }
      }}
    />
  );
}
`
    );
    write(
      fileB,
      `import { Box } from "@nodetool-ai/ui";
export function CardB() {
  return <Box sx={{ width: 0.5, height: 1, maxWidth: 0.25, bgcolor: "background.paper" }} />;
}
`
    );

    const report = runMigrateSx({ root, write: false });
    expect(report.reported).toHaveLength(2);
    const itemA = report.reported.find((r) => r.file.endsWith("a/Card.tsx"));
    const itemB = report.reported.find((r) => r.file.endsWith("b/Card.tsx"));

    const classA = itemA.candidateCss.match(/\.nt-demo-[a-z0-9-]+/)?.[0];
    const classB = itemB.candidateCss.match(/\.nt-demo-[a-z0-9-]+/)?.[0];
    expect(classA).toBeTruthy();
    expect(classB).toBeTruthy();
    expect(classA).not.toBe(classB);

    const report2 = runMigrateSx({ root, write: false });
    const classA2 = report2.reported.find((r) => r.file.endsWith("a/Card.tsx")).candidateCss.match(/\.nt-demo-[a-z0-9-]+/)?.[0];
    expect(classA2).toBe(classA);

    expect(itemA.candidateCss).toContain("width: 32px;");
    expect(itemA.candidateCss).toContain("top: -4px;");
    expect(itemA.candidateCss).toContain("padding: var(--nt-space-md);");
    expect(itemA.candidateCss).toContain("z-index: 10;");
    expect(itemA.candidateCss).toContain("opacity: 0.4;");
    expect(itemA.candidateCss).toContain("flex-grow: 1;");
    expect(itemA.candidateCss).toContain("font-weight: 500;");
    expect(itemA.candidateCss).toContain("line-height: 1.5;");
    expect(itemB.candidateCss).toContain("width: 50%;");
    expect(itemB.candidateCss).toContain("height: 100%;");
    expect(itemB.candidateCss).toContain("max-width: 25%;");
    expect(itemB.candidateCss).toContain("background-color: var(--nt-color-surface);");

    expect(itemA.candidateCss).toContain("@media (max-width: 600px) {");
    expect(itemA.candidateCss).toContain("width: 24px;");
    expect(itemA.candidateCss).toContain(`${classA}:focus-visible {`);
    expect(itemA.candidateCss).toContain("outline: 2px solid currentColor;");
  });
});

describe("migrate-sx (--extract-css mode)", () => {
  it("extracts static sx with palette tokens, nested selectors, and motion reduced-motion pairing in web/src/**", () => {
    const file = "web/src/components/PanelCard.tsx";
    write(
      file,
      `import React from "react";
import {
  BORDER_RADIUS,
  Box,
  CONTROL,
  FlexRow,
  FONT_WEIGHT,
  GAP,
  ICON_SIZE,
  MOTION,
  SPACING,
  TYPOGRAPHY,
  Z_INDEX
} from "../ui_primitives";

export function PanelCard({ extraClass }: { extraClass?: string }) {
  return (
    <Box
      sx={{
        bgcolor: "background.paper",
        color: "text.primary",
        border: 1,
        borderColor: "divider",
        borderRadius: BORDER_RADIUS.md,
        p: SPACING.md,
        minHeight: CONTROL.height.md,
        zIndex: Z_INDEX.raised,
        transition: MOTION.background,
        "&:hover": {
          bgcolor: "action.hover",
          color: "primary.main"
        },
        "&:focus-visible": {
          outline: "2px solid var(--nt-color-primary)"
        },
        "& > span": {
          fontWeight: FONT_WEIGHT.semibold,
          color: "text.secondary"
        },
        "&[data-active='true']": {
          bgcolor: "action.selected"
        }
      }}
    >
      <FlexRow sx={{ gap: GAP.tight, alignItems: "center" }}>
        <Box className={extraClass} sx={{ ...TYPOGRAPHY.sans.label, fontSize: ICON_SIZE.sm }} />
      </FlexRow>
    </Box>
  );
}
`
    );

    const report = runMigrateSx({ root, write: true, extractCss: true, dirs: ["web/src"] });
    expect(report.summary.syntaxErrors).toBe(0);
    expect(report.summary.idempotencyErrors).toBe(0);
    expect(report.summary.convertedSx).toBe(1); // FlexRow Pass 1
    expect(report.summary.extractedSx).toBe(2); // outer Box + inner Box
    expect(report.summary.writtenCssFiles).toBe(1);

    const tsx = read(file);
    expect(tsx).toContain('import "./PanelCard.css";');
    expect(tsx).toContain('<FlexRow gap={GAP.tight} align="center">');
    expect(tsx).toContain('className="nt-web-panel-card-');
    expect(tsx).toContain("[extraClass, \"nt-web-panel-card-");
    expect(tsx).not.toContain("sx={{");
    // Unused token imports cleaned up while GAP (still used on FlexRow) is kept
    expect(tsx).toContain("GAP");
    expect(tsx).not.toContain("BORDER_RADIUS");
    expect(tsx).not.toContain("MOTION");

    const cssPath = "web/src/components/PanelCard.css";
    expect(existsSync(join(root, cssPath))).toBe(true);
    const css = read(cssPath);
    expect(css).toContain("@layer nt.editors {");
    expect(css).toContain("background-color: var(--nt-color-surface);");
    expect(css).toContain("color: var(--nt-color-text);");
    expect(css).toContain("border: 1px solid;");
    expect(css).toContain("border-color: var(--nt-color-divider);");
    expect(css).toContain("border-radius: var(--nt-radius-md);");
    expect(css).toContain("padding: var(--nt-space-md);");
    expect(css).toContain("min-height: var(--nt-control-height-md);");
    expect(css).toContain("z-index: var(--nt-z-raised);");
    expect(css).toContain("transition: background-color var(--nt-motion-medium) ease;");
    expect(css).toContain("@media (prefers-reduced-motion: reduce) {");
    expect(css).toContain("transition: none;");
    expect(css).toContain(":hover {");
    expect(css).toContain(":focus-visible {");
    expect(css).toContain(" > span {");
    expect(css).toContain("[data-active='true'] {");

    assertOnlyCanonicalNtVars(css);
    expect(lintCssContent(join(root, cssPath), css, { layer: "F3", packageDir: "packages/web" })).toEqual({});

    // Strict idempotency on second run
    const second = runMigrateSx({ root, write: true, extractCss: true, dirs: ["web/src"] });
    expect(second.summary.changedFiles).toBe(0);
    expect(second.summary.writtenCssFiles).toBe(0);
    expect(read(file)).toBe(tsx);
    expect(read(cssPath)).toBe(css);
  });

  it("extracts MUI system shorthand props on Box and Stack (Pass 3) and preserves canvas intrinsic sizing", () => {
    const file = "web/src/editor_host/Toolbar.tsx";
    write(
      file,
      `import React from "react";
import { Box, Stack } from "@nodetool-ai/ui-mui-compat";

export function Toolbar() {
  return (
    <Box display="flex" alignItems="center" justifyContent="space-between" p={2} px={3} bgcolor="background.default" borderRadius={1} position="relative">
      <Stack gap={1} flexShrink={0} overflow="hidden" sx={{ color: "text.secondary" }} />
      <Box component="canvas" width={640} height={480} p={1} />
    </Box>
  );
}
`
    );

    const report = runMigrateSx({ root, write: true, extractCss: true, dirs: ["web/src/editor_host"] });
    expect(report.summary.syntaxErrors).toBe(0);
    expect(report.summary.idempotencyErrors).toBe(0);
    expect(report.summary.extractedShorthands).toBe(3);
    expect(report.summary.extractedSx).toBe(1);

    const tsx = read(file);
    expect(tsx).toContain('import "./Toolbar.css";');
    expect(tsx).not.toContain('display="flex"');
    expect(tsx).not.toContain('bgcolor="background.default"');
    expect(tsx).not.toContain("flexShrink={0}");
    expect(tsx).not.toContain("sx={{");
    // Intrinsic canvas width/height must NOT be extracted to CSS
    expect(tsx).toContain('component="canvas" width={640} height={480}');

    const css = read("web/src/editor_host/Toolbar.css");
    expect(css).toContain("display: flex;");
    expect(css).toContain("align-items: center;");
    expect(css).toContain("justify-content: space-between;");
    expect(css).toContain("padding: var(--nt-space-md);");
    expect(css).toContain("padding-inline: var(--nt-space-lg);");
    expect(css).toContain("background-color: var(--nt-color-bg);");
    expect(css).toContain("border-radius: var(--nt-radius-sm);");
    expect(css).toContain("position: relative;");
    expect(css).toContain("color: var(--nt-color-text-secondary);");
    expect(lintCssContent(join(root, "web/src/editor_host/Toolbar.css"), css, { layer: "F3", packageDir: "packages/web" })).toEqual({});

    const second = runMigrateSx({ root, write: false, extractCss: true, dirs: ["web/src/editor_host"] });
    expect(second.summary.changedFiles).toBe(0);
  });

  it("supports partial extraction (--partial vs --static-only) and optional geometry style promotion", () => {
    const file = "web/src/components/ResizablePane.tsx";
    const src = `import React from "react";
import { Box } from "@nodetool-ai/ui/editor";

export function ResizablePane({ dynamicWidth, offsetX }: { dynamicWidth: number; offsetX: number }) {
  return (
    <Box
      sx={{
        display: "flex",
        gap: 1,
        bgcolor: "background.paper",
        width: dynamicWidth
      }}
    >
      <Box
        sx={{
          position: "absolute",
          left: offsetX,
          transform: \`translateX(\${offsetX}px)\`
        }}
      />
    </Box>
  );
}
`;
    write(file, src);

    // 1. `--static-only` skips both mixed sx blocks
    const staticOnly = runMigrateSx({ root, write: false, extractCss: true, partial: false, files: [file] });
    expect(staticOnly.summary.changedFiles).toBe(0);
    expect(staticOnly.summary.partiallyExtractedSx).toBe(0);
    expect(staticOnly.summary.reportedSx).toBe(2);

    // 2. `--partial` + `--promote-style` extracts static keys, keeps ambiguous width in sx, promotes left/transform to style
    const partialRes = runMigrateSx({ root, write: true, extractCss: true, partial: true, promoteStyle: true, files: [file] });
    expect(partialRes.summary.syntaxErrors).toBe(0);
    expect(partialRes.summary.idempotencyErrors).toBe(0);
    expect(partialRes.summary.partiallyExtractedSx).toBe(2);

    const tsx = read(file);
    expect(tsx).toContain("sx={{ width: dynamicWidth }}");
    expect(tsx).toContain("style={{ left: offsetX, transform: `translateX(${offsetX}px)` }}");
    expect(tsx).toContain('className="nt-web-resizable-pane-');

    const css = read("web/src/components/ResizablePane.css");
    expect(css).toContain("display: flex;");
    expect(css).toContain("gap: var(--nt-space-xs);");
    expect(css).toContain("background-color: var(--nt-color-surface);");
    expect(css).toContain("position: absolute;");
    expect(lintCssContent(join(root, "web/src/components/ResizablePane.css"), css, { layer: "F3", packageDir: "packages/web" })).toEqual({});

    // Re-running partial mode must be idempotent
    const second = runMigrateSx({ root, write: false, extractCss: true, partial: true, promoteStyle: true, files: [file] });
    expect(second.summary.changedFiles).toBe(0);
  });

  it("merges generated className cleanly into string, template literal, clsx, and array className forms", () => {
    const file = "web/src/components/ClassMerge.tsx";
    write(
      file,
      `import React from "react";
import clsx from "clsx";
import { Box } from "./ui_primitives";

export function ClassMerge({ active }: { active: boolean }) {
  return (
    <div>
      <Box className="existing-a" sx={{ display: "flex" }} />
      <Box className={\`base \${active ? "on" : ""}\`} sx={{ display: "block" }} />
      <Box className={clsx("one", active && "two")} sx={{ display: "grid" }} />
      <Box className={["arr-a", active && "arr-b"].filter(Boolean).join(" ")} sx={{ display: "inline-flex" }} />
    </div>
  );
}
`
    );

    const report = runMigrateSx({ root, write: true, extractCss: true, files: [file] });
    expect(report.summary.syntaxErrors).toBe(0);
    expect(report.summary.idempotencyErrors).toBe(0);
    expect(report.summary.extractedSx).toBe(4);

    const tsx = read(file);
    expect(tsx).toMatch(/className="existing-a nt-web-class-merge-[a-f0-9]+-sx-1"/);
    expect(tsx).toMatch(/className=\{`base \$\{active \? "on" : ""\} nt-web-class-merge-[a-f0-9]+-sx-2`\}/);
    expect(tsx).toMatch(/className=\{clsx\("one", active && "two", "nt-web-class-merge-[a-f0-9]+-sx-3"\)\}/);
    expect(tsx).toMatch(/className=\{\["arr-a", active && "arr-b", "nt-web-class-merge-[a-f0-9]+-sx-4"\]\.filter\(Boolean\)\.join\(" "\)\}/);
  });

  it("skips .Mui* selectors safely and appends cleanly to an existing co-located CSS file", () => {
    const file = "web/src/components/ExistingSheet.tsx";
    const cssFile = "web/src/components/ExistingSheet.css";
    write(
      cssFile,
      `@layer nt.editors {\n  .nt-web-existing-sheet-custom {\n    opacity: 0.9;\n  }\n}\n`
    );
    write(
      file,
      `import React from "react";
import "./ExistingSheet.css";
import { Box } from "./editor_ui";

export function ExistingSheet() {
  return (
    <div>
      <Box sx={{ "& .MuiInputBase-input": { padding: 0 } }} />
      <Box sx={{ display: "flex", color: "#F7F8F8" }} />
    </div>
  );
}
`
    );

    const report = runMigrateSx({ root, write: true, extractCss: true, files: [file] });
    expect(report.summary.syntaxErrors).toBe(0);
    expect(report.summary.idempotencyErrors).toBe(0);
    expect(report.summary.extractedSx).toBe(1);
    expect(report.summary.reportedSx).toBe(1);
    expect(report.reported[0].category).toBe("mui-selector");

    const tsx = read(file);
    // Existing CSS import should not be duplicated
    expect(tsx.match(/import "\.\/ExistingSheet\.css";/g)).toHaveLength(1);
    // .Mui* sx stays untouched
    expect(tsx).toContain("& .MuiInputBase-input");

    const css = read(cssFile);
    expect(css).toContain(".nt-web-existing-sheet-custom");
    // Exact raw hex #F7F8F8 normalized to --nt-color-text
    expect(css).toContain("color: var(--nt-color-text);");
    expect(css).not.toContain("#F7F8F8");
    expect(lintCssContent(join(root, cssFile), css, { layer: "F3", packageDir: "packages/web" })).toEqual({});
  });
});
