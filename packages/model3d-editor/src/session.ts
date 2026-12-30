import {
  DocumentConflictError,
  DocumentForbiddenError
} from "@nodetool-ai/document-client";
import {
  createExtraDocumentLiveSession,
  type ExtraDocumentLiveSession
} from "@nodetool-ai/editor-kit/extras";
import { createEditingInstance } from "@nodetool-ai/editor-kit/liveSession";
import type { CoreHost } from "@nodetool-ai/editor-kit/ports";
import {
  buildModel3dSceneFromGltf,
  parseModel3D,
  type Model3DFile,
  type Model3dSceneMetadata
} from "@nodetool-ai/model3d";

interface ModelEnvelope {
  readonly id: string;
  readonly scene: Model3dSceneMetadata;
  readonly content_hash?: string | null;
}

interface LoadedModel {
  readonly revision: number;
  readonly hash: string;
  readonly file: Model3DFile;
}

async function digest(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

/** A blob URL has no parent directory where a loader could find sidecar files. */
function editableFile(bytes: Uint8Array): Model3DFile {
  const file = parseModel3D(bytes);
  const external = (entry: unknown): boolean =>
    typeof entry === "object" &&
    entry !== null &&
    "uri" in entry &&
    typeof entry.uri === "string" &&
    !entry.uri.startsWith("data:");
  if (
    file.json.buffers?.some(external) ||
    (Array.isArray(file.json.images) && file.json.images.some(external))
  ) {
    throw new Error(
      "This model references external files. Embed its buffers and textures to edit it."
    );
  }
  return file;
}

function assertExportComplete(before: Model3DFile, after: Model3DFile): void {
  if (
    (before.bin?.length && !after.bin?.length && after.json.nodes?.length) ||
    after.json.buffers?.some(
      (buffer, index) =>
        !buffer.uri &&
        (index !== 0 || !after.bin || buffer.byteLength > after.bin.length)
    )
  ) {
    throw new Error("The exported model lost its binary data.");
  }
  if (
    (after.json.animations?.length ?? 0) < (before.json.animations?.length ?? 0)
  ) {
    throw new Error("The exported model lost an animation.");
  }
  for (const extension of before.json.extensionsRequired ?? []) {
    if (!after.json.extensionsUsed?.includes(extension)) {
      throw new Error(
        `The exported model lost the required extension ${extension}.`
      );
    }
  }
}

/**
 * Extras follows the revision stream. The editable file stays pinned to its
 * loaded revision until the user reloads, even when a competing save arrives.
 */
export class Model3DSession {
  private readonly live: ExtraDocumentLiveSession<ModelEnvelope>;
  private readonly controller = new AbortController();
  private base?: LoadedModel;
  private saving = false;

  constructor(
    private readonly host: CoreHost,
    private readonly id: string,
    private readonly onRemote: () => void
  ) {
    this.live = createExtraDocumentLiveSession<ModelEnvelope>({
      kind: "model3d",
      documents: host.documents,
      documentId: id,
      initialDocument: {
        id,
        scene: { version: 1, objects: [], selectedTarget: null }
      },
      fetchInitialSnapshot: true,
      userId: host.userId,
      readOnly: host.readOnly,
      onRevisionChange: (revision) => {
        if (this.base && !this.saving && revision > this.base.revision) {
          onRemote();
        }
      },
      onReconcileError: (cause) =>
        host.notify.reportError(
          cause instanceof Error ? cause : new Error(String(cause)),
          "Refresh model"
        )
    });
  }

  async read(): Promise<Uint8Array> {
    const { signal } = this.controller;
    await this.live.ready;
    signal.throwIfAborted();
    const revision = this.live.getConfirmedRevision();
    const bytes = new Uint8Array(
      await this.host.media.readBytes(`asset://${this.id}`, signal)
    );
    const hash = await digest(bytes);
    signal.throwIfAborted();
    const expected = this.live.getConfirmedDoc()?.content_hash;
    if (
      (expected && expected !== hash) ||
      revision !== this.live.getConfirmedRevision()
    ) {
      throw new DocumentConflictError(
        "revision_conflict",
        "Model changed while loading. Reload the model."
      );
    }
    this.base = { revision, hash, file: editableFile(bytes) };
    return bytes;
  }

  currentHash(): string | undefined {
    return this.base?.hash;
  }

  async save(bytes: Uint8Array): Promise<void> {
    const base = this.base;
    this.controller.signal.throwIfAborted();
    if (this.host.readOnly) {
      throw new DocumentForbiddenError("The model is read-only.");
    }
    if (!base || this.saving) {
      throw new Error("The model is still loading or saving.");
    }
    if (base.revision !== this.live.getConfirmedRevision()) {
      this.onRemote();
      throw new DocumentConflictError(
        "revision_conflict",
        "Reload the model before saving."
      );
    }
    this.saving = true;
    try {
      const file = editableFile(bytes);
      assertExportComplete(base.file, file);
      const hash = await digest(bytes);
      this.controller.signal.throwIfAborted();
      if (hash === base.hash) {
        return;
      }
      const scene = buildModel3dSceneFromGltf(file.json);
      // Omit an incremental delta so peers refetch the full binary revision.
      const outcome = await this.host.documents.commitPatch({
        kind: "model3d",
        id: this.id,
        userId: this.host.userId ?? "current",
        editingInstance: this.live.editingInstance,
        mutationId: createEditingInstance(),
        expectedRevision: base.revision,
        payloadFormat: "snapshot_ref",
        inversePayload: base.hash,
        forwardPayload: hash,
        nextDocumentJson: JSON.stringify({ scene }),
        fileBytes: bytes,
        label: "Save model"
      });
      this.base = { revision: outcome.revision, hash, file };
      await this.live.reconcile();
    } catch (error) {
      if (error instanceof DocumentConflictError) {
        await this.live.reconcile();
      }
      throw error;
    } finally {
      this.saving = false;
      if (
        !this.live.isDisposed() &&
        this.base &&
        this.live.getConfirmedRevision() > this.base.revision
      ) {
        this.onRemote();
      }
    }
  }

  dispose(): void {
    this.controller.abort();
    this.live.dispose();
  }
}
