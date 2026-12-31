import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMigrateMui, verifyTransformedFilesWithTypeScript } from "../migrate-mui-to-ui.mjs";

const scriptPath = resolve(dirname(fileURLToPath(import.meta.url)), "../migrate-mui-to-ui.mjs");

let root;

function write(file, content) {
  const full = join(root, file);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content, null, 2));
}

function read(file) {
  return readFileSync(join(root, file), "utf8");
}

function setupUiFixture({
  withLegacy = true,
  withIcons = true,
  withTokensAlpha = true,
  withHooks = true
} = {}) {
  const uiExports = {
    ".": { "nodetool-dev": "./src/index.ts" },
    "./tokens": { "nodetool-dev": "./src/tokens.ts" }
  };
  if (withLegacy) {
    uiExports["./legacy"] = { "nodetool-dev": "./src/legacy.ts" };
    write(
      "packages/ui/src/legacy.ts",
      `export type Theme = { palette: { divider: string } };
export type SxProps<T = Theme> = Record<string, unknown> | ((theme: T) => Record<string, unknown>);
export function useTheme(): Theme { return { palette: { divider: "#333" } }; }
`
    );
  }
  if (withIcons) {
    uiExports["./icons"] = { "nodetool-dev": "./src/icons.ts" };
    write(
      "packages/ui/src/icons.ts",
      `export type IconSize = "xs" | "sm" | "md" | "lg";
export type IconProps = { size?: IconSize; className?: string; sx?: Record<string, unknown> };
export type IconComponent = (props: IconProps) => null;
export const AddOutlinedIcon: IconComponent = () => null;
export const CloseIcon: IconComponent = () => null;
export const RestartAltIcon: IconComponent = () => null;
`
    );
  }
  write(
    "packages/ui/src/index.ts",
    `export type SvgIconProps = { fontSize?: string };
${withHooks ? `export function useColorScheme(): { mode: "dark" | "light" } { return { mode: "dark" }; }
export function useBreakpointDown(_bp: "sm" | "md" | "lg"): boolean { return false; }
` : ""}export const ICON_SIZE = { xs: 14, sm: 16, md: 18, lg: 20 } as const;
`
  );
  write(
    "packages/ui/src/tokens.ts",
    `${withTokensAlpha ? `export function withAlpha(color: string, opacity: number): string { return color + opacity; }\n` : ""}export const SPACING = { xs: 1, sm: 1.5, md: 2 } as const;
`
  );
  write("packages/ui/package.json", {
    name: "@nodetool-ai/ui",
    type: "module",
    nodetool: { layer: "F1" },
    exports: uiExports
  });
  write("packages/ui/tsconfig.json", {
    compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "bundler", strict: true }
  });
  write(
    "node_modules/react/jsx-runtime.d.ts",
    `export namespace JSX {
  export interface IntrinsicElements {
    div: { id?: string; className?: string; children?: unknown };
    span: { children?: unknown };
  }
}
export function jsx(type: unknown, props: unknown): unknown;
export function jsxs(type: unknown, props: unknown): unknown;
`
  );
  write(
    "node_modules/@emotion/react/jsx-runtime.d.ts",
    `export namespace JSX {
  export interface IntrinsicElements {
    div: { id?: string; className?: string; css?: unknown; children?: unknown };
    span: { css?: unknown; children?: unknown };
  }
}
export function jsx(type: unknown, props: unknown): unknown;
export function jsxs(type: unknown, props: unknown): unknown;
`
  );
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "migrate-mui-"));
  write("package.json", {
    workspaces: ["packages/ui", "packages/demo-editor"]
  });
  write("packages/demo-editor/package.json", {
    name: "@nodetool-ai/demo-editor",
    type: "module",
    nodetool: { layer: "F3" },
    exports: { ".": { "nodetool-dev": "./src/index.ts" } }
  });
  write("packages/demo-editor/tsconfig.json", {
    compilerOptions: {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "bundler",
      jsx: "react-jsx",
      strict: true
    }
  });
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("migrate-mui-to-ui", () => {
  it("splits mixed declarations per binding, preserves comments and UTF-16 offsets, and preserves verbatimModuleSyntax", () => {
    setupUiFixture();
    const target = "packages/demo-editor/src/Mixed.ts";
    write(
      target,
      `// Header comment — em dash & box drawing ─── kept intact
import { alpha, useTheme, useColorScheme, type Theme, type SxProps } from "@mui/material/styles";
import type { SvgIconProps } from "@mui/material/SvgIcon";

export const note = "em — dash";
export type Props = { sx?: SxProps<Theme>; icon?: SvgIconProps };
export function useDemo() {
  const theme = useTheme();
  const scheme = useColorScheme();
  return alpha(theme.palette.divider, scheme.mode === "dark" ? 0.5 : 0.2);
}
`
    );

    const report = runMigrateMui({ root, write: true });
    expect(report.summary.failedClosed).toBe(false);
    expect(report.summary.ready).toBe(true);
    expect(report.summary.writtenFiles).toBe(1);
    expect(report.summary.syntaxErrors).toBe(0);
    expect(report.summary.idempotencyErrors).toBe(0);

    const out = read(target);
    expect(out).toContain("// Header comment — em dash & box drawing ─── kept intact");
    expect(out).toContain('import { withAlpha as alpha } from "@nodetool-ai/ui/tokens";');
    expect(out).toContain('import { useTheme, type Theme, type SxProps } from "@nodetool-ai/ui/legacy";');
    expect(out).toContain('import { useColorScheme } from "@nodetool-ai/ui";');
    expect(out).toContain('import type { SvgIconProps } from "@nodetool-ai/ui";');
    expect(out).not.toContain("@mui/");

    // Second dry-run must produce 0 edits (idempotency)
    const second = runMigrateMui({ root, write: false });
    expect(second.summary.changedFiles).toBe(0);
    expect(second.summary.appliedEdits).toBe(0);
  });

  it("rewrites default and named icon imports, icon type imports, and safe ICON_SIZE sx props", () => {
    setupUiFixture();
    const target = "packages/demo-editor/src/Toolbar.tsx";
    write(
      target,
      `import AddIcon from "@mui/icons-material/AddOutlined";
import CloseIcon from "@mui/icons-material/Close";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import type { SvgIconComponent } from "@mui/icons-material";
import { ICON_SIZE } from "@nodetool-ai/ui";

export type IconRef = SvgIconComponent;
export function Toolbar() {
  return (
    <div>
      <AddIcon sx={{ fontSize: ICON_SIZE.sm }} />
      <CloseIcon sx={{ fontSize: ICON_SIZE.md, color: "text.secondary" }} />
      <RestartAltIcon sx={{ fontSize: ICON_SIZE.xs }} />
    </div>
  );
}
`
    );

    const report = runMigrateMui({ root, write: true });
    expect(report.summary.writtenFiles).toBe(1);
    const out = read(target);
    expect(out).toContain(
      'import { AddOutlinedIcon as AddIcon, CloseIcon, RestartAltIcon, type IconComponent as SvgIconComponent } from "@nodetool-ai/ui/icons";'
    );
    expect(out).toContain('<AddIcon size="sm" />');
    expect(out).toContain('<RestartAltIcon size="xs" />');
    expect(out).toContain('<CloseIcon sx={{ fontSize: ICON_SIZE.md, color: "text.secondary" }} />');
    expect(report.manualReview.some((m) => m.imported === "CloseIcon")).toBe(true);
  });

  it("fails closed when target entry does not export a required symbol", () => {
    setupUiFixture({ withLegacy: false, withIcons: false });
    const target = "packages/demo-editor/src/Blocked.tsx";
    const original = `import type { Theme } from "@mui/material/styles";
import AddIcon from "@mui/icons-material/AddOutlined";
export type T = Theme;
export const el = AddIcon;
`;
    write(target, original);

    const report = runMigrateMui({ root, write: true });
    expect(report.summary.failedClosed).toBe(true);
    expect(report.summary.ready).toBe(false);
    expect(report.summary.writtenFiles).toBe(0);
    expect(report.blockedBindings).toHaveLength(2);
    expect(report.blockedBindings.map((b) => `${b.targetModule}::${b.targetSymbol}`).sort()).toEqual([
      "@nodetool-ai/ui/icons::AddOutlinedIcon",
      "@nodetool-ai/ui/legacy::Theme"
    ]);
    expect(read(target)).toBe(original);
  });

  it("removes dead @jsxImportSource pragmas while preserving active pragmas with css={} or @emotion imports", () => {
    setupUiFixture();
    const deadFile = "packages/demo-editor/src/DeadPragma.tsx";
    const liveCssFile = "packages/demo-editor/src/LiveCssPragma.tsx";
    const liveImportFile = "packages/demo-editor/src/LiveImportPragma.tsx";

    write(
      deadFile,
      `/** @jsxImportSource @emotion/react */
export function Dead() {
  return <div className="ok" />;
}
`
    );
    write(
      liveCssFile,
      `/** @jsxImportSource @emotion/react */
import { styles } from "./other";
export function LiveCss() {
  return <div css={styles} />;
}
`
    );
    write(
      liveImportFile,
      `/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
export const box = css({ display: "flex" });
`
    );

    const report = runMigrateMui({ root, write: true });
    expect(report.summary.writtenFiles).toBe(1);
    expect(read(deadFile)).not.toContain("@jsxImportSource");
    expect(read(liveCssFile)).toContain("@jsxImportSource @emotion/react");
    expect(read(liveImportFile)).toContain("@jsxImportSource @emotion/react");
    expect(report.manualReview.filter((m) => m.imported === "@jsxImportSource")).toHaveLength(2);
  });

  it("rewrites safe useMediaQuery(theme.breakpoints.down(...)) calls and flags arbitrary queries", () => {
    setupUiFixture();
    const safeFile = "packages/demo-editor/src/SafeBp.ts";
    const complexFile = "packages/demo-editor/src/ComplexBp.ts";

    write(
      safeFile,
      `import { useMediaQuery } from "@mui/material";
import { useTheme } from "@mui/material/styles";
export function useIsMobile() {
  const theme = useTheme();
  return useMediaQuery(theme.breakpoints.down("md"));
}
`
    );
    write(
      complexFile,
      `import { useMediaQuery } from "@mui/material";
export function useCoarse() {
  return useMediaQuery("(pointer: coarse)");
}
`
    );

    const report = runMigrateMui({ root, write: true });
    expect(report.summary.writtenFiles).toBe(1);
    const safeOut = read(safeFile);
    expect(safeOut).toContain('import { useBreakpointDown } from "@nodetool-ai/ui";');
    expect(safeOut).toContain('return useBreakpointDown("md");');
    expect(read(complexFile)).toContain('import { useMediaQuery } from "@mui/material";');
    expect(report.manualReview.some((m) => m.file.endsWith("ComplexBp.ts") && m.imported === "useMediaQuery")).toBe(
      true
    );
  });

  it("merges rewritten icon imports into an existing @nodetool-ai/ui/icons import and respects --only filters", () => {
    setupUiFixture();
    const target = "packages/demo-editor/src/MergeIcons.tsx";
    write(
      target,
      `/** @jsxImportSource @emotion/react */
import { CloseIcon } from "@nodetool-ai/ui/icons";
import AddIcon from "@mui/icons-material/AddOutlined";

export const Pair = () => [CloseIcon, AddIcon];
`
    );

    const onlyPragmas = runMigrateMui({ root, write: true, only: "pragmas" });
    expect(onlyPragmas.summary.writtenFiles).toBe(1);
    expect(read(target)).not.toContain("@jsxImportSource");
    expect(read(target)).toContain("@mui/icons-material/AddOutlined");

    const iconsPass = runMigrateMui({ root, write: true, only: "icons" });
    expect(iconsPass.summary.writtenFiles).toBe(1);
    const out = read(target);
    expect(out).toContain('import { CloseIcon, AddOutlinedIcon as AddIcon } from "@nodetool-ai/ui/icons";');
    expect(out).not.toContain("@mui/icons-material");
  });

  // W0-12: Spread css prop detection + standard React JSX verification
  it("W0-12: retains @jsxImportSource on non-literal or narrowed spreads carrying runtime css, removes on closed object-literal spreads, and verifies under standard React JSX", () => {
    setupUiFixture();
    const typedCssSpread = "packages/demo-editor/src/TypedCssSpread.tsx";
    const unresolvedSpread = "packages/demo-editor/src/UnresolvedSpread.tsx";
    const narrowedSpread = "packages/demo-editor/src/NarrowedSpread.tsx";
    const closedLiteralSpread = "packages/demo-editor/src/ClosedLiteralSpread.tsx";

    write(
      typedCssSpread,
      `/** @jsxImportSource @emotion/react */
export function WithCss(props: { id: string; css: { color: string } }) {
  return <div {...props} />;
}
`
    );
    write(
      unresolvedSpread,
      `/** @jsxImportSource @emotion/react */
export function WithUnknown(props: Record<string, unknown>) {
  return <div {...props} />;
}
`
    );
    write(
      narrowedSpread,
      `/** @jsxImportSource @emotion/react */
export function NarrowedSpread() {
  const raw = { id: "el", css: { color: "red" } };
  const p: { id: string } = raw;
  return <div {...p} />;
}
`
    );
    write(
      closedLiteralSpread,
      `/** @jsxImportSource @emotion/react */
export function SafeLiteralSpread() {
  return <div {...{ id: "a", className: "b" }} />;
}
`
    );

    const report = runMigrateMui({ root, write: true });
    expect(report.summary.writtenFiles).toBe(1);
    expect(read(typedCssSpread)).toContain("@jsxImportSource @emotion/react");
    expect(read(unresolvedSpread)).toContain("@jsxImportSource @emotion/react");
    expect(read(narrowedSpread)).toContain("@jsxImportSource @emotion/react");
    expect(read(closedLiteralSpread)).not.toContain("@jsxImportSource");

    // Verify semantic verifier enforces jsxImportSource: "react" even if tsconfig has "@emotion/react"
    write("packages/demo-editor/tsconfig.json", {
      compilerOptions: {
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "bundler",
        jsx: "react-jsx",
        jsxImportSource: "@emotion/react",
        strict: true
      }
    });
    write(
      "packages/demo-editor/node_modules/@emotion/react/jsx-runtime.d.ts",
      `export namespace JSX {
  export interface IntrinsicElements {
    div: { id?: string; css?: { color: string } };
  }
}
export function jsx(type: unknown, props: unknown): unknown;
export function jsxs(type: unknown, props: unknown): unknown;
`
    );
    write(
      "packages/demo-editor/node_modules/react/jsx-runtime.d.ts",
      `export namespace JSX {
  export interface IntrinsicElements {
    div: { id?: string };
  }
}
export function jsx(type: unknown, props: unknown): unknown;
export function jsxs(type: unknown, props: unknown): unknown;
`
    );

    const fileAbs = join(root, "packages/demo-editor/src/CheckJsx.tsx");
    const orig = `/** @jsxImportSource @emotion/react */
export function C() {
  return <div css={{ color: "red" }} />;
}
`;
    const broken = `export function C() {
  return <div css={{ color: "red" }} />;
}
`;
    write("packages/demo-editor/src/CheckJsx.tsx", orig);
    const regs = verifyTransformedFilesWithTypeScript(
      root,
      "packages/demo-editor",
      new Map([[fileAbs, { originalText: orig, nextText: broken, edits: [{ start: 0, end: 39, replacement: "" }] }]])
    );
    expect(regs.some((r) => r.code === 2322 && r.message.includes("css"))).toBe(true);
  });

  // W0-14: Lexical scoping prevents rewriting shadowed icon & hook parameters
  it("W0-14: never rewrites lexically shadowed Add icon or useMediaQuery parameters", () => {
    setupUiFixture();
    const target = "packages/demo-editor/src/Shadowed.tsx";
    write(
      target,
      `import Add from "@mui/icons-material/AddOutlined";
import { useMediaQuery } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import { ICON_SIZE } from "@nodetool-ai/ui";

export function ShadowedParams({ Add, useMediaQuery }: { Add: (p: { sx?: unknown }) => null; useMediaQuery: (q: string) => boolean }) {
  const ok = useMediaQuery("(min-width: 600px)");
  return ok ? <Add sx={{ fontSize: ICON_SIZE.sm }} /> : null;
}

export function RealUses() {
  const theme = useTheme();
  const small = useMediaQuery(theme.breakpoints.down("sm"));
  return small ? <Add sx={{ fontSize: ICON_SIZE.sm }} /> : null;
}
`
    );

    const report = runMigrateMui({ root, write: true });
    expect(report.summary.writtenFiles).toBe(1);
    const out = read(target);
    // Shadowed usages remain completely untouched
    expect(out).toContain('const ok = useMediaQuery("(min-width: 600px)");');
    expect(out).toContain("return ok ? <Add sx={{ fontSize: ICON_SIZE.sm }} /> : null;");
    // Unshadowed usages ARE rewritten
    expect(out).toContain('const small = useBreakpointDown("sm");');
    expect(out).toContain('return small ? <Add size="sm" /> : null;');
  });

  // W0-15: Multiplicity and mapped source span diagnostic comparison
  it("W0-15: catches a second identical TS2322 introduced alongside an existing identical TS2322", () => {
    setupUiFixture();
    const fileAbs = join(root, "packages/demo-editor/src/MultiDiag.ts");
    const orig = `export const existing: number = "oops";
export const okValue: number = 1;
`;
    const next = `export const existing: number = "oops";
export const okValue: number = "oops";
`;
    write("packages/demo-editor/src/MultiDiag.ts", orig);

    const editStart = orig.indexOf("1;");
    const regs = verifyTransformedFilesWithTypeScript(
      root,
      "packages/demo-editor",
      new Map([[fileAbs, { originalText: orig, nextText: next, edits: [{ start: editStart, end: editStart + 1, replacement: '"oops"' }] }]])
    );
    expect(regs).toHaveLength(1);
    expect(regs[0].code).toBe(2322);
    expect(regs[0].line).toBe(2);
  });

  // W0-16: Fail preflight on missing glyphs in ALL modes & forbid --skip-typecheck with --write
  it("W0-16: fails preflight in --dry-run when target glyphs are missing and forbids --write --skip-typecheck", () => {
    setupUiFixture({ withIcons: false });
    const target = "packages/demo-editor/src/MissingIcon.tsx";
    write(
      target,
      `import AddIcon from "@mui/icons-material/AddOutlined";
export const el = AddIcon;
`
    );

    // Programmatic dry-run reports ready: false & failedClosed: true
    const dryReport = runMigrateMui({ root, write: false, only: "icons" });
    expect(dryReport.summary.ready).toBe(false);
    expect(dryReport.summary.failedClosed).toBe(true);
    expect(dryReport.blockedBindings).toHaveLength(1);

    // CLI `--dry-run --only icons` exits non-zero when glyphs are missing
    const dryCli = spawnSync(
      process.execPath,
      [scriptPath, "--dry-run", "--only", "icons", "--root", root],
      { encoding: "utf8" }
    );
    expect(dryCli.status).toBe(1);

    // Programmatic API forbids write: true + verifyTypes: false
    expect(() => runMigrateMui({ root, write: true, verifyTypes: false })).toThrow(/--skip-typecheck/);

    // CLI forbids `--write --skip-typecheck`
    const skipCli = spawnSync(
      process.execPath,
      [scriptPath, "--write", "--skip-typecheck", "--root", root],
      { encoding: "utf8" }
    );
    expect(skipCli.status).toBe(1);
    expect(skipCli.stderr).toContain("--skip-typecheck");
  });
});
