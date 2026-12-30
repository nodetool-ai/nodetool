import type { DocumentBackend } from "./backend.js";
import type {
  DocumentChangeEvent,
  LiveDocumentKind,
  GenerateMediaRequest
} from "@nodetool-ai/protocol";
import type { AssetResponse } from "@nodetool-ai/protocol/api-schemas/assets.js";
import type {
  CreateJsScriptInput,
  JsScriptResponse,
  JsScriptUpdateInput,
  JsScriptUpdateOutput
} from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import type { UnifiedModelSchema } from "@nodetool-ai/protocol/api-schemas/models.js";
import type {
  CreateScriptInput,
  ScriptResponse,
  ScriptUpdateInput,
  ScriptUpdateOutput
} from "@nodetool-ai/protocol/api-schemas/scripts.js";
import type {
  CreateStoryboardInput,
  StoryboardResponse,
  StoryboardUpdateInput,
  StoryboardUpdateOutput
} from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import type { ResolvedMediaUrl } from "@nodetool-ai/protocol/mediaUrl";

export { asResolvedMediaUrl, type ResolvedMediaUrl } from "@nodetool-ai/protocol/mediaUrl";

/** A null event requests catch-up from the last confirmed revision. */
export type DocumentListener = (event: DocumentChangeEvent | null) => void;

export interface DocumentsPort extends DocumentBackend {
  subscribe(kind: LiveDocumentKind, id: string, onChange: DocumentListener): () => void;
}

export type MediaLocator = string | {
  readonly uri?: string | null;
  readonly asset_id?: string | null;
};

export interface UploadMeta {
  readonly name?: string;
  readonly projectId?: string;
  readonly parentId?: string;
}

export interface MediaPort {
  /** Release a URL lease if the host creates one per resolve call. */
  release?(url: ResolvedMediaUrl): void;
  readBytes(locator: MediaLocator, signal?: AbortSignal): Promise<ArrayBuffer>;
  resolve(locator: MediaLocator, options?: { readonly thumbnail?: boolean; readonly signal?: AbortSignal }): Promise<ResolvedMediaUrl | null>;
  get(id: string, signal?: AbortSignal): Promise<AssetResponse>;
  search(query: string, signal?: AbortSignal): Promise<readonly AssetResponse[]>;
  upload(file: File, meta?: UploadMeta, signal?: AbortSignal): Promise<AssetResponse>;
  /** Match the exact updated_at read with the source bytes or reject with revision_conflict. */
  replace(
    id: string,
    file: Blob,
    options: { readonly expectedUpdatedAt: string; readonly signal?: AbortSignal }
  ): Promise<AssetResponse>;
}

export interface EditorNotification {
  readonly dedupeKey?: string;
  readonly replaceExisting?: boolean;
  readonly severity: "error" | "warning" | "info" | "success";
  readonly message: string;
  readonly action?: { readonly label: string; readonly onClick: () => void | Promise<void> };
}

export interface NotifyPort {
  notify(notification: EditorNotification): void;
  reportError(error: Error, context: string): void;
}

export interface NavigationPort {
  openDocument(ref: { readonly kind: LiveDocumentKind; readonly id: string; readonly projectId?: string }): void;
  openAsset(id: string): void;
  openSettings(section: string): void;
}

export interface GenerationJob {
  readonly id: string;
  subscribe(onProgress: (progress: number) => void): () => void;
  readonly result: Promise<readonly string[]>;
}

export type GenerationRequest = GenerateMediaRequest & {
  readonly mode: NonNullable<GenerateMediaRequest["mode"]>;
  readonly prompt: string;
  readonly projectId?: string;
};

export interface GenerationPort {
  estimate(request: GenerationRequest, signal?: AbortSignal): Promise<number | null>;
  start(request: GenerationRequest, signal?: AbortSignal): Promise<GenerationJob>;
  cancel(jobId: string): Promise<void>;
}

export interface ModelsPort {
  list(kind: string, signal?: AbortSignal): Promise<readonly UnifiedModelSchema[]>;
  defaultFor(kind: string): string | undefined;
  remember(kind: string, model: string): void;
}

export interface EditorPreferences {
  readonly autoFocus?: boolean;
  readonly fontSize?: number;
  readonly wordWrap?: boolean;
}

export interface PreferencesPort {
  get(): EditorPreferences;
  subscribe(onChange: () => void): () => void;
}

/** Creation and compare-and-swap persistence before a JS script attaches. */
export interface JsScriptsPort {
  get(id: string): Promise<JsScriptResponse>;
  create(input: CreateJsScriptInput): Promise<JsScriptResponse>;
  update(input: JsScriptUpdateInput): Promise<JsScriptUpdateOutput>;
}

export interface ScriptsPort {
  get(id: string): Promise<ScriptResponse>;
  create(input: CreateScriptInput): Promise<ScriptResponse>;
  update(input: ScriptUpdateInput): Promise<ScriptUpdateOutput>;
}

export interface StoryboardsPort {
  get(id: string): Promise<StoryboardResponse>;
  create(input: CreateStoryboardInput): Promise<StoryboardResponse>;
  update(input: StoryboardUpdateInput): Promise<StoryboardUpdateOutput>;
}

export interface CoreHost {
  readonly userId?: string;
  readonly projectId?: string | null;
  readonly readOnly?: boolean;
  readonly documents: DocumentsPort;
  readonly media: MediaPort;
  readonly notify: NotifyPort;
  readonly navigation?: NavigationPort;
  readonly generation?: GenerationPort;
  readonly models?: ModelsPort;
  readonly preferences?: PreferencesPort;
  readonly jsScripts?: JsScriptsPort;
  readonly scripts?: ScriptsPort;
  readonly storyboards?: StoryboardsPort;
}
