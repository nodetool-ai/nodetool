import type { DocumentSyncStatus, DraftSyncOptions } from "@nodetool-ai/editor-kit/documentSync";
import type { ConflictStore } from "@nodetool-ai/editor-kit/conflicts";
import type { ComponentType } from "react";
import type { StoreApi } from "zustand";
import type { ResolvedMediaUrl } from "@nodetool-ai/editor-kit/ports";
import type { LiveDeviceFactories } from "./components/daw/devices/liveDevice.js";
import type { VstBridge } from "./components/daw/devices/vstBridge.js";
import type { ClipClipboard } from "./stores/clipboardOps.js";
import type { TimelineLayoutState } from "./stores/TimelineLayoutStore.js";

export { createClipClipboard, type ClipClipboard } from "./stores/clipboardOps.js";

export interface TimelineAssetRevisions {
  revisions: Record<string, number>;
  bump(id: string): void;
}

export interface PreviewIssue {
  source: "panel-crash";
  summary: string;
  errorText: string;
  nodeDetail: string;
}

export interface TimelinePreferences {
  keyboardPreset: "premiere" | "fcp";
  previewDecoder: "element" | "webcodecs";
}

export type LoadFontStyles = (family: string, weights: string) => Promise<string>;

export interface TimelineExportContext {
  /** Destination selected when the user started the export. */
  readonly projectId: string | undefined;
  /** Aborted when the export is cancelled or the editor unmounts. */
  readonly signal: AbortSignal;
}

import type { NotifyPort } from "@nodetool-ai/editor-kit/ports";
import type { MergeConflict } from "@nodetool-ai/editor-kit/documentMerge";
import type {
  CreateClipInput,
  TimelineClipResponse,
  TimelineSequenceResponse,
  TimelineUpdateInput,
  TimelineUpdateOutput
} from "@nodetool-ai/protocol/api-schemas/timeline.js";
import type { TimelineStoreState } from "./stores/TimelineStore.js";

/** The document the server holds after a flush, as the next merge base. */
type SavedTimelineDocument = NonNullable<TimelineStoreState["syncedDocument"]>;

export type TimelineSaveResult =
  | {
      ok: true;
      updatedAt: string | null;
      /** What the server now holds, or null when nothing was loaded. */
      sent: SavedTimelineDocument | null;
    }
  | { ok: false; error: string };

export const AUDIO_DRIVE_PROPERTIES = [
  "scale",
  "opacity",
  "offsetX",
  "offsetY"
] as const;
export type AudioDriveProperty = (typeof AUDIO_DRIVE_PROPERTIES)[number];

/** `envelope` follows loudness; `beats` puts a pulse on each onset. */
export const AUDIO_DRIVE_MODES = ["envelope", "beats"] as const;
export type AudioDriveMode = (typeof AUDIO_DRIVE_MODES)[number];

export interface BakeAudioAnimationBody {
  audio_clip_id: string;
  target_clip_id: string;
  property: AudioDriveProperty;
  /** `[quiet, loud]` — the values the curve runs between. */
  output_range: [number, number];
  mode: AudioDriveMode;
  /** Divides the top of the measured range; 1 uses the whole of it. */
  sensitivity?: number;
  attack_ms?: number;
  release_ms?: number;
  /** Shift along the timeline. Negative moves the motion earlier. */
  offset_ms?: number;
  /** Curve-simplification budget. The panel carries these through from an
   * earlier bake rather than exposing them, so a re-bake does not quietly
   * reset what an agent chose. */
  tolerance?: number;
  max_points?: number;
  frame_ms?: number;
  replace?: boolean;
}

export interface BakeAudioAnimationResult {
  timeline_id: string;
  updated_at: string;
  clip_id: string;
  property: string;
  mode: string;
  animationId?: string;
  keyframeCount: number;
  analyzed: { fromMs: number; toMs: number };
  /** True when the audio ran past the analysis budget and was cut short. */
  truncated: boolean;
  /** True when an earlier bake of the same property was overwritten. */
  replaced: boolean;
}

export interface IsolateSubjectBody {
  clip_id: string;
  /** A provider that declares `matte_video`. */
  provider: string;
  /** A model that provider lists for `matte_video`. */
  model: string;
  /** Run the model again even when a matte covering this window exists. */
  regenerate?: boolean;
  /** Return as soon as the run is queued instead of waiting it out. */
  background?: boolean;
}

/**
 * What the route hands back: the `isolate_subject` capability's own outcome,
 * verbatim. It answers once the run has settled, so `generating` is only ever
 * seen by a caller that asked for a background run — which is why the store
 * still waits the document out when it sees one.
 */
export interface IsolateSubjectResult {
  status: "ready" | "generating" | "failed";
  /** The mask asset, once there is one. */
  assetId?: string;
  /** The generation row behind the run. */
  generationId?: string;
  sourceRange: { fromMs: number; toMs: number };
  costUsd?: number;
  /** True when a ready matte covered the window and nothing was run. */
  reused: boolean;
  /** The generation's own failure message, when `status` is `failed`. */
  error?: string;
}


export interface TimelineServices extends DraftSyncOptions {
  /** Leave unset for a private clipboard. */
  readonly clipClipboard?: ClipClipboard;
  /** Instrument factories scoped to this timeline. The full editor provides FableSynth. */
  readonly liveDevices?: LiveDeviceFactories;
  readonly conflicts?: ConflictStore;
  /** One identity per writer, including the final save after a view closes. */
  readonly publishDraft?: (id: string, status: DocumentSyncStatus, writer: symbol) => void;
  readonly onPersisted?: (id: string, clips: TimelineStoreState["clips"]) => void;
  readonly cacheSequence?: (sequence: TimelineSequenceResponse) => void;
  readonly loadAudioPeaks?: (assetId: string, count: number) => Promise<unknown>;
  readonly stepPatternLibrary?: import("@nodetool-ai/timeline/ops").FullStepPatternLibrary;
  readonly consumeVstHostAppliedState?: (instance: string, state: string | null | undefined, bridge?: VstBridge) => boolean;
  readonly isVstHostMutationInFlight?: (instance: string, bridge?: VstBridge) => boolean;
  readonly layout?: StoreApi<TimelineLayoutState>;
  readonly revisions?: StoreApi<TimelineAssetRevisions>;
  readonly preferences?: StoreApi<TimelinePreferences>;
  readonly getCachedAssetUrl?: (id: string) => string | null;
  readonly resolveStaticMediaUri?: (uri: string) => ResolvedMediaUrl | undefined | null;
  readonly loadFontStyles?: LoadFontStyles;
  readonly onExport?: (destination: "asset" | "video") => void;
  /** Override the host upload when the app links exports back to their source. */
  readonly saveExport?: (
    file: File,
    parentId: string | null,
    sequenceId: string | null,
    context: TimelineExportContext
  ) => Promise<void>;
  readonly openBugReport?: (issue: PreviewIssue) => void;
  readonly ReportBugButton?: ComponentType<{ context: PreviewIssue }>;
  readonly vst?: VstBridge | null;
  readonly VstDevice?: ComponentType<{ trackId: string; bridge: VstBridge }>;
  readonly readOnly?: boolean;
  readonly onReadOnlyAttempt?: () => void;
  readonly notify?: NotifyPort;
  readonly rememberModel?: (bindingKind: string, model: {
    provider: string;
    model: string;
    voice?: string;
  }) => void;
  readonly getSourceDurationMs?: (assetId: string | null | undefined) => number | undefined;
  readonly reportConflicts?: (key: string, conflicts: MergeConflict[], handlers: {
    onAccept: (id: string) => void;
    onDiscard: () => void;
  }) => void;
  readonly getSequence?: (input: {id: string}) => Promise<TimelineSequenceResponse>;
  readonly updateSequence?: (input: TimelineUpdateInput) => Promise<TimelineUpdateOutput>;
  readonly createClip?: (input: CreateClipInput) => Promise<TimelineClipResponse>;
  readonly bakeAudioAnimation?: (id: string, body: BakeAudioAnimationBody) => Promise<BakeAudioAnimationResult>;
  readonly isolateSubject?: (id: string, body: IsolateSubjectBody) => Promise<IsolateSubjectResult>;
  readonly flush?: (id: string) => Promise<TimelineSaveResult> | null;
  readonly editingInstance?: string;
}

/** Only an explicitly provided writable service can start a host operation. */
export function requireTimelineService<K extends keyof TimelineServices>(
  services: TimelineServices,
  name: K
): NonNullable<TimelineServices[K]> {
  if (services.readOnly || services[name] == null) {
    throw new Error(`This timeline cannot use ${name}`);
  }
  return services[name];
}
