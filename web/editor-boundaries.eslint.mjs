import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tsParser from "@typescript-eslint/parser";

import { packagesByLayer } from "../scripts/lib/editor-ast.mjs";
import { NODE_ENTRIES, WEB_EDITORS } from "../scripts/lib/editor-packages.mjs";
import { noRestrictedImports, noRestrictedSyntax } from "./eslint.design.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const baseline = JSON.parse(readFileSync(new URL("./editor-boundary-baseline.json", import.meta.url), "utf8"));
const archBaselinePath = resolve(repoRoot, "scripts/editor-architecture-baseline.json");
const archBaseline = existsSync(archBaselinePath)
  ? JSON.parse(readFileSync(archBaselinePath, "utf8"))
  : { version: 1, files: {} };

const f3PackageNames = packagesByLayer(repoRoot, ["F3"]).map((pkg) => pkg.name);
const f3Regex = f3PackageNames.length > 0
  ? "^(?:" + f3PackageNames.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")(?:/|$)"
  : null;

const baseSyntaxRules = noRestrictedSyntax.slice(1);
const testIgnores = ["**/__tests__/**", "**/__mocks__/**", "**/*.{test,spec,stories}.*"];
const rawVendorCssRegex =
  "^(?:@xyflow/react/dist/(?:style|base)\\.css|@puckeditor/core/puck\\.css|katex/dist/.*\\.css|tabulator-tables/dist/css/.*|prismjs/themes/.*)$";
const rawVendorCssMessage =
  "Import vendor stylesheets through web/src/styles/vendor/*.css (or web/src/styles/bootstrap.css) so they stay inside @layer vendor.";
const baseImportPatterns = [
  ...noRestrictedImports[1].patterns,
  { regex: rawVendorCssRegex, caseSensitive: true, message: rawVendorCssMessage }
];
const baseWithVendorSyntax = [
  ...baseSyntaxRules,
  ...dependencySyntaxSelectors(rawVendorCssRegex, rawVendorCssMessage)
];

function escapeEsqueryRegex(pattern) {
  // Replace unescaped `/` with `\/` for esquery `/regex/` literals.
  return pattern.replace(/(^|[^\\])\//g, "$1\\/");
}

function dependencySyntaxSelectors(pattern, message) {
  const escaped = escapeEsqueryRegex(pattern);
  return [
    { selector: `ImportDeclaration[source.value=/${escaped}/]`, message },
    { selector: `ExportNamedDeclaration[source.value=/${escaped}/]`, message },
    { selector: `ExportAllDeclaration[source.value=/${escaped}/]`, message },
    { selector: `ImportExpression[source.value=/${escaped}/]`, message },
    { selector: `ImportExpression[source.type='TemplateLiteral'][source.expressions.length=0][source.quasis.0.value.cooked=/${escaped}/]`, message },
    { selector: `ImportExpression[source.type='TSAsExpression'][source.expression.value=/${escaped}/]`, message },
    { selector: `ImportExpression[source.type='TSAsExpression'][source.expression.type='TemplateLiteral'][source.expression.expressions.length=0][source.expression.quasis.0.value.cooked=/${escaped}/]`, message },
    { selector: `CallExpression[callee.name='require'][arguments.0.value=/${escaped}/]`, message },
    { selector: `CallExpression[callee.name='require'][arguments.0.type='TemplateLiteral'][arguments.0.expressions.length=0][arguments.0.quasis.0.value.cooked=/${escaped}/]`, message },
    { selector: `TSExternalModuleReference[expression.value=/${escaped}/]`, message },
    { selector: `TSImportType[argument.literal.value=/${escaped}/]`, message }
  ];
}

const crossHostBaselined = Object.entries(archBaseline.files ?? {})
  .filter(([file, row]) => file.startsWith("web/src/editor_host/") && (row.crossEditorHost ?? 0) > 0)
  .map(([file]) => file.slice("web/".length));

const creativeCanvasBaselined = Object.entries(archBaseline.files ?? {})
  .filter(([file, row]) => file.startsWith("web/src/components/creative_canvas/") && (row.creativeCanvasHostRefs ?? 0) > 0)
  .map(([file]) => file.slice("web/".length));

const hostOwners = Object.keys(WEB_EDITORS).filter((owner) => owner !== "workflow");
const hostFolderNamesFor = (owner) => (owner === "jsscript" ? ["jsScript", "jsscript"] : [owner]);

// Files in transition use the more precise per-import ratchet. Once the last
// exception disappears, lint gives immediate feedback in the editor too.
export const editorBoundaries = [
  // Ban raw vendor CSS imports across all web TS/TSX source files (UI-OPUS-8).
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: testIgnores,
    languageOptions: { parser: tsParser },
    rules: {
      "no-restricted-imports": ["error", { patterns: baseImportPatterns }],
      "no-restricted-syntax": ["error", ...baseWithVendorSyntax]
    }
  },
  ...Object.entries(WEB_EDITORS).filter(([owner]) => owner !== "workflow").map(([owner, dirs]) => {
    const owns = (file) => dirs.some((dir) => file.startsWith("web/src/" + dir + "/"));
    const siblings = Object.values(WEB_EDITORS)
      .filter((other) => dirs !== other)
      .flat()
      .map((dir) => dir.split("/")[1]);
    const stores = dirs.find((dir) => dir.startsWith("stores/"));
    const appStores = stores ? "stores/(?!" + stores.slice(7) + "(?:/|$))" : "stores/";
    // An editor can forward its own host modules, whose relative path can
    // include a directory named "stores" or the name of a sibling editor.
    const ownHost = owner === "jsscript" ? "(?:jsScript|jsscript)" : owner;
    const otherHosts = hostOwners
      .filter((name) => name !== owner)
      .flatMap(hostFolderNamesFor);
    const appPath = "^(?!.*\\/editor_host/" + ownHost + "/)(?:@/|\\.\\.?/)(?:.*/)?";
    const regex = [
      "^(?:@trpc/|react-router(?:-dom)?(?:/|$)|@nodetool-ai/(?:editor-host-|sdk(?:/|$)))",
      "^@nodetool-ai/(?!" + owner + "-editor(?:/|$)|image-editor(?:/|$))[^/]+-editor(?:/|$)",
      "^(?:" + [...NODE_ENTRIES].map((entry) => entry.replaceAll(".", "\\.")).join("|") + ")$",
      "(?:^|/)(?:editor_kit|editor_ui|themes)(?:/|$)|(?:^|/)ui_primitives$",
      "(?:^|/)(?:trpc|serverState|lib/rest-fetch|lib/websocket/GlobalWebSocketManager)(?:[./]|$)",
      "(?:^|/)editor_host/(?:" + otherHosts.join("|") + ")(?:/|$)",
      appPath + appStores,
      appPath + "(?:" + siblings.join("|") + ")(?:/|$)"
    ].join("|");
    const message = "Use an editor host port for app or sibling editor access.";
    return {
      files: dirs.map((dir) => "src/" + dir + "/**/*.{ts,tsx}"),
      ignores: [
        ...testIgnores,
        ...Object.keys(baseline).filter(owns).map((file) => file.slice("web/".length))
      ],
      languageOptions: { parser: tsParser },
      rules: {
        "no-restricted-imports": ["error", {
          patterns: [
            ...baseImportPatterns,
            { regex, caseSensitive: true, message }
          ]
        }],
        "no-restricted-syntax": ["error", ...baseWithVendorSyntax, ...dependencySyntaxSelectors(regex, message)]
      }
    };
  }),
  // Cross-editor-host isolation inside web/src/editor_host/<owner>/** (static, relative, and lazy imports).
  ...hostOwners.flatMap((owner) => {
    const ownDirs = hostFolderNamesFor(owner);
    const otherHosts = hostOwners
      .filter((name) => name !== owner)
      .flatMap(hostFolderNamesFor);
    const otherHostsGroup = "(?:" + otherHosts.join("|") + ")";
    const message = `Editor host "${owner}" cannot import sibling editor host modules (static or lazy). Coordinate through a shared port.`;
    // Depth-specific patterns resolve relative `../<otherHost>` paths accurately at each folder depth.
    return [1, 2, 3, 4, 5, 6].map((depth) => {
      const subGlob = depth === 1 ? "*.{ts,tsx}" : `${"*/".repeat(depth - 1)}*.{ts,tsx}`;
      const upPrefix = "(?:\\./)*" + "\\.\\./".repeat(depth);
      const regex = [
        `^${upPrefix}${otherHostsGroup}(?:/|$)`,
        `(?:^|/)editor_host/${otherHostsGroup}(?:/|$)`
      ].join("|");
      return {
        files: ownDirs.map((dir) => `src/editor_host/${dir}/${subGlob}`),
        ignores: [...testIgnores, ...crossHostBaselined],
        languageOptions: { parser: tsParser },
        rules: {
          "no-restricted-imports": ["error", {
            patterns: [
              ...baseImportPatterns,
              { regex, caseSensitive: true, message }
            ]
          }],
          "no-restricted-syntax": ["error", ...baseWithVendorSyntax, ...dependencySyntaxSelectors(regex, message)]
        }
      };
    });
  }),
  // Creative Canvas cannot directly import web/src/editor_host/** (static or lazy).
  {
    files: ["src/components/creative_canvas/**/*.{ts,tsx}"],
    ignores: [...testIgnores, ...creativeCanvasBaselined],
    languageOptions: { parser: tsParser },
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [
          ...baseImportPatterns,
          {
            regex: "(?:^|/)editor_host(?:/|$)",
            caseSensitive: true,
            message: "Creative Canvas cannot import web/src/editor_host directly. Use an explicit canvas port."
          }
        ]
      }],
      "no-restricted-syntax": [
        "error",
        ...baseWithVendorSyntax,
        ...dependencySyntaxSelectors(
          "(?:^|/)editor_host(?:/|$)",
          "Creative Canvas cannot import web/src/editor_host directly. Use an explicit canvas port."
        )
      ]
    }
  },
  ...(f3Regex ? [{
    files: ["src/components/ui_primitives/**/*.{ts,tsx}"],
    ignores: testIgnores,
    languageOptions: { parser: tsParser },
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [
          ...baseImportPatterns,
          {
            regex: f3Regex,
            caseSensitive: true,
            message: "ui_primitives cannot import F3 editor packages. Pass callbacks or ports from the caller."
          }
        ]
      }],
      "no-restricted-syntax": [
        "error",
        ...baseWithVendorSyntax,
        ...dependencySyntaxSelectors(
          f3Regex,
          "ui_primitives cannot import F3 editor packages. Pass callbacks or ports from the caller."
        )
      ]
    }
  }] : [])
];
