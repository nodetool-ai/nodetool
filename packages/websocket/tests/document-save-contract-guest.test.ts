/**
 * The document save contract (`@nodetool-ai/document-services/contract`) on
 * the write instance of the native Host: the documents module bundle in
 * QuickJS (`nodetool-graph-runner module-serve`), on a SQLite file and a
 * real project folder. The same case list runs on the routers in
 * document-save-contract.test.ts. Creates, removes and reads go through the
 * routers on the same file.
 *
 * Needs a built runner: NODETOOL_GRAPH_RUNNER, or
 * native/graph-runner/build/nodetool-graph-runner.
 */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, initDb, migrateSqliteDb } from "@nodetool-ai/models";
import type { RefDocumentKind } from "@nodetool-ai/protocol";
import {
  DOCUMENT_SAVE_CONTRACT,
  type ContractHost,
  type ContractRefusal,
  type ContractReply,
  type ContractSave
} from "@nodetool-ai/document-services/contract";
import {
  cancelProjectReconciles,
  flushProjectReconciles
} from "@nodetool-ai/project-services/project-index";
import { USER, routerHost, scope } from "./document-save-contract-host.js";
import {
  projectWithFolder,
  useProjectFolders,
  type ProjectFolderFixture
} from "./project-folder-fixture.js";

const repo = resolve(import.meta.dirname, "../../..");
const runner =
  process.env["NODETOOL_GRAPH_RUNNER"] ?? join(repo, "native/graph-runner/build/nodetool-graph-runner");
const hasRunner = existsSync(runner);

interface ModuleAnswer {
  ok: boolean;
  value?: Record<string, unknown>;
  code?: string;
  message?: string;
  error?: { apiCode?: string; data?: { currentUpdatedAt?: string; unknownFields?: string[] } };
}

/** One module-serve process: one call at a time, in order. */
class WriteInstance {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly lines: AsyncIterator<string>;
  private queue: Promise<unknown> = Promise.resolve();
  /** `updated` model notifications by document id, from the guest's log. */
  readonly updated = new Map<string, number>();

  constructor(bytecode: string, manifest: string, database: string, folder: string) {
    this.child = spawn(runner, [
      "module-serve", "--bytecode", bytecode, "--manifest", manifest,
      "--database", database, "--folder", folder
    ]);
    this.lines = createInterface({ input: this.child.stdout })[Symbol.asyncIterator]();
    createInterface({ input: this.child.stderr }).on("line", (line) => {
      const match = / model updated (\S+)$/.exec(line);
      if (match) this.updated.set(match[1], (this.updated.get(match[1]) ?? 0) + 1);
    });
  }

  async started(): Promise<{ startMs: number; heapBytes: number }> {
    const first = await this.lines.next();
    if (first.done) throw new Error("module-serve ended before the module loaded");
    return JSON.parse(first.value) as { startMs: number; heapBytes: number };
  }

  call(procedure: string, input: unknown): Promise<ModuleAnswer> {
    const next = this.queue.then(async () => {
      this.child.stdin.write(`${JSON.stringify({ procedure, input, user: USER })}\n`);
      const line = await this.lines.next();
      if (line.done) throw new Error("module-serve ended during a call");
      // The log lines of the call travel on stderr. Let them arrive.
      await new Promise((r) => setTimeout(r, 20));
      return JSON.parse(line.value) as ModuleAnswer;
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  async close(): Promise<void> {
    this.child.stdin.end();
    await new Promise((r) => this.child.once("close", r));
  }
}

function inputOf(save: ContractSave): Record<string, unknown> {
  if (save.kind === "workflow") {
    return {
      kind: "workflow",
      id: save.id,
      body: { access: "private", ...save.body },
      baseUpdatedAt: save.baseUpdatedAt,
      mutationId: save.mutationId
    };
  }
  return {
    kind: save.kind,
    id: save.id,
    baseUpdatedAt: save.baseUpdatedAt,
    mutationId: save.mutationId,
    ...save.body
  };
}

function answerOf(answer: ModuleAnswer): ContractReply | ContractRefusal {
  if (answer.ok) {
    const value = answer.value ?? {};
    return {
      updatedAt: String(value["updatedAt"]),
      schemaVersion: Number(value["schemaVersion"] ?? 0),
      projectId: String(value["projectId"]),
      replayed: value["replayed"] === true
    };
  }
  const data = answer.error?.data;
  if (data?.unknownFields) return { code: "UNKNOWN_FIELDS", unknownFields: data.unknownFields };
  if (!answer.error?.apiCode) {
    if (answer.code === "Invalid") return { code: "INVALID_INPUT" };
    throw new Error(`the write instance failed: ${answer.code} ${answer.message}`);
  }
  return {
    code: answer.error.apiCode,
    ...(data?.currentUpdatedAt !== undefined && { currentUpdatedAt: data.currentUpdatedAt })
  };
}

describe.skipIf(!hasRunner)("document save contract on the write instance", () => {
  let built: { bytecode: string; manifest: string };
  let work: string;
  let folders: ProjectFolderFixture;
  let instance: WriteInstance;

  beforeAll(async () => {
    work = await mkdtemp(join(tmpdir(), "documents-guest-"));
    const out = spawnSync(
      process.execPath,
      [join(repo, "native/graph-runner/guest/modules/documents/build.mjs"), join(work, "module"), runner],
      { encoding: "utf8" }
    );
    if (out.status !== 0) throw new Error(`build.mjs failed: ${out.stderr}`);
    built = JSON.parse(out.stdout.trim().split("\n").pop() ?? "{}") as typeof built;
  }, 120_000);

  afterAll(async () => {
    await rm(work, { recursive: true, force: true });
  });

  let database: string;
  beforeEach(async () => {
    database = join(await mkdtemp(join(work, "db-")), "nodetool.sqlite3");
    await migrateSqliteDb(database);
    initDb(database);
    folders = await useProjectFolders([USER]);
    const { project, folder } = await projectWithFolder(USER, "Contract");
    scope.projectId = project.id;
    scope.projectFolder = folder.path ?? "";
    instance = new WriteInstance(built.bytecode, built.manifest, database, scope.projectFolder);
    await instance.started();
  }, 60_000);

  afterEach(async () => {
    await instance.close();
    await flushProjectReconciles();
    cancelProjectReconciles();
    await closeDb();
    await folders.cleanup();
  });

  const host: ContractHost = {
    ...routerHost,
    save: async (save) => answerOf(await instance.call("save", inputOf(save))),
    async saveAndCrash(save) {
      // A second instance without the project folder: it commits and writes
      // no file, which is what a crash after the commit leaves.
      const elsewhere = await mkdtemp(join(work, "elsewhere-"));
      const crashing = new WriteInstance(built.bytecode, built.manifest, database, elsewhere);
      await crashing.started();
      const answer = await crashing.call("save", inputOf(save));
      await crashing.close();
      if (!answer.ok) throw new Error(`the crashing save was refused: ${answer.code}`);
    },
    notifications(id) {
      const count = instance.updated.get(id) ?? 0;
      instance.updated.delete(id);
      return count;
    }
  };

  // A sketch file holds rendered layers, and the write instance has no canvas
  // renderer (@nodetool-ai/agents/sketch-render): it commits the row and
  // writes no file. The Host does not grant sketch writes on the local backend.
  const cases = DOCUMENT_SAVE_CONTRACT.filter((entry) => entry.kind !== "sketch");

  it.each(cases.map((entry) => [entry.kind, entry.name, entry] as const))(
    "%s: %s",
    async (_kind: RefDocumentKind, _name, entry) => {
      await entry.run(host, (actual, expected, label) => {
        expect(actual, label).toEqual(expected);
      });
    },
    60_000
  );
});
