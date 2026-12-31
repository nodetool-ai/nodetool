/**
 * @jest-environment node
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  TOKEN_MOTION,
  TOKEN_SPACING_PX
} from "@nodetool-ai/ui/tokens";

const stylesDir = join(__dirname, "..");
const webRoot = join(__dirname, "../../..");

const listCssFiles = (dir: string): string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listCssFiles(full));
    } else if (entry.name.endsWith(".css")) {
      out.push(full);
    }
  }
  return out;
};

const extractLayerBlocks = (css: string, layerName: string): string[] => {
  const blocks: string[] = [];
  const pattern = new RegExp(`@layer\\s+${layerName.replace(".", "\\.")}\\s*\\{`, "g");
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(css)) !== null) {
    let i = match.index + match[0].length;
    let depth = 1;
    const start = i;
    while (i < css.length && depth > 0) {
      if (css[i] === "{") depth += 1;
      else if (css[i] === "}") depth -= 1;
      i += 1;
    }
    blocks.push(css.slice(start, i - 1));
  }
  return blocks;
};

const CANONICAL_LAYER_ORDER =
  "@layer reset, vendor, app, mui, nt.tokens, nt.stage, nt.components, nt.editors, nt.overrides;";

const HTML_ENTRYPOINTS = [
  "index.html",
  "graph.html",
  "e2e-runner.html",
  "node-editor-embed.html",
  "timeline-embed.html",
  "app-preview.html",
  "visual-compare.html",
  "parity.html",
  "demo.html",
  "perf-sketch.html",
  "perf-realtime.html",
  "daw-lab.html"
] as const;

const BOOTSTRAP_TS_ENTRYPOINTS = [
  "src/index.tsx",
  "src/graph-entry.tsx",
  "src/demo/DemoPlayer.tsx",
  "src/demo/nodeEditor/embed/nodeEditorEmbedEntry.tsx",
  "src/e2e_runner/entry.tsx",
  "src/visual_compare/main.tsx",
  "src/parity/main.tsx",
  "src/demo/timeline/embed/timelineEmbedEntry.tsx",
  "src/perf/sketchPerfHarness.tsx",
  "src/app_preview/entry.tsx",
  "src/editor_host/timeline/components/daw/lab/dawLabEntry.tsx",
  ".storybook/preview.tsx"
] as const;

describe("Wave 0.5B CSS cascade layer wiring and token sync (B3 / OPUS-2 / OPUS-8)", () => {
  it("declares the canonical @layer order first in <head> across all HTML entrypoints and Storybook preview-head (UI-OPUS-1)", () => {
    const expectedTag = `<style>${CANONICAL_LAYER_ORDER}</style>`;
    for (const htmlFile of HTML_ENTRYPOINTS) {
      const html = readFileSync(join(webRoot, htmlFile), "utf8");
      expect(html).toMatch(
        new RegExp(`<head>\\s*<style>${CANONICAL_LAYER_ORDER.replace(/\./g, "\\.")}</style>`)
      );
    }

    const previewHead = readFileSync(join(webRoot, ".storybook/preview-head.html"), "utf8");
    expect(previewHead.trim()).toBe(expectedTag);
  });

  it("routes web entry, all secondary entrypoints, and Storybook preview through shared bootstrap.css without raw React Flow CSS imports (UI-OPUS-8 / UI-OPUS-21)", () => {
    const bootstrapCss = readFileSync(join(stylesDir, "bootstrap.css"), "utf8");
    const uiStylesIdx = bootstrapCss.indexOf('@import "@nodetool-ai/ui/styles.css";');
    const appCssIdx = bootstrapCss.indexOf('@import "./app.css";');
    expect(uiStylesIdx).toBeGreaterThan(-1);
    expect(appCssIdx).toBeGreaterThan(uiStylesIdx);

    for (const entry of BOOTSTRAP_TS_ENTRYPOINTS) {
      const src = readFileSync(join(webRoot, entry), "utf8");
      expect(src).toMatch(/import\s+["'](?:\.\.?\/)+(?:src\/)?styles\/bootstrap\.css["'];/);
      expect(src).not.toContain('"@xyflow/react/dist/style.css"');
      expect(src).not.toContain("'@xyflow/react/dist/style.css'");
    }

    const preview = readFileSync(join(webRoot, ".storybook/preview.tsx"), "utf8");
    expect(preview).toContain("ThemeRoot");
    expect(preview).not.toMatch(/from "@mui\/material\/styles".*ThemeProvider/);

    const dawLabHtml = readFileSync(join(webRoot, "daw-lab.html"), "utf8");
    expect(dawLabHtml).toContain('src="/src/editor_host/timeline/components/daw/lab/dawLabEntry.tsx"');

    const boundariesEslint = readFileSync(join(webRoot, "editor-boundaries.eslint.mjs"), "utf8");
    expect(boundariesEslint).toContain("@xyflow/react/dist/(?:style|base)");
    expect(boundariesEslint).toContain("@puckeditor/core/puck");
    expect(boundariesEslint).toContain("katex/dist/");
    // Every rule block inside editorBoundaries must inherit baseImportPatterns/baseWithVendorSyntax
    // rather than resetting no-restricted-imports/syntax back to raw noRestrictedImports/baseSyntaxRules.
    const boundariesBody = boundariesEslint.slice(boundariesEslint.indexOf("export const editorBoundaries"));
    expect(boundariesBody).not.toContain("...noRestrictedImports[1].patterns");
    expect(boundariesBody).not.toContain("...baseSyntaxRules");

    const mathMarkdown = readFileSync(
      join(webRoot, "src/components/chat/message/mathMarkdown.ts"),
      "utf8"
    );
    expect(mathMarkdown).toContain("styles/vendor/katex.css");
    expect(mathMarkdown).not.toContain("katex/dist/katex.min.css");
  });

  it("assigns bare element resets to @layer reset, vendor sheets to @layer vendor, app sheets to @layer app, and MUI overrides to @layer nt.overrides", () => {
    const indexCss = readFileSync(join(stylesDir, "index.css"), "utf8");
    expect(indexCss).toContain("@layer reset {");
    expect(indexCss).toContain("@layer app {");

    const baseCss = readFileSync(join(stylesDir, "base.css"), "utf8");
    expect(baseCss).toContain("@layer reset {");
    expect(baseCss).toContain("@layer app {");

    const puckThemeCss = readFileSync(
      join(stylesDir, "../components/appbuilder/puck/puckTheme.css"),
      "utf8",
    );
    expect(puckThemeCss).toContain("@layer nt.overrides {");

    const nodesBaseCss = readFileSync(join(stylesDir, "nodes.base.css"), "utf8");
    expect(nodesBaseCss).toMatch(/^@layer app \{/);

    const collapsedCss = readFileSync(join(stylesDir, "collapsed.css"), "utf8");
    expect(collapsedCss).toMatch(/^@layer nt\.overrides \{/);

    const mobileCss = readFileSync(join(stylesDir, "mobile.css"), "utf8");
    expect(mobileCss).toMatch(/^@layer nt\.overrides \{/);

    const githubMdCss = readFileSync(join(stylesDir, "markdown/github-markdown.css"), "utf8");
    expect(githubMdCss).toMatch(/^@layer vendor \{/);

    const nodetoolMdCss = readFileSync(join(stylesDir, "markdown/nodetool-markdown.css"), "utf8");
    expect(nodetoolMdCss).toMatch(/^@layer app \{/);

    for (const vendorWrapper of [
      "vendor/reactflow.css",
      "vendor/puck.css",
      "vendor/katex.css",
      "vendor/tabulator.css",
      "vendor/prism.css"
    ]) {
      const css = readFileSync(join(stylesDir, vendorWrapper), "utf8");
      expect(css).toContain("layer(vendor);");
    }

    const reactflowCss = readFileSync(join(stylesDir, "vendor/reactflow.css"), "utf8");
    expect(reactflowCss).toContain('@import "@xyflow/react/dist/style.css" layer(vendor);');
    expect(reactflowCss).not.toMatch(/@import\s+["']@xyflow\/react\/dist\/base\.css["']/);
  });

  it("keeps web/src/styles/vars.css spacing and motion scales synced with packages/ui tokenSource", () => {
    const varsCss = readFileSync(join(stylesDir, "vars.css"), "utf8");
    expect(varsCss).toMatch(/^@layer nt\.tokens \{/);

    for (const [tier, px] of Object.entries(TOKEN_SPACING_PX)) {
      const expectedFallback = px === 0 ? "0" : `${px}px`;
      expect(varsCss).toContain(`--spacing-${tier}: var(--nt-space-${tier}, ${expectedFallback});`);
    }
    for (const [tier, duration] of Object.entries(TOKEN_MOTION)) {
      if (tier.startsWith("easing")) {
        continue;
      }
      expect(varsCss).toContain(`--motion-${tier}: var(--nt-motion-${tier}, ${duration});`);
    }
    for (const tier of ["sm", "md", "lg", "xl"]) {
      expect(varsCss).toContain(`--shadow-${tier}: var(`);
      expect(varsCss).toContain(`--nt-shadow-${tier}`);
    }
    // Nested .dark/.light containers must re-declare --c_* aliases and --shadow-* (UI-OPUS-15 / UI-OPUS3-3).
    expect(varsCss).toMatch(/\.dark,\s*\.light\s*\{[\s\S]*--c_background:[\s\S]*--c_node_header_bg_group:[\s\S]*--shadow-sm:[\s\S]*--shadow-xl:/);
  });

  it("prevents @layer !important precedence inversion in @layer reset and @layer app vs collapsed.css (B3)", () => {
    // Zero !important declarations anywhere inside @layer reset.
    for (const file of listCssFiles(stylesDir)) {
      const css = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      for (const resetBlock of extractLayerBlocks(css, "reset")) {
        expect(resetBlock).not.toMatch(/!important/i);
      }
    }

    // Zero colliding !important declarations in @layer app on properties overridden by collapsed.css.
    const nodesBaseApp = extractLayerBlocks(
      readFileSync(join(stylesDir, "nodes.base.css"), "utf8"),
      "app"
    ).join("\n");
    expect(nodesBaseApp).not.toMatch(/(?:min-)?width\s*:[^;]*!important/i);

    const specialNodesCss = readFileSync(join(stylesDir, "special_nodes.css"), "utf8");
    const specialNodesApp = extractLayerBlocks(specialNodesCss, "app").join("\n");
    const specialNodesOverrides = extractLayerBlocks(specialNodesCss, "nt.overrides").join("\n");
    // Constant node .node-inputs must not use !important in @layer app.
    for (const block of specialNodesApp.matchAll(/\.node-inputs\s*\{([^}]*)\}/g)) {
      expect(block[1]).not.toMatch(/!important/i);
    }
    // Collapsed Preview handle rules belong in @layer nt.overrides, not @layer app.
    expect(specialNodesApp).not.toContain(".Preview.collapsed");
    expect(specialNodesOverrides).toContain(".Preview.collapsed");
  });

  it("places Emotion-overriding property label rules in @layer nt.overrides (UI-OPUS-1)", () => {
    const propertiesCss = readFileSync(join(stylesDir, "properties.css"), "utf8");
    const propertiesApp = extractLayerBlocks(propertiesCss, "app").join("\n");
    const propertiesOverrides = extractLayerBlocks(propertiesCss, "nt.overrides").join("\n");

    expect(propertiesApp).not.toContain(".property-label label");
    expect(propertiesApp).not.toContain(".has-validation-error .property-label");
    expect(propertiesApp).not.toContain(".node-property:last-child");
    expect(propertiesApp).not.toContain(".node-property:not(.handle-only):last-child");
    expect(propertiesOverrides).toContain(".node-property:last-child");
    expect(propertiesOverrides).toContain(".react-flow__node .node-property:not(.handle-only):last-child");
    expect(propertiesOverrides).toContain(".react-flow__node .node-property .property-label label");
    expect(propertiesOverrides).toContain(".node-property.has-validation-error .property-label");
    expect(propertiesOverrides).toContain(".node-property .connected .property-label");
  });

  it("places the narrowed :focus-visible baseline and React Flow exceptions in @layer nt.overrides (UI-OPUS-9 / UI-OPUS2-1)", () => {
    const interactionsCss = readFileSync(join(stylesDir, "interactions.css"), "utf8");
    const interactionsReset = extractLayerBlocks(interactionsCss, "reset").join("\n");
    const interactionsApp = extractLayerBlocks(interactionsCss, "app").join("\n");
    const interactionsOverrides = extractLayerBlocks(interactionsCss, "nt.overrides").join("\n");

    expect(interactionsReset).not.toMatch(/:focus-visible\s*\{/);
    expect(interactionsApp).not.toContain(".react-flow :where(.react-flow__pane");

    const baselineIdx = interactionsOverrides.indexOf(
      ':where(a, button, summary, [role="button"]):focus-visible'
    );
    const rfExceptionIdx = interactionsOverrides.indexOf(
      ".react-flow :where(.react-flow__pane, .react-flow__node, .react-flow__edge, .react-flow__nodesselection-rect):focus-visible"
    );
    expect(baselineIdx).toBeGreaterThan(-1);
    expect(rfExceptionIdx).toBeGreaterThan(baselineIdx);
    // Ensure inputs and tabindex surfaces are excluded so MUI TextInput/Dialog paper get no spurious ring.
    expect(interactionsOverrides).not.toMatch(/:where\([^)]*\b(?:input|textarea|select|\[tabindex\])[^)]*\):focus-visible/);
  });

  it("scopes legacy node-tooltip z-index to handle tooltips instead of global .nt-tooltip-positioner (UI-OPUS-12)", () => {
    const tooltipCss = readFileSync(join(stylesDir, "handle_edge_tooltip.css"), "utf8");
    const globalPopperMatch = tooltipCss.match(/\.nt-tooltip-positioner\s*\{([^}]*)\}/);
    expect(globalPopperMatch).not.toBeNull();
    expect(globalPopperMatch?.[1] ?? "").not.toMatch(/z-index/i);

    const handlePopperMatch = tooltipCss.match(
      /\.nt-tooltip-positioner:has\(\.tooltip-handle\)\s*\{([^}]*)\}/
    );
    expect(handlePopperMatch).not.toBeNull();
    expect(handlePopperMatch?.[1] ?? "").toContain("z-index: var(--z-index-node-tooltip);");
  });
});
