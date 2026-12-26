/**
 * `nodetool apps export-bundle` / `import-bundle` (src/commands/apps.ts).
 *
 * The models layer is an in-memory fake; app-runtime is the real thing (the
 * vitest config aliases it to source). The round trip clears the fake store
 * between export and import, so an app that comes back has to have been rebuilt
 * from the file alone.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { Command } from "commander";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface FakeApp {
  id: string;
  user_id: string;
  project_id: string;
  name: string;
  description: string;
  document: string;
  updated_at: string;
  toDocument: () => unknown;
}

interface FakeWorkflow {
  id: string;
  user_id: string;
  name: string;
  description: string;
  graph: unknown;
  getGraph: () => unknown;
}

interface FakeScript {
  id: string;
  user_id: string;
  project_id: string;
  name: string;
  document: string;
}

interface FakeScriptVersion {
  js_script_id: string;
  user_id: string;
  version: number;
  document: string;
}

interface FakeProject {
  id: string;
  user_id: string;
  name: string;
  deleted_at: string | null;
}

const store = {
  apps: new Map<string, FakeApp>(),
  workflows: new Map<string, FakeWorkflow>(),
  scripts: new Map<string, FakeScript>(),
  scriptVersions: new Map<string, FakeScriptVersion[]>(),
  projects: new Map<string, FakeProject>()
};
const scriptResolve = vi.fn();
const releasedRelease = vi.fn();
const localDbMocks = vi.hoisted(() => ({
  setupLocalDb: vi.fn().mockResolvedValue(undefined),
  closeLocalDb: vi.fn().mockResolvedValue(undefined)
}));
const versions = vi.hoisted(() => ({
  publish: vi.fn(),
  list: vi.fn(),
  release: vi.fn(),
  findLive: vi.fn()
}));
let idCounter = 0;

function matchForUser<T extends { id: string; user_id: string }>(
  values: Iterable<T>,
  userId: string,
  key: string
): T | null {
  const owned = [...values].filter((item) => item.user_id === userId);
  const exact = owned.find((item) => item.id === key);
  if (exact) return exact;
  if (!/^[0-9a-f]{12}$/.test(key)) return null;
  const matches = owned.filter((item) => item.id.startsWith(key));
  if (matches.length > 1) {
    throw new Error(`short id "${key}" matches more than one row; use the full id`);
  }
  return matches[0] ?? null;
}

vi.mock("@nodetool-ai/models", () => ({
  createJsScriptResolver: () => ({ resolve: scriptResolve }),
  createTimeOrderedUuid: () => `new-id-${++idCounter}`,
  createStableUuid: (ns: string, key: string) => `stable-${ns}-${key}`,
  releasedApplicationRelease: releasedRelease,
  publishApplication: versions.publish,
  listApplicationVersions: versions.list,
  releaseApplicationVersion: versions.release,
  ApplicationDeployment: { findLive: versions.findLive },
  Project: {
    findOwned: async (userId: string, id: string) => {
      const found = matchForUser(store.projects.values(), userId, id);
      return found && !found.deleted_at ? found : null;
    }
  },
  JsScript: {
    getForUser: async (userId: string, id: string) =>
      matchForUser(store.scripts.values(), userId, id),
    create: async (data: Record<string, unknown>) => {
      const script: FakeScript = {
        id: String(data.id),
        user_id: String(data.user_id),
        project_id: String(data.project_id ?? "default"),
        name: String(data.name),
        document: String(data.document)
      };
      store.scripts.set(script.id, script);
      return script;
    }
  },
  JsScriptVersion: {
    snapshot: async (
      source: { id: string; user_id: string; document: string }
    ) => {
      const list = store.scriptVersions.get(source.id) ?? [];
      const version: FakeScriptVersion = {
        js_script_id: source.id,
        user_id: source.user_id,
        version: list.length + 1,
        document: source.document
      };
      list.push(version);
      store.scriptVersions.set(source.id, list);
      return version;
    }
  },
  Application: {
    findById: async (id: string) => store.apps.get(id) ?? null,
    getForUser: async (userId: string, id: string) =>
      matchForUser(store.apps.values(), userId, id),
    listByUser: async () => [...store.apps.values()],
    create: async (data: Record<string, unknown>) => {
      const app: FakeApp = {
        id: `app-${++idCounter}`,
        user_id: String(data.user_id),
        project_id: String(data.project_id ?? "default"),
        name: String(data.name),
        description: String(data.description ?? ""),
        document: String(data.document),
        updated_at: "2026-01-01T00:00:00.000Z",
        toDocument: () => JSON.parse(String(data.document))
      };
      store.apps.set(app.id, app);
      return app;
    }
  },
  Workflow: {
    find: async (userId: string, id: string) => {
      const wf = store.workflows.get(id);
      return wf && wf.user_id === userId ? wf : null;
    },
    create: async (data: Record<string, unknown>) => {
      const workflow: FakeWorkflow = {
        id: String(data.id),
        user_id: String(data.user_id),
        name: String(data.name),
        description: String(data.description ?? ""),
        graph: data.graph,
        getGraph: () => data.graph
      };
      store.workflows.set(workflow.id, workflow);
      return workflow;
    }
  }
}));

vi.mock("@nodetool-ai/cli-local/local-db", () => ({
  setupLocalDb: localDbMocks.setupLocalDb,
  closeLocalDb: localDbMocks.closeLocalDb,
  LOCAL_USER_ID: "1"
}));

async function captureOutput(
  fn: () => Promise<void> | void
): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
  let stdout = "";
  let stderr = "";
  let exitCode: number | null = null;
  const origLog = console.log;
  const origErr = console.error;
  const origExit = process.exit;
  console.log = (...args: unknown[]) => {
    stdout += args.map(String).join(" ") + "\n";
  };
  console.error = (...args: unknown[]) => {
    stderr += args.map(String).join(" ") + "\n";
  };
  process.exit = ((code?: number) => {
    exitCode = code ?? 0;
    throw new Error(`__EXIT__${code ?? 0}`);
  }) as typeof process.exit;
  try {
    await fn();
  } catch (e) {
    if (!(e instanceof Error) || !e.message.startsWith("__EXIT__")) throw e;
  } finally {
    console.log = origLog;
    console.error = origErr;
    process.exit = origExit;
  }
  return { stdout, stderr, exitCode };
}

async function run(argv: string[]) {
  const { registerAppsCommands } = await import("../src/commands/apps.js");
  const program = new Command();
  program.exitOverride();
  registerAppsCommands(program);
  return captureOutput(() => program.parseAsync(["node", "nodetool", ...argv]));
}

const graphOf = (nodeId: string) => ({
  nodes: [{ id: nodeId, type: "nodetool.text.Concat" }],
  edges: []
});

function seed(): void {
  store.workflows.set("wf-draft", {
    id: "wf-draft",
    user_id: "1",
    name: "Draft copy",
    description: "writes a draft",
    graph: graphOf("draft-node"),
    getGraph: () => graphOf("draft-node")
  });
  store.workflows.set("wf-refine", {
    id: "wf-refine",
    user_id: "1",
    name: "Refine copy",
    description: "",
    graph: graphOf("refine-node"),
    getGraph: () => graphOf("refine-node")
  });
  const document = {
    schemaVersion: 3,
    ui: { root: { props: {} }, content: [], zones: {} },
    operations: [
      {
        id: "draft",
        name: "Draft",
        workflowId: "wf-draft",
        inputs: {},
        outputs: {},
        policy: "replace"
      },
      {
        id: "refine",
        name: "Refine",
        workflowId: "wf-refine",
        inputs: {},
        outputs: {},
        policy: "replace"
      }
    ],
    resources: [],
    variables: []
  };
  store.apps.set("app-1", {
    id: "app-1",
    user_id: "1",
    project_id: "p1",
    name: "Copywriter",
    description: "draft then refine",
    document: JSON.stringify(document),
    updated_at: "2026-01-01T00:00:00.000Z",
    toDocument: () => document
  });
}

describe("nodetool apps bundles", () => {
  beforeEach(() => {
    store.apps.clear();
    store.workflows.clear();
    store.scripts.clear();
    store.scriptVersions.clear();
    store.projects.clear();
    idCounter = 0;
    scriptResolve.mockReset();
    releasedRelease.mockReset().mockResolvedValue(null);
    localDbMocks.setupLocalDb.mockReset().mockResolvedValue(undefined);
    localDbMocks.closeLocalDb.mockReset().mockResolvedValue(undefined);
    seed();
  });

  it("collects pinned script bodies when exporting by application id", async () => {
    const app = store.apps.get("app-1")!;
    const document = app.toDocument() as { operations: unknown[] };
    document.operations.push({ id: "script", name: "Read", workflowId: "", target: { kind: "script", scriptId: "s1", scriptVersion: 2 }, inputs: {}, outputs: {}, policy: "replace" });
    const { emptyJsScriptDocument } = await import("@nodetool-ai/protocol/api-schemas/js-scripts.js");
    const script = { ...emptyJsScriptDocument(), code: 'await output("result", "pinned body");', secrets: ["SCRIPT_KEY"] };
    scriptResolve.mockResolvedValue({ name: "Read", document: script });
    const dir = await mkdtemp(join(tmpdir(), "nodetool-apps-"));
    const file = join(dir, "scripts.app.json");
    const exported = await run(["apps", "export-bundle", "app-1", "-o", file]);
    expect(exported.exitCode).toBeNull();
    expect(scriptResolve).toHaveBeenCalledWith({ id: "s1", version: 2 }, "1");
    const bundle = JSON.parse(await readFile(file, "utf8"));
    expect(bundle.scripts).toHaveLength(1);
    expect(bundle.scripts[0].document.code).toBe(script.code);
    expect(bundle.scripts[0].document.secrets).toEqual(["SCRIPT_KEY"]);
    expect(bundle.app.operations.at(-1).target.scriptId).toBe(bundle.scripts[0].key);
  });

  it("round-trips an app and its workflows through a bundle file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nodetool-apps-"));
    const file = join(dir, "copywriter.app.json");

    const exported = await run(["apps", "export-bundle", "app-1", "-o", file]);
    expect(exported.exitCode).toBeNull();
    expect(exported.stdout.trim()).toBe(file);

    const bundle = JSON.parse(await readFile(file, "utf8"));
    expect(bundle.schemaVersion).toBe(1);
    expect(bundle.name).toBe("Copywriter");
    expect(bundle.workflows.map((w: { key: string }) => w.key)).toEqual([
      "draft-copy",
      "refine-copy"
    ]);
    expect(
      bundle.app.operations.map((o: { workflowId: string }) => o.workflowId)
    ).toEqual(["draft-copy", "refine-copy"]);

    // A clean library: nothing an old id could resolve against.
    store.apps.clear();
    store.workflows.clear();

    const imported = await run(["apps", "import-bundle", file, "--json"]);
    expect(imported.exitCode).toBeNull();
    const created = JSON.parse(imported.stdout);
    expect(created.workflows).toHaveLength(2);

    const app = store.apps.get(created.id);
    expect(app?.name).toBe("Copywriter");
    const operations = (
      app!.toDocument() as { operations: { workflowId: string }[] }
    ).operations;
    expect(operations.map((o) => o.workflowId)).toEqual(
      created.workflows.map((w: { id: string }) => w.id)
    );
    for (const op of operations) {
      expect(store.workflows.has(op.workflowId)).toBe(true);
    }
    expect(store.workflows.get(operations[0]!.workflowId)?.getGraph()).toEqual(
      graphOf("draft-node")
    );
  });

  it("fails on a file that is not a bundle", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nodetool-apps-"));
    const file = join(dir, "junk.json");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(file, JSON.stringify({ hello: "world" }), "utf8");

    const result = await run(["apps", "import-bundle", file]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Not a valid application bundle");
  });

  it("fails on an unknown application id", async () => {
    const result = await run(["apps", "export-bundle", "nope"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Application not found: nope");
  });

  it("lists apps as JSON", async () => {
    const result = await run(["apps", "list", "--json"]);
    expect(JSON.parse(result.stdout)).toEqual([
      {
        id: "app-1",
        name: "Copywriter",
        operations: 2,
        updated_at: "2026-01-01T00:00:00.000Z"
      }
    ]);
    expect(localDbMocks.closeLocalDb).toHaveBeenCalledOnce();
  });

  it("imports bundled JS scripts, snapshots them, re-pins scriptVersion, and strips stale workflowVersion pins", async () => {
    const { writeFile } = await import("node:fs/promises");
    const dir = await mkdtemp(join(tmpdir(), "nodetool-apps-"));
    const file = join(dir, "pinned.app.json");
    const bundle = {
      schemaVersion: 1,
      name: "Pinned App",
      description: "carries pinned workflow and script",
      app: {
        schemaVersion: 3,
        ui: { root: { props: {} }, content: [], zones: {} },
        operations: [
          {
            id: "draft",
            name: "Draft",
            workflowId: "draft-copy",
            workflowVersion: 7,
            target: { kind: "workflow", workflowId: "draft-copy", workflowVersion: 7 },
            inputs: {},
            outputs: {},
            policy: "replace"
          },
          {
            id: "script-op",
            name: "Format",
            workflowId: "",
            target: { kind: "script", scriptId: "format-script", scriptVersion: 5 },
            inputs: {},
            outputs: {},
            policy: "replace"
          }
        ],
        resources: [],
        variables: []
      },
      workflows: [
        {
          key: "draft-copy",
          name: "Draft copy",
          graph: graphOf("draft-node"),
          version: 7
        }
      ],
      scripts: [
        {
          key: "format-script",
          name: "Format",
          sourceId: "src-format",
          version: 5,
          document: {
            schemaVersion: 1,
            code: 'await output("result", "formatted");',
            inputs: [],
            outputs: [{ name: "result", type: "string" }]
          }
        }
      ]
    };
    await writeFile(file, JSON.stringify(bundle), "utf8");

    store.apps.clear();
    store.workflows.clear();

    const imported = await run(["apps", "import-bundle", file, "--json"]);
    expect(imported.exitCode).toBeNull();
    const created = JSON.parse(imported.stdout);
    expect(created.scripts).toHaveLength(1);
    expect(created.scripts[0]).toMatchObject({
      id: "stable-1-src-format",
      name: "Format",
      version: 1
    });

    // Script row and snapshot exist in the library.
    expect(store.scripts.get("stable-1-src-format")).toMatchObject({
      user_id: "1",
      project_id: "default",
      name: "Format"
    });
    expect(store.scriptVersions.get("stable-1-src-format")).toHaveLength(1);

    const app = store.apps.get(created.id)!;
    const doc = app.toDocument() as {
      operations: Array<{
        id: string;
        workflowId: string;
        workflowVersion?: number;
        target?: { kind: string; workflowVersion?: number; scriptId?: string; scriptVersion?: number };
      }>;
    };
    const wfOp = doc.operations.find((op) => op.id === "draft")!;
    expect(wfOp.workflowVersion).toBeUndefined();
    expect(wfOp.target?.workflowVersion).toBeUndefined();

    const scriptOp = doc.operations.find((op) => op.id === "script-op")!;
    expect(scriptOp.target).toEqual({
      kind: "script",
      scriptId: "stable-1-src-format",
      scriptVersion: 1
    });
    expect(localDbMocks.closeLocalDb).toHaveBeenCalledOnce();
  });

  it("resolves a 12-character --project short id before creating workflows or scripts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nodetool-apps-"));
    const file = join(dir, "copywriter.app.json");
    const exported = await run(["apps", "export-bundle", "app-1", "-o", file]);
    expect(exported.exitCode).toBeNull();

    store.apps.clear();
    store.workflows.clear();
    const fullProjectId = "abcdef0123456789abcdef0123456789";
    store.projects.set(fullProjectId, {
      id: fullProjectId,
      user_id: "1",
      name: "Studio",
      deleted_at: null
    });
    // A colliding prefix owned by another user must not break LOCAL_USER_ID's lookup.
    store.projects.set("abcdef012345ffffffffffffffffffff", {
      id: "abcdef012345ffffffffffffffffffff",
      user_id: "2",
      name: "Other",
      deleted_at: null
    });

    const imported = await run([
      "apps",
      "import-bundle",
      file,
      "--project",
      "abcdef012345",
      "--json"
    ]);
    expect(imported.exitCode).toBeNull();
    const created = JSON.parse(imported.stdout);
    expect(store.apps.get(created.id)?.project_id).toBe(fullProjectId);
  });

  it("fails before writing any workflows when --project does not resolve in LOCAL_USER_ID scope", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nodetool-apps-"));
    const file = join(dir, "copywriter.app.json");
    const exported = await run(["apps", "export-bundle", "app-1", "-o", file]);
    expect(exported.exitCode).toBeNull();

    store.apps.clear();
    store.workflows.clear();
    store.projects.set("deadbeef123400000000000000000000", {
      id: "deadbeef123400000000000000000000",
      user_id: "2",
      name: "Foreign",
      deleted_at: null
    });

    const failed = await run([
      "apps",
      "import-bundle",
      file,
      "--project",
      "deadbeef1234"
    ]);
    expect(failed.exitCode).toBe(1);
    expect(failed.stderr).toContain("Project not found: deadbeef1234");
    expect(store.workflows.size).toBe(0);
    expect(store.scripts.size).toBe(0);
    expect(store.apps.size).toBe(0);
    expect(localDbMocks.closeLocalDb).toHaveBeenCalled();
  });

  it("scopes short application id lookups and --released lookups to LOCAL_USER_ID", async () => {
    const ownId = "112233445566aaaaaaaaaaaaaaaaaaaa";
    const otherId = "112233445566bbbbbbbbbbbbbbbbbbbb";
    const baseApp = store.apps.get("app-1")!;
    store.apps.set(ownId, { ...baseApp, id: ownId, user_id: "1" });
    store.apps.set(otherId, { ...baseApp, id: otherId, user_id: "2" });

    releasedRelease.mockResolvedValue({
      id: "rel-1",
      applicationId: ownId,
      version: 1,
      document: baseApp.toDocument(),
      workflows: [],
      capabilities: {},
      released: true,
      createdAt: "2026-01-01T00:00:00.000Z"
    });

    const dir = await mkdtemp(join(tmpdir(), "nodetool-apps-"));
    const file = join(dir, "released.app.json");
    const exported = await run([
      "apps",
      "export-bundle",
      "112233445566",
      "--released",
      "-o",
      file
    ]);
    expect(exported.exitCode).toBeNull();
    expect(releasedRelease).toHaveBeenCalledWith(ownId, "1");
  });

  it("closes the local database before exiting on command error and skips close when setup fails", async () => {
    const failed = await run(["apps", "export-bundle", "nope"]);
    expect(failed.exitCode).toBe(1);
    expect(localDbMocks.closeLocalDb).toHaveBeenCalledOnce();

    localDbMocks.closeLocalDb.mockClear();
    localDbMocks.setupLocalDb.mockRejectedValueOnce(new Error("writer.lock busy"));
    const lockBusy = await run(["apps", "list"]);
    expect(lockBusy.exitCode).toBe(1);
    expect(lockBusy.stderr).toContain("writer.lock busy");
    expect(localDbMocks.closeLocalDb).not.toHaveBeenCalled();
  });
});

describe("nodetool apps publish, versions and release", () => {
  const snapshot = (version: number, released: boolean) => ({
    id: `v-${version}`,
    applicationId: "app-1",
    version,
    document: store.apps.get("app-1")!.toDocument(),
    capabilities: {},
    released,
    createdAt: `2026-01-0${version}T00:00:00.000Z`
  });

  beforeEach(() => {
    store.apps.clear();
    store.workflows.clear();
    store.scripts.clear();
    store.scriptVersions.clear();
    store.projects.clear();
    seed();
    versions.publish.mockReset();
    versions.list.mockReset();
    versions.release.mockReset();
    versions.findLive.mockReset().mockResolvedValue(null);
    localDbMocks.setupLocalDb.mockReset().mockResolvedValue(undefined);
    localDbMocks.closeLocalDb.mockReset().mockResolvedValue(undefined);
  });

  it("publishes the draft and prints the new version", async () => {
    versions.publish.mockResolvedValue(snapshot(3, true));
    const result = await run(["apps", "publish", "app-1", "--json"]);
    expect(result.exitCode).toBeNull();
    expect(versions.publish).toHaveBeenCalledWith(store.apps.get("app-1"));
    expect(JSON.parse(result.stdout)).toEqual({
      version: 3,
      released: true,
      operations: 2,
      created_at: "2026-01-03T00:00:00.000Z"
    });
  });

  it("refuses to publish over a live public link", async () => {
    versions.findLive.mockResolvedValue({ id: "dep-1" });
    const result = await run(["apps", "publish", "app-1"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("has a live public link");
    expect(versions.publish).not.toHaveBeenCalled();
  });

  it("lists versions for the app's owner", async () => {
    versions.list.mockResolvedValue([snapshot(2, true), snapshot(1, false)]);
    const result = await run(["apps", "versions", "app-1", "--json"]);
    expect(versions.list).toHaveBeenCalledWith("app-1", undefined, "1");
    expect(JSON.parse(result.stdout).map((row: { version: number }) => row.version)).toEqual([2, 1]);
  });

  it("rolls back to an earlier version", async () => {
    versions.release.mockResolvedValue(snapshot(1, true));
    const result = await run(["apps", "release", "app-1", "1"]);
    expect(result.exitCode).toBeNull();
    expect(versions.release).toHaveBeenCalledWith("app-1", 1, "1");
    expect(result.stdout).toContain("Copywriter now serves version 1.");
  });

  it("fails on a version the app does not have", async () => {
    versions.release.mockResolvedValue(null);
    const result = await run(["apps", "release", "app-1", "9"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("has no version 9");
  });

  it("rejects a version that is not a positive integer", async () => {
    const result = await run(["apps", "release", "app-1", "1.5"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("positive integer");
    expect(versions.release).not.toHaveBeenCalled();
  });

  it("does not publish another user's app", async () => {
    store.apps.get("app-1")!.user_id = "2";
    const result = await run(["apps", "publish", "app-1"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Application not found: app-1");
    expect(versions.publish).not.toHaveBeenCalled();
  });
});
