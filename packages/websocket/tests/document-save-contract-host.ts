/**
 * The host of the document save contract (`@nodetool-ai/document-services/
 * contract`) on the tRPC routers, with real project folders. The router
 * suite uses it as it is. The guest suite replaces `save`, `saveAndCrash`
 * and `notifications` with the write instance of the native Host.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { TRPCError } from "@trpc/server";
import { unknownFieldsOf } from "../src/trpc/error-formatter.js";
import { ImageDocumentVersion, TimelineSequenceVersion } from "@nodetool-ai/models";
import type {
  ContractHost,
  ContractRefusal,
  ContractReply,
  ContractSave
} from "@nodetool-ai/document-services/contract";
import { DOCUMENT_KINDS } from "@nodetool-ai/document-services/document-kinds";
import { decodeSketchFile } from "@nodetool-ai/project-services/sketch-file";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";
import { appRouter } from "../src/trpc/router.js";

export const USER = "1";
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

export async function update(save: ContractSave): Promise<ContractReply> {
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

export function refusalOf(error: unknown): ContractRefusal {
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

/** The project the cases save in, set by each test's setup. */
export const scope = { projectId: "", projectFolder: "" };
export const updates = new Map<string, number>();

/** Everything but the crash, which needs the test file's module mock. */
export const routerHost: Omit<ContractHost, "saveAndCrash"> = {
  async create(kind) {
    if (kind === "workflow") {
      const made = await caller.workflows.create({
        name: "Contract",
        access: "private",
        project_id: scope.projectId,
        graph: { nodes: [], edges: [] }
      } as Parameters<typeof caller.workflows.create>[0]);
      return { id: made.id, updatedAt: made.updated_at };
    }
    const router = ROUTERS[kind] as {
      create(input: unknown): Promise<{ id: string; updatedAt: string }>;
    };
    const made = await router.create({ projectId: scope.projectId, name: "Contract" });
    return { id: made.id, updatedAt: made.updatedAt };
  },
  async save(save) {
    try {
      return await update(save);
    } catch (error) {
      return refusalOf(error);
    }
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
    for (const file of await filesUnder(scope.projectFolder)) {
      const bytes = await fs.readFile(file);
      const text = file.endsWith(".ora")
        ? await decodeSketchFile(bytes)
        : bytes.toString("utf8");
      if (!text.includes(id)) continue;
      const digest = createHash("sha256").update(bytes).digest("hex");
      return `${path.relative(scope.projectFolder, file)}\n${digest}\n${text}`;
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

