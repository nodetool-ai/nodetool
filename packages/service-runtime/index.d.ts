/** Document kinds served by `timeline-document-service` (protocol v2). */
export type DocumentServiceKind = "timeline" | "storyboard" | "script";

/** Authenticated loopback endpoint advertised by `timeline-document-service`. */
export interface DocumentServiceEndpoint<
  K extends DocumentServiceKind = DocumentServiceKind
> {
  readonly service: "nodetool-document-service";
  readonly protocolVersion: 2;
  readonly kind: K;
  readonly port: number;
  readonly token: string;
  readonly persistent?: boolean;
}

/** Authenticated endpoint for a checkpoint-backed (`--state`) document session. */
export interface PersistentDocumentServiceEndpoint<
  K extends DocumentServiceKind = DocumentServiceKind
> extends DocumentServiceEndpoint<K> {
  readonly persistent: true;
}

/** Shared undo/redo history state carried on snapshots and change events. */
export interface DocumentHistoryState {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoText: string;
  readonly redoText: string;
}

/** Full document snapshot returned on `open` and `read`. */
export interface DocumentSnapshot<
  K extends DocumentServiceKind = DocumentServiceKind,
  TDoc extends Record<string, unknown> = Record<string, unknown>
> {
  readonly type: "snapshot";
  readonly kind?: K;
  readonly revision: number;
  readonly savedRevision?: number;
  readonly history: DocumentHistoryState;
  readonly document: TDoc;
}

/** Last explicitly saved checkpoint document returned on `read_saved`. */
export interface DocumentSavedSnapshot<
  TDoc extends Record<string, unknown> = Record<string, unknown>
> {
  readonly type: "saved_snapshot";
  readonly revision: number;
  readonly document: TDoc;
}

/** Wire contract metadata for one registered document edit command. */
export interface DocumentCommandContract {
  readonly payload: string;
  readonly fields: readonly string[];
  readonly required?: readonly string[];
  readonly legacyNames: readonly string[];
}

/** Command discovery response returned for `{ op: "commands" }`. */
export interface DocumentCommandsResponse<
  K extends DocumentServiceKind = DocumentServiceKind
> {
  readonly type: "commands";
  readonly kind?: K;
  readonly revision: number;
  readonly commands: readonly string[];
  readonly canonicalCommands: readonly string[];
  readonly legacyCommands: readonly string[];
  readonly contracts: Readonly<Record<string, DocumentCommandContract>>;
  readonly legacyAliases: Readonly<Record<string, string>>;
}

/** Inserted row entry in a timeline collection delta. */
export type TimelineRowInsert<
  TKey extends string,
  TRow extends Record<string, unknown> = Record<string, unknown>
> = {
  readonly index: number;
} & {
  readonly [P in TKey]: TRow;
};

/** Ordered row delta for timeline tracks, markers, or mediaTracks. */
export interface TimelineRowDelta<
  TKey extends string,
  TRow extends Record<string, unknown> = Record<string, unknown>
> {
  readonly removed: readonly string[];
  readonly inserted: readonly TimelineRowInsert<TKey, TRow>[];
  readonly order?: readonly string[];
  readonly present?: boolean;
}

/** Top-level metadata patch on a timeline change event. */
export interface TimelineMetadataDelta {
  readonly set: Readonly<Record<string, unknown>>;
  readonly unset: readonly string[];
}

/** Displaced shot placement in a storyboard change event. */
export interface StoryboardShotOrderEntry {
  readonly at: number;
  readonly id: string;
}

/** Field assignment/removal entry for one storyboard shot. */
export interface StoryboardShotFieldsEntry {
  readonly id: string;
  readonly set: Readonly<Record<string, unknown>>;
  readonly unset: readonly string[];
}

/** Delta payload for storyboard shot moves. */
export interface StoryboardShotsDelta {
  readonly order: readonly StoryboardShotOrderEntry[];
  readonly fields: readonly StoryboardShotFieldsEntry[];
}

/** Field assignment/removal entry for a script section, line, or cast member. */
export interface ScriptFieldDeltaEntry {
  readonly id: string;
  readonly set: Readonly<Record<string, unknown>>;
  readonly unset: readonly string[];
}

/** Collection patch on a script change event. */
export interface ScriptCollectionDelta {
  readonly removed?: readonly string[];
  readonly fields?: readonly ScriptFieldDeltaEntry[];
  readonly order?: readonly string[];
  readonly present?: boolean;
}

/** Updated line order for one section on a script change event. */
export interface ScriptLineOrderEntry {
  readonly sectionId: string;
  readonly ids: readonly string[];
}

/** Broadcast event emitted after an accepted edit, batch, undo, or redo. */
export interface DocumentChangedEvent<
  K extends DocumentServiceKind = DocumentServiceKind
> {
  readonly type: "changed";
  readonly kind?: K;
  readonly op: string;
  readonly mutationId: string;
  readonly baseRevision: number;
  readonly revision: number;
  readonly savedRevision?: number;
  readonly rebasedFrom?: number;
  readonly label?: string;
  readonly history: DocumentHistoryState;
  readonly removed?: readonly string[];
  readonly inserted?: readonly TimelineRowInsert<"clip">[];
  readonly clipOrder?: readonly string[];
  readonly clipsPresent?: boolean;
  readonly tracks?: TimelineRowDelta<"track">;
  readonly markers?: TimelineRowDelta<"marker">;
  readonly mediaTracks?: TimelineRowDelta<"mediaTrack">;
  readonly metadata?: TimelineMetadataDelta;
  readonly shots?: StoryboardShotsDelta;
  readonly sections?: ScriptCollectionDelta;
  readonly lines?: ScriptCollectionDelta;
  readonly cast?: ScriptCollectionDelta;
  readonly lineOrder?: readonly ScriptLineOrderEntry[];
}

/** Broadcast event emitted after a checkpoint `save` advances `savedRevision`. */
export interface DocumentSavedEvent {
  readonly type: "saved";
  readonly revision: number;
  readonly savedRevision: number;
  readonly mutationId: string;
}

/** Private replay receipt for an already-accepted edit mutation. */
export interface DocumentReplayEvent {
  readonly type: "replay";
  readonly revision: number;
  readonly savedRevision?: number;
  readonly mutationId: string;
}

/** Private replay receipt for the most recent accepted checkpoint save. */
export interface DocumentSaveReplayEvent {
  readonly type: "save_replay";
  readonly revision: number;
  readonly savedRevision: number;
  readonly mutationId: string;
}

/** Private refusal returned to the sender of a rejected request. */
export interface DocumentErrorEvent {
  readonly type: "error";
  readonly code: string;
  readonly revision: number;
  readonly savedRevision?: number;
  readonly mutationId: string;
  readonly failedIndex?: number;
}

/** Any message emitted by `timeline-document-service` on a subscribed socket. */
export type DocumentServiceEvent<
  K extends DocumentServiceKind = DocumentServiceKind,
  TDoc extends Record<string, unknown> = Record<string, unknown>
> =
  | DocumentSnapshot<K, TDoc>
  | DocumentSavedSnapshot<TDoc>
  | DocumentCommandsResponse<K>
  | DocumentChangedEvent<K>
  | DocumentSavedEvent
  | DocumentReplayEvent
  | DocumentSaveReplayEvent
  | DocumentErrorEvent;

/** Single member of an atomic `edit_batch` request. */
export interface DocumentBatchEditMember {
  readonly name: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

/** Wire request accepted by a subscribed `timeline-document-service` connection. */
export type DocumentServiceRequest =
  | { readonly op: "read" }
  | { readonly op: "read_saved" }
  | { readonly op: "commands"; readonly format?: "canonical" | "legacy" }
  | {
      readonly op: "edit";
      readonly name: string;
      readonly payload: Readonly<Record<string, unknown>>;
      readonly expectedRevision: number;
      readonly mutationId: string;
      readonly format?: "canonical" | "legacy";
      readonly allowIndependent?: boolean;
      readonly requiresMutationId?: string;
    }
  | {
      readonly op: "edit_batch";
      readonly edits: readonly DocumentBatchEditMember[];
      readonly expectedRevision: number;
      readonly mutationId: string;
      readonly label?: string;
      readonly format?: "canonical" | "legacy";
      readonly requiresMutationId?: string;
    }
  | {
      readonly op: "split_clip";
      readonly clipId: string;
      readonly atMs: number;
      readonly expectedRevision: number;
      readonly mutationId: string;
      readonly allowIndependent?: boolean;
      readonly requiresMutationId?: string;
    }
  | {
      readonly op: "undo" | "redo";
      readonly expectedRevision: number;
      readonly mutationId: string;
      readonly allowIndependent?: boolean;
      readonly requiresMutationId?: string;
    }
  | {
      readonly op: "save";
      readonly expectedRevision: number;
      readonly expectedSavedRevision: number;
      readonly mutationId: string;
    };

/** Dedicated loopback TCP subscriber connected to one document service endpoint. */
export interface DocumentSubscriber<
  K extends DocumentServiceKind = DocumentServiceKind,
  TDoc extends Record<string, unknown> = Record<string, unknown>
> {
  readonly snapshot: DocumentSnapshot<K, TDoc>;
  send(request: DocumentServiceRequest): void;
  next(): Promise<DocumentServiceEvent<K, TDoc>>;
  close(): void;
}

/** Failure reason when `resolveDocumentBinary` rejects an authoritative or broken candidate. */
export type DocumentBinaryInvalidReason =
  | "invalid_override"
  | "not_executable"
  | "missing_asset"
  | "version_mismatch"
  | "protocol_mismatch";

/** Failure reason when `resolveDocumentBinary` finds no compatible installation. */
export type DocumentBinaryUnavailableReason =
  | "unsupported_target"
  | "not_installed"
  | "incompatible_platform"
  | "ephemeral_cache_excluded";

/** Options accepted by {@link resolveDocumentBinary}. */
export interface ResolveDocumentBinaryOptions {
  readonly binary?: string;
  readonly invocationDir?: string;
}

/** Discriminated resolution result returned by {@link resolveDocumentBinary}. */
export type ResolvedDocumentBinary =
  | {
      readonly status: "found";
      readonly service: string;
      readonly source: string;
      readonly executable: string;
      readonly installationRoot: string;
      readonly version?: string;
      readonly protocolVersion?: number;
      readonly assets: Readonly<Record<string, string>>;
    }
  | {
      readonly status: "invalid";
      readonly service: string;
      readonly source: string;
      readonly executable?: string;
      readonly assets: Readonly<Record<string, string>>;
      readonly reason: DocumentBinaryInvalidReason;
      readonly detail: string;
    }
  | {
      readonly status: "unavailable";
      readonly service: string;
      readonly reason: DocumentBinaryUnavailableReason;
      readonly detail: string;
    };

/** Options for opening a cross-process shared persistent document session. */
export interface OpenSharedDocumentOptions<
  K extends DocumentServiceKind = "timeline"
> {
  readonly file: string;
  readonly kind?: K;
  readonly state: string;
  readonly binary?: string;
  readonly invocationDir?: string;
}

/** Handle to an independent shared persistent document session. */
export interface SharedDocumentHandle<
  K extends DocumentServiceKind = DocumentServiceKind
> {
  readonly endpoint: Readonly<PersistentDocumentServiceEndpoint<K>>;
  readonly disconnected: Promise<unknown>;
  release(): Promise<void>;
}

/** Options for launching or joining a pooled local document session. */
export interface OpenDocumentLocalOptions<
  K extends DocumentServiceKind = "timeline"
> {
  readonly file: string;
  readonly kind?: K;
  readonly state?: string;
  /**
   * When `state` is set, defaults to `true` (detached `--shared` session).
   * Pass `false` to launch a process-owned `--state` child that exits on `release()`.
   */
  readonly shared?: boolean;
  readonly binary?: string;
  readonly invocationDir?: string;
  readonly endpoint?: undefined;
}

/** Options for attaching to an already-running trusted document service endpoint. */
export type OpenDocumentAttachOptions<
  K extends DocumentServiceKind = "timeline"
> = [K] extends ["timeline"]
  ? {
      readonly endpoint: DocumentServiceEndpoint<"timeline">;
      readonly kind?: "timeline";
      readonly file?: undefined;
      readonly state?: undefined;
      readonly shared?: undefined;
      readonly binary?: undefined;
      readonly invocationDir?: undefined;
    }
  : {
      readonly endpoint: DocumentServiceEndpoint<K>;
      readonly kind: K;
      readonly file?: undefined;
      readonly state?: undefined;
      readonly shared?: undefined;
      readonly binary?: undefined;
      readonly invocationDir?: undefined;
    };

/** Options accepted by {@link openDocument}. */
export type OpenDocumentOptions<K extends DocumentServiceKind = "timeline"> =
  | OpenDocumentLocalOptions<K>
  | OpenDocumentAttachOptions<K>;

/** Pooled handle returned by {@link openDocument}. */
export interface DocumentSessionHandle<
  K extends DocumentServiceKind = DocumentServiceKind
> {
  readonly endpoint: Readonly<DocumentServiceEndpoint<K>>;
  readonly disconnected?: Promise<unknown>;
  release(): Promise<void>;
}

/** Exit status delivered once a document service child process actually terminates. */
export interface DocumentServiceExitInfo {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

/**
 * Error shape thrown by {@link openDocument}, {@link openSharedDocument}, or
 * `handle.release()` when child termination could not be confirmed before returning.
 */
export interface UnconfirmedDocumentServiceTerminationError extends Error {
  readonly terminationUnconfirmed: true;
  readonly terminationError: Error;
  readonly startupError?: unknown;
  readonly exitConfirmed: Promise<DocumentServiceExitInfo>;
}

/** Minimum project row shape confirmed by {@link saveToProject}. */
export interface ProjectRowRef {
  readonly id: string;
}

/** Arguments passed to `models.updateTimelineSequence` by {@link saveToProject}. */
export interface TimelineProjectUpdateArgs {
  readonly userId: string;
  readonly id: string;
  readonly baseUpdatedAt: string;
  readonly sequence: { readonly document: Record<string, unknown> };
}

/** Arguments passed to `models.updateScript` or `models.updateStoryboard` by {@link saveToProject}. */
export interface DocumentProjectUpdateArgs {
  readonly userId: string;
  readonly id: string;
  readonly baseUpdatedAt: string;
  readonly document: Record<string, unknown>;
}

/** Writer contract required by {@link saveToProject} for timeline documents. */
export interface TimelineProjectSaveModels<
  TRow extends ProjectRowRef = ProjectRowRef
> {
  updateTimelineSequence(
    args: TimelineProjectUpdateArgs
  ): Promise<TRow | null | undefined>;
}

/** Writer contract required by {@link saveToProject} for script documents. */
export interface ScriptProjectSaveModels<
  TRow extends ProjectRowRef = ProjectRowRef
> {
  updateScript(
    args: DocumentProjectUpdateArgs
  ): Promise<TRow | null | undefined>;
}

/** Writer contract required by {@link saveToProject} for storyboard documents. */
export interface StoryboardProjectSaveModels<
  TRow extends ProjectRowRef = ProjectRowRef
> {
  updateStoryboard(
    args: DocumentProjectUpdateArgs
  ): Promise<TRow | null | undefined>;
}

/** Combined writer contract covering all three document service kinds. */
export type AllProjectSaveModels<
  TRow extends ProjectRowRef = ProjectRowRef
> = TimelineProjectSaveModels<TRow> &
  ScriptProjectSaveModels<TRow> &
  StoryboardProjectSaveModels<TRow>;

/**
 * Writer contract required by {@link saveToProject} for document kind `K`.
 * Narrow literals require only that kind's updater; a union `DocumentServiceKind`
 * requires all three updaters.
 */
export type ProjectSaveModels<
  K extends DocumentServiceKind = DocumentServiceKind,
  TRow extends ProjectRowRef = ProjectRowRef
> = [K] extends ["timeline"]
  ? TimelineProjectSaveModels<TRow>
  : [K] extends ["script"]
    ? ScriptProjectSaveModels<TRow>
    : [K] extends ["storyboard"]
      ? StoryboardProjectSaveModels<TRow>
      : AllProjectSaveModels<TRow>;

/** Options for committing an acknowledged checkpoint revision to a project row. */
export interface SaveToProjectOptions<
  K extends DocumentServiceKind = DocumentServiceKind,
  TRow extends ProjectRowRef = ProjectRowRef
> {
  readonly endpoint: DocumentServiceEndpoint<K>;
  readonly kind: K;
  readonly userId: string;
  readonly id: string;
  readonly baseUpdatedAt: string;
  readonly revision: number;
  readonly models: ProjectSaveModels<K, TRow>;
}

/** Confirmed project save result returned by {@link saveToProject}. */
export interface SaveToProjectResult<
  TRow extends ProjectRowRef = ProjectRowRef
> {
  readonly row: TRow;
  readonly revision: number;
}

/** Trusted identity passed when connecting to `nodetool-daemon`. */
export interface DaemonIdentity {
  readonly kind: "trusted";
  readonly name: string;
}

/** Connection options forwarded to `@nodetool-ai/daemon-client`'s `DaemonClient.connect`. */
export interface DaemonConnectOptions {
  readonly dataDir?: string;
  readonly database?: string;
  readonly fileName?: string;
  readonly identity: DaemonIdentity;
  readonly want?: string[];
  readonly requireCapabilities?: readonly string[];
  readonly daemonPath?: string;
  readonly start?: boolean;
  readonly daemonArgs?: string[];
  readonly daemonVersion?: string;
  readonly env?: Readonly<NodeJS.ProcessEnv>;
  readonly unrefWhenIdle?: boolean;
}

/** Wire limits reported in a daemon `welcome` frame. */
export interface DaemonLimits {
  readonly maxPayloadBytes: number;
  readonly maxRequests: number;
  readonly maxInboundBytes: number;
  readonly maxOutboundBytes: number;
  readonly eventQueue: number;
}

/** Daemon handshake payload returned on `daemon.welcome`. */
export interface DaemonWelcome {
  readonly protocol: number;
  readonly daemon: {
    readonly version: string;
    readonly pid: number;
    readonly instanceId: string;
  };
  readonly database: string;
  readonly vectorDatabase?: string;
  readonly dataDir: string;
  readonly session: number;
  readonly schemaVersion: string | null;
  readonly capabilities: readonly string[];
  readonly grants: Readonly<Record<string, unknown>>;
  readonly limits: DaemonLimits;
  readonly idleTimeoutMs: number;
}

/** Request options passed to `daemon.call` during draft asset registration. */
export interface DaemonCallOptions<TWelcome = unknown> {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly priority?: 0 | 1 | 2;
  readonly requireCapabilities?: readonly string[];
  readonly assertWelcome?: (welcome: TWelcome) => void;
}

/** Reply shape returned by `daemon.call`. */
export interface DaemonCallResult {
  readonly result: unknown;
  readonly payload?: Uint8Array;
}

/** Structural daemon interface required by {@link draftRegistration}. */
export interface DraftRegistrationDaemon<TWelcome = unknown> {
  readonly welcome: TWelcome | null | undefined;
  call(
    method: string,
    params?: unknown,
    payload?: Uint8Array,
    options?: DaemonCallOptions<TWelcome>
  ): Promise<unknown>;
}

/** Structural daemon interface required by {@link openAssetDraft}. */
export interface AssetDraftDaemon<TWelcome = unknown>
  extends DraftRegistrationDaemon<TWelcome> {
  readonly connected?: boolean;
  onReconnect(listener: () => void): () => void;
}

/** Structural client returned by {@link connectDaemon} (compatible with `DaemonClient`). */
export interface ConnectedDaemon extends AssetDraftDaemon<DaemonWelcome> {
  readonly welcome: DaemonWelcome;
  readonly connected: boolean;
  readonly capabilities: ReadonlySet<string>;
  readonly instance: string;
  readonly vectorDatabase?: string;
  call(
    method: string,
    params?: unknown,
    payload?: Uint8Array,
    options?: DaemonCallOptions<DaemonWelcome>
  ): Promise<DaemonCallResult>;
  close(): Promise<void>;
}

/** Connection-scoped draft registration handle returned by {@link draftRegistration}. */
export interface DraftRegistrationHandle {
  register(document: unknown): Promise<unknown>;
  release(): Promise<unknown>;
}

/** Options for opening a reconnect-aware daemon asset draft via {@link openAssetDraft}. */
export interface OpenAssetDraftOptions<
  TDoc = unknown,
  TWelcome = unknown
> {
  readonly daemon: AssetDraftDaemon<TWelcome>;
  readonly draftId: string;
  readonly kind: DocumentServiceKind | (string & {});
  readonly document: TDoc;
  readonly onError: (error: unknown) => void;
}

/** Reconnect-aware asset draft handle returned by {@link openAssetDraft}. */
export interface AssetDraftHandle<TDoc = unknown> {
  readonly protected: boolean;
  update(next: TDoc): Promise<void>;
  release(): Promise<void>;
}

/** Connect to `nodetool-daemon` via the optional `@nodetool-ai/daemon-client` peer. */
export function connectDaemon(
  options: DaemonConnectOptions
): Promise<ConnectedDaemon>;

/** Return the `@nodetool-ai/native-runtime-<platform>-<arch>` package name, throwing on unsupported targets. */
export function binaryName(platform?: NodeJS.Platform, arch?: string): string;

/**
 * Strictly resolve `timeline-document-service` (explicit `binary`,
 * `NODETOOL_DOCUMENT_SERVICE_PATH`, or installed platform package) through
 * `resolveDocumentService()`.
 */
export function resolveDocumentBinary(
  options?: ResolveDocumentBinaryOptions
): ResolvedDocumentBinary;

/**
 * Locate `timeline-document-service` without throwing when the host platform is
 * unsupported, an override is invalid, or the optional platform package is not
 * installed. Throws if an installed platform package fails version or protocol
 * verification.
 */
export function findDocumentBinary(
  binary?: string,
  options?: { readonly invocationDir?: string }
): string | null;

/** Locate `timeline-document-service`, throwing when unavailable, invalid, or incompatible. */
export function documentBinary(
  binary?: string,
  options?: { readonly invocationDir?: string }
): string;

/** Validate a protocol v2 `timeline-document-service` endpoint for `kind`. */
export function verifyEndpoint<K extends DocumentServiceKind>(
  ep: unknown,
  kind: K
): DocumentServiceEndpoint<K>;

/** Open or join a cross-process persistent document session with its own subscription. */
export function openSharedDocument<
  K extends DocumentServiceKind = "timeline"
>(options: OpenSharedDocumentOptions<K>): Promise<SharedDocumentHandle<K>>;

/** Open, join, or attach to a document service session (pooled locally by canonical seed path). */
export function openDocument<K extends DocumentServiceKind = "timeline">(
  options: OpenDocumentOptions<K>
): Promise<DocumentSessionHandle<K>>;

/** Open a dedicated loopback TCP subscriber to a verified document service endpoint. */
export function subscribe<
  TDoc extends Record<string, unknown> = Record<string, unknown>
>(
  endpoint: DocumentServiceEndpoint<"timeline">,
  kind?: "timeline"
): Promise<DocumentSubscriber<"timeline", TDoc>>;
export function subscribe<
  K extends DocumentServiceKind,
  TDoc extends Record<string, unknown> = Record<string, unknown>
>(
  endpoint: DocumentServiceEndpoint<K>,
  kind: K
): Promise<DocumentSubscriber<K, TDoc>>;

/** Create an ordered, connection-scoped draft registration handle on an active daemon. */
export function draftRegistration<TWelcome = unknown>(
  daemon: DraftRegistrationDaemon<TWelcome>,
  draftId: string,
  kind: DocumentServiceKind | (string & {})
): DraftRegistrationHandle;

/** Read the saved checkpoint snapshot from a persistent session and commit it through `models`. */
export function saveToProject<
  K extends DocumentServiceKind,
  TRow extends ProjectRowRef = ProjectRowRef
>(options: SaveToProjectOptions<K, TRow>): Promise<SaveToProjectResult<TRow>>;

/** Register an asset-protected draft and automatically re-register it across daemon reconnects. */
export function openAssetDraft<TDoc = unknown, TWelcome = unknown>(
  options: OpenAssetDraftOptions<TDoc, TWelcome>
): Promise<AssetDraftHandle<TDoc>>;
