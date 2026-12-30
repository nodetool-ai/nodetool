import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMigrateSx } from "../migrate-sx.mjs";

let root;

function write(file, content) {
  const full = join(root, file);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content, null, 2));
}

function read(file) {
  return readFileSync(join(root, file), "utf8");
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

describe("migrate-sx", () => {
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

  it("reports palette paths, pseudo-selectors, .Mui* selectors, dynamic callbacks, and repeated patterns with candidate CSS", () => {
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
    expect(paletteItem.candidateCss).toContain("background-color: var(--nt-color-bg-paper);");
    expect(paletteItem.candidateCss).toContain("border-color: var(--nt-color-divider);");
    expect(paletteItem.candidateCss).toContain("padding-inline: var(--nt-space-md);");
  });

  // W0-13: Semantic prop conflicts (fullWidth vs width, fullHeight vs height, padding vs px, divider vs gap) & JSX spreads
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

    // Stack internal sx sets `width: undefined` when fullWidth is false, so
    // numeric/arbitrary width & height must stay in sx (only width: "100%" -> fullWidth).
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
    const stackReport = runMigrateSx({ root, write: true, filePath: stackFile });
    expect(stackReport.summary.convertedSx).toBe(1);
    const stackOut = read(stackFile);
    expect(stackOut).toContain("<Stack sx={{ width: 40 }} />");
    expect(stackOut).toContain("<Stack sx={{ height: 40 }} />");
    expect(stackOut).toContain("<Stack fullWidth />");
  });

  // W0-14: Lexical scoping prevents rewriting shadowed layout primitives or tokens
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

  // W0-17: Package-unique deterministic class names, property-aware CSS units, and recursive @media/nested selectors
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

    // 1. Deterministic package-unique class names across same-basename files
    const classA = itemA.candidateCss.match(/\.nt-demo-[a-z0-9-]+/)?.[0];
    const classB = itemB.candidateCss.match(/\.nt-demo-[a-z0-9-]+/)?.[0];
    expect(classA).toBeTruthy();
    expect(classB).toBeTruthy();
    expect(classA).not.toBe(classB);

    // Deterministic across runs
    const report2 = runMigrateSx({ root, write: false });
    const classA2 = report2.reported.find((r) => r.file.endsWith("a/Card.tsx")).candidateCss.match(/\.nt-demo-[a-z0-9-]+/)?.[0];
    expect(classA2).toBe(classA);

    // 2. Property-aware units (including MUI System fractional sizing -> %)
    expect(itemA.candidateCss).toContain("width: 32px;");
    expect(itemA.candidateCss).toContain("top: -4px;");
    expect(itemA.candidateCss).toContain("padding: 8px;");
    expect(itemA.candidateCss).toContain("z-index: 10;");
    expect(itemA.candidateCss).toContain("opacity: 0.4;");
    expect(itemA.candidateCss).toContain("flex-grow: 1;");
    expect(itemA.candidateCss).toContain("font-weight: 500;");
    expect(itemA.candidateCss).toContain("line-height: 1.5;");
    expect(itemB.candidateCss).toContain("width: 50%;");
    expect(itemB.candidateCss).toContain("height: 100%;");
    expect(itemB.candidateCss).toContain("max-width: 25%;");

    // 3. Nested &:focus-visible inside @media is preserved recursively
    expect(itemA.candidateCss).toContain("@media (max-width: 600px) {");
    expect(itemA.candidateCss).toContain("width: 24px;");
    expect(itemA.candidateCss).toContain(`${classA}:focus-visible {`);
    expect(itemA.candidateCss).toContain("outline: 2px solid currentColor;");
  });
});
