import { afterEach, describe, expect, it } from "vitest";
import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inspectMinimalTree, assertNoRemovedAggregate } from "../minimal-dependency-guard.mjs";

const REPO = resolve(import.meta.dirname, "../..");

const temporary = [];
function fixture(files, manifest = {}) {
  const directory = mkdtempSync(join(tmpdir(), "minimal-guard-"));
  temporary.push(directory);
  writeFileSync(join(directory, "package.json"), JSON.stringify({ name: "lean-fixture", ...manifest }));
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(directory, "dist"), { recursive: true });
    writeFileSync(join(directory, "dist", name), body);
  }
  return directory;
}
afterEach(() => { for (const directory of temporary.splice(0)) { rmSync(directory, { recursive: true, force: true }); } });
describe("minimal dependency guard", () => {
  it("counts inspected runtime and declaration files", () => {
    expect(inspectMinimalTree([fixture({ "index.js": "export const ready = true", "index.d.ts": "export declare const ready: boolean" })])).toEqual({ inspectedFiles: 2, packages: 1 });
  });
  it("fails a deliberately forbidden declaration import", () => {
    expect(() => inspectMinimalTree([fixture({ "index.d.ts": "export { Browser } from '@nodetool-ai/browser';" })])).toThrow("Forbidden minimal dependency");
  });
  it("fails dynamic runtime imports and optional dependency edges", () => {
    expect(() => inspectMinimalTree([fixture({ "index.js": "await import('node-av')" })])).toThrow("node-av");
    expect(() => inspectMinimalTree([fixture({ "index.js": "export {}" }, { optionalDependencies: { sharp: "*" } })])).toThrow("sharp");
  });
  it("ignores examples in comments and uninstalled optional peers", () => {
    expect(inspectMinimalTree([fixture({ "index.d.ts": '/** import("@nodetool-ai/browser") is an example */\nexport declare const ready: boolean' }, { peerDependencies: { "@aws-sdk/client-rds-data": "*" }, peerDependenciesMeta: { "@aws-sdk/client-rds-data": { optional: true } } })]).inspectedFiles).toBe(1);
  });
  it("rejects required peers and declaration import types", () => {
    expect(() => inspectMinimalTree([fixture({ "index.js": "export {}" }, { peerDependencies: { "@aws-sdk/client-rds-data": "*" } })])).toThrow("Forbidden");
    expect(() => inspectMinimalTree([fixture({ "index.d.ts": 'export type Browser = import("@nodetool-ai/browser").Browser;' })])).toThrow("Forbidden");
  });
  it.each(["webgpu", "@huggingface/inference", "@tensorflow/tfjs", "@modelcontextprotocol/sdk", "@aws-sdk/client-s3", "@swc/core"])("rejects forbidden external package %s", name => {
    expect(() => inspectMinimalTree([fixture({ "index.d.ts": `export type Value = import("${name}").Value` })])).toThrow("Forbidden");
  });
  it("follows external package exports into declarations without scanning unused adapters", () => {
    const root = fixture({ "index.js": 'import { ready } from "third-party"; export { ready };' });
    const external = join(root, "node_modules", "third-party");
    mkdirSync(external, { recursive: true });
    writeFileSync(join(external, "package.json"), JSON.stringify({ name: "third-party", type: "module", exports: { ".": { types: "./index.d.ts", import: "./index.js" } } }));
    writeFileSync(join(external, "index.js"), "export const ready = true;");
    writeFileSync(join(external, "index.d.ts"), "export declare const ready: boolean;");
    writeFileSync(join(external, "unused-adapter.d.ts"), 'export type Cloud = import("@aws-sdk/client-s3").Cloud;');
    expect(inspectMinimalTree([root, external]).inspectedFiles).toBe(3);
    writeFileSync(join(external, "index.d.ts"), 'export type Browser = import("@nodetool-ai/browser").Browser;');
    expect(() => inspectMinimalTree([root, external])).toThrow("Forbidden minimal dependency @nodetool-ai/browser");
    writeFileSync(join(external, "index.d.ts"), "export declare const ready: boolean;");
    writeFileSync(join(external, "index.js"), 'import "webgpu"; export const ready = true;');
    expect(() => inspectMinimalTree([root, external])).toThrow("Forbidden minimal dependency webgpu");
  });
  it.each([
    "@hyzyla/pdfium",
    "@nodetool-ai/asset-services",
    "@nodetool-ai/document-services",
    "@nodetool-ai/native-runtime",
    "@nodetool-ai/native-runtime-darwin-arm64",
    "@nodetool-ai/native-runtime-darwin-x64",
    "@nodetool-ai/native-runtime-linux-x64",
    "@nodetool-ai/native-runtime-win32-x64",
    "@nodetool-ai/service-runtime"
  ])("rejects actual optional or heavy runtime edge %s", name => {
    expect(() => inspectMinimalTree([fixture({ "index.d.ts": `export type Document = import("${name}").Document;` })])).toThrow(name);
  });
  it("allows @nodetool-ai/native-services leaf package and its subpaths while enforcing its own dependencies", () => {
    const cli = fixture(
      {
        "index.js": [
          'import "@nodetool-ai/native-services";',
          'import "@nodetool-ai/native-services/catalog";',
          'import "@nodetool-ai/native-services/backend-selection";',
          'import "@nodetool-ai/native-services/locator";',
          'import "@nodetool-ai/native-services/process";',
          'import "@nodetool-ai/native-services/diagnostics";',
          'import "@nodetool-ai/native-services/catalog.json" with { type: "json" };',
          "export const ok = true;"
        ].join("\n"),
        "index.d.ts": 'export type Service = import("@nodetool-ai/native-services/locator").ResolvedService;'
      },
      { name: "@nodetool-ai/cli", dependencies: { "@nodetool-ai/native-services": "*" } }
    );
    expect(inspectMinimalTree([cli], { entryPackageName: "@nodetool-ai/cli" })).toEqual({ inspectedFiles: 2, packages: 1 });

    // Real packed surface of packages/native-services must pass the guard cleanly.
    const packedLeaf = mkdtempSync(join(tmpdir(), "minimal-guard-native-services-"));
    temporary.push(packedLeaf);
    cpSync(join(REPO, "packages/native-services/package.json"), join(packedLeaf, "package.json"));
    cpSync(join(REPO, "packages/native-services/catalog.json"), join(packedLeaf, "catalog.json"));
    cpSync(join(REPO, "packages/native-services/dist"), join(packedLeaf, "dist"), { recursive: true });
    expect(inspectMinimalTree([packedLeaf]).packages).toBe(1);

    // Allowing @nodetool-ai/native-services must never exempt transitive forbidden dependencies.
    const contaminatedDep = fixture(
      { "index.js": "export {};" },
      { name: "@nodetool-ai/native-services", dependencies: { "@nodetool-ai/native-runtime": "*" } }
    );
    expect(() => inspectMinimalTree([contaminatedDep])).toThrow("@nodetool-ai/native-runtime");

    const contaminatedImport = fixture(
      { "index.js": 'import "@nodetool-ai/service-runtime"; export {};' },
      { name: "@nodetool-ai/native-services" }
    );
    expect(() => inspectMinimalTree([contaminatedImport])).toThrow("@nodetool-ai/service-runtime");
  });
  it("checks declaration type reference directives", () => {
    expect(() => inspectMinimalTree([fixture({ "index.d.ts": '/// <reference types="@nodetool-ai/browser" />\nexport {};' })])).toThrow("Forbidden");
  });
  it("allows CLI only as the selected lean root and rejects cli-full edges", () => {
    const directory = fixture({ "index.js": "export {}" }, { name: "@nodetool-ai/cli" });
    expect(() => inspectMinimalTree([directory])).toThrow("Forbidden");
    expect(inspectMinimalTree([directory], { entryPackageName: "@nodetool-ai/cli" }).packages).toBe(1);
    const broad = fixture({ "index.js": "export {}" }, { name: "@nodetool-ai/cli", dependencies: { "@nodetool-ai/cli-full": "*" } });
    expect(() => inspectMinimalTree([broad], { entryPackageName: "@nodetool-ai/cli" })).toThrow("cli-full");
  });
  it.each(["dependencies", "optionalDependencies", "peerDependencies"])("rejects aggregate edges in optional artifact %s", field => {
    expect(() => assertNoRemovedAggregate({ name: "@nodetool-ai/cli-workflow", [field]: { "@nodetool-ai/cli-full": "*" } }, "feature manifest")).toThrow("cli-full");
    expect(() => assertNoRemovedAggregate({ name: "@nodetool-ai/cli-workflow", [field]: { "@nodetool-ai/runtime": "*" } }, "feature manifest")).not.toThrow();
  });
  it("rejects the aggregate artifact itself", () => {
    expect(() => assertNoRemovedAggregate({ name: "@nodetool-ai/cli-full" }, "release artifact")).toThrow("cli-full");
  });
  it.each([undefined, "sandbox"])("never admits the removed aggregate as an entry package (%s)", profile => {
    const directory = fixture({ "index.js": "export {}" }, { name: "@nodetool-ai/cli-full" });
    expect(() => inspectMinimalTree([directory], { entryPackageName: "@nodetool-ai/cli-full", profile })).toThrow("cli-full");
  });
  it.each(["ink", "react", "react-reconciler", "@nodetool-ai/deploy", "@nodetool-ai/compute", "@nodetool-ai/cli-workflows", "@nodetool-ai/cli-harness"])("rejects terminal or deployment overhead %s", name => {
    expect(() => inspectMinimalTree([fixture({ "index.d.ts": `export type Value = import("${name}").Value` })], { entryPackageName: "@nodetool-ai/cli" })).toThrow("Forbidden");
  });
  it("admits only audited QuickJS packages in the explicit sandbox profile", () => {
    const sandbox = fixture({ "index.js": "export {}" }, { name: "@nodetool-ai/sandbox-runtime", dependencies: { "quickjs-emscripten-core": "*" } });
    expect(() => inspectMinimalTree([sandbox])).toThrow("Forbidden");
    expect(inspectMinimalTree([sandbox], { profile: "sandbox" }).packages).toBe(1);
    const heavy = fixture({ "index.d.ts": 'export type GPU = import("webgpu").GPU;' }, { name: "@nodetool-ai/sandbox-runtime" });
    expect(() => inspectMinimalTree([heavy], { profile: "sandbox" })).toThrow("webgpu");
  });
  it.each(["index.js", "index.d.ts"])("rejects compiler edges in sandbox %s", file => {
    const source = file.endsWith(".d.ts") ? 'export type Compiler = import("typescript").CompilerOptions;' : 'export const compiler = import("typescript");';
    const directory = fixture({ [file]: source }, { name: "@nodetool-ai/sandbox-runtime" });
    expect(() => inspectMinimalTree([directory], { profile: "sandbox" })).toThrow("Forbidden minimal dependency typescript");
  });
  it("audits pure sandbox contract subpaths without treating them as optional packages", () => {
    const directory = fixture({ "index.d.ts": 'export type Contract = import("@nodetool-ai/protocol/sandbox-package").Contract;', "sandbox-package.d.ts": "export interface Contract { readonly id: string }" }, { name: "@nodetool-ai/protocol", exports: { "./sandbox-package": "./dist/sandbox-package.d.ts" } });
    expect(inspectMinimalTree([directory]).inspectedFiles).toBe(2);
    writeFileSync(join(directory, "dist/sandbox-package.d.ts"), 'export type Decoder = import("node-av").Decoder;');
    expect(() => inspectMinimalTree([directory])).toThrow("node-av");
  });
  it("fails when nothing was inspected", () => {
    expect(() => inspectMinimalTree([fixture({})])).toThrow("inspected no");
  });
});
