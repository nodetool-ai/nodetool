import { DocumentForbiddenError, DocumentUnavailableError } from "@nodetool-ai/document-client";
import type {
  CoreHost, EditorNotification, JsScriptsPort, NotifyPort, ScriptsPort, StoryboardsPort
} from "@nodetool-ai/document-client/ports";
import type { MemoryDocumentSeed, MemoryDraftInput, MemoryDraftResult } from "./document.js";
import { createDocumentStore } from "./documents.js";
import { createMedia, type MemoryMediaSeed } from "./media.js";
import type { HostContext, MutationEngine } from "./resources.js";

export type { MemoryDocumentSeed, MemoryDraftInput, MemoryDraftResult, MemoryMediaSeed };

export interface MemoryHostOptions {
  readonly userId?: string;
  readonly projectId?: string;
  readonly readOnly?: boolean;
  readonly documents?: readonly MemoryDocumentSeed[];
  readonly media?: readonly MemoryMediaSeed[];
  readonly now?: () => number;
}

export interface MemoryHost extends CoreHost {
  readonly userId: string;
  readonly projectId: string;
  readonly readOnly: boolean;
  readonly jsScripts: JsScriptsPort;
  readonly scripts: ScriptsPort;
  readonly storyboards: StoryboardsPort;
  readonly notifications: readonly EditorNotification[];
  readonly errors: readonly { readonly error: Error; readonly context: string }[];
  seedDocument(seed: MemoryDocumentSeed): void;
  saveDraft(input: MemoryDraftInput): Promise<MemoryDraftResult>;
  dispose(): void;
}

export type ReadOnlyMemoryHost = MemoryHost & { readonly readOnly: true };

// Only the editor entry imports the WASM engine. Its absence always denies writes.
export function createHost(options: MemoryHostOptions): ReadOnlyMemoryHost;
export function createHost(options: MemoryHostOptions, mutations: MutationEngine): MemoryHost;
export function createHost(options: MemoryHostOptions, mutations?: MutationEngine): MemoryHost {
  const notifications: EditorNotification[] = [];
  const errors: { error: Error; context: string }[] = [];
  const readOnly = !mutations || options.readOnly === true;
  let disposed = false;
  const context: HostContext = {
    userId: options.userId ?? "current",
    projectId: options.projectId ?? "default",
    now: options.now ?? Date.now,
    checkOpen() {
      if (disposed) {
        throw new DocumentUnavailableError("The editor host has been disposed");
      }
    },
    checkWritable() {
      context.checkOpen();
      if (readOnly) {
        throw new DocumentForbiddenError("The editor host is read-only");
      }
      return mutations;
    }
  };
  const notify: NotifyPort = {
    notify(notification) {
      if (!disposed) {
        notifications.push(notification);
      }
    },
    reportError(error, context) {
      if (!disposed) {
        errors.push({ error, context });
      }
    }
  };
  const store = createDocumentStore(context, notify, options.documents ?? []);
  const assets = createMedia(context, options.media ?? [], store.readModelBytes);
  return {
    userId: context.userId, projectId: context.projectId, readOnly,
    notify, notifications, errors, media: assets.media,
    documents: store.documents, jsScripts: store.jsScripts, scripts: store.scripts, storyboards: store.storyboards,
    seedDocument: store.seedDocument, saveDraft: store.saveDraft,
    dispose() {
      disposed = true;
      store.dispose();
      assets.dispose();
      notifications.length = 0;
      errors.length = 0;
    }
  };
}
