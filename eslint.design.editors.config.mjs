import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tsParser from "@typescript-eslint/parser";
import {
  inspectFileDecoupling,
  packagesByLayer,
  readMuiReexportSymbols,
  slash
} from "./scripts/lib/editor-ast.mjs";
import {
  designTokensPlugin,
  noRestrictedSyntax
} from "./web/eslint.design.mjs";

const repoRoot = dirname(fileURLToPath(import.meta.url));
const noopRule = { create: () => ({}) };
const directiveStubs = {
  "react-hooks": { rules: { "exhaustive-deps": noopRule } },
  "@typescript-eslint": { rules: { "no-require-imports": noopRule } }
};

const editorPackages = packagesByLayer(repoRoot, ["F2", "F3"]);
const SOURCE_EXT_GLOB = "{ts,tsx,mts,cts,js,jsx,mjs,cjs}";
const editorSourceGlobs = editorPackages.map((pkg) => `${pkg.dir}/src/**/*.${SOURCE_EXT_GLOB}`);
const editorHostGlobs = [`web/src/editor_host/**/*.${SOURCE_EXT_GLOB}`];
const architectureGlobs = [...editorSourceGlobs, ...editorHostGlobs];
const editorPkgDirSet = new Set(editorPackages.map((pkg) => pkg.dir + "/src/"));

const baselinePath = resolve(repoRoot, "scripts/editor-architecture-baseline.json");
const baseline = existsSync(baselinePath)
  ? JSON.parse(readFileSync(baselinePath, "utf8"))
  : { version: 1, files: {} };
const muiReexportSymbols = readMuiReexportSymbols(repoRoot);

const toRepoRel = (filename) => {
  if (!filename || filename === "<input>") { return ""; }
  const rel = isAbsolute(filename) ? relative(repoRoot, filename) : filename;
  return slash(rel).replace(/^\.\//, "");
};
const isEditorPackageFile = (rel) => [...editorPkgDirSet].some((prefix) => rel.startsWith(prefix));

// Single-entry parse cache shared across all editor-architecture rules for the same file.
let lastInspection = { key: "", result: null };
function inspectForContext(context) {
  const filename = context.filename ?? "";
  const text = context.sourceCode.text;
  const key = `${filename}\0${text.length}\0${text}`;
  if (lastInspection.key !== key) {
    lastInspection = {
      key,
      result: inspectFileDecoupling(filename || "file.tsx", { text, muiReexportSymbols })
    };
  }
  return lastInspection.result;
}

function reportFindings(context, findings) {
  const { sourceCode } = context;
  for (const finding of findings) {
    const start = Math.max(0, Math.min(finding.start, sourceCode.text.length));
    const end = Math.max(start, Math.min(finding.end, sourceCode.text.length));
    context.report({
      loc: {
        start: sourceCode.getLocFromIndex(start),
        end: sourceCode.getLocFromIndex(end)
      },
      message: finding.message
    });
  }
}

const editorArchitecturePlugin = {
  rules: {
    "no-framework-imports": {
      meta: { type: "problem", schema: [] },
      create(context) {
        return {
          Program() {
            const rel = toRepoRel(context.filename);
            const row = baseline.files?.[rel] ?? {};
            const { findings } = inspectForContext(context);
            const enforceReservedF1 = isEditorPackageFile(rel);
            const filtered = findings.filter((f) => {
              if (f.category === "reservedF1Imports") { return enforceReservedF1; }
              if (f.category === "muiCoreBindings") { return (row.muiCoreBindings ?? 0) === 0; }
              if (f.category === "muiIconBindings") { return (row.muiIconBindings ?? 0) === 0; }
              if (f.category === "emotionImports") { return (row.emotionImports ?? 0) === 0; }
              return false;
            });
            reportFindings(context, filtered);
          }
        };
      }
    },
    "no-emotion-pragma": {
      meta: { type: "problem", schema: [] },
      create(context) {
        return {
          Program() {
            const rel = toRepoRel(context.filename);
            const row = baseline.files?.[rel] ?? {};
            if ((row.emotionPragmas ?? 0) > 0) { return; }
            const { findings } = inspectForContext(context);
            reportFindings(context, findings.filter((f) => f.category === "emotionPragmas"));
          }
        };
      }
    },
    "no-dynamic-sx": {
      meta: { type: "problem", schema: [] },
      create(context) {
        return {
          Program() {
            const rel = toRepoRel(context.filename);
            const row = baseline.files?.[rel] ?? {};
            if ((row.sxDynamic ?? 0) > 0) { return; }
            const { findings } = inspectForContext(context);
            reportFindings(context, findings.filter((f) => f.category === "sxDynamic"));
          }
        };
      }
    },
    "no-mui-class-selector": {
      meta: { type: "problem", schema: [] },
      create(context) {
        return {
          Program() {
            const rel = toRepoRel(context.filename);
            const row = baseline.files?.[rel] ?? {};
            if ((row.muiClassSelectors ?? 0) > 0) { return; }
            const { findings } = inspectForContext(context);
            reportFindings(context, findings.filter((f) => f.category === "muiClassSelectors"));
          }
        };
      }
    },
    "no-static-inline-style": {
      meta: { type: "problem", schema: [] },
      create(context) {
        return {
          Program() {
            const rel = toRepoRel(context.filename);
            const row = baseline.files?.[rel] ?? {};
            if ((row.staticInlineStyles ?? 0) > 0) { return; }
            const { findings } = inspectForContext(context);
            reportFindings(context, findings.filter((f) => f.category === "staticInlineStyles"));
          }
        };
      }
    }
  }
};

const testAndDeclarationIgnores = [
  "**/*.d.ts",
  "**/__tests__/**",
  "**/__mocks__/**",
  `**/*.test.${SOURCE_EXT_GLOB}`,
  `**/*.spec.${SOURCE_EXT_GLOB}`,
  `**/*.stories.${SOURCE_EXT_GLOB}`
];

// Color-as-data and canvas/WebGL literal modules migrated from web/src/components.
// Only color/token rules are ignored here — architecture & raw-MUI rules still apply.
const editorTokenIgnores = [
  ...testAndDeclarationIgnores,
  "packages/sketch-editor/src/components/tools/**",
  "packages/sketch-editor/src/components/types/**",
  "packages/sketch-editor/src/components/state/**",
  "packages/sketch-editor/src/components/ColorFieldPicker.tsx",
  "packages/sketch-editor/src/components/ColorPickerPopover.tsx",
  "packages/sketch-editor/src/components/SketchLayersPanel.tsx",
  "packages/sketch-editor/src/components/GeneratingLayerOverlay.tsx",
  "packages/sketch-editor/src/components/MagicGenerationFill.tsx",
  "packages/model3d-editor/src/Model3DEditor.tsx",
  "packages/timeline-editor/src/components/preview/PreviewCompositor.tsx"
];

const sharedLanguageOptions = {
  parser: tsParser,
  ecmaVersion: 2021,
  sourceType: "module",
  parserOptions: {
    ecmaFeatures: { jsx: true },
    project: null
  }
};

export default [
  // Design-token rules on F2/F3 packages (excluding color-as-data modules).
  {
    files: editorSourceGlobs,
    ignores: editorTokenIgnores,
    plugins: { ...directiveStubs, "design-tokens": designTokensPlugin },
    linterOptions: { reportUnusedDisableDirectives: "off" },
    languageOptions: sharedLanguageOptions,
    rules: {
      "react-hooks/exhaustive-deps": "off",
      "@typescript-eslint/no-require-imports": "off",
      "no-restricted-syntax": noRestrictedSyntax,
      "design-tokens/spacing-tokens": "error",
      "design-tokens/font-size-tokens": "error",
      "design-tokens/color-tokens": "error",
      "design-tokens/font-family-tokens": "error",
      "design-tokens/shadow-tokens": "error",
      "design-tokens/border-radius-tokens": "error",
      "design-tokens/zindex-tokens": "error",
      "design-tokens/motion-tokens": "error",
      "design-tokens/static-palette": "warn"
    }
  },
  // Raw-MUI component ban & media resolution apply to EVERY shipped F2/F3 file,
  // including color-as-data modules like Model3DEditor.tsx and Sketch tools.
  {
    files: editorSourceGlobs,
    ignores: testAndDeclarationIgnores,
    plugins: { ...directiveStubs, "design-tokens": designTokensPlugin },
    linterOptions: { reportUnusedDisableDirectives: "off" },
    languageOptions: sharedLanguageOptions,
    rules: {
      "react-hooks/exhaustive-deps": "off",
      "@typescript-eslint/no-require-imports": "off",
      "design-tokens/no-raw-mui": "error",
      "design-tokens/no-unresolved-media-src": "error"
    }
  },
  // Shared AST decoupling & framework-import rules across ALL F2/F3 and web/src/editor_host files.
  // Catches static imports, re-exports, import=, dynamic import(), require(), and import() types.
  {
    files: architectureGlobs,
    ignores: testAndDeclarationIgnores,
    plugins: { ...directiveStubs, "design-tokens": designTokensPlugin, "editor-architecture": editorArchitecturePlugin },
    linterOptions: { reportUnusedDisableDirectives: "off" },
    languageOptions: sharedLanguageOptions,
    rules: {
      "react-hooks/exhaustive-deps": "off",
      "@typescript-eslint/no-require-imports": "off",
      "editor-architecture/no-framework-imports": "error",
      "editor-architecture/no-emotion-pragma": "error",
      "editor-architecture/no-dynamic-sx": "error",
      "editor-architecture/no-mui-class-selector": "error",
      "editor-architecture/no-static-inline-style": "error"
    }
  }
];
