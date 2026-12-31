import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ESLint } from "eslint";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  auditEditorBoundaries,
  baselineDifferences
} from "../check-editor-boundaries.mjs";

let root;
function write(file, source) {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof source === "string" ? source : JSON.stringify(source));
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "editor-guard-"));
  write("package.json", { workspaces: ["web"] });
  write("web/package.json", { name: "nodetool", nodetool: { layer: "F5" } });
});
afterEach(() => rmSync(root, { force: true, recursive: true }));

describe("editor import inventory", () => {
  it("reports incoming shell and demo imports and resolves owner, alias and repeated edge", () => {
    write("web/tsconfig.json", { compilerOptions: { paths: { "@/*": ["./src/*"] } } });
    write("web/src/components/jsScript/Editor.tsx", `
      import type { Session } from "@/stores/NotificationStore";
      export { notify } from "../../stores/NotificationStore";
      const read = () => import("../../hooks/script/useScript");
      import "./pane";
      import { Button } from "../ui_primitives";
      import { useHost } from "../../editor_kit/host";
    `);
    write("web/src/components/jsScript/pane.ts", "export {};");
    write("web/src/components/ui_primitives/index.ts", "export {};");
    write("web/src/editor_kit/host.ts", "export {};");
    write("web/src/stores/NotificationStore.ts", "export {};");
    write("web/src/hooks/script/useScript.ts", "export {};");
    write("web/src/components/workspace/JsScriptSurface.tsx", 'import "../jsScript/Editor";');
    write("web/src/demo/page.tsx", 'import "../components/jsScript/Editor";');
    write("web/src/components/jsScript/__tests__/Editor.test.ts", 'import "../../chat/Chat";');
    const report = auditEditorBoundaries(root);
    expect(report.inspectedFiles).toBe(8);
    expect(report.incoming).toContainEqual({
      file: "web/src/demo/page.tsx",
      target: "web/src/components/jsScript/Editor.tsx",
      owner: "jsscript"
    });
    expect(report.incoming.some(({ file }) => file.endsWith("JsScriptSurface.tsx"))).toBe(true);
    expect(report.baseline).toEqual({
      "web/src/components/jsScript/Editor.tsx": {
        "app-store web/src/stores/NotificationStore.ts": 2,
        "sibling web/src/hooks/script/useScript.ts": 1,
        "app web/src/components/ui_primitives/index.ts": 1,
        "app web/src/editor_kit/host.ts": 1
      }
    });
  });

  it("does not allow a new dependency to replace a different edge or grow the checked-in baseline", () => {
    const old = { "A.tsx": { "app-store X": 1, "app-store Y": 2 } };
    const next = { "A.tsx": { "app-store X": 2, "app-store Z": 1 } };
    expect(baselineDifferences(next, old)).toEqual([
      "A.tsx: app-store X (2 > 1)",
      "A.tsx: app-store Z (1 > 0)"
    ]);
    expect(baselineDifferences({ "A.tsx": { "app-store Y": 1 } }, old)).toEqual([]);
  });

  it("rejects a vacuous audit", () => {
    write("web/src/components/script/__tests__/Empty.test.ts", "export {};");
    expect(() => auditEditorBoundaries(root)).toThrow(/no source files/i);
  });

  it("rejects tests, mocks and stories using shims in both lint and report mode", () => {
    const target = "web/src/components/script/Editor.tsx";
    write(target, 'export * from "../../editor_host/script/Editor";');
    write("web/src/editor_host/script/Editor.tsx", 'export const Editor = () => null;');
    write("web/tsconfig.json", { compilerOptions: { paths: { "@old": ["./src/components/script/Editor"] } } });
    write("web/src/components/script/Editor.stories.tsx", 'import "./Editor";');
    write("web/src/components/script/__tests__/Editor.test.ts", 'jest.mock("../Editor"); import "./fixture";');
    write("web/src/components/script/__tests__/fixture.ts", 'export const start = () => {};');
    write("web/tests/editor.spec.ts", 'void import("@old");');
    const lint = auditEditorBoundaries(root);
    const details = auditEditorBoundaries(root, { includeTests: true });
    expect(lint.tests).toBeUndefined();
    expect(lint.baseline).toEqual({});
    expect(lint.violations).toEqual([
      "web/src/components/script/Editor.stories.tsx: imports editor compatibility shim " + target,
      "web/src/components/script/__tests__/Editor.test.ts: imports editor compatibility shim " + target,
      "web/tests/editor.spec.ts: imports editor compatibility shim " + target
    ]);
    expect(details.baseline).toEqual(lint.baseline);
    expect(details.violations).toEqual(lint.violations);
    expect(details.tests).toEqual({
      inspectedFiles: 4,
      incoming: [
        { file: "web/src/components/script/Editor.stories.tsx", target, owner: "script" },
        { file: "web/src/components/script/__tests__/Editor.test.ts", target, owner: "script" },
        { file: "web/tests/editor.spec.ts", target, owner: "script" }
      ]
    });
  });

  it("rejects callers of TS and JS shims while allowing editor and host exports, CSS, workflow and helpers", () => {
    const component = "web/src/components/script/";
    const host = "web/src/editor_host/script/";
    write(component + "Panel.ts", 'export * from "../../editor_host/script/Panel";');
    write(component + "Actions.js", 'export * from "../../editor_host/script/Actions";');
    write(component + "styles.css", ".panel { display: flex }");
    write(host + "Panel.ts", "export const panel = 1;");
    write(host + "Actions.ts", "export const actions = [];");
    write("web/src/components/node_editor/Node.ts", 'export * from "../../editor_host/script/Panel";');
    write("web/src/App.ts", `
      import type { Panel } from "./components/script/Panel.js";
      export * from "./components/script/Actions.js";
      import "./components/script/styles.css";
      import "./components/node_editor/Node";
      import "./editor_host/script/Panel";
    `);
    write("web/src/components/script/__tests__/fixture.ts", 'export * from "../../../editor_host/script/Panel";');
    write("web/src/components/script/__tests__/Panel.test.ts", 'import "./fixture"; vi.mock("../Actions.js");');
    write("web/src/test-utils/panel.ts", 'jest.requireActual("../components/script/Panel");');
    write("web/tests/session.spec.ts", 'vi.doMock("../src/components/script/Panel");');
    const report = auditEditorBoundaries(root);
    expect(report.baseline).toEqual({});
    expect(report.violations).toEqual([
      "web/src/App.ts: imports editor compatibility shim " + component + "Panel.ts",
      "web/src/App.ts: imports editor compatibility shim " + component + "Actions.js",
      "web/src/test-utils/panel.ts: imports editor compatibility shim " + component + "Panel.ts",
      component + "__tests__/Panel.test.ts: imports editor compatibility shim " + component + "Actions.js",
      "web/tests/session.spec.ts: imports editor compatibility shim " + component + "Panel.ts"
    ]);
  });

  it("rejects invalid counts in a checked-in baseline", () => {
    expect(() => baselineDifferences({}, { "A.tsx": { "app X": "three" } })).toThrow(/invalid/i);
    expect(() => baselineDifferences({ "A.tsx": {} }, {})).toThrow(/invalid/i);
  });

  it("restricts app and sibling imports in clean files without removing existing design rules", async () => {
    const eslint = new ESLint({ cwd: resolve("web"), overrideConfigFile: "eslint.design.config.mjs" });
    const [report] = await eslint.lintText(`
      import "../../stores/NotificationStore";
      import "../../serverState/useAsset";
      import "../../lib/rest-fetch";
      import "@trpc/client";
      import "../timeline/Main";
      import "../ui_primitives/Box";
      import "../../hooks/jsScript/useEditor";
      import "../../editor_kit/host";
      import "@nodetool-ai/script-editor";
      import "@nodetool-ai/timeline/fonts/list";
      import "@nodetool-ai/timeline";
      import "@nodetool-ai/ui";
    `, { filePath: "src/components/jsScript/clean.tsx" });
    const restricted = report.messages.filter((entry) => entry.ruleId === "no-restricted-imports");
    expect(restricted.map(({ message }) => message.match(/'([^']+)'/)?.[1])).toEqual([
      "../../stores/NotificationStore", "../../serverState/useAsset", "../../lib/rest-fetch", "@trpc/client",
      "../timeline/Main", "../ui_primitives/Box", "../../editor_kit/host",
      "@nodetool-ai/script-editor", "@nodetool-ai/timeline/fonts/list"
    ]);
  });

  it("distinguishes Timeline's public stores and host forwards from app stores and sibling editors", async () => {
    const eslint = new ESLint({ cwd: resolve("web"), overrideConfigFile: "eslint.design.config.mjs" });
    const [report] = await eslint.lintText(`
      export * from "@nodetool-ai/timeline-editor/stores/TimelinePlaybackStore";
      export * from "../../editor_host/timeline/stores/BlockoutReferenceStore";
      export { default } from "../../editor_host/timeline/components/storyboard/TimelineStoryboardPanel";
      export * from "../../stores/AssetStore";
      export * from "../../editor_host/storyboard/ShotScriptPanel";
      export * from "../../components/storyboard/StoryboardBoard";
    `, { filePath: "src/stores/timeline/Forward.ts" });
    const restricted = report.messages.filter((entry) => entry.ruleId === "no-restricted-imports");
    expect(restricted.map(({ message }) => message.match(/'([^']+)'/)?.[1])).toEqual([
      "../../stores/AssetStore",
      "../../editor_host/storyboard/ShotScriptPanel",
      "../../components/storyboard/StoryboardBoard"
    ]);
  });

  it("handles jsScript host casing and blocks cross-host imports in both cases", async () => {
    const eslint = new ESLint({ cwd: resolve("web"), overrideConfigFile: "eslint.design.config.mjs" });
    const [jsReport] = await eslint.lintText(`
      export * from "../../editor_host/jsScript/stores/JsScriptStore";
      export * from "../../editor_host/storyboard/ShotScriptPanel";
      export * from "../../editor_host/timeline/webTimelineServices";
    `, { filePath: "src/components/jsScript/Forward.ts" });
    expect(
      jsReport.messages
        .filter((entry) => entry.ruleId === "no-restricted-imports")
        .map(({ message }) => message.match(/'([^']+)'/)?.[1])
    ).toEqual([
      "../../editor_host/storyboard/ShotScriptPanel",
      "../../editor_host/timeline/webTimelineServices"
    ]);

    const [scriptReport] = await eslint.lintText(`
      export * from "../../editor_host/jsScript/useJsScriptBindings";
      export * from "../../editor_host/jsscript/useJsScriptBindings";
      export * from "../../editor_host/script/useScriptServerSync";
    `, { filePath: "src/components/script/Forward.ts" });
    expect(
      scriptReport.messages
        .filter((entry) => entry.ruleId === "no-restricted-imports")
        .map(({ message }) => message.match(/'([^']+)'/)?.[1])
    ).toEqual([
      "../../editor_host/jsScript/useJsScriptBindings",
      "../../editor_host/jsscript/useJsScriptBindings"
    ]);
  });
});

describe("editor package layers", () => {
  function workspace(dir, layer, manifest = {}) {
    write("packages/" + dir + "/package.json", {
      name: "@nodetool-ai/" + dir,
      exports: { ".": { "nodetool-dev": "./src/index.ts", import: "./dist/index.js" } },
      nodetool: { layer }, ...manifest
    });
    write("packages/" + dir + "/src/index.ts", "export {};");
  }

  beforeEach(() => {
    write("package.json", {
      workspaces: ["web", "packages/timeline", "packages/editor-kit", "packages/ui",
        "packages/script-editor", "packages/storyboard-editor", "packages/editor-host-memory"]
    });
    write("web/src/index.ts", "export {};");
    workspace("timeline", "F0", {
      peerDependencies: { "@nodetool-ai/runtime": "*" },
      peerDependenciesMeta: { "@nodetool-ai/runtime": { optional: true } },
      exports: { ".": "./src/index.ts", "./fonts/list": "./src/fonts/list-node.ts" }
    });
    write("packages/timeline/src/fonts/list-node.ts", 'import { readdir } from "node:fs";');
    workspace("editor-kit", "F2");
    workspace("ui", "F1", { peerDependencies: { react: "^19.0.0" } });
    workspace("script-editor", "F3", {
      dependencies: { "@nodetool-ai/timeline": "*", "@nodetool-ai/editor-kit": "*" }
    });
    workspace("storyboard-editor", "F3");
    workspace("editor-host-memory", "F4");
    write("packages/script-editor/src/index.ts", 'export { type Clip } from "@nodetool-ai/timeline";');
  });

  it.each(["canvas-core", "timeline-core"])("requires browser core metadata on %s", (dir) => {
    write("package.json", { workspaces: ["web", "packages/" + dir] });
    workspace(dir, undefined);
    expect(auditEditorBoundaries(root).violations).toEqual([
      "packages/" + dir + "/package.json: expected nodetool.layer F0"
    ]);
    workspace(dir, "F0");
    expect(auditEditorBoundaries(root).violations).toEqual([]);
  });

  it("allows a core's optional server peers and Node exports until browser code reaches them", () => {
    expect(auditEditorBoundaries(root).violations).toEqual([]);
    write("packages/timeline/src/index.ts", 'export * from "./fonts/list-node.js";');
    write("packages/script-editor/src/index.ts", 'import "@nodetool-ai/timeline/fonts/list";');
    const violations = auditEditorBoundaries(root).violations.join("\n");
    expect(violations).toMatch(/timeline\/src\/index\.ts.*list-node/);
    expect(violations).toMatch(/script-editor.*timeline\/fonts\/list/);
  });

  it("rejects self-references and app re-exports of a mixed package's Node entry", () => {
    write("packages/timeline/src/index.ts", 'export * from "@nodetool-ai/timeline/fonts/list";');
    write("web/src/components/jsScript/Editor.ts", 'import "@nodetool-ai/timeline/fonts/list";');
    write("web/src/index.ts", 'export * from "@nodetool-ai/timeline/fonts/list";');
    expect(auditEditorBoundaries(root).violations).toEqual(expect.arrayContaining([
      "packages/timeline/src/index.ts: Node-only entry @nodetool-ai/timeline/fonts/list",
      "web/src/components/jsScript/Editor.ts: Node-only entry @nodetool-ai/timeline/fonts/list",
      "web/src/index.ts: Node-only entry @nodetool-ai/timeline/fonts/list"
    ]));
  });

  it("rejects a host dependency on an unclassified SDK", () => {
    workspace("editor-host-memory", "F4", { dependencies: { "@nodetool-ai/sdk": "*" } });
    write("packages/editor-host-memory/src/index.ts", 'export * from "@nodetool-ai/sdk";');
    expect(auditEditorBoundaries(root).violations).toHaveLength(2);
  });

  it("counts optional vendor render peers as declared but keeps Node-only peers out of the browser", () => {
    workspace("timeline", "F0", {
      peerDependencies: { three: "^0.185.1", "@nodetool-ai/runtime": "*" },
      peerDependenciesMeta: { three: { optional: true }, "@nodetool-ai/runtime": { optional: true } },
      exports: { ".": "./src/index.ts", "./fonts/list": "./src/fonts/list-node.ts" }
    });
    write("packages/timeline/src/index.ts", 'import "three"; import "@nodetool-ai/runtime";');
    expect(auditEditorBoundaries(root).violations).toEqual([
      "packages/timeline/src/index.ts: F0 cannot import @nodetool-ai/runtime"
    ]);
  });

  it("uses the most specific wildcard and honors null and empty-pattern exclusions", () => {
    workspace("timeline", "F0", { exports: {
      ".": "./src/index.ts", "./*": "./dist/*.js", "./internal/*": null,
      "./internal/public/*": "./dist/*.js", "./empty": null, "./fonts/list": "./src/fonts/list-node.ts"
    } });
    write("packages/script-editor/src/index.ts", `
      import "@nodetool-ai/timeline/internal/private";
      import "@nodetool-ai/timeline/internal/public/allowed";
      import "@nodetool-ai/timeline/";
      import "@nodetool-ai/timeline/empty";
    `);
    expect(auditEditorBoundaries(root).violations).toEqual([
      "packages/script-editor/src/index.ts: private subpath @nodetool-ai/timeline/internal/private",
      "packages/script-editor/src/index.ts: private subpath @nodetool-ai/timeline/",
      "packages/script-editor/src/index.ts: private subpath @nodetool-ai/timeline/empty"
    ]);
  });

  it("rejects unresolved dynamic module names and ignores locally bound browser-like names", () => {
    write("packages/script-editor/src/index.ts", `
      function load(fetch: () => void, module: string) { fetch(); return import(module); }
      const read = (spec: string) => require(spec);
      const requireLocal = (require: Function) => require("node:fs");
    `);
    write("packages/timeline/src/index.ts", "const document = { title: 'Title' }; console.log(document.title);");
    expect(auditEditorBoundaries(root).violations).toEqual([
      "packages/script-editor/src/index.ts: nonliteral import()",
      "packages/script-editor/src/index.ts: nonliteral require()"
    ]);
  });

  it("follows a package's browser condition and rejects direct access to its Node implementation", () => {
    workspace("timeline", "F0", {
      exports: { ".": "./src/index.ts", "./fonts/list": "./src/fonts/list-node.ts" },
      imports: { "#reader": {
        browser: { "nodetool-dev": "./src/read.ts", default: "./dist/read.js" },
        node: { "nodetool-dev": "./src/node.ts", default: "./dist/node.js" }
      } }
    });
    write("packages/timeline/src/index.ts", 'export * from "#reader";');
    write("packages/timeline/src/read.ts", "export {};");
    write("packages/timeline/src/node.ts", 'import "node:fs";');
    expect(auditEditorBoundaries(root).violations).toEqual([]);
    write("packages/timeline/src/read.ts", 'export * from "./node.js";');
    expect(auditEditorBoundaries(root).violations).toEqual([
      "packages/timeline/src/read.ts: Node-only entry packages/timeline/src/node.ts"
    ]);
  });

  it("reports workspace entry points after an editor leaves web", () => {
    write("web/src/components/workspace/ScriptSurface.tsx", 'import "@nodetool-ai/script-editor";');
    expect(auditEditorBoundaries(root).incoming).toContainEqual({
      file: "web/src/components/workspace/ScriptSurface.tsx",
      target: "packages/script-editor/src/index.ts",
      owner: "script"
    });
  });

  it("reports web-only editor imports separately from public exports, shims and test helpers", () => {
    write("package.json", {
      workspaces: ["web", "packages/timeline", "packages/editor-kit", "packages/ui",
        "packages/script-editor", "packages/storyboard-editor", "packages/timeline-editor", "packages/editor-host-memory"]
    });
    workspace("timeline-editor", "F3", { exports: {
      ".": { "nodetool-dev": "./src/index.ts", import: "./dist/index.js" },
      "./views/*": { "nodetool-dev": "./src/views/*.tsx" },
      "./views/Public": { "nodetool-dev": "./src/views/Public.tsx", import: "./dist/views/Public.js" }
    } });
    write("packages/timeline-editor/src/views/Panel.tsx", "export const Panel = 1;");
    write("packages/timeline-editor/src/views/Public.tsx", "export const Public = 1;");
    const alias = "@nodetool-ai/timeline-editor/views/Panel";
    const adapter = "web/src/editor_host/timeline/Panel.tsx";
    const shim = "web/src/components/timeline/Panel.tsx";
    write(adapter, 'export * from "' + alias + '";');
    write(shim, 'export * from "' + alias + '";');
    write("web/src/demo/page.tsx", `
      import "@nodetool-ai/timeline-editor";
      import "@nodetool-ai/timeline-editor/views/Public";
      import type { Panel } from "@nodetool-ai/timeline-editor/views/Panel";
      void import("@nodetool-ai/timeline-editor/views/Panel");
    `);
    write("web/src/test-utils/render.ts", 'jest.mock("' + alias + '");');
    write("web/src/demo/page.stories.tsx", 'import "' + alias + '";');
    write("web/src/demo/__tests__/page.test.tsx", 'import "' + alias + '";');
    const lint = auditEditorBoundaries(root);
    const report = auditEditorBoundaries(root, { includeTests: true });
    expect(lint.editorImports).toBeUndefined();
    expect(report.violations).toEqual([
      'packages/timeline-editor/package.json: dev-only wildcard export "./views/*" is forbidden on F3 package @nodetool-ai/timeline-editor'
    ]);
    expect(report.editorImports).toEqual({
      "timeline production public": { references: 2, files: 1, specifiers: 2 },
      "timeline production web-only": { references: 3, files: 2, specifiers: 1 },
      "timeline shim web-only": { references: 1, files: 1, specifiers: 1 },
      "timeline test-helper web-only": { references: 1, files: 1, specifiers: 1 }
    });
    expect(report.incoming).toContainEqual({
      owner: "timeline", file: adapter, target: "packages/timeline-editor/src/views/Panel.tsx",
      specifier: alias, consumer: "production", surface: "web-only"
    });
    expect(report.incoming).toContainEqual(expect.objectContaining({
      file: shim, specifier: alias, consumer: "shim", surface: "web-only"
    }));
    expect(report.incoming).toContainEqual(expect.objectContaining({
      specifier: "@nodetool-ai/timeline-editor/views/Public", consumer: "production", surface: "public"
    }));
  });

  it("leaves the editor import report empty for missing consumers and denied exports", () => {
    expect(auditEditorBoundaries(root, { includeTests: true }).editorImports).toEqual({});
    write("web/src/index.ts", 'import "@nodetool-ai/script-editor/private";');
    const report = auditEditorBoundaries(root, { includeTests: true });
    expect(report.violations).toEqual(["web/src/index.ts: private subpath @nodetool-ai/script-editor/private"]);
    expect(report.editorImports).toEqual({});
  });

  it("allows compatibility re-exports but rejects executable adapters and siblings", () => {
    write("web/src/components/script/Editor.ts", 'export { default } from "@nodetool-ai/script-editor";');
    write("web/src/components/script/Bridge.ts", 'export * from "../../editor_host/bridge";');
    write("web/src/editor_host/bridge.ts", 'export const start = () => {};');
    write("web/src/components/script/Logic.ts", `
      import { start } from "../../editor_host/bridge";
      start();
    `);
    write("web/src/components/script/Wrong.ts", 'export * from "@nodetool-ai/storyboard-editor";');
    write("web/src/components/script/WrongHost.ts", 'export * from "../../editor_host/storyboard/Bridge";');
    write("web/src/editor_host/storyboard/Bridge.ts", "export {};");
    expect(auditEditorBoundaries(root).baseline).toEqual({
      "web/src/components/script/Logic.ts": { "app web/src/editor_host/bridge.ts": 1 },
      "web/src/components/script/WrongHost.ts": { "sibling web/src/editor_host/storyboard/Bridge.ts": 1 },
      "web/src/components/script/Wrong.ts": { "sibling @nodetool-ai/storyboard-editor": 1 }
    });
  });

  it("only keeps direct package or host forwards in legacy editor folders", () => {
    const alias = "web/src/components/script/";
    write(alias + "Document.ts", 'export { default } from "@nodetool-ai/script-editor";');
    write(alias + "headless.ts", 'export * from "../../editor_host/script/register";');
    write("web/src/editor_host/script/register.ts", "installEditor();");
    write(alias + "wrap.ts", 'export const load = () => import("@nodetool-ai/script-editor");');
    write(alias + "run.js", "export function run() { return 1; }");
    write(alias + "nested.ts", 'export * from "./Document";');
    write(alias + "external.ts", 'export * from "react";');
    write(alias + "Core.ts", 'export * from "@nodetool-ai/timeline";');
    write(alias + "__tests__/fixture.ts", "export const test = true;");
    write("web/src/components/node_editor/NodeEditor.tsx", "export const active = true;");
    const report = auditEditorBoundaries(root);
    expect(report.violations).toEqual([
      alias + "run.js: legacy editor files must only re-export their editor package or host",
      alias + "wrap.ts: legacy editor files must only re-export their editor package or host"
    ]);
    expect(report.baseline).toEqual({
      [alias + "Core.ts"]: { "forward @nodetool-ai/timeline": 1 },
      [alias + "external.ts"]: { "forward react": 1 },
      [alias + "nested.ts"]: { ["forward " + alias + "Document.ts"]: 1 },
      [alias + "wrap.ts"]: { "sibling @nodetool-ai/script-editor": 1 }
    });
  });

  it("checks source-only aliases in web and keeps them out of other consumers", () => {
    write("package.json", {
      workspaces: ["web", "packages/timeline", "packages/editor-kit", "packages/ui",
        "packages/script-editor", "packages/storyboard-editor", "packages/timeline-editor", "packages/editor-host-memory"]
    });
    workspace("timeline-editor", "F3", { exports: {
      ".": { import: "./dist/index.js" },
      "./views/*": { "nodetool-dev": "./src/views/*.tsx" },
      "./views/Private": null,
      "./views/Public": { "nodetool-dev": "./src/views/Public.tsx", import: "./dist/views/Public.js" }
    } });
    write("packages/timeline-editor/src/views/Panel.tsx", "export const Panel = 1;");
    write("packages/timeline-editor/src/views/Private.tsx", "export const Private = 1;");
    write("packages/timeline-editor/src/views/Public.tsx", "export const Public = 1;");
    write("web/src/components/timeline/Panel.tsx", 'export * from "@nodetool-ai/timeline-editor/views/Panel";');
    write("electron/src/index.ts", 'export * from "@nodetool-ai/timeline-editor/views/Public";');
    expect(auditEditorBoundaries(root).violations).toEqual([
      'packages/timeline-editor/package.json: dev-only wildcard export "./views/*" is forbidden on F3 package @nodetool-ai/timeline-editor'
    ]);
    write("web/src/components/timeline/Missing.tsx", 'export * from "@nodetool-ai/timeline-editor/views/Missing";');
    write("web/src/index.ts", 'export * from "@nodetool-ai/timeline-editor/views/Private";');
    write("electron/src/index.ts", 'void import("@nodetool-ai/timeline-editor/views/Panel");');
    write("packages/timeline-editor/src/index.ts", 'export * from "@nodetool-ai/timeline-editor/views/Panel";');
    write("scripts/fixtures/pilot.ts", 'import type { Panel } from "@nodetool-ai/timeline-editor/views/Panel";');
    const report = auditEditorBoundaries(root);
    expect(report.violations.sort()).toEqual([
      "electron/src/index.ts: web-only alias @nodetool-ai/timeline-editor/views/Panel",
      'packages/timeline-editor/package.json: dev-only wildcard export "./views/*" is forbidden on F3 package @nodetool-ai/timeline-editor',
      "packages/timeline-editor/src/index.ts: web-only alias @nodetool-ai/timeline-editor/views/Panel",
      "scripts/fixtures/pilot.ts: web-only alias @nodetool-ai/timeline-editor/views/Panel",
      "web/src/components/timeline/Missing.tsx: missing web alias source packages/timeline-editor/src/views/Missing.tsx",
      "web/src/index.ts: private subpath @nodetool-ai/timeline-editor/views/Private"
    ]);
  });

  it("bans F1-reserved deps (including @mui/* and @emotion/*) in F2/F3 manifests and enforces F3 export parity (W0-18)", () => {
    workspace("editor-kit", "F2", {
      dependencies: { "lucide-react": "^0.500.0", "@emotion/react": "^11.14.0" },
      peerDependencies: { "@base-ui/react": "^1.0.0", "@mui/material": "^7.3.11" },
      peerDependenciesMeta: { "@base-ui/react": { optional: true } }
    });
    workspace("script-editor", "F3", {
      dependencies: { "@floating-ui/dom": "^1.0.0" },
      peerDependencies: { "@emotion/styled": "^11.14.1", "@mui/icons-material": "^7.3.11" },
      exports: {
        ".": { "nodetool-dev": "./src/index.ts", import: "./dist/index.js" },
        "./components/*": { "nodetool-dev": "./src/components/*.ts", types: "./src/components/*.ts" },
        "./mismatch": { "nodetool-dev": "./src/a.ts", import: "./dist/b.js" },
        "./devOnly": { "nodetool-dev": "./src/devOnly.ts" }
      }
    });
    const violations = auditEditorBoundaries(root).violations;
    expect(violations).toContain("packages/editor-kit/package.json: F2 cannot depend on lucide-react");
    expect(violations).toContain("packages/editor-kit/package.json: F2 cannot depend on @emotion/react");
    expect(violations).toContain("packages/editor-kit/package.json: F2 cannot depend on @base-ui/react");
    expect(violations).toContain("packages/editor-kit/package.json: F2 cannot depend on @mui/material");
    expect(violations).toContain("packages/script-editor/package.json: F3 cannot depend on @floating-ui/dom");
    expect(violations).toContain("packages/script-editor/package.json: F3 cannot depend on @emotion/styled");
    expect(violations).toContain("packages/script-editor/package.json: F3 cannot depend on @mui/icons-material");
    expect(violations).toContain('packages/script-editor/package.json: dev-only wildcard export "./components/*" is forbidden on F3 package @nodetool-ai/script-editor');
    expect(violations).toContain('packages/script-editor/package.json: export "./mismatch" nodetool-dev (./src/a.ts) does not match installed target (./dist/b.js)');
    expect(violations).toContain('packages/script-editor/package.json: export "./devOnly" defines nodetool-dev (./src/devOnly.ts) without installed import/default target');
  });

  it("requires the web host's shared runtime ranges even on a type-only entry point", () => {
    write("web/package.json", {
      name: "nodetool", nodetool: { layer: "F5" }, dependencies: { react: "^19.0.0" }
    });
    const violations = auditEditorBoundaries(root).violations;
    expect(violations).toContain("packages/script-editor/package.json: use peerDependencies for react ^19.0.0");
    expect(violations.some((message) => message.includes("packages/ui/"))).toBe(false);
  });

  it("allows an unused optional peer and rejects direct, dynamic and type imports of it", () => {
    const query = "@tanstack/react-query";
    write("web/package.json", {
      name: "nodetool", nodetool: { layer: "F5" }, dependencies: { [query]: "^5.0.0" }
    });
    const declare = (version, optional) => workspace("script-editor", "F3", {
      peerDependencies: { [query]: version },
      peerDependenciesMeta: { [query]: { optional } }
    });
    const check = () => auditEditorBoundaries(root).violations.filter((v) => v.includes("packages/script-editor/"));
    declare("^5.0.0", true);
    expect(check()).toEqual([]);
    write("packages/script-editor/src/index.ts", `
      import { useQuery } from "@tanstack/react-query";
      const read = () => import("@tanstack/react-query");
      type Client = import("@tanstack/react-query").QueryClient;
    `);
    const failures = check();
    expect(failures).toHaveLength(3);
    expect(failures.every((v) => v.includes("optional peer " + query))).toBe(true);
    declare("^4.0.0", true);
    expect(check()).toContain("packages/script-editor/package.json: use peerDependencies for " + query + " ^5.0.0");
    declare("^5.0.0", false);
    write("packages/script-editor/src/index.ts", 'const read = () => import("@tanstack/react-query");');
    expect(check()).toEqual([]);
  });

  it("bans @mui/* and @emotion/* in F1 while requiring opt-in font packages", () => {
    const mui = "@mui/material";
    const emotion = "@emotion/react";
    const font = "@fontsource/inter";
    write("web/package.json", {
      name: "nodetool", nodetool: { layer: "F5" },
      dependencies: { react: "^19.0.0", [mui]: "^7.3.11", [emotion]: "^11.14.0", [font]: "^5.2.8" }
    });
    const uiViolations = () => auditEditorBoundaries(root).violations.filter((v) => v.includes("packages/ui/"));
    workspace("ui", "F1", {
      dependencies: { [mui]: "^7.3.11", [font]: "^5.2.8" },
      peerDependencies: { react: "^19.0.0", [emotion]: "^11.14.0" },
      peerDependenciesMeta: { [emotion]: { optional: true } }
    });
    expect(uiViolations()).toEqual(expect.arrayContaining([
      "packages/ui/package.json: F1 cannot depend on @mui/material",
      "packages/ui/package.json: F1 cannot depend on @emotion/react",
      expect.stringContaining(font)
    ]));
    workspace("ui", "F1", {
      peerDependencies: { react: "^19.0.0", [font]: "^5.2.8" },
      peerDependenciesMeta: { [font]: { optional: true } }
    });
    expect(uiViolations()).toEqual([]);
    write("packages/ui/src/index.ts", 'import "@fontsource/inter/latin-400.css"; import "@mui/material"; import "@emotion/styled";');
    expect(uiViolations()).toEqual(expect.arrayContaining([
      expect.stringContaining("optional peer " + font),
      "packages/ui/src/index.ts: F1 cannot import @mui/material",
      "packages/ui/src/index.ts: F1 cannot import @emotion/styled"
    ]));
  });

  it("lets a standalone host import a core but rejects UI runtimes and kit dependencies", () => {
    workspace("editor-host-memory", "F4", { dependencies: {
      "@nodetool-ai/timeline": "*", "@nodetool-ai/editor-kit": "*", react: "^19.0.0"
    } });
    write("packages/editor-host-memory/src/index.ts", `
      import "@nodetool-ai/timeline";
      export * from "@nodetool-ai/editor-kit";
      void import("react/jsx-runtime");
    `);
    const failures = auditEditorBoundaries(root).violations.filter((v) => v.includes("editor-host-memory/"));
    expect(failures).toEqual(expect.arrayContaining([
      expect.stringContaining("cannot depend on react"),
      expect.stringContaining("cannot depend on @nodetool-ai/editor-kit"),
      expect.stringContaining("cannot import react/jsx-runtime"),
      expect.stringContaining("cannot import @nodetool-ai/editor-kit")
    ]));
    expect(failures.some((message) => message.includes("@nodetool-ai/timeline"))).toBe(false);
  });

  it("rejects cross-package relatives, undeclared imports, private subpaths, aliases and type queries", () => {
    write("packages/script-editor/tsconfig.json", { compilerOptions: { paths: { "app/*": ["../../web/src/*"] } } });
    write("packages/script-editor/src/index.ts", `
      import type { Foo } from "../../storyboard-editor/src/index.js";
      const request = () => import("@nodetool-ai/timeline/private");
      type Thing = import("@nodetool-ai/daemon-client").Thing;
      export * from "app/index";
      export { notify } from "undeclared";
    `);
    const violations = auditEditorBoundaries(root).violations.join("\n");
    expect(violations).toMatch(/cross-workspace.*storyboard-editor/);
    expect(violations).toMatch(/private.*timeline\/private/);
    expect(violations).toMatch(/daemon-client/);
    expect(violations).toMatch(/cross-workspace.*web\/src/);
    expect(violations).toMatch(/undeclared.*undeclared/);
  });

  it("rejects direct package paths and private subpaths in web editors", () => {
    write("web/src/components/jsScript/Editor.ts", `
      import "../../../../packages/editor-kit/src/index";
      import "@nodetool-ai/editor-kit/src/internal";
    `);
    const entries = auditEditorBoundaries(root).baseline["web/src/components/jsScript/Editor.ts"];
    expect(entries).toEqual({
      "private @nodetool-ai/editor-kit/src/internal": 1,
      "cross-workspace packages/editor-kit/src/index.ts": 1
    });
  });

  it("rejects a DOM access executed at module load in a pure core", () => {
    write("packages/timeline/src/index.ts", `
      const get = () => document.createElement('span');
      const name = window.location.host;
      export { get, name };
    `);
    expect(auditEditorBoundaries(root).violations).toEqual([
      "packages/timeline/src/index.ts: DOM access at module load: window"
    ]);
  });

  it("checks manifest closure, peer placement, layer rules and direct network calls", () => {
    workspace("editor-kit", "F2", { dependencies: { "@nodetool-ai/script-editor": "*" } });
    workspace("storyboard-editor", "F3", { dependencies: {
      "@nodetool-ai/script-editor": "*", react: "^19.0.0"
    } });
    workspace("editor-host-memory", "F4", { dependencies: { "@nodetool-ai/editor-kit": "*" } });
    write("packages/editor-kit/src/index.ts", 'export * from "@nodetool-ai/script-editor";');
    write("packages/ui/src/index.ts", "export function read() { return globalThis.fetch('/api'); }");
    write("packages/script-editor/src/helper.ts", 'import("node:fs");');
    const violations = auditEditorBoundaries(root).violations.join("\n");
    expect(violations).toMatch(/editor-kit\/package.json.*script-editor/);
    expect(violations).toMatch(/editor-kit\/src\/index.ts.*script-editor/);
    expect(violations).toMatch(/storyboard-editor.*peerDependencies.*react/);
    expect(violations).toMatch(/storyboard-editor.*script-editor/);
    expect(violations).toMatch(/ui.*globalThis.fetch/);
    expect(violations).toMatch(/helper.ts.*node:fs/);
  });

  it("checks JavaScript worklets even when the editor only imports their URL", () => {
    const worker = "packages/script-editor/src/worker.js";
    write("packages/script-editor/src/index.ts", 'import url from "./worker.js?url";');
    write(worker, 'export const start = (fetch) => fetch("local");');
    expect(auditEditorBoundaries(root).violations).toEqual([]);
    write(worker, 'import "node:fs"; fetch("/api");');
    expect(auditEditorBoundaries(root).violations).toEqual([
      worker + ": F3 cannot import node:fs",
      worker + ": network call must use a port: fetch"
    ]);
  });

  describe("headless React stage layer FS", () => {
    const reactRange = "^19.2.7";

    function setupStage(stageManifest = {}, stageSource = 'import { useState } from "react";\nimport { jsx } from "react/jsx-runtime";\nimport "./stage.css";\nexport { useState, jsx };') {
      write("package.json", {
        workspaces: [
          "web", "packages/canvas-core", "packages/canvas-stage", "packages/ui",
          "packages/editor-kit", "packages/script-editor", "packages/editor-host-memory"
        ]
      });
      write("web/package.json", {
        name: "nodetool", nodetool: { layer: "F5" }, dependencies: { react: reactRange }
      });
      write("web/src/index.ts", "export {};");
      workspace("canvas-core", "F0", {
        exports: {
          ".": { "nodetool-dev": "./src/index.ts", import: "./dist/index.js" },
          "./camera": { "nodetool-dev": "./src/camera.ts", import: "./dist/camera.js" }
        }
      });
      write("packages/canvas-core/src/camera.ts", "export const zoom = 1;");
      workspace("ui", "F1", { peerDependencies: { react: reactRange } });
      workspace("editor-kit", "F2", { peerDependencies: { react: reactRange } });
      workspace("script-editor", "F3", { peerDependencies: { react: reactRange } });
      workspace("editor-host-memory", "F4");
      const layer = Object.hasOwn(stageManifest, "layer") ? stageManifest.layer : "FS";
      const { layer: _ignored, ...rest } = stageManifest;
      write("packages/canvas-stage/package.json", {
        name: "@nodetool-ai/canvas-stage",
        exports: {
          ".": { "nodetool-dev": "./src/index.ts", import: "./dist/index.js" },
          "./styles.css": { "nodetool-dev": "./src/stage.css", default: "./dist/stage.css" }
        },
        ...(layer !== undefined ? { nodetool: { layer } } : {}),
        dependencies: { "@nodetool-ai/canvas-core": "*" },
        peerDependencies: { react: reactRange },
        ...rest
      });
      write("packages/canvas-stage/src/stage.css", ".nt-stage-root { isolation: isolate; }");
      write("packages/canvas-stage/src/index.ts", stageSource);
    }

    const stageViolations = () =>
      auditEditorBoundaries(root).violations.filter((v) => v.includes("packages/canvas-stage/"));

    it("allows FS importing F0 canvas-core, react, react/jsx-runtime and local CSS, and allows F3 and web to import FS", () => {
      setupStage({}, `
        import { useState } from "react";
        import { jsx } from "react/jsx-runtime";
        import { zoom } from "@nodetool-ai/canvas-core/camera";
        import "@nodetool-ai/canvas-core";
        import "./stage.css";
        export { useState, jsx, zoom };
      `);
      workspace("script-editor", "F3", {
        dependencies: { "@nodetool-ai/canvas-stage": "*" },
        peerDependencies: { react: reactRange }
      });
      write("packages/script-editor/src/index.ts", 'export * from "@nodetool-ai/canvas-stage";');
      write("web/src/components/node_editor/Canvas.tsx", 'export * from "@nodetool-ai/canvas-stage";');
      const report = auditEditorBoundaries(root);
      expect(report.violations).toEqual([]);
      expect(report.workflow).toEqual({});
    });

    it("requires nodetool.layer FS on packages/canvas-stage", () => {
      setupStage({ layer: undefined });
      expect(stageViolations()).toEqual([
        "packages/canvas-stage/package.json: expected nodetool.layer FS"
      ]);
      setupStage({ layer: "F2" });
      expect(stageViolations()).toContain(
        "packages/canvas-stage/package.json: expected nodetool.layer FS"
      );
    });

    it("enforces non-optional react peer matching web and rejects extra peers or direct react deps", () => {
      setupStage({ dependencies: { "@nodetool-ai/canvas-core": "*", react: reactRange }, peerDependencies: {} });
      expect(stageViolations()).toEqual([
        "packages/canvas-stage/package.json: use peerDependencies for react " + reactRange
      ]);

      setupStage({
        optionalDependencies: { react: reactRange },
        peerDependencies: { react: reactRange }
      });
      expect(stageViolations()).toEqual([
        "packages/canvas-stage/package.json: use peerDependencies for react " + reactRange
      ]);

      setupStage({
        peerDependencies: { react: reactRange },
        peerDependenciesMeta: { react: { optional: true } }
      });
      expect(stageViolations()).toEqual(expect.arrayContaining([
        "packages/canvas-stage/package.json: use peerDependencies for react " + reactRange,
        "packages/canvas-stage/src/index.ts: cannot import optional peer react"
      ]));

      setupStage({ peerDependencies: { react: "^18.0.0" } });
      expect(stageViolations()).toEqual([
        "packages/canvas-stage/package.json: use peerDependencies for react " + reactRange
      ]);

      setupStage({
        peerDependencies: { react: reactRange, "react-dom": reactRange },
        peerDependenciesMeta: { "react-dom": { optional: true } }
      });
      expect(stageViolations()).toEqual([
        "packages/canvas-stage/package.json: FS cannot declare peerDependency react-dom"
      ]);
    });

    it.each([
      "@nodetool-ai/ui",
      "@nodetool-ai/editor-kit",
      "@mui/material",
      "@emotion/react",
      "@xyflow/react",
      "@earendil-works/elanor-react",
      "react-dom",
      "i18next"
    ])("rejects FS depending on or importing %s", (forbidden) => {
      setupStage(
        { dependencies: { "@nodetool-ai/canvas-core": "*", [forbidden]: "*" } },
        `import "${forbidden}";\nexport {};`
      );
      expect(stageViolations()).toEqual([
        `packages/canvas-stage/package.json: FS cannot depend on ${forbidden}`,
        `packages/canvas-stage/src/index.ts: FS cannot import ${forbidden}`
      ]);
    });

    it("rejects non-allowlisted react subpaths, manifest jsx-runtime, Node builtins, and network calls in FS", () => {
      setupStage(
        { dependencies: { "@nodetool-ai/canvas-core": "*", "react/jsx-runtime": "*" } },
        `
        import "react/jsx-dev-runtime";
        import "node:fs";
        export function load() { return fetch("/api"); }
        export function connect() { return new WebSocket("ws://localhost"); }
      `
      );
      expect(stageViolations()).toEqual([
        "packages/canvas-stage/package.json: FS cannot depend on react/jsx-runtime",
        "packages/canvas-stage/src/index.ts: FS cannot import react/jsx-dev-runtime",
        "packages/canvas-stage/src/index.ts: FS cannot import node:fs",
        "packages/canvas-stage/src/index.ts: network call must use a port: fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: WebSocket"
      ]);
    });

    it("catches bracketed, aliased, destructured, bound and reflected network calls in FS and F1-F3", () => {
      setupStage({}, `
        export function run() {
          globalThis.fetch("/a");
          window.fetch("/b");
          self.fetch("/c");
          window["fetch"]("/d");
          globalThis["fetch"]("/e");
          window["fet" + "ch"]("/f");
          new window["WebSocket"]("ws://1");
          new globalThis["WebSocket"]("ws://2");
          const f = globalThis.fetch;
          f("/g");
          const { fetch: df } = window;
          df("/h");
          const WS = window["WebSocket"];
          new WS("ws://3");
          const g = self;
          g["fetch"]("/i");
          const bound = window.fetch.bind(window);
          bound("/j");
          let late: typeof globalThis.fetch;
          late = globalThis.fetch;
          late("/k");
          window.fetch.call(window, "/l");
          Reflect.apply(fetch, globalThis, ["/m"]);
          Reflect.construct(WebSocket, ["ws://4"]);
        }
      `);
      write("packages/ui/src/index.ts", `
        export function read() {
          const { fetch: f } = globalThis;
          return f("/ui");
        }
      `);
      write("packages/script-editor/src/index.ts", `
        export function connect() {
          return new window["WebSocket"]("ws://editor");
        }
      `);
      const report = auditEditorBoundaries(root);
      expect(report.violations.filter((v) => v.includes("packages/canvas-stage/"))).toEqual([
        "packages/canvas-stage/src/index.ts: network call must use a port: globalThis.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: window.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: self.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: window.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: globalThis.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: window.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: window.WebSocket",
        "packages/canvas-stage/src/index.ts: network call must use a port: globalThis.WebSocket",
        "packages/canvas-stage/src/index.ts: network call must use a port: globalThis.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: window.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: window.WebSocket",
        "packages/canvas-stage/src/index.ts: network call must use a port: self.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: window.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: globalThis.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: window.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: WebSocket"
      ]);
      expect(report.violations.filter((v) => v.includes("packages/ui/"))).toEqual([
        "packages/ui/src/index.ts: network call must use a port: globalThis.fetch"
      ]);
      expect(report.violations.filter((v) => v.includes("packages/script-editor/"))).toEqual([
        "packages/script-editor/src/index.ts: network call must use a port: window.WebSocket"
      ]);
    });

    it("preserves local-implementation exemptions for fetch and WebSocket in FS", () => {
      setupStage({}, `
        export type FetchLike = typeof globalThis.fetch;
        export const label = "fetch";
        function fetch(url: string) { return url; }
        class WebSocket { constructor(public url: string) {} }
        export function localCalls(injected: { fetch: (u: string) => string }) {
          const arrow = (u: string) => u;
          const { fetch: portFetch } = injected;
          const fakeWindow = { fetch: arrow };
          const window = fakeWindow;
          return [
            fetch("/local"),
            new WebSocket("local"),
            portFetch("/port"),
            window.fetch("/shadowed"),
            window["fetch"]("/shadowed-bracket")
          ];
        }
        export function paramFetch(fetch: (u: string) => string) {
          return fetch("/param");
        }
      `);
      expect(stageViolations()).toEqual([]);
    });

    it("rejects production modules reaching excluded story, test, or mock files and audits their imports", () => {
      setupStage({}, 'export * from "./demo.stories.ts";');
      write("packages/canvas-stage/src/demo.stories.ts", 'import "react-dom";\nexport const demo = 1;');
      expect(stageViolations()).toEqual([
        "packages/canvas-stage/src/index.ts: production source imports excluded file packages/canvas-stage/src/demo.stories.ts",
        "packages/canvas-stage/src/demo.stories.ts: FS cannot import react-dom"
      ]);

      setupStage({}, 'export * from "./__mocks__/bridge";');
      write("packages/canvas-stage/src/__mocks__/bridge.ts", 'export const run = () => window["fetch"]("/api");');
      expect(stageViolations()).toEqual([
        "packages/canvas-stage/src/index.ts: production source imports excluded file packages/canvas-stage/src/__mocks__/bridge.ts",
        "packages/canvas-stage/src/__mocks__/bridge.ts: network call must use a port: window.fetch"
      ]);

      // Unimported stories and tests remain excluded from production auditing.
      setupStage();
      write("packages/canvas-stage/src/demo.stories.ts", 'import "react-dom";\nexport const demo = () => fetch("/api");');
      write("packages/canvas-stage/src/__tests__/stage.test.ts", 'import "react-dom";\nexport const testRun = () => fetch("/api");');
      expect(stageViolations()).toEqual([]);

      // Public package.json exports targeting ./dist/<excluded>.js map back to src/ and fail.
      setupStage({
        exports: {
          ".": { "nodetool-dev": "./src/index.ts", import: "./dist/index.js" },
          "./demo": { import: "./dist/demo.stories.js", default: "./dist/demo.stories.js" }
        }
      });
      write("packages/canvas-stage/src/demo.stories.ts", 'import "react-dom";\nexport const demo = () => fetch("/api");');
      expect(stageViolations()).toEqual([
        "packages/canvas-stage/package.json: export references excluded file packages/canvas-stage/src/demo.stories.ts",
        "packages/canvas-stage/src/demo.stories.ts: FS cannot import react-dom",
        "packages/canvas-stage/src/demo.stories.ts: network call must use a port: fetch"
      ]);
    });

    it("expands wildcard manifest exports against source candidates and honors exclusions (ASTRA-25)", () => {
      // Wildcard exports (`"./*": "./dist/*.js"`) expand against source candidates and catch excluded files (ASTRA-25).
      setupStage({
        exports: {
          ".": { "nodetool-dev": "./src/index.ts", import: "./dist/index.js" },
          "./*": "./dist/*.js"
        }
      });
      write("packages/canvas-stage/src/demo.stories.ts", 'import "react-dom";\nexport const demo = () => fetch("/api");');
      expect(stageViolations()).toEqual([
        "packages/canvas-stage/package.json: export references excluded file packages/canvas-stage/src/demo.stories.ts",
        "packages/canvas-stage/src/demo.stories.ts: FS cannot import react-dom",
        "packages/canvas-stage/src/demo.stories.ts: network call must use a port: fetch"
      ]);

      // Exact and wildcard null exclusions override wildcard exports cleanly (ASTRA-25).
      setupStage({
        exports: {
          ".": { "nodetool-dev": "./src/index.ts", import: "./dist/index.js" },
          "./*": "./dist/*.js",
          "./demo.stories": null
        }
      });
      write("packages/canvas-stage/src/demo.stories.ts", 'import "react-dom";\nexport const demo = () => fetch("/api");');
      expect(stageViolations()).toEqual([]);

      setupStage({
        exports: {
          ".": { "nodetool-dev": "./src/index.ts", import: "./dist/index.js" },
          "./*": "./dist/*.js",
          "./*.stories": null
        }
      });
      write("packages/canvas-stage/src/demo.stories.ts", 'import "react-dom";\nexport const demo = () => fetch("/api");');
      expect(stageViolations()).toEqual([]);
    });

    it("merges conditional/ternary arrays, resolves const numeric indexes, and gates destructuring defaults on undefined (ASTRA-24)", () => {
      setupStage({}, `
        export function conditionalArrays(flag: boolean) {
          const local = (u: string) => u;
          let f: Array<(u: string) => unknown> = [local];
          if (flag) {
            f = [globalThis.fetch];
          }
          const [r] = f;
          r("/cond-arr");

          const t = flag ? [window.fetch] : [local];
          const [r2] = t;
          r2("/ternary-arr");

          const i = 0;
          f[i]("/const-index");
        }
      `);
      expect(stageViolations()).toEqual([
        "packages/canvas-stage/src/index.ts: network call must use a port: globalThis.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: window.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: globalThis.fetch"
      ]);

      // Destructuring defaults do NOT fire when bound slot is provably defined.
      setupStage({}, `
        export function definedDefaults(localParam: (u: string) => string) {
          const local = (u: string) => u;
          const [a = globalThis.fetch] = [local];
          a("/safe-1");
          const [b = window.fetch] = [localParam];
          b("/safe-2");
          const { fn = self.fetch } = { fn: local };
          fn("/safe-3");
        }
      `);
      expect(stageViolations()).toEqual([]);

      // Destructuring defaults DO fire when bound slot may be undefined.
      setupStage({}, `
        type MaybeFn = ((u: string) => unknown) | undefined;
        type Opt<T> = T | undefined;
        export function maybeUndefinedDefaults(
          flag: boolean,
          optParam?: (u: string) => string,
          aliasParam: MaybeFn = undefined,
          genericOpt: Opt<(u: string) => unknown> = undefined
        ) {
          const local = (u: string) => u;
          const [a = globalThis.fetch] = [];
          a("/empty");
          const [b = window.fetch] = [undefined];
          b("/undef");
          const [c = self.fetch] = [, local];
          c("/omitted");
          const [d = globalThis.fetch] = flag ? [local] : [];
          d("/short-branch");
          const [e = window.fetch] = [optParam];
          e("/opt-param");
          const [f = globalThis.fetch] = [aliasParam];
          f("/alias-opt");
          const { fn: g = self.fetch } = { fn: genericOpt };
          g("/generic-opt");
          const fn = optParam;
          const { fn: h = window.fetch } = { fn };
          h("/shorthand-opt");
        }
      `);
      expect(stageViolations()).toEqual([
        "packages/canvas-stage/src/index.ts: network call must use a port: globalThis.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: window.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: self.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: globalThis.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: window.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: globalThis.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: self.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: window.fetch"
      ]);
    });

    it("expands multi-wildcard manifest exports (ASTRA-25)", () => {
      setupStage({
        exports: {
          ".": { "nodetool-dev": "./src/index.ts", import: "./dist/index.js" },
          "./*": "./dist/*/*.js"
        }
      });
      write("packages/canvas-stage/src/demo.stories/demo.stories.ts", 'import "react-dom";\nexport const demo = () => fetch("/api");');
      expect(stageViolations()).toEqual([
        "packages/canvas-stage/package.json: export references excluded file packages/canvas-stage/src/demo.stories/demo.stories.ts",
        "packages/canvas-stage/src/demo.stories/demo.stories.ts: FS cannot import react-dom",
        "packages/canvas-stage/src/demo.stories/demo.stories.ts: network call must use a port: fetch"
      ]);
    });

    it("enforces F3 export parity on unwrapped conditional root exports (W0-18)", () => {
      workspace("script-editor", "F3", {
        exports: {
          "nodetool-dev": "./src/index.ts",
          import: "./dist/wrong.js"
        }
      });
      write("packages/script-editor/src/index.ts", "export const ok = 1;\n");
      const mismatches = auditEditorBoundaries(root).violations.filter((v) => v.startsWith("packages/script-editor/"));
      expect(mismatches).toEqual([
        'packages/script-editor/package.json: export "." nodetool-dev (./src/index.ts) does not match installed target (./dist/wrong.js)'
      ]);
    });

    it("handles nested loop back-edges and dominating unconditional assignments inside loops (ASTRA2-6)", () => {
      setupStage({}, `
        export function nestedLoopBackEdge() {
          const local = (u: string) => u;
          let r: (u: string) => unknown = local;
          for (let i = 0; i < 2; i++) {
            for (let j = 0; j < 2; j++) {
              r("/nested");
            }
            r = globalThis.fetch;
          }
        }
      `);
      expect(stageViolations()).toEqual([
        "packages/canvas-stage/src/index.ts: network call must use a port: globalThis.fetch"
      ]);

      // Dominating unconditional assignment OR loop-local declaration initializer supersedes trailing fetch.
      setupStage({}, `
        export function dominatingOverrideInLoop() {
          const local = (u: string) => u;
          let r: (u: string) => unknown = globalThis.fetch;
          for (let i = 0; i < 2; i++) {
            r = local;
            r("/safe-every-iter");
            r = globalThis.fetch;
          }
        }
        export function loopLocalInitializedDecl() {
          const local = (u: string) => u;
          for (let i = 0; i < 2; i++) {
            let r: (u: string) => unknown = local;
            r("/safe-loop-local");
            r = globalThis.fetch;
          }
        }
      `);
      expect(stageViolations()).toEqual([]);

      // Kill outside inner loop still allows inner loop's own back-edge to reach.
      setupStage({}, `
        export function outerKillInnerBackEdge() {
          const local = (u: string) => u;
          let r: (u: string) => unknown = globalThis.fetch;
          for (let i = 0; i < 2; i++) {
            r = local;
            for (let j = 0; j < 2; j++) {
              r("/inner-back-edge");
              r = self.fetch;
            }
          }
        }
      `);
      expect(stageViolations()).toEqual([
        "packages/canvas-stage/src/index.ts: network call must use a port: self.fetch"
      ]);
    });

    it("catches array destructuring (nested and rest) and respects reaching-definition order for reassignments", () => {
      setupStage({}, `
        export function arrays() {
          const [request] = [globalThis.fetch];
          request("/arr");
          const [, [WS]] = [null, [window["WebSocket"]]];
          new WS("ws://nested");
          const [, ...rest] = [null, self.fetch];
          const [fromRest] = rest;
          fromRest("/rest");
          const [{ fetch: fromObjInArr }] = [window];
          fromObjInArr("/obj-in-arr");
          const fns = [globalThis.fetch];
          fns[0]("/indexed");
        }
      `);
      expect(stageViolations()).toEqual([
        "packages/canvas-stage/src/index.ts: network call must use a port: globalThis.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: window.WebSocket",
        "packages/canvas-stage/src/index.ts: network call must use a port: self.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: window.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: globalThis.fetch"
      ]);

      // Unconditional reassignment to a local implementation supersedes earlier global initializer (ASTRA2-6).
      setupStage({}, `
        export async function substitutedLocal() {
          let request: typeof globalThis.fetch = globalThis.fetch;
          request = async () => ({} as Response);
          return request("/local");
        }
        export async function localBeforeLaterGlobal() {
          let req: (url: string) => string = (u) => u;
          req("/safe-first");
          return req("/still-safe");
        }
      `);
      expect(stageViolations()).toEqual([]);

      // Ambiguous conditional branch or loop back-edge stays conservative and flags global calls.
      setupStage({}, `
        export function conditionalOverride(useLocal: boolean) {
          let request: typeof globalThis.fetch = globalThis.fetch;
          if (useLocal) {
            request = async () => ({} as Response);
          }
          return request("/maybe-remote");
        }
        export function conditionalGlobalAfterLocal(useRemote: boolean) {
          let request: typeof globalThis.fetch = globalThis.fetch;
          request = async () => ({} as Response);
          if (useRemote) {
            request = window.fetch;
          }
          return request("/maybe-window");
        }
        export function loopBackEdge() {
          let request: typeof globalThis.fetch = async () => ({} as Response);
          for (let i = 0; i < 2; i++) {
            request("/loop");
            request = self.fetch;
          }
        }
      `);
      expect(stageViolations()).toEqual([
        "packages/canvas-stage/src/index.ts: network call must use a port: globalThis.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: window.fetch",
        "packages/canvas-stage/src/index.ts: network call must use a port: self.fetch"
      ]);
    });

    it("rejects F0 and F4 depending on or importing FS", () => {
      setupStage();
      workspace("canvas-core", "F0", {
        dependencies: { "@nodetool-ai/canvas-stage": "*" }
      });
      write("packages/canvas-core/src/index.ts", 'export * from "@nodetool-ai/canvas-stage";');
      workspace("editor-host-memory", "F4", {
        dependencies: { "@nodetool-ai/canvas-stage": "*" }
      });
      write("packages/editor-host-memory/src/index.ts", 'export * from "@nodetool-ai/canvas-stage";');
      const failures = auditEditorBoundaries(root).violations.filter(
        (v) => v.includes("canvas-core/") || v.includes("editor-host-memory/")
      );
      expect(failures).toEqual([
        "packages/canvas-core/package.json: F0 cannot depend on @nodetool-ai/canvas-stage",
        "packages/canvas-core/src/index.ts: F0 cannot import @nodetool-ai/canvas-stage",
        "packages/editor-host-memory/package.json: F4 cannot depend on @nodetool-ai/canvas-stage",
        "packages/editor-host-memory/src/index.ts: F4 cannot import @nodetool-ai/canvas-stage"
      ]);
    });
  });

  describe("F5 @nodetool-ai/ui-mui-compat and F1 @base-ui/react boundaries", () => {
    const reactRange = "^19.2.7";

    function setupCompat() {
      write("package.json", {
        workspaces: [
          "web", "packages/canvas-core", "packages/canvas-stage", "packages/ui",
          "packages/ui-mui-compat", "packages/editor-kit", "packages/script-editor",
          "packages/editor-host-memory"
        ]
      });
      write("web/package.json", {
        name: "nodetool",
        nodetool: { layer: "F5" },
        dependencies: { react: reactRange, "react-dom": reactRange }
      });
      write("web/src/index.ts", 'export * from "@nodetool-ai/ui-mui-compat";');
      workspace("canvas-core", "F0");
      workspace("canvas-stage", "FS", { peerDependencies: { react: reactRange } });
      workspace("ui", "F1", {
        dependencies: { "@base-ui/react": "^1.10.0" },
        peerDependencies: { react: reactRange, "react-dom": reactRange }
      });
      write("packages/ui/src/index.ts", 'export * from "@base-ui/react";');
      workspace("ui-mui-compat", "F5");
      workspace("editor-kit", "F2", { peerDependencies: { react: reactRange, "react-dom": reactRange } });
      workspace("script-editor", "F3", { peerDependencies: { react: reactRange, "react-dom": reactRange } });
      workspace("editor-host-memory", "F4");
    }

    it("requires nodetool.layer F5 on packages/ui-mui-compat and allows @base-ui/react in F1", () => {
      setupCompat();
      expect(auditEditorBoundaries(root).violations).toEqual([]);
      workspace("ui-mui-compat", "F1");
      expect(auditEditorBoundaries(root).violations).toContain(
        "packages/ui-mui-compat/package.json: expected nodetool.layer F5"
      );
    });

    it.each([
      ["canvas-core", "F0"],
      ["canvas-stage", "FS"],
      ["ui", "F1"],
      ["editor-kit", "F2"],
      ["script-editor", "F3"],
      ["editor-host-memory", "F4"]
    ])("forbids %s (%s) from depending on or importing @nodetool-ai/ui-mui-compat", (dir, layer) => {
      setupCompat();
      const extraPeers = layer === "FS"
        ? { react: reactRange }
        : ["F1", "F2", "F3"].includes(layer)
          ? { react: reactRange, "react-dom": reactRange }
          : {};
      workspace(dir, layer, {
        dependencies: { "@nodetool-ai/ui-mui-compat": "*" },
        peerDependencies: extraPeers
      });
      write(`packages/${dir}/src/index.ts`, 'export * from "@nodetool-ai/ui-mui-compat";');
      const failures = auditEditorBoundaries(root).violations.filter((v) => v.includes(`packages/${dir}/`));
      expect(failures).toEqual([
        `packages/${dir}/package.json: ${layer} cannot depend on @nodetool-ai/ui-mui-compat`,
        `packages/${dir}/src/index.ts: ${layer} cannot import @nodetool-ai/ui-mui-compat`
      ]);
    });

    it("forbids optional peer dependency on @nodetool-ai/ui-mui-compat in F2/F3", () => {
      setupCompat();
      workspace("editor-kit", "F2", {
        peerDependencies: { react: reactRange, "react-dom": reactRange, "@nodetool-ai/ui-mui-compat": "*" },
        peerDependenciesMeta: { "@nodetool-ai/ui-mui-compat": { optional: true } }
      });
      expect(auditEditorBoundaries(root).violations).toContain(
        "packages/editor-kit/package.json: F2 cannot depend on @nodetool-ai/ui-mui-compat"
      );
    });
  });
});
