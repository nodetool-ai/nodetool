import {
  DocumentForbiddenError,
  DocumentNotFoundError,
  DocumentValidationError,
  type DocumentBackend,
  type LiveDocumentKind
} from "@nodetool-ai/document-client";
import { createDocumentFeed } from "@nodetool-ai/document-client/feed";
import type { DocumentsPort, JsScriptsPort, NotifyPort, ScriptsPort, StoryboardsPort } from "@nodetool-ai/document-client/ports";
import {
  applyDocumentBatchRequestSchema,
  applyDocumentOpRequestSchema,
  commitDocumentPatchRequestSchema,
  documentCheckpointRequestSchema,
  documentUiHintRequestSchema,
  documentUndoRequestSchema
} from "@nodetool-ai/protocol";
import {
  createJsScriptInput,
  emptyJsScriptDocument,
  jsScriptResponse,
  jsScriptUpdateInput,
  jsScriptUpdateOutput
} from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import {
  createScriptInput, scriptDocument, scriptResponse, scriptUpdateInput, scriptUpdateOutput
} from "@nodetool-ai/protocol/api-schemas/scripts.js";
import {
  createStoryboardInput, storyboardDocument, storyboardResponse, storyboardUpdateInput, storyboardUpdateOutput
} from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import { MemoryDocument, type MemoryDocumentSeed, type MemoryDraftInput, type MemoryDraftResult } from "./document.js";
import { findResource, newId, type HostContext } from "./resources.js";

type DocumentRef = Parameters<DocumentBackend["getSnapshot"]>[0];

function validated<T>(result: { success: true; data: T } | { success: false; error: Error }): T {
  if (!result.success) {
    throw new DocumentValidationError(result.error.message, { cause: result.error });
  }
  return structuredClone(result.data);
}

export function createDocumentStore(context: HostContext, notify: NotifyPort, seeds: readonly MemoryDocumentSeed[]) {
  const feed = createDocumentFeed();
  const rows = new Map<LiveDocumentKind, Map<string, MemoryDocument>>();

  function seedDocument(seed: MemoryDocumentSeed): MemoryDocument {
    const records = rows.get(seed.kind) ?? new Map<string, MemoryDocument>();
    if (records.has(seed.id)) {
      throw new DocumentValidationError(`Duplicate document ${seed.kind}:${seed.id}`);
    }
    const row = new MemoryDocument(seed, context, feed);
    records.set(seed.id, row);
    rows.set(seed.kind, records);
    return row;
  }

  for (const seed of seeds) {
    seedDocument(seed);
  }

  function find({ kind, id, userId, scope }: DocumentRef): MemoryDocument | undefined {
    context.checkOpen();
    const records = rows.get(kind);
    const row = records && findResource(records, id, (entry) =>
      (context.userId === userId || entry.collaborators.has(userId)) &&
      (!scope || scope.projects === "*" || scope.projects.includes(entry.projectId))
    );
    if (!row && scope && scope.projects !== "*") {
      const exact = records?.get(id);
      if (exact && (context.userId === userId || exact.collaborators.has(userId))) {
        throw new DocumentForbiddenError("Document is outside the granted project scope");
      }
    }
    return row;
  }

  function requireDocument(ref: DocumentRef): MemoryDocument {
    const row = find(ref);
    if (!row) {
      throw new DocumentNotFoundError(`Document ${ref.kind}:${ref.id} not found`);
    }
    return row;
  }

  async function saveDraft(input: MemoryDraftInput): Promise<MemoryDraftResult> {
    return requireDocument({ ...input, userId: context.userId }).save(structuredClone(input));
  }

  const documents: DocumentsPort = {
    subscribe(kind, id, onChange) {
      const fullId = find({ kind, id, userId: context.userId })?.id ?? id;
      return feed.subscribe(kind, fullId, (event) => {
        try {
          onChange(structuredClone(event));
        } catch (error) {
          notify.reportError(error instanceof Error ? error : new Error(String(error)), "Document listener");
        }
      });
    },
    async getSnapshot<T>(request: DocumentRef) {
      return requireDocument(request).snapshot<T>();
    },
    async getDeltasSince(request) {
      return requireDocument(request).deltas(request.fromRevision);
    },
    async applyOp(input) {
      const request = validated(applyDocumentOpRequestSchema.safeParse(input));
      return requireDocument(request).mutate({ action: "apply", request });
    },
    async applyBatch(input) {
      const request = validated(applyDocumentBatchRequestSchema.safeParse(input));
      return requireDocument(request).mutate({ action: "apply", request });
    },
    async commitPatch(input) {
      const request = validated(commitDocumentPatchRequestSchema.safeParse(input));
      return requireDocument(request).mutate({ action: "apply", request });
    },
    async undo(input) {
      const request = validated(documentUndoRequestSchema.safeParse(input));
      return requireDocument(request).mutate({ action: "undo", request });
    },
    async redo(input) {
      const request = validated(documentUndoRequestSchema.safeParse(input));
      return requireDocument(request).mutate({ action: "redo", request });
    },
    async checkpoint(input) {
      const request = validated(documentCheckpointRequestSchema.safeParse(input));
      return requireDocument(request).checkpoint(request);
    },
    async emitUiHint(input) {
      const request = validated(documentUiHintRequestSchema.safeParse(input));
      requireDocument(request).hint(request);
    }
  };

  function createDraft(seed: Omit<MemoryDocumentSeed, "id"> & { id?: string }): MemoryDraftResult {
    context.checkWritable();
    const id = seed.id ?? newId();
    // A client-minted ID is the exact identity of the row being created.
    const existing = rows.get(seed.kind)?.get(id);
    if (existing && existing.projectId !== (seed.projectId ?? context.projectId)) {
      throw new DocumentForbiddenError("A document with this ID belongs to another project");
    }
    return (existing ?? seedDocument({ ...seed, id })).draft();
  }

  const jsScripts: JsScriptsPort = {
    async get(id) {
      return jsScriptResponse.parse(requireDocument({ kind: "jsscript", id, userId: context.userId }).draft());
    },
    async create(input) {
      const data = validated(createJsScriptInput.safeParse(input));
      return jsScriptResponse.parse(createDraft({
        ...data, kind: "jsscript", document: data.document ?? emptyJsScriptDocument()
      }));
    },
    async update(input) {
      const data = validated(jsScriptUpdateInput.safeParse(input));
      return jsScriptUpdateOutput.parse(await saveDraft({ ...data, kind: "jsscript" }));
    }
  };

  const scripts: ScriptsPort = {
    async get(id) {
      return scriptResponse.parse(requireDocument({ kind: "script", id, userId: context.userId }).draft());
    },
    async create(input) {
      const data = validated(createScriptInput.safeParse(input));
      return scriptResponse.parse(createDraft({
        ...data, kind: "script", document: { ...(data.document ?? scriptDocument.parse({})), name: data.name }
      }));
    },
    async update(input) {
      const data = validated(scriptUpdateInput.safeParse(input));
      return scriptUpdateOutput.parse(await saveDraft({ ...data, kind: "script" }));
    }
  };

  const storyboards: StoryboardsPort = {
    async get(id) {
      return storyboardResponse.parse(requireDocument({ kind: "storyboard", id, userId: context.userId }).draft());
    },
    async create(input) {
      const data = validated(createStoryboardInput.safeParse(input));
      const document = data.document ?? storyboardDocument.parse({
        screenplay: null, shots: [], brief: "", style: "", aspectRatio: "16:9",
        directorModel: null, imageModel: null, videoModel: null
      });
      // Storyboard.beforeSave also advances the revision on the first write.
      return storyboardResponse.parse(createDraft({
        ...data, kind: "storyboard", revision: 1, document: { ...document, name: data.name }
      }));
    },
    async update(input) {
      const data = validated(storyboardUpdateInput.safeParse(input));
      return storyboardUpdateOutput.parse(await saveDraft({ ...data, kind: "storyboard" }));
    }
  };

  return {
    documents, jsScripts, scripts, storyboards, saveDraft,
    readModelBytes(id: string) {
      return find({ kind: "model3d", id, userId: context.userId })?.readFileBytes();
    },
    seedDocument(seed: MemoryDocumentSeed) {
      context.checkWritable();
      seedDocument(seed);
    },
    dispose() {
      feed.clear();
      rows.clear();
    }
  };
}
