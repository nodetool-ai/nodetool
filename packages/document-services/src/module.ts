/**
 * The `documents` service module. The server calls it through
 * `createNodeClient`, and the Host's write guest will bundle it. `save`
 * takes the update input of one document kind and answers that kind's
 * update output.
 */

import { z } from "zod";
import {
  defineModule,
  type CallContext,
  type Check,
  type LazyCheck,
  type ModuleErrorShape,
  type NodeClient
} from "@nodetool-ai/service-module";
import type { Caller } from "@nodetool-ai/service-module";
import { unknownFieldPaths } from "@nodetool-ai/protocol/api-schemas/strict-schema.js";
import { isSchemaCheckError } from "@nodetool-ai/protocol/schema-checks/runtime.js";
import type { Workflow, WorkflowVersion } from "@nodetool-ai/models/documents";
import type {
  StoryboardUpdateInput,
  StoryboardUpdateOutput
} from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import type {
  TimelineUpdateInput,
  TimelineUpdateOutput
} from "@nodetool-ai/protocol/api-schemas/timeline.js";
import type {
  ScriptUpdateInput,
  ScriptUpdateOutput
} from "@nodetool-ai/protocol/api-schemas/scripts.js";
import type {
  ImageDocumentUpdateInput,
  ImageDocumentUpdateOutput
} from "@nodetool-ai/protocol/api-schemas/sketch.js";
import {
  storyboardResponse,
  storyboardUpdateInput
} from "@nodetool-ai/protocol/schema-checks/storyboards.js";
import { timelineUpdateInput } from "@nodetool-ai/protocol/schema-checks/timeline.js";
import { updateInput as workflowUpdateInput } from "@nodetool-ai/protocol/schema-checks/workflows.js";
import {
  scriptResponse,
  scriptUpdateInput
} from "@nodetool-ai/protocol/schema-checks/scripts.js";
import { imageDocumentUpdateInput } from "@nodetool-ai/protocol/schema-checks/sketch.js";
import { nativeGameDocument } from "@nodetool-ai/protocol/native-game";
import { saveDocument, type SaveHost, type WorkflowSaveBody } from "./save.js";
import {
  saveNativeGame,
  type NativeGameSaveInput,
  type NativeGameSaveOutput
} from "./native-game-save.js";
import { isDocumentSaveRefusal } from "./save-rules.js";
import { ScopeDenied, parseProjectScope, type ProjectScope } from "./reads/scope.js";
import type {
  JsScriptUpdateInput,
  JsScriptUpdateOutput,
  UpdateApplicationInput,
  UpdateApplicationOutput
} from "./app-document-saves.js";

export type {
  JsScriptUpdateInput,
  JsScriptUpdateOutput,
  UpdateApplicationInput,
  UpdateApplicationOutput
} from "./app-document-saves.js";
export type { NativeGameSaveInput, NativeGameSaveOutput } from "./native-game-save.js";

/** A native game save: the document and the integer base revision as a decimal string. */
const nativeGameSaveInput = z.strictObject({
  id: z.string(),
  document: nativeGameDocument,
  baseUpdatedAt: z.string().regex(/^\d+$/).optional(),
  mutationId: z.string().optional(),
  editingInstance: z.string().optional()
});

/** The save schemas of JS scripts and applications, built at first use. */
const appSaves = () => import("./app-document-saves.js");

/** A workflow save. The server builds the body, so it has no wire schema. */
export interface WorkflowSaveInput {
  id: string;
  body: WorkflowSaveBody;
  baseUpdatedAt?: string;
  mutationId?: string;
  editingInstance?: string;
  schemaVersion?: number;
  legacyClient?: boolean;
}

const workflowSaveInput = z.object({
  id: z.string(),
  body: z.looseObject({
    graph: z.looseObject({ nodes: z.array(z.unknown()), edges: z.array(z.unknown()) })
  }),
  baseUpdatedAt: z.string().optional(),
  mutationId: z.string().optional(),
  editingInstance: z.string().optional(),
  schemaVersion: z.number().int().optional(),
  legacyClient: z.boolean().optional()
});

/**
 * The stored workflow and its version row. In Node they are the model
 * instances. Across the guest protocol JSON carries their own properties,
 * which are the column values.
 */
export interface WorkflowSaveOutput {
  row: Workflow;
  snapshot: WorkflowVersion | null;
  updatedAt: string;
  schemaVersion: number;
  projectId: string;
  replayed: boolean;
}

/** The input and the output of `save` for each document kind. */
export interface DocumentSaves {
  storyboard: { input: StoryboardUpdateInput; output: StoryboardUpdateOutput };
  timeline: {
    /** `legacyClient`: the request had no protocol header. */
    input: TimelineUpdateInput & { legacyClient?: boolean };
    output: TimelineUpdateOutput;
  };
  script: { input: ScriptUpdateInput; output: ScriptUpdateOutput };
  sketch: { input: ImageDocumentUpdateInput; output: ImageDocumentUpdateOutput };
  jsscript: { input: JsScriptUpdateInput; output: JsScriptUpdateOutput };
  application: { input: UpdateApplicationInput; output: UpdateApplicationOutput };
  workflow: { input: WorkflowSaveInput; output: WorkflowSaveOutput };
  nativegame: { input: NativeGameSaveInput; output: NativeGameSaveOutput };
}

export type DocumentSaveKind = keyof DocumentSaves;

/**
 * `scope`: the projects the save may touch (daemon.md 5.4). The native daemon
 * sets it from the session's grants. Absent: no limit.
 */
export type DocumentSaveInputOf<K extends DocumentSaveKind> = { kind: K; scope?: ProjectScope } & DocumentSaves[K]["input"];

export type DocumentSaveInput = { [K in DocumentSaveKind]: DocumentSaveInputOf<K> }[DocumentSaveKind];

export type DocumentSaveOutput = DocumentSaves[DocumentSaveKind]["output"];

/** The input check of each kind, without `kind`. */
const kindChecks = {
  storyboard: storyboardUpdateInput,
  timeline: {
    parse(value) {
      const { legacyClient, ...rest } = z
        .looseObject({ legacyClient: z.boolean().optional() })
        .parse(value);
      return {
        ...timelineUpdateInput.parse(rest),
        ...(legacyClient !== undefined && { legacyClient })
      };
    }
  },
  script: scriptUpdateInput,
  sketch: imageDocumentUpdateInput,
  jsscript: { parse: async (value) => (await appSaves()).jsScriptUpdateInput.parse(value) },
  application: { parse: async (value) => (await appSaves()).updateApplicationInput.parse(value) },
  nativegame: nativeGameSaveInput,
  workflow: {
    parse(value) {
      // SAFETY: the check covers the graph the save reads. The other body
      // fields are server-built columns that `saveDocument` copies.
      const parsed = workflowSaveInput.parse(value) as WorkflowSaveInput;
      // The graph check of the router's input, so a call that skips the
      // router refuses the same graphs. Only issues at `graph` count: the
      // other fields of that input are the router's own.
      try {
        workflowUpdateInput.parse({ id: parsed.id, name: "", access: "private", graph: parsed.body.graph });
      } catch (error) {
        if (!isSchemaCheckError(error)) throw error;
        const atGraph = error.issues.filter((issue) => issue.path[0] === "graph");
        if (atGraph.length === 0) return parsed;
        error.issues.splice(0, error.issues.length, ...atGraph);
        throw error;
      }
      return parsed;
    }
  }
} satisfies {
  [K in DocumentSaveKind]: Check<DocumentSaves[K]["input"]> | LazyCheck<DocumentSaves[K]["input"]>;
};

const kindOf = z.looseObject({
  // SAFETY: the keys of `kindChecks` are exactly the document save kinds.
  kind: z.enum(Object.keys(kindChecks) as [DocumentSaveKind, ...DocumentSaveKind[]]),
  scope: z.looseObject({ projects: z.union([z.string(), z.array(z.string())]).nullish() }).optional()
});

/** Adds the unknown fields to a refusal of a strict schema (UNKNOWN_FIELDS). */
function withUnknownFields(error: Error): Error {
  if (!(error instanceof z.ZodError) && !isSchemaCheckError(error)) return error;
  // SAFETY: both error types carry Zod issues.
  const unknownFields = unknownFieldPaths(error.issues as Parameters<typeof unknownFieldPaths>[0]);
  return unknownFields ? Object.assign(error, { data: { unknownFields } }) : error;
}

const saveInput: LazyCheck<DocumentSaveInput> = {
  async parse(value) {
    const { kind, scope: scopeInput, ...rest } = kindOf.parse(value);
    // The kind's schema is strict, so `scope` is checked apart from it.
    const scope = parseProjectScope(scopeInput);
    try {
      // SAFETY: `kind` selected the check of the same kind.
      return {
        kind,
        ...(await kindChecks[kind].parse(rest)),
        ...(scope !== undefined && { scope })
      } as DocumentSaveInput;
    } catch (error) {
      throw error instanceof Error ? withUnknownFields(error) : error;
    }
  }
};

function codeOf(status: number): ModuleErrorShape["code"] {
  switch (status) {
    case 400:
      return "Invalid";
    case 401:
    case 403:
      return "Unauthorized";
    case 404:
      return "NotFound";
    case 409:
      return "Conflict";
    default:
      return "Internal";
  }
}

/**
 * The answer of a save to a host with `answerAtCommit`: the revision without
 * the document, so the answer does not hold the document's text.
 */
export interface DocumentSaveRevision {
  updatedAt: string;
  /** 0 for a kind that records no schema version. */
  schemaVersion: number;
  projectId: string;
  replayed: boolean;
  mutationId?: string;
}

async function save(
  input: DocumentSaveInput,
  ctx: CallContext,
  host: SaveHost
): Promise<DocumentSaveOutput | DocumentSaveRevision> {
  const common = {
    id: input.id,
    userId: ctx.caller.userId,
    baseUpdatedAt: input.baseUpdatedAt,
    mutationId: input.mutationId,
    editingInstance: input.editingInstance,
    ...(input.scope !== undefined && { scope: input.scope }),
    host
  };
  if (input.kind === "nativegame") {
    const saved = await saveNativeGame(input, ctx.caller.userId, host);
    if (!host.answerAtCommit) return saved;
    return {
      updatedAt: saved.updatedAt,
      schemaVersion: saved.schemaVersion,
      projectId: saved.projectId,
      replayed: saved.replayed,
      ...(input.mutationId !== undefined && { mutationId: input.mutationId })
    };
  }
  if (host.answerAtCommit) {
    const withLegacyFlag: DocumentSaveInput & { legacyClient?: boolean } = input;
    const { legacyClient, scope: _scope, ...withoutLegacy } = withLegacyFlag;
    const versioned = input.kind === "timeline" || input.kind === "workflow";
    const saved = await saveDocument({
      ...common,
      kind: input.kind,
      // SAFETY: as in the branches below, a workflow input carries its body in
      // `body` and every other kind is its own body.
      body: (input.kind === "workflow" ? input.body : withoutLegacy) as never,
      ...(versioned && { schemaVersion: input.schemaVersion, legacyClient }),
      afterReply: (work) => ctx.afterReply(work)
    });
    return {
      updatedAt: saved.revision.updatedAt,
      schemaVersion: saved.revision.schemaVersion,
      projectId: saved.projectId,
      replayed: saved.replayed,
      ...(input.mutationId !== undefined && { mutationId: input.mutationId })
    };
  }
  switch (input.kind) {
    case "storyboard": {
      const saved = await saveDocument({ ...common, kind: input.kind, body: input });
      return {
        ...storyboardResponse.parse(saved.row.toResponse()),
        ...(saved.replayed && { updatedAt: saved.revision.updatedAt, replayed: saved.replayed })
      };
    }
    case "timeline": {
      const { legacyClient, ...body } = input;
      const saved = await saveDocument({
        ...common,
        kind: input.kind,
        body,
        schemaVersion: input.schemaVersion,
        legacyClient
      });
      return {
        ...saved.row.toTimelineSequence(),
        ...(saved.replayed && {
          updatedAt: saved.revision.updatedAt,
          schemaVersion: saved.revision.schemaVersion,
          replayed: saved.replayed
        })
      };
    }
    case "script": {
      const saved = await saveDocument({ ...common, kind: input.kind, body: input });
      return {
        ...scriptResponse.parse(saved.row.toResponse()),
        ...(saved.replayed && { updatedAt: saved.revision.updatedAt, replayed: saved.replayed })
      };
    }
    case "sketch": {
      const saved = await saveDocument({ ...common, kind: input.kind, body: input });
      return {
        ...saved.row.toResponse(),
        ...(saved.replayed && { updatedAt: saved.revision.updatedAt, replayed: saved.replayed })
      };
    }
    case "jsscript": {
      const saved = await saveDocument({ ...common, kind: input.kind, body: input });
      return {
        ...(await appSaves()).jsScriptResponse.parse(saved.row.toResponse()),
        ...(saved.replayed && { updatedAt: saved.revision.updatedAt, replayed: saved.replayed })
      };
    }
    case "application": {
      const saved = await saveDocument({ ...common, kind: input.kind, body: input });
      return {
        ...(await appSaves()).applicationResponse.parse(saved.row.toResponse()),
        ...(saved.replayed && { updatedAt: saved.revision.updatedAt, replayed: true as const })
      };
    }
    case "workflow": {
      const saved = await saveDocument({
        ...common,
        kind: input.kind,
        body: input.body,
        schemaVersion: input.schemaVersion,
        legacyClient: input.legacyClient
      });
      return {
        row: saved.row,
        snapshot: saved.snapshot,
        updatedAt: saved.revision.updatedAt,
        schemaVersion: saved.revision.schemaVersion,
        projectId: saved.projectId,
        replayed: saved.replayed
      };
    }
  }
}

export const documents = defineModule({
  name: "documents",
  version: 2,
  hostApi: 1,
  concurrency: "serial",
  needs: { db: "write", folders: "write" },
  procedures: {
    save: {
      shape: "call",
      effect: "write",
      // No `transaction`: saveDocument opens its own transaction and runs its
      // third phase after the commit (D8).
      input: saveInput,
      // Each branch builds the answer from the row it wrote.
      output: { trusted: true },
      run: (
        input: DocumentSaveInput,
        ctx,
        host: SaveHost
      ): Promise<DocumentSaveOutput | DocumentSaveRevision> => save(input, ctx, host)
    }
  },
  errorOf(error) {
    if (error instanceof ScopeDenied) return { code: "NotGranted", message: error.message };
    if (!isDocumentSaveRefusal(error)) return undefined;
    return {
      code: codeOf(error.status),
      message: error.message,
      status: error.status,
      ...(error.data !== undefined
        ? { data: error.data }
        : error.currentUpdatedAt !== undefined && {
            data: { currentUpdatedAt: error.currentUpdatedAt }
          })
    };
  }
});

export type DocumentsClient = NodeClient<typeof documents.procedures>;

export type TypedSave = <K extends DocumentSaveKind>(
  input: DocumentSaveInputOf<K>,
  caller: Caller
) => Promise<DocumentSaves[K]["output"]>;

/** `save` of `client`, typed by the kind of its input. */
export function saveThrough(client: DocumentsClient): TypedSave {
  return <K extends DocumentSaveKind>(
    input: DocumentSaveInputOf<K>,
    caller: Caller
  ): Promise<DocumentSaves[K]["output"]> =>
    // SAFETY: `save` answers the output of the kind of its input.
    client.save(input as DocumentSaveInput, caller) as Promise<DocumentSaves[K]["output"]>;
}
