import { DocumentValidationError } from "@nodetool-ai/document-client";
import {
  createExtraDocumentLiveSession,
  type ExtraDocumentLiveSession
} from "@nodetool-ai/editor-kit/extras";
import type { CoreHost } from "@nodetool-ai/editor-kit/ports";

export interface MarkdownAsset {
  readonly id?: string;
  readonly text: string;
  readonly name?: string;
  readonly metadata?: Record<string, unknown> | null;
  readonly project_id?: string | null;
  readonly workspace_path?: string | null;
}

export interface MarkdownSnapshot {
  readonly document: MarkdownAsset;
  readonly revision: number;
}

export class MarkdownRevisionChanged extends Error {
  constructor() {
    super("The document changed while saving.");
  }
}

/** Lexical owns local edits. Publish one debounced Markdown snapshot at a time through Extras. */
export class MarkdownSession {
  private readonly live: ExtraDocumentLiveSession<MarkdownAsset>;
  private writingRevision: number | null = null;
  private failure: string | null = null;
  private initialized = false;
  readonly ready: Promise<void>;

  constructor(
    host: CoreHost,
    documentId: string,
    receive: (snapshot: MarkdownSnapshot) => void
  ) {
    const changed = () => {
      if (
        this.initialized &&
        !this.live.isDisposed() &&
        this.writingRevision === null
      ) {
        receive(this.snapshot());
      }
    };
    const documents = host.documents;
    this.live = createExtraDocumentLiveSession<MarkdownAsset>({
      documents: {
        ...documents,
        applyOp: (request) => {
          // A whole-file replace can replay successfully against any revision.
          // Stop a stale retry so the block merge can preserve remote edits.
          if (request.expectedRevision !== this.writingRevision) {
            throw new DocumentValidationError(
              "Merge the changed Markdown blocks before retrying."
            );
          }
          return documents.applyOp(request);
        }
      },
      kind: "text-document",
      documentId,
      userId: host.userId,
      readOnly: host.readOnly,
      initialDocument: { id: documentId, text: "" },
      fetchInitialSnapshot: true,
      onDelta: changed,
      onRevisionChange: changed,
      onConflict: (notice) => {
        this.failure = notice.message;
      },
      onReconcileError: (cause) =>
        host.notify.reportError(
          cause instanceof Error ? cause : new Error(String(cause)),
          "Refresh document"
        )
    });
    this.ready = this.live.ready.then(() => {
      if (!this.live.isDisposed()) {
        this.initialized = true;
      }
    });
  }

  snapshot(): MarkdownSnapshot {
    const document = this.live.getConfirmedDoc();
    if (!document || typeof document.text !== "string") {
      throw new Error("The document does not contain Markdown text.");
    }
    return { document, revision: this.live.getConfirmedRevision() };
  }

  async write(text: string, expectedRevision: number): Promise<number> {
    await this.live.flush();
    const before = this.snapshot();
    if (expectedRevision !== before.revision) {
      throw new MarkdownRevisionChanged();
    }
    if (text === before.document.text) {
      return before.revision;
    }
    this.writingRevision = before.revision;
    this.failure = null;
    try {
      const applied = this.live.applyOp(
        { op: "replaceText", text },
        { label: "Edit document", groupId: "typing" }
      );
      if (!applied?.ok) {
        throw new Error(applied?.message ?? "The document is read-only.");
      }
      const outcome = await applied.settled;
      await this.live.flush();
      const current = this.snapshot();
      if (!outcome && current.document.text !== text) {
        if (current.revision !== expectedRevision) {
          throw new MarkdownRevisionChanged();
        }
        throw new Error(this.failure ?? "The document could not be saved.");
      }
      return outcome?.revision ?? current.revision;
    } finally {
      this.writingRevision = null;
    }
  }

  dispose(): void {
    this.live.dispose();
  }
}
