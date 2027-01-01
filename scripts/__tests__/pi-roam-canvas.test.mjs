import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../plugins/pi-roam-canvas");
const sdk = "@earendil-works/pi-roam/v1";
const core = "@nodetool-ai/canvas-core";
const stage = "@nodetool-ai/canvas-stage";
const sharedConnect = "@nodetool-ai/pi-roam-shared/connect.ts";
const stageEntries = new Set([stage, stage + "/items", stage + "/styles.css"]);
const read = (file) => readFileSync(join(root, file), "utf8");
const manifest = (file) => JSON.parse(read(file));
const common = new Set(["contract.ts", "plugin.ts", "messages.ts"]);

function facet(path) {
  if (common.has(path)) { return "contract"; }
  if (path === "web.tsx" || path.startsWith("view/")) { return "web"; }
  if (path.startsWith("board/")) { return "board"; }
  for (const kind of ["worker", "server"]) {
    if (path === kind + ".ts" || path.startsWith(kind + "/")) { return kind; }
  }
  return null;
}

const adapter = "view/BoardPage.tsx";
const presentation = new Set(["useMessages", "useSheet", "ErrorLine", "SheetFrame"]);

function importsOnlyControls(node) {
  const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;
  const bindings = clause?.namedBindings;
  if (!bindings || clause.name || !ts.isNamedImports(bindings)) { return false; }
  return bindings.elements.every(({ propertyName, name }) => {
    const original = (propertyName ?? name).text;
    return presentation.has(original) || original.endsWith("Icon");
  });
}

function allowed(file, spec, typeOnly, node) {
  if (file === "board/limits.ts") { return false; }
  const part = facet(file);
  if (!part) { return false; }
  const view = file.startsWith("view/") && file !== adapter;
  if (spec.startsWith(".")) {
    const target = relative(root, resolve(root, dirname(file), spec)).replaceAll("\\", "/");
    if (file === "contract.ts" && target === "board/limits.ts") { return true; }
    if (view && (target === adapter || target === "web.tsx")) { return false; }
    const layer = facet(target);
    if (layer === part) { return true; }
    if (part === "board") { return target === "contract.ts" && typeOnly; }
    return layer === "contract" || (part === "web" && layer === "board");
  }
  if (part === "board") {
    return spec === core + "/layout" || spec === core + "/gestures" || spec === core + "/camera" ||
      (typeOnly && spec === core + "/types");
  }
  // BoardPage maps live resources to BoardPort. Controls consume that port.
  if (view && spec.startsWith(sdk)) {
    return spec === sdk + "/web" && importsOnlyControls(node);
  }
  if (spec === sdk) { return true; }
  if (part === "contract") { return false; }
  if (spec === sharedConnect && (part === "server" || part === "worker" || part === "web")) { return true; }
  if (spec === sdk + "/" + part || spec.startsWith(sdk + "/" + part + "/")) { return true; }
  if (part === "web") {
    return spec === "react" || spec === "@earendil-works/elanor-react" ||
      (file.startsWith("view/") && stageEntries.has(spec));
  }
  return spec === "node:buffer" || (part === "server" && spec === "node:util");
}

function violations(file, source) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const errors = [];
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const spec = node.moduleSpecifier;
      const typeOnly = ts.isImportDeclaration(node) ? node.importClause?.isTypeOnly : node.isTypeOnly;
      if (spec && (!ts.isStringLiteral(spec) || !allowed(file, spec.text, typeOnly, node))) {
        errors.push(file + " -> " + spec.getText(tree));
      }
    }
    // Pi compiles each facet as a self-contained module. Keep its imports static.
    if (ts.isImportEqualsDeclaration(node) || ts.isImportTypeNode(node) ||
        (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) ||
        (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === "require")))) {
      errors.push(file + " -> " + node.getText(tree));
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return errors;
}

describe("Creative Canvas package boundaries", () => {
  it("shares only the board limits with the schema and allows canvas-stage in view", () => {
    expect(violations("contract.ts", 'import { MAX_EXTENT } from "./board/limits.ts"')).toEqual([]);
    expect(violations("board/geometry.ts", 'import { zoomAt } from "@nodetool-ai/canvas-core/camera"')).toEqual([]);
    expect(violations("view/Board.tsx", 'import { CanvasStage } from "@nodetool-ai/canvas-stage"')).toEqual([]);
    expect(violations("view/Board.tsx", 'import { createCoreItemSpecs } from "@nodetool-ai/canvas-stage/items"')).toEqual([]);
    expect(violations("view/Board.tsx", 'import "@nodetool-ai/canvas-stage/styles.css"')).toEqual([]);
  });

  it.each([
    ["contract.ts", 'import "./board/geometry.ts"'],
    ["contract.ts", 'import "@nodetool-ai/canvas-stage"'],
    ["board/limits.ts", 'import "./geometry.ts"'],
    ["board/limits.ts", 'import type { Card } from "../contract.ts"'],
    ["board/limits.ts", 'import "@nodetool-ai/canvas-core/layout"'],
    ["board/limits.ts", 'import "@nodetool-ai/canvas-core/camera"'],
    ["board/limits.ts", 'import "@nodetool-ai/canvas-stage"'],
    ["board/changes.ts", 'import { Card } from "../contract.ts"'],
    ["board/changes.ts", 'import { planCanvasCommand } from "@nodetool-ai/canvas-core"'],
    ["board/changes.ts", 'import "@nodetool-ai/canvas-core/commands"'],
    ["board/geometry.ts", 'import "@nodetool-ai/canvas-stage"'],
    ["board/geometry.ts", 'import "@nodetool-ai/canvas-stage/items"'],
    ["view/Board.tsx", 'import { intersects } from "@nodetool-ai/canvas-core"'],
    ["view/Board.tsx", 'import { intersects } from "@nodetool-ai/canvas-core/layout"'],
    ["view/Board.tsx", 'import { zoomAt } from "@nodetool-ai/canvas-core/camera"'],
    ["view/Board.tsx", 'import "@nodetool-ai/canvas-stage/internal"'],
    ["web.tsx", 'import "@nodetool-ai/canvas-stage"'],
    ["board/geometry.ts", 'export { useState } from "react"'],
    ["view/Board.tsx", 'import { store } from "../server/store.ts"'],
    ["view/Board.tsx", 'import { useAction as dispatch } from "@earendil-works/pi-roam/v1/web"'],
    ["view/useGestures.ts", 'import * as host from "@earendil-works/pi-roam/v1/web"'],
    ["view/Board.tsx", 'export { usePageSlot } from "@earendil-works/pi-roam/v1/web"'],
    ["view/useBoard.ts", 'import { uuidv7 } from "@earendil-works/pi-roam/v1"'],
    ["view/useBoard.ts", 'import { BoardPage } from "./BoardPage.tsx"'],
    ["view/Board.tsx", 'import "@nodetool-ai/editor-kit"'],
    ["view/Board.tsx", 'import "node:util"'],
    ["worker.ts", 'import "node:util"'],
    ["worker.ts", 'import "@nodetool-ai/canvas-stage"'],
    ["server.ts", 'import "node:fs"'],
    ["server.ts", 'import "@nodetool-ai/canvas-stage"'],
    ["worker.ts", 'import "./view/Board.tsx"'],
    ["worker.ts", 'import "../../web/src/index.ts"'],
    ["contract.ts", 'export * from "@earendil-works/pi-roam/v1/server"'],
    ["server.ts", 'import "@earendil-works/pi-roam/v1/worker"'],
    ["web.tsx", 'const lazy = import("./view/Board.tsx")'],
    ["web.tsx", 'const uri = import.meta.url'],
    ["web.tsx", 'const x = require("node:fs")']
  ])("rejects a forbidden dependency in %s (%s)", (file, source) => {
    expect(violations(file, source)).toHaveLength(1);
  });

  it("keeps the plugin isolated from the web app, NodeTool server and other facets", () => {
    const files = ts.sys.readDirectory(root, [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"],
      ["node_modules", "test"]).map((file) => relative(root, file).replaceAll("\\", "/"));
    expect(files).toEqual(expect.arrayContaining(["contract.ts", "web.tsx", "server.ts", "worker.ts",
      "board/geometry.ts", "view/BoardPage.tsx", "server/store.ts", "worker/read.ts"]));
    expect(files.filter((file) => !facet(file))).toEqual([]);
    expect(files.flatMap((file) => violations(file, read(file)))).toEqual([]);
  });

  it("keeps the core dependency-free, stage React-peer-only, and Pi as a host peer", () => {
    const app = manifest("package.json");
    const plugin = manifest("plugin.json");
    const shared = manifest("../../packages/canvas-core/package.json");
    const stagePkg = manifest("../../packages/canvas-stage/package.json");
    expect({...shared.dependencies, ...shared.peerDependencies, ...shared.optionalDependencies}).toEqual({});
    for (const module of ["layout", "gestures", "types", "camera"]) {
      expect(shared.exports["./" + module]?.import).toBe("./dist/" + module + ".js");
    }
    expect({...stagePkg.dependencies, ...stagePkg.optionalDependencies}).toEqual({[core]: shared.version});
    expect(Object.keys(stagePkg.peerDependencies ?? {})).toEqual(["react"]);
    expect(stagePkg.exports["."]?.import).toBe("./dist/index.js");
    expect(stagePkg.exports["./items"]?.import).toBe("./dist/items.js");
    expect(stagePkg.exports["./styles.css"]?.default).toBe("./dist/stage.css");
    const piShared = manifest("../../plugins/pi-roam-shared/package.json");
    const appDeps = { ...app.dependencies, ...app.optionalDependencies };
    expect(appDeps[core]).toBe(shared.version);
    expect(appDeps[stage]).toBe(stagePkg.version);
    for (const [dep, ver] of Object.entries(appDeps)) {
      if (dep === "@nodetool-ai/pi-roam-shared") {
        expect(ver).toBe(piShared.version);
      } else {
        expect([core, stage]).toContain(dep);
      }
    }
    expect(app.version).toBe(plugin.version);
    const host = "@earendil-works/pi-roam";
    expect(app.devDependencies[host]).toBeTruthy();
    expect(app.peerDependencies[host]).toBe("^" + app.devDependencies[host]);
  });
});
