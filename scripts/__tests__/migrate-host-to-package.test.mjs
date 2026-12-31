import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rollbackJournal, runMigrateHostToPackage } from "../migrate-host-to-package.mjs";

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
  root = mkdtempSync(join(tmpdir(), "migrate-host-"));
  write("package.json", {
    workspaces: [
      "packages/ui",
      "packages/editor-kit",
      "packages/timeline-editor",
      "packages/sketch-editor",
      "web"
    ]
  });
  write("packages/ui/package.json", {
    name: "@nodetool-ai/ui",
    type: "module",
    nodetool: { layer: "F1" },
    exports: { ".": { "nodetool-dev": "./src/index.ts" } }
  });
  write("packages/ui/src/index.ts", "export const FlexRow = () => null; export const Button = () => null;\n");
  write("packages/editor-kit/package.json", {
    name: "@nodetool-ai/editor-kit",
    type: "module",
    nodetool: { layer: "F2" },
    exports: { "./media": { "nodetool-dev": "./src/media.tsx" } }
  });
  write(
    "packages/editor-kit/src/media.tsx",
    "export const ResponsiveImage = () => null; export const useResolvedMediaUri = () => null;\n"
  );
  write("packages/timeline-editor/package.json", {
    name: "@nodetool-ai/timeline-editor",
    type: "module",
    nodetool: { layer: "F3" },
    exports: {
      ".": { "nodetool-dev": "./src/index.ts" },
      "./stores/*": { "nodetool-dev": "./src/stores/*.ts" }
    },
    dependencies: {
      "@nodetool-ai/ui": "*",
      "@nodetool-ai/editor-kit": "*"
    }
  });
  write("packages/timeline-editor/tsconfig.json", {
    compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "bundler" },
    references: [{ path: "../ui" }, { path: "../editor-kit" }]
  });
  write("packages/timeline-editor/src/index.ts", "export {};\n");
  write("packages/timeline-editor/src/stores/clipLookup.ts", "export function findClip() { return null; }\n");
  write("packages/sketch-editor/package.json", {
    name: "@nodetool-ai/sketch-editor",
    type: "module",
    nodetool: { layer: "F3" },
    exports: { ".": { "nodetool-dev": "./src/index.ts" } }
  });
  write("packages/sketch-editor/src/index.ts", "export const Sketch = () => null;\n");

  write("web/package.json", { name: "nodetool-web", type: "module", nodetool: { layer: "F5" } });
  write("web/tsconfig.json", {
    compilerOptions: {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "bundler",
      baseUrl: ".",
      paths: { "@/*": ["./src/*"] }
    }
  });
  write(
    "web/src/components/ui_primitives/index.ts",
    "export const FlexRow = () => null; export const ResponsiveImage = () => null; export const MediaThumbnail = () => null;\n"
  );
  write(
    "web/src/hooks/useResolvedMediaUri.ts",
    `export function useResolvedMediaUri() { return null; }
export function useResolvedMedia() { return null; }
export function useResolvedMediaUris() { return []; }
export type MediaLocator = string;
export default useResolvedMediaUri;
`
  );
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("migrate-host-to-package", () => {
  it("flags SCC cycles, destination collisions, web-only blockers, illegal F3->F3 imports, and style debt in preflight", () => {
    write("packages/timeline-editor/src/components/pianoRoll/Colliding.ts", "export const exists = 1;\n");

    write(
      "web/src/editor_host/timeline/components/pianoRoll/Colliding.ts",
      `import { helperB } from "../stepEditor/B";
import { trpc } from "../../../../lib/trpc";
import { useAuth } from "../../../../contexts/AuthContext";
import { Sketch } from "@nodetool-ai/sketch-editor";
import { useTheme } from "@mui/material/styles";
export const valueA = () => [helperB, trpc, useAuth, Sketch, useTheme];
`
    );
    write(
      "web/src/editor_host/timeline/components/stepEditor/B.ts",
      `import { valueA } from "../pianoRoll/Colliding";
export const helperB = () => valueA;
`
    );
    write("web/src/lib/trpc.ts", "export const trpc = {};\n");
    write("web/src/contexts/AuthContext.ts", "export const useAuth = () => ({});\n");

    const report = runMigrateHostToPackage({
      root,
      fromPath: "web/src/editor_host/timeline/components/pianoRoll",
      toPath: "packages/timeline-editor/src/components/pianoRoll",
      apply: true
    });

    expect(report.summary.ready).toBe(false);
    expect(report.summary.appliedMoves).toBe(0);
    expect(report.collisions).toContain("packages/timeline-editor/src/components/pianoRoll/Colliding.ts");
    expect(report.closure.sccExternalNodes).toContain(
      "web/src/editor_host/timeline/components/stepEditor/B.ts"
    );
    expect(report.webOnlyBlockers.some((b) => b.specifier.includes("trpc"))).toBe(true);
    expect(report.webOnlyBlockers.some((b) => b.specifier.includes("AuthContext"))).toBe(true);
    expect(report.illegalLayerEdges).toHaveLength(2);
    expect(report.illegalLayerEdges.map((e) => e.toPackage)).toEqual(
      expect.arrayContaining(["@nodetool-ai/sketch-editor", "@mui/material"])
    );
    expect(report.styleIssues).toHaveLength(1);
    expect(existsSync(join(root, "web/src/editor_host/timeline/components/pianoRoll/Colliding.ts"))).toBe(true);
  });

  it("moves clean host files, rewrites ui_primitives/media/wildcard/relative imports, updates all repo callers, and registers export", () => {
    write(
      "web/src/editor_host/timeline/components/pianoRoll/index.ts",
      `export { PianoCard } from "./PianoCard";\n`
    );
    write(
      "web/src/editor_host/timeline/components/pianoRoll/PianoCard.tsx",
      `import { FlexRow, ResponsiveImage } from "../../../../components/ui_primitives";
import useResolvedMediaUri from "../../../../hooks/useResolvedMediaUri";
import { findClip } from "@nodetool-ai/timeline-editor/stores/clipLookup";

export function PianoCard({ locator }: { locator: string }) {
  const url = useResolvedMediaUri(locator);
  void findClip();
  return (
    <FlexRow>
      <ResponsiveImage locator={locator} preferThumbnail />
      <span>{url}</span>
    </FlexRow>
  );
}
`
    );
    write(
      "web/src/editor_host/timeline/TimelineShell.tsx",
      `import { PianoCard } from "./components/pianoRoll/PianoCard";
export const Shell = () => <PianoCard locator="asset://1" />;
`
    );
    write(
      "web/src/editor_host/timeline/__tests__/PianoCard.test.tsx",
      `jest.mock("../components/pianoRoll/PianoCard");
import { PianoCard } from "../components/pianoRoll/PianoCard";
export type CardType = typeof import("../components/pianoRoll/PianoCard").PianoCard;
export const ref = PianoCard;
`
    );

    const report = runMigrateHostToPackage({
      root,
      fromPath: "web/src/editor_host/timeline/components/pianoRoll",
      toPath: "packages/timeline-editor/src/components/pianoRoll",
      exportSubpath: "./piano-roll",
      apply: true
    });

    expect(report.summary.ready).toBe(true);
    expect(report.summary.appliedMoves).toBe(2);
    expect(report.summary.updatedCallers).toBe(2);
    expect(report.summary.updatedPackageExport).toBe(true);

    expect(existsSync(join(root, "web/src/editor_host/timeline/components/pianoRoll/PianoCard.tsx"))).toBe(false);
    expect(existsSync(join(root, "packages/timeline-editor/src/components/pianoRoll/PianoCard.tsx"))).toBe(true);

    const movedCard = read("packages/timeline-editor/src/components/pianoRoll/PianoCard.tsx");
    expect(movedCard).toContain('import { FlexRow } from "@nodetool-ai/ui";');
    expect(movedCard).toContain('import { ResponsiveImage } from "@nodetool-ai/editor-kit/media";');
    expect(movedCard).toContain('import { useResolvedMediaUri } from "@nodetool-ai/editor-kit/media";');
    expect(movedCard).toContain('import { findClip } from "../../stores/clipLookup.js";');
    expect(movedCard).toContain("<ResponsiveImage locator={locator} thumbnail />");

    const movedIndex = read("packages/timeline-editor/src/components/pianoRoll/index.ts");
    expect(movedIndex).toContain('export { PianoCard } from "./PianoCard.js";');

    const prodCaller = read("web/src/editor_host/timeline/TimelineShell.tsx");
    expect(prodCaller).toContain('import { PianoCard } from "@nodetool-ai/timeline-editor/piano-roll";');

    const testCaller = read("web/src/editor_host/timeline/__tests__/PianoCard.test.tsx");
    expect(testCaller).toContain('jest.mock("@nodetool-ai/timeline-editor/piano-roll");');
    expect(testCaller).toContain('import { PianoCard } from "@nodetool-ai/timeline-editor/piano-roll";');
    expect(testCaller).toContain('typeof import("@nodetool-ai/timeline-editor/piano-roll").PianoCard');

    const pkgJson = JSON.parse(read("packages/timeline-editor/package.json"));
    expect(pkgJson.exports["./piano-roll"]).toEqual({
      "nodetool-dev": "./src/components/pianoRoll/index.ts",
      types: "./dist/components/pianoRoll/index.d.ts",
      import: "./dist/components/pianoRoll/index.js",
      default: "./dist/components/pianoRoll/index.js"
    });
  });

  it("flags missing npm dependencies, missing tsconfig references, and multi-default export collisions", () => {
    write("packages/protocol/package.json", {
      name: "@nodetool-ai/protocol",
      type: "module",
      nodetool: { layer: "F0" },
      exports: { ".": { "nodetool-dev": "./src/index.ts" } }
    });
    write("packages/protocol/src/index.ts", "export type Id = string;\n");
    write("package.json", {
      workspaces: [
        "packages/ui",
        "packages/editor-kit",
        "packages/protocol",
        "packages/timeline-editor",
        "packages/sketch-editor",
        "web"
      ]
    });

    write(
      "web/src/editor_host/timeline/components/csv/First.ts",
      `import Papa from "papaparse";
import type { Id } from "@nodetool-ai/protocol";
export default function first(id: Id) { return Papa.parse(id); }
`
    );
    write(
      "web/src/editor_host/timeline/components/csv/Second.ts",
      `export default function second() { return 2; }\n`
    );

    const report = runMigrateHostToPackage({
      root,
      fromPath: "web/src/editor_host/timeline/components/csv",
      toPath: "packages/timeline-editor/src/components/csv",
      exportSubpath: "./csv",
      apply: false
    });

    expect(report.summary.ready).toBe(false);
    expect(report.missingDependencies.some((d) => d.package === "papaparse")).toBe(true);
    expect(report.missingTsReferences.some((r) => r.package === "@nodetool-ai/protocol")).toBe(true);
    expect(report.exportCollisions).toHaveLength(1);
  });

  // W0-6: Pre-flight export entry validation, occupied key rejection, string root preservation
  it("W0-6: rejects unexported external callers without --export, rejects occupied --export keys, and preserves string root exports", () => {
    write("web/src/editor_host/timeline/aspectOptions.ts", "export const ASPECTS = ['16:9'] as const;\n");
    write(
      "web/src/editor_host/timeline/Consumer.ts",
      `import { ASPECTS } from "./aspectOptions";
export const firstAspect = ASPECTS[0];
`
    );

    // 1. Moving without --export when external caller needs an unexported subpath -> ready: false
    const withoutExport = runMigrateHostToPackage({
      root,
      fromPath: "web/src/editor_host/timeline/aspectOptions.ts",
      toPath: "packages/timeline-editor/src/aspectOptions.ts",
      apply: false
    });
    expect(withoutExport.summary.ready).toBe(false);
    expect(withoutExport.exportConflicts.length).toBeGreaterThan(0);
    expect(withoutExport.exportConflicts[0].reason).toContain("unexported subpath");

    // 2. Passing an occupied --export key pointing to a different file -> ready: false
    write("packages/timeline-editor/package.json", {
      name: "@nodetool-ai/timeline-editor",
      type: "module",
      nodetool: { layer: "F3" },
      exports: {
        ".": { "nodetool-dev": "./src/index.ts" },
        "./store": { "nodetool-dev": "./src/stores/clipLookup.ts" }
      },
      dependencies: {
        "@nodetool-ai/ui": "*",
        "@nodetool-ai/editor-kit": "*"
      }
    });
    const occupiedExport = runMigrateHostToPackage({
      root,
      fromPath: "web/src/editor_host/timeline/aspectOptions.ts",
      toPath: "packages/timeline-editor/src/aspectOptions.ts",
      exportSubpath: "./store",
      apply: false
    });
    expect(occupiedExport.summary.ready).toBe(false);
    expect(occupiedExport.exportConflicts.some((c) => c.exportSubpath === "./store")).toBe(true);

    // 2b. Passing --export ./store when an existing `./*` wildcard already resolves to src/store.ts -> ready: false
    write("packages/timeline-editor/src/store.ts", "export const existingStore = 1;\n");
    write("packages/timeline-editor/package.json", {
      name: "@nodetool-ai/timeline-editor",
      type: "module",
      nodetool: { layer: "F3" },
      exports: {
        ".": { "nodetool-dev": "./src/index.ts" },
        "./*": { "nodetool-dev": "./src/*.ts" }
      },
      dependencies: {
        "@nodetool-ai/ui": "*",
        "@nodetool-ai/editor-kit": "*"
      }
    });
    const wildcardShadowExport = runMigrateHostToPackage({
      root,
      fromPath: "web/src/editor_host/timeline/aspectOptions.ts",
      toPath: "packages/timeline-editor/src/aspectOptions.ts",
      exportSubpath: "./store",
      apply: false
    });
    expect(wildcardShadowExport.summary.ready).toBe(false);
    expect(wildcardShadowExport.exportConflicts.some((c) => c.exportSubpath === "./store" && c.reason.includes("wildcard"))).toBe(true);

    // 3. String root `exports` is preserved under `"."` instead of being clobbered into `{}`
    write("packages/timeline-editor/package.json", {
      name: "@nodetool-ai/timeline-editor",
      type: "module",
      nodetool: { layer: "F3" },
      exports: "./dist/index.js",
      dependencies: {
        "@nodetool-ai/ui": "*",
        "@nodetool-ai/editor-kit": "*"
      }
    });
    const stringRootReport = runMigrateHostToPackage({
      root,
      fromPath: "web/src/editor_host/timeline/aspectOptions.ts",
      toPath: "packages/timeline-editor/src/aspectOptions.ts",
      exportSubpath: "./aspect-options",
      apply: true
    });
    expect(stringRootReport.summary.ready).toBe(true);
    const updatedManifest = JSON.parse(read("packages/timeline-editor/package.json"));
    expect(updatedManifest.exports["."]).toBe("./dist/index.js");
    expect(updatedManifest.exports["./aspect-options"]["nodetool-dev"]).toBe("./src/aspectOptions.ts");
  });

  // W0-7: Multi-file directory move generates/validates barrel AND runs in-memory TS semantic validation
  it("W0-7: generates barrel for multi-file directory move without index and rejects broken existing barrels via TS semantic check", () => {
    write("web/src/editor_host/timeline/block/A.ts", "export const valueA = 1;\n");
    write("web/src/editor_host/timeline/block/B.ts", "export const valueB = 2;\n");
    write(
      "web/src/editor_host/timeline/UseBlock.ts",
      `import { valueA } from "./block/A";
import { valueB } from "./block/B";
export const sum = valueA + valueB;
`
    );

    // 1. No index.ts -> generates barrel exposing both A and B, passes TS validation, applies cleanly
    const generatedReport = runMigrateHostToPackage({
      root,
      fromPath: "web/src/editor_host/timeline/block",
      toPath: "packages/timeline-editor/src/block",
      exportSubpath: "./block",
      apply: true
    });
    expect(generatedReport.summary.ready).toBe(true);
    expect(generatedReport.generatedFiles).toContain("packages/timeline-editor/src/block/index.ts");
    const barrel = read("packages/timeline-editor/src/block/index.ts");
    expect(barrel).toContain('export * from "./A.js";');
    expect(barrel).toContain('export * from "./B.js";');
    expect(read("web/src/editor_host/timeline/UseBlock.ts")).toContain("@nodetool-ai/timeline-editor/block");

    // 2. Existing index.ts that omits B while caller imports B -> caught by in-memory TS semantic check!
    write("web/src/editor_host/timeline/incomplete/index.ts", 'export { onlyA } from "./A";\n');
    write("web/src/editor_host/timeline/incomplete/A.ts", "export const onlyA = 1;\n");
    write("web/src/editor_host/timeline/incomplete/B.ts", "export const hiddenB = 2;\n");
    write(
      "web/src/editor_host/timeline/UseIncomplete.ts",
      `import { onlyA } from "./incomplete/A";
import { hiddenB } from "./incomplete/B";
export const total = onlyA + hiddenB;
`
    );

    const brokenBarrelReport = runMigrateHostToPackage({
      root,
      fromPath: "web/src/editor_host/timeline/incomplete",
      toPath: "packages/timeline-editor/src/incomplete",
      exportSubpath: "./incomplete",
      apply: false
    });
    expect(brokenBarrelReport.summary.ready).toBe(false);
    expect(brokenBarrelReport.typeRegressions.some((r) => r.code === 2305 && r.message.includes("hiddenB"))).toBe(true);

    // 3. JS caller importing missing symbol from incomplete barrel under allowJs: false -> also caught!
    write("web/tsconfig.json", {
      compilerOptions: {
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "bundler",
        allowJs: false,
        baseUrl: ".",
        paths: { "@/*": ["src/*"] }
      }
    });
    write("web/src/editor_host/timeline/incompleteJs/index.ts", 'export { onlyA } from "./A";\n');
    write("web/src/editor_host/timeline/incompleteJs/A.ts", "export const onlyA = 1;\n");
    write("web/src/editor_host/timeline/incompleteJs/B.ts", "export const hiddenB = 2;\n");
    write(
      "web/src/editor_host/timeline/UseIncompleteJs.js",
      `import { hiddenB } from "./incompleteJs/B";
export const fromJs = hiddenB;
`
    );
    const brokenJsCallerReport = runMigrateHostToPackage({
      root,
      fromPath: "web/src/editor_host/timeline/incompleteJs",
      toPath: "packages/timeline-editor/src/incompleteJs",
      exportSubpath: "./incomplete-js",
      apply: false
    });
    expect(brokenJsCallerReport.summary.ready).toBe(false);
    expect(
      brokenJsCallerReport.typeRegressions.some(
        (r) => r.file.endsWith("UseIncompleteJs.js") && r.code === 2305 && r.message.includes("hiddenB")
      )
    ).toBe(true);
  });

  // W0-8: Validate destination exports against real symbols & migrate/block ResponsiveImage spreads
  it("W0-8: blocks unexported media hook symbols and unresolved ResponsiveImage spreads while migrating provable spreads", () => {
    // 1. Unexported useResolvedMedia / useResolvedMediaUris / MediaLocator -> blocked!
    write(
      "web/src/editor_host/timeline/BadMedia.ts",
      `import { useResolvedMedia, useResolvedMediaUris, type MediaLocator } from "../../hooks/useResolvedMediaUri";
export function run(loc: MediaLocator) {
  return [useResolvedMedia(loc), useResolvedMediaUris([loc])];
}
`
    );
    const badMediaReport = runMigrateHostToPackage({
      root,
      fromPath: "web/src/editor_host/timeline/BadMedia.ts",
      toPath: "packages/timeline-editor/src/BadMedia.ts",
      exportSubpath: "./bad-media",
      apply: false
    });
    expect(badMediaReport.summary.ready).toBe(false);
    expect(badMediaReport.webOnlyBlockers.map((b) => b.symbol)).toEqual(
      expect.arrayContaining(["useResolvedMedia", "useResolvedMediaUris", "MediaLocator"])
    );

    // 2. Unresolved spread with preferThumbnail on ResponsiveImage -> blocked!
    write(
      "web/src/editor_host/timeline/UnresolvedSpread.tsx",
      `import { ResponsiveImage } from "../../components/ui_primitives";
export function Card(p: { locator: string; preferThumbnail?: boolean }) {
  return <ResponsiveImage {...p} />;
}
`
    );
    const unresolvedSpreadReport = runMigrateHostToPackage({
      root,
      fromPath: "web/src/editor_host/timeline/UnresolvedSpread.tsx",
      toPath: "packages/timeline-editor/src/UnresolvedSpread.tsx",
      exportSubpath: "./unresolved-spread",
      apply: false
    });
    expect(unresolvedSpreadReport.summary.ready).toBe(false);
    expect(unresolvedSpreadReport.webOnlyBlockers.some((b) => b.symbol === "preferThumbnail")).toBe(true);

    // 2b. Narrowed structural spread type carrying runtime preferThumbnail -> blocked conservatively!
    write(
      "web/src/editor_host/timeline/NarrowedSpread.tsx",
      `import { ResponsiveImage } from "../../components/ui_primitives";
export function NarrowedCard() {
  const raw = { locator: "item", preferThumbnail: true };
  const p: { locator: string } = raw;
  return <ResponsiveImage {...p} />;
}
`
    );
    const narrowedSpreadReport = runMigrateHostToPackage({
      root,
      fromPath: "web/src/editor_host/timeline/NarrowedSpread.tsx",
      toPath: "packages/timeline-editor/src/NarrowedSpread.tsx",
      exportSubpath: "./narrowed-spread",
      apply: false
    });
    expect(narrowedSpreadReport.summary.ready).toBe(false);
    expect(narrowedSpreadReport.webOnlyBlockers.some((b) => b.symbol === "preferThumbnail")).toBe(true);

    // 3. Provable inline & local const spreads with preferThumbnail -> migrated to thumbnail!
    write(
      "web/src/editor_host/timeline/ProvableSpread.tsx",
      `import { ResponsiveImage } from "../../components/ui_primitives";
export function Card({ locator }: { locator: string }) {
  const localProps = { locator, preferThumbnail: true };
  return (
    <div>
      <ResponsiveImage {...{ locator, preferThumbnail: true }} />
      <ResponsiveImage {...localProps} />
    </div>
  );
}
`
    );
    const provableReport = runMigrateHostToPackage({
      root,
      fromPath: "web/src/editor_host/timeline/ProvableSpread.tsx",
      toPath: "packages/timeline-editor/src/ProvableSpread.tsx",
      exportSubpath: "./provable-spread",
      apply: true
    });
    expect(provableReport.summary.ready).toBe(true);
    const migrated = read("packages/timeline-editor/src/ProvableSpread.tsx");
    expect(migrated).not.toContain("preferThumbnail");
    expect(migrated).toContain("thumbnail: true");
  });

  // W0-9: Post-transform dependency re-collection & Node built-in rejection in browser packages
  it("W0-9: validates rewritten imports against manifest deps & tsconfig references and rejects node:* built-ins in browser packages", () => {
    // sketch-editor lacks @nodetool-ai/editor-kit in both package.json and tsconfig references
    write("packages/sketch-editor/tsconfig.json", {
      compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "bundler" },
      references: [{ path: "../ui" }]
    });
    write(
      "web/src/editor_host/sketch/MediaAndNode.ts",
      `import { readFileSync } from "node:fs";
import useResolvedMediaUri from "../../hooks/useResolvedMediaUri";
export function demo() {
  return [readFileSync, useResolvedMediaUri];
}
`
    );

    const report = runMigrateHostToPackage({
      root,
      fromPath: "web/src/editor_host/sketch/MediaAndNode.ts",
      toPath: "packages/sketch-editor/src/MediaAndNode.ts",
      exportSubpath: "./media-and-node",
      apply: false
    });

    expect(report.summary.ready).toBe(false);
    // Rewritten `@nodetool-ai/editor-kit/media` must trigger BOTH missing dependency AND missing tsconfig ref!
    expect(report.missingDependencies.some((d) => d.package === "@nodetool-ai/editor-kit")).toBe(true);
    expect(report.missingTsReferences.some((r) => r.package === "@nodetool-ai/editor-kit")).toBe(true);
    // `node:fs` must be rejected in browser package (F3)!
    expect(report.illegalLayerEdges.some((e) => e.specifier === "node:fs" && e.toLayer === "node-builtin")).toBe(true);

    // Destination tsconfig omitting `references` entirely + Node-only subpath `@nodetool-ai/gpu/node`
    write("packages/gpu/package.json", {
      name: "@nodetool-ai/gpu",
      type: "module",
      nodetool: { layer: "F0" },
      exports: {
        ".": { "nodetool-dev": "./src/index.ts" },
        "./node": { "nodetool-dev": "./src/node.ts" }
      }
    });
    write("packages/gpu/src/node.ts", "export const nodeOnly = 1;\n");
    write("packages/sketch-editor/tsconfig.json", {
      compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "bundler" }
    });
    write(
      "web/src/editor_host/sketch/MissingRefsAndNodeSubpath.ts",
      `import { nodeOnly } from "@nodetool-ai/gpu/node";
import useResolvedMediaUri from "../../hooks/useResolvedMediaUri";
export const pair = [nodeOnly, useResolvedMediaUri];
`
    );
    const subpathReport = runMigrateHostToPackage({
      root,
      fromPath: "web/src/editor_host/sketch/MissingRefsAndNodeSubpath.ts",
      toPath: "packages/sketch-editor/src/MissingRefsAndNodeSubpath.ts",
      exportSubpath: "./missing-refs-node-subpath",
      apply: false
    });
    expect(subpathReport.summary.ready).toBe(false);
    expect(subpathReport.missingTsReferences.some((r) => r.package === "@nodetool-ai/editor-kit")).toBe(true);
    expect(
      subpathReport.illegalLayerEdges.some(
        (e) => e.specifier === "@nodetool-ai/gpu/node" && e.toLayer === "node-only-entry"
      )
    ).toBe(true);
  });

  // W0-10: Pre-move writability validation, isolated rollback steps, and fatal tracked git mv
  it("W0-10: validates caller writability pre-move, isolates rollback errors, and fails fatally on tracked git mv errors", () => {
    write("web/src/editor_host/timeline/Leaf.ts", "export const leaf = 42;\n");
    write(
      "web/src/editor_host/timeline/ReadOnlyCaller.ts",
      `import { leaf } from "./Leaf";
export const doubled = leaf * 2;
`
    );
    const roCallerAbs = join(root, "web/src/editor_host/timeline/ReadOnlyCaller.ts");
    chmodSync(roCallerAbs, 0o444);

    try {
      expect(() =>
        runMigrateHostToPackage({
          root,
          fromPath: "web/src/editor_host/timeline/Leaf.ts",
          toPath: "packages/timeline-editor/src/Leaf.ts",
          exportSubpath: "./leaf",
          apply: true
        })
      ).toThrow();
      // Source file was never moved because pre-move permission validation caught the unwritable caller!
      expect(existsSync(join(root, "web/src/editor_host/timeline/Leaf.ts"))).toBe(true);
      expect(existsSync(join(root, "packages/timeline-editor/src/Leaf.ts"))).toBe(false);
    } finally {
      chmodSync(roCallerAbs, 0o644);
    }

    // Verify rollbackJournal collects write-restore errors independently and STILL reverses completed moves
    write("packages/timeline-editor/src/Moved.ts", "export const m = 1;\n");
    const lockedPath = join(root, "web/src/editor_host/timeline/Locked.ts");
    write("web/src/editor_host/timeline/Locked.ts", "original\n");
    chmodSync(lockedPath, 0o444);
    try {
      const rollbackErrors = rollbackJournal(root, {
        writes: [{ kind: "overwrite", absPath: lockedPath, previousText: "restored\n" }],
        moves: [
          {
            git: false,
            srcAbs: join(root, "web/src/editor_host/timeline/Moved.ts"),
            dstAbs: join(root, "packages/timeline-editor/src/Moved.ts"),
            srcRel: "web/src/editor_host/timeline/Moved.ts",
            dstRel: "packages/timeline-editor/src/Moved.ts"
          }
        ]
      });
      expect(rollbackErrors).toHaveLength(1);
      expect(rollbackErrors[0].step).toBe("restore-write");
      // Despite the write-restore error, the completed move was STILL rolled back!
      expect(existsSync(join(root, "web/src/editor_host/timeline/Moved.ts"))).toBe(true);
      expect(existsSync(join(root, "packages/timeline-editor/src/Moved.ts"))).toBe(false);
    } finally {
      chmodSync(lockedPath, 0o644);
    }

    // Verify git-tracked rollback checks reverse `git mv` exit status
    const gitInit = spawnSync("git", ["init"], { cwd: root, encoding: "utf8" });
    if (gitInit.status === 0) {
      const gitRollbackErrors = rollbackJournal(root, {
        writes: [],
        moves: [
          {
            git: true,
            srcAbs: join(root, "web/src/editor_host/timeline/NonExistentSrc.ts"),
            dstAbs: join(root, "packages/timeline-editor/src/NonExistentDst.ts"),
            srcRel: "web/src/editor_host/timeline/NonExistentSrc.ts",
            dstRel: "packages/timeline-editor/src/NonExistentDst.ts"
          }
        ]
      });
      expect(gitRollbackErrors).toHaveLength(1);
      expect(gitRollbackErrors[0].step).toBe("git-mv-rollback");
    }
  });

  // W0-11: Full repo caller scope without lossy parent-dirname substring prefiltering
  it("W0-11: finds sibling ./index callers and callers in plugins/ and examples/ without lossy substring prefiltering", () => {
    write("web/src/editor_host/timeline/block/index.ts", "export const blockApi = 1;\n");
    write(
      "web/src/editor_host/timeline/block/Sibling.ts",
      `import { blockApi } from "./index";
export const fromSibling = blockApi + 1;
`
    );
    write(
      "plugins/demo-plugin/src/useBlock.ts",
      `import { blockApi } from "../../../web/src/editor_host/timeline/block";
export const fromPlugin = blockApi + 2;
`
    );
    write(
      "examples/demo-app/src/main.ts",
      `import { blockApi } from "../../../web/src/editor_host/timeline/block/index";
export const fromExample = blockApi + 3;
`
    );
    write(
      "marketing/src/pages/Demo.ts",
      `import { blockApi } from "../../../web/src/editor_host/timeline/block/index";
export const fromMarketing = blockApi + 4;
`
    );
    // Sibling file `block.ts` shadows `./block` (TS resolves `./block` -> `block.ts`, NOT `block/index.ts`)
    write("web/src/editor_host/timeline/block.ts", "export const siblingFile = 99;\n");
    write(
      "web/src/editor_host/timeline/UsesSiblingBlockFile.ts",
      `import { siblingFile } from "./block";
export const val = siblingFile;
`
    );

    const report = runMigrateHostToPackage({
      root,
      fromPath: "web/src/editor_host/timeline/block/index.ts",
      toPath: "packages/timeline-editor/src/block.ts",
      exportSubpath: "./block-entry",
      apply: true
    });

    expect(report.summary.ready).toBe(true);
    // Sibling.ts (./index), examples/ (block/index), marketing/ (block/index) are updated;
    // plugins/ (block) and UsesSiblingBlockFile.ts (./block) resolve to block.ts and stay untouched!
    expect(report.summary.updatedCallers).toBe(3);
    expect(read("web/src/editor_host/timeline/block/Sibling.ts")).toContain(
      'import { blockApi } from "@nodetool-ai/timeline-editor/block-entry";'
    );
    expect(read("examples/demo-app/src/main.ts")).toContain(
      'import { blockApi } from "@nodetool-ai/timeline-editor/block-entry";'
    );
    expect(read("marketing/src/pages/Demo.ts")).toContain(
      'import { blockApi } from "@nodetool-ai/timeline-editor/block-entry";'
    );
    expect(read("web/src/editor_host/timeline/UsesSiblingBlockFile.ts")).toContain(
      'import { siblingFile } from "./block";'
    );
    expect(read("plugins/demo-plugin/src/useBlock.ts")).toContain(
      'import { blockApi } from "../../../web/src/editor_host/timeline/block";'
    );
  });
});
