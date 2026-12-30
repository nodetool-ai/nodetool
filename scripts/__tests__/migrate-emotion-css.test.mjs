import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lintCssContent } from "../lint-package-css.mjs";
import { runMigrateEmotionCss } from "../migrate-emotion-css.mjs";
import { loadCanonicalNtVars } from "../migrate-sx.mjs";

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
  root = mkdtempSync(join(tmpdir(), "migrate-emotion-css-"));
  write("package.json", { workspaces: [] });
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("migrate-emotion-css", () => {
  it("converts static css({ ... }) and strips unused @emotion/react import and pragma", () => {
    const file = "web/src/components/StatusPill.tsx";
    write(
      file,
      `/** @jsxImportSource @emotion/react */
import React from "react";
import { css } from "@emotion/react";
import { BORDER_RADIUS, FONT_SIZE_SANS, FONT_WEIGHT, MOTION, SPACING, Z_INDEX, getSpacingPx } from "../ui_primitives";

const pillStyles = css({
  display: "inline-flex",
  alignItems: "center",
  gap: getSpacingPx(SPACING.xs),
  padding: \`\${getSpacingPx(SPACING.micro)} \${getSpacingPx(SPACING.md)}\`,
  borderRadius: BORDER_RADIUS.pill,
  fontSize: FONT_SIZE_SANS.caption,
  fontWeight: FONT_WEIGHT.semibold,
  zIndex: Z_INDEX.raised,
  transition: MOTION.opacity,
  "&:hover": {
    opacity: 0.9
  }
});

export function StatusPill({ label }: { label: string }) {
  return <span css={pillStyles}>{label}</span>;
}
`
    );

    const report = runMigrateEmotionCss({ root, write: true, dirs: ["web/src"] });
    expect(report.summary.syntaxErrors).toBe(0);
    expect(report.summary.idempotencyErrors).toBe(0);
    expect(report.summary.convertedDefinitions).toBe(1);
    expect(report.summary.rewrittenCssAttrs).toBe(1);
    expect(report.summary.strippedPragmas).toBe(1);
    expect(report.summary.fullyConvertedFiles).toBe(1);

    const tsx = read(file);
    expect(tsx).not.toContain("@jsxImportSource @emotion/react");
    expect(tsx).not.toContain("@emotion/react");
    expect(tsx).not.toContain("pillStyles");
    expect(tsx).not.toContain("BORDER_RADIUS");
    expect(tsx).toContain('import "./StatusPill.css";');
    expect(tsx).toMatch(/<span className="nt-web-status-pill-[a-f0-9]+-pill-styles">\{label\}<\/span>/);

    const cssPath = "web/src/components/StatusPill.css";
    expect(existsSync(join(root, cssPath))).toBe(true);
    const css = read(cssPath);
    expect(css).toContain("@layer nt.editors {");
    expect(css).toContain("gap: var(--nt-space-xs);");
    expect(css).toContain("padding: var(--nt-space-micro) var(--nt-space-md);");
    expect(css).toContain("border-radius: var(--nt-radius-pill);");
    expect(css).toContain("font-size: var(--nt-font-size-caption);");
    expect(css).toContain("font-weight: var(--nt-font-weight-semibold);");
    expect(css).toContain("z-index: var(--nt-z-raised);");
    expect(css).toContain("transition: opacity var(--nt-motion-medium) ease;");
    expect(css).toContain("@media (prefers-reduced-motion: reduce) {");
    expect(css).toContain("transition: none;");
    assertOnlyCanonicalNtVars(css);
    expect(lintCssContent(join(root, cssPath), css, { layer: "F3", packageDir: "packages/web" })).toEqual({});

    // Strict idempotency
    const second = runMigrateEmotionCss({ root, write: true, dirs: ["web/src"] });
    expect(second.summary.changedFiles).toBe(0);
    expect(second.summary.writtenCssFiles).toBe(0);
    expect(read(file)).toBe(tsx);
    expect(read(cssPath)).toBe(css);
  });

  it("converts (theme: Theme) => css({ ... }) with palette, c_* tokens, spacing(), breakpoints, useMemo, and cleans up useTheme/Theme", () => {
    const file = "web/src/components/SummaryPanel.tsx";
    write(
      file,
      `/** @jsxImportSource @emotion/react */
import React, { useMemo } from "react";
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import { BORDER_RADIUS, EYEBROW, FONT_SIZE_MONO } from "../ui_primitives";

const panelStyles = (theme: Theme) =>
  css({
    display: "flex",
    flexDirection: "column",
    gap: theme.spacing(2),
    padding: theme.spacing(1, 3),
    backgroundColor: theme.vars.palette.background.paper,
    border: \`1px solid \${theme.vars.palette.divider}\`,
    borderRadius: BORDER_RADIUS.md,
    color: theme.palette.text.primary,
    ".summary-header": {
      ...EYEBROW,
      color: theme.vars.palette.text.secondary,
      backgroundColor: theme.vars.palette.c_overlay_subtle
    },
    ".summary-code": {
      fontFamily: theme.fontFamily2,
      fontSize: FONT_SIZE_MONO.code,
      color: theme.vars.palette.info.main
    },
    "&:hover, &:focus-visible": {
      backgroundColor: theme.vars.palette.action.hover
    },
    [theme.breakpoints.down("md")]: {
      padding: theme.spacing(1)
    }
  });

export function SummaryPanel() {
  const theme = useTheme();
  const styles = useMemo(() => panelStyles(theme), [theme]);
  return (
    <section css={styles} className="summary-root">
      <div className="summary-header">Total</div>
      <code className="summary-code">42</code>
    </section>
  );
}
`
    );

    const report = runMigrateEmotionCss({ root, write: true, files: [file] });
    expect(report.summary.syntaxErrors).toBe(0);
    expect(report.summary.idempotencyErrors).toBe(0);
    expect(report.summary.convertedDefinitions).toBe(1);
    expect(report.summary.rewrittenCssAttrs).toBe(1);
    expect(report.summary.strippedPragmas).toBe(1);

    const tsx = read(file);
    expect(tsx).not.toContain("@jsxImportSource");
    expect(tsx).not.toContain("@emotion/react");
    expect(tsx).not.toContain("useTheme");
    expect(tsx).not.toContain("Theme");
    expect(tsx).not.toContain("useMemo");
    expect(tsx).not.toContain("panelStyles");
    expect(tsx).toContain('import "./SummaryPanel.css";');
    expect(tsx).toMatch(/className="summary-root nt-web-summary-panel-[a-f0-9]+-panel-styles"/);

    const cssPath = "web/src/components/SummaryPanel.css";
    const css = read(cssPath);
    expect(css).toContain("@layer nt.editors {");
    expect(css).toContain("gap: var(--nt-space-md);");
    expect(css).toContain("padding: var(--nt-space-xs) var(--nt-space-lg);");
    expect(css).toContain("background-color: var(--nt-color-surface);");
    expect(css).toContain("border: 1px solid var(--nt-color-divider);");
    expect(css).toContain("border-radius: var(--nt-radius-md);");
    expect(css).toContain("color: var(--nt-color-text);");
    expect(css).toContain("text-transform: uppercase;");
    expect(css).toContain("background-color: var(--nt-color-overlay-subtle);");
    expect(css).toContain("font-family: var(--nt-font-mono);");
    expect(css).toContain("font-size: var(--nt-font-size-label);");
    expect(css).toContain("color: var(--nt-color-info);");
    expect(css).toContain("@media (max-width: 899.95px) {");
    expect(css).toContain("padding: var(--nt-space-xs);");
    assertOnlyCanonicalNtVars(css);
    expect(lintCssContent(join(root, cssPath), css, { layer: "F3", packageDir: "packages/web" })).toEqual({});

    // Idempotency
    const second = runMigrateEmotionCss({ root, write: false, files: [file] });
    expect(second.summary.changedFiles).toBe(0);
  });

  it("converts inline css={css({ ... })}, direct theme call aliases, and array/conditional css={[a, flag && b]}", () => {
    const file = "web/src/components/InlineAndArray.tsx";
    write(
      file,
      `/** @jsxImportSource @emotion/react */
import React from "react";
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";

const baseStyles = (theme: Theme) =>
  css({
    backgroundColor: theme.vars.palette.background.default,
    color: theme.vars.palette.text.primary
  });

const compactStyles = css({
  padding: 4
});

export function InlineAndArray({ compact, cls }: { compact: boolean; cls?: string }) {
  const theme = useTheme();
  const base = baseStyles(theme);
  return (
    <div css={[base, compact && compactStyles]} className={cls}>
      <span css={css({ color: theme.vars.palette.warning.main, fontSize: theme.fontSizeSmall })}>Hi</span>
    </div>
  );
}
`
    );

    const report = runMigrateEmotionCss({ root, write: true, files: [file] });
    expect(report.summary.syntaxErrors).toBe(0);
    expect(report.summary.idempotencyErrors).toBe(0);
    expect(report.summary.convertedDefinitions).toBe(2);
    expect(report.summary.convertedInline).toBe(1);
    expect(report.summary.rewrittenCssAttrs).toBe(2);
    expect(report.summary.strippedPragmas).toBe(1);

    const tsx = read(file);
    expect(tsx).not.toContain("@jsxImportSource");
    expect(tsx).not.toContain("useTheme");
    expect(tsx).toContain("compact && \"nt-web-inline-and-array-");
    expect(tsx).toMatch(/<span className="nt-web-inline-and-array-[a-f0-9]+-inline-1">Hi<\/span>/);

    const cssPath = "web/src/components/InlineAndArray.css";
    const css = read(cssPath);
    expect(css).toContain("background-color: var(--nt-color-bg);");
    expect(css).toContain("padding: var(--nt-space-xs);");
    expect(css).toContain("color: var(--nt-color-warning);");
    expect(css).toContain("font-size: var(--nt-font-size-label);");
    assertOnlyCanonicalNtVars(css);
    expect(lintCssContent(join(root, cssPath), css, { layer: "F3", packageDir: "packages/web" })).toEqual({});
  });

  it("safely skips multi-arg style functions, .Mui* selectors, keyframes, exported styles, and unmapped palette paths while keeping pragma", () => {
    const file = "web/src/components/SkippedCases.tsx";
    write(
      file,
      `/** @jsxImportSource @emotion/react */
import React from "react";
import { css, keyframes } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";

const pulse = keyframes\`
  0% { opacity: 0.4; }
  100% { opacity: 1; }
\`;

export const exportedStyles = css({ display: "flex" });

const multiArgStyles = (theme: Theme, active: boolean) =>
  css({
    color: active ? theme.vars.palette.primary.main : theme.vars.palette.text.secondary
  });

const muiSelectorStyles = css({
  "& .MuiButton-root": { minWidth: 0 }
});

const keyframeStyles = css({
  animation: \`\${pulse} 1s linear infinite\`
});

const unmappedPaletteStyles = (theme: Theme) =>
  css({
    color: theme.vars.palette.grey[400]
  });

const cleanStyles = css({
  display: "flex",
  color: "inherit"
});

export function SkippedCases({ active }: { active: boolean }) {
  const theme = useTheme();
  return (
    <div css={cleanStyles}>
      <span css={multiArgStyles(theme, active)} />
      <span css={muiSelectorStyles} />
      <span css={keyframeStyles} />
      <span css={unmappedPaletteStyles(theme)} />
    </div>
  );
}
`
    );

    const report = runMigrateEmotionCss({ root, write: true, files: [file] });
    expect(report.summary.syntaxErrors).toBe(0);
    expect(report.summary.idempotencyErrors).toBe(0);
    expect(report.summary.convertedDefinitions).toBe(1);
    expect(report.summary.strippedPragmas).toBe(0);
    expect(report.summary.partiallyConvertedFiles).toBe(1);
    expect(report.summary.skipReasons).toEqual({
      "exported-style": 1,
      "multi-arg-style-fn": 1,
      "mui-selector": 1,
      "keyframes-reference": 1,
      "unmapped-theme-palette:grey[400]": 1
    });

    const tsx = read(file);
    // Pragma, css import, and useTheme must remain because skipped Emotion styles still exist
    expect(tsx).toContain("@jsxImportSource @emotion/react");
    expect(tsx).toContain('import { css, keyframes } from "@emotion/react";');
    expect(tsx).toContain("const theme = useTheme();");
    expect(tsx).toContain("export const exportedStyles");
    expect(tsx).toContain("multiArgStyles(theme, active)");
    // Clean style WAS converted
    expect(tsx).not.toContain("const cleanStyles");
    expect(tsx).toMatch(/<div className="nt-web-skipped-cases-[a-f0-9]+-clean-styles">/);

    // Idempotent on second run
    const second = runMigrateEmotionCss({ root, write: false, files: [file] });
    expect(second.summary.changedFiles).toBe(0);
  });
});
