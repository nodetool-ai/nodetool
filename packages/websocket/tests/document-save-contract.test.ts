/**
 * The document save contract (`@nodetool-ai/document-services/contract`)
 * through the tRPC routers, on SQLite and on PostgreSQL, with real project
 * folders.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { TRPCError } from "@trpc/server";
import { unknownFieldsOf } from "../src/trpc/error-formatter.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ImageDocumentVersion,
  ModelChangeEvent,
  ModelObserver,
  TimelineSequenceVersion,
  closeDb,
  initTestDb
} from "@nodetool-ai/models";
import type { RefDocumentKind } from "@nodetool-ai/protocol";
import {
  DOCUMENT_SAVE_CONTRACT,
  type ContractHost,
  type ContractRefusal,
  type ContractReply,
  type ContractSave
} from "@nodetool-ai/document-services/contract";
import { DOCUMENT_KINDS } from "@nodetool-ai/document-services/document-kinds";
import {
  cancelProjectReconciles,
  flushProjectReconciles
} from "@nodetool-ai/project-services/project-index";
import { decodeSketchFile } from "@nodetool-ai/project-services/sketch-file";
import { initPgliteDb } from "../../project-services/tests/_helpers/pglite-db.js";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";
import { appRouter } from "../src/trpc/router.js";
import {
  projectWithFolder,
  useProjectFolders,
  type ProjectFolderFixture
} from "./project-folder-fixture.js";

/** While set, a save reaches the end of its commit and gets no further. */
const crash = vi.hoisted(() => ({ reached: null as (() => void) | null }));

vi.mock("@nodetool-ai/models", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/models")>();
  return {
    ...actual,
    syncCommittedDocumentFile: (
      ...args: Parameters<typeof actual.syncCommittedDocumentFile>
    ) => {
      const { reached } = crash;
      if (!reached) return actual.syncCommittedDocumentFile(...args);
      crash.reached = null;
      reached();
      return new Promise<void>(() => {});
    }
  };
});

const USER = "1";
const caller = createCallerFactory(appRouter)({
  userId: USER,
  registry: {} as never,
  apiOptions: { metadataRoots: [], registry: {} as never } as never,
  pythonBridge: {} as never,
  getPythonBridgeReady: () => false
} as Context);

const ROUTERS = {
  timeline: caller.timeline,
  storyboard: caller.storyboards,
  script: caller.scripts,
  sketch: caller.sketch,
  application: caller.applications,
  jsscript: caller.jsScripts
};

interface CamelReply {
  updatedAt: string;
  schemaVersion?: number;
  projectId: string;
  replayed?: true;
}

async function update(save: ContractSave): Promise<ContractReply> {
  if (save.kind === "workflow") {
    const reply = await caller.workflows.update({
      id: save.id,
      access: "private",
      expected_updated_at: save.baseUpdatedAt,
      mutation_id: save.mutationId,
      ...save.body
    } as Parameters<typeof caller.workflows.update>[0]);
    return {
      updatedAt: reply.updated_at,
      schemaVersion: reply.schema_version ?? 0,
      projectId: reply.project_id ?? "",
      replayed: reply.replayed ?? false
    };
  }
  const router = ROUTERS[save.kind] as {
    update(input: unknown): Promise<CamelReply>;
  };
  const reply = await router.update({
    id: save.id,
    baseUpdatedAt: save.baseUpdatedAt,
    mutationId: save.mutationId,
    ...save.body
  });
  return {
    updatedAt: reply.updatedAt,
    schemaVersion: reply.schemaVersion ?? 0,
    projectId: reply.projectId,
    replayed: reply.replayed ?? false
  };
}

function refusalOf(error: unknown): ContractRefusal {
  if (!(error instanceof TRPCError)) throw error;
  // The error formatter answers this code. A server-side caller skips it.
  const unknownFields = unknownFieldsOf(error);
  if (unknownFields) return { code: "UNKNOWN_FIELDS", unknownFields };
  const cause = error.cause as
    | { apiCode?: string; currentUpdatedAt?: string }
    | undefined;
  return {
    // A body the input schema refuses has no API code of its own.
    code: cause?.apiCode ?? (error.code === "BAD_REQUEST" ? "INVALID_INPUT" : error.code),
    ...(cause?.currentUpdatedAt !== undefined && {
      currentUpdatedAt: cause.currentUpdatedAt
    })
  };
}

async function filesUnder(folder: string): Promise<string[]> {
  const entries = await fs.readdir(folder, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && /\.(json|ora)$/.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

let folders: ProjectFolderFixture;
let projectId: string;
let projectFolder: string;
const updates = new Map<string, number>();

const host: ContractHost = {
  async create(kind) {
    if (kind === "workflow") {
      const made = await caller.workflows.create({
        name: "Contract",
        access: "private",
        project_id: projectId,
        graph: { nodes: [], edges: [] }
      } as Parameters<typeof caller.workflows.create>[0]);
      return { id: made.id, updatedAt: made.updated_at };
    }
    const router = ROUTERS[kind] as {
      create(input: unknown): Promise<{ id: string; updatedAt: string }>;
    };
    const made = await router.create({ projectId, name: "Contract" });
    return { id: made.id, updatedAt: made.updatedAt };
  },
  async save(save) {
    try {
      return await update(save);
    } catch (error) {
      return refusalOf(error);
    }
  },
  async saveAndCrash(save) {
    await new Promise<void>((resolve, reject) => {
      crash.reached = resolve;
      update(save).catch(reject);
    });
  },
  async remove(kind, id) {
    if (kind === "workflow") await caller.workflows.delete({ id });
    else await ROUTERS[kind].delete({ id });
  },
  async row(kind, id) {
    const row = await DOCUMENT_KINDS[kind].load(id);
    if (!row) return null;
    const {
      file_path: _path,
      file_hash: _hash,
      file_error: _error,
      ...stored
    } = row.toRow();
    return {
      updatedAt: row.updated_at,
      schemaVersion: "schema_version" in row ? row.schema_version : 0,
      projectId: row.project_id,
      text: JSON.stringify(stored)
    };
  },
  async file(_kind, id) {
    for (const file of await filesUnder(projectFolder)) {
      const bytes = await fs.readFile(file);
      const text = file.endsWith(".ora")
        ? await decodeSketchFile(bytes)
        : bytes.toString("utf8");
      if (!text.includes(id)) continue;
      const digest = createHash("sha256").update(bytes).digest("hex");
      return `${path.relative(projectFolder, file)}\n${digest}\n${text}`;
    }
    return null;
  },
  async snapshots(kind, id) {
    if (kind === "timeline") {
      return (await TimelineSequenceVersion.listForTimeline(id)).filter(
        (version) => version.save_type === "autosave"
      ).length;
    }
    if (kind === "sketch") {
      return (await ImageDocumentVersion.listForDocument(id)).filter(
        (version) => version.save_type === "autosave"
      ).length;
    }
    return 0;
  },
  notifications(id) {
    const count = updates.get(id) ?? 0;
    updates.delete(id);
    return count;
  }
};

describe.each([
  ["sqlite", () => initTestDb()],
  ["postgres", () => initPgliteDb()]
] as const)("document save contract on %s", (_dialect, init) => {
  beforeEach(async () => {
    await init();
    folders = await useProjectFolders([USER]);
    const { project, folder } = await projectWithFolder(USER, "Contract");
    projectId = project.id;
    projectFolder = folder.path ?? "";
    updates.clear();
    ModelObserver.subscribe((instance, event) => {
      if (event !== ModelChangeEvent.UPDATED) return;
      const id = String(instance.partitionValue());
      updates.set(id, (updates.get(id) ?? 0) + 1);
    });
  });

  afterEach(async () => {
    crash.reached = null;
    await flushProjectReconciles();
    cancelProjectReconciles();
    ModelObserver.clear();
    await closeDb();
    await folders.cleanup();
  });

  it.each(DOCUMENT_SAVE_CONTRACT.map((entry) => [entry.kind, entry.name, entry] as const))(
    "%s: %s",
    async (_kind: RefDocumentKind, _name, entry) => {
      await entry.run(host, (actual, expected, label) => {
        expect(actual, label).toEqual(expected);
      });
    }
  );
});
