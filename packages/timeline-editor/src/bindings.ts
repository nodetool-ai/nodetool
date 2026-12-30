import { createContext, useCallback, useContext, useSyncExternalStore, type ComponentType } from "react";
import type { Asset } from "@nodetool-ai/protocol";
import type { DropMode, ShotClipPlacement, TimelineClip, TimelineTrack } from "@nodetool-ai/timeline";
import type { TimelineOp, TimelineOpResult } from "@nodetool-ai/timeline/ops";
import { useHost } from "@nodetool-ai/editor-kit/host";
import type { TimelineStoreState } from "./stores/TimelineStore.js";
import type { TimelineUIState } from "./stores/TimelineUIStore.js";

export interface StoryboardShotDragPayload {
  boardId: string;
  shotId: string;
  name: string;
  placement: ShotClipPlacement;
}


export interface WorkflowMediaItem {
  type: "image" | "video" | "audio";
  asset_id?: string | null;
  uri?: string;
  /** Node title, so a batch of shots or takes stays legible on the canvas. */
  title?: string;
}


export type TimelineDrop =
  | { type: "storyboard-shot"; payload: StoryboardShotDragPayload }
  | { type: "assets-multiple" }
  | { type: "asset"; payload: Asset };

interface ClipDialogProps {
  clipId: string;
  onClose(): void;
}

/** App-owned actions and panels, bound to the instance above the layout. */
export interface TimelineBindings {
  readonly ScriptLane?: ComponentType;
  readonly ScriptLaneHeader?: ComponentType;
  readonly TimelineShortcutsDialog?: ComponentType<{ open: boolean; onClose(): void }>;
  readonly AddClipMenu?: ComponentType<{
    trackId: string;
    startMs: number;
    trackType: TimelineTrack["type"];
    anchorEl: HTMLElement;
    onClose(): void;
  }>;
  readonly ClipMediaOffline?: ComponentType<{ assetId: string }>;
  readonly SendToWorkflowMenu?: ComponentType<{
    items: WorkflowMediaItem[];
    position: { x: number; y: number };
    onClose(): void;
  }>;
  readonly ReplaceClipAssetDialog?: ComponentType<ClipDialogProps>;
  readonly TransformClipDialog?: ComponentType<ClipDialogProps>;
  readonly deserializeDragData?: (transfer: DataTransfer) => TimelineDrop | null;
  readonly importVideoWithAudio?: (asset: Asset, track: string | (() => string), startMs: number, mode: DropMode) => Promise<unknown>;
  readonly addBlockoutSet?: (id: string, startMs: number) => Promise<void>;
  readonly getSelectedAsset?: () => Asset | undefined;
  readonly revealClipMedia?: (
    doc: Pick<TimelineStoreState, "clips" | "tracks" | "untargetedTrackIds">,
    ui: Pick<TimelineUIState, "setSourceCue" | "setPanelTab">,
    atMs: number,
    mode: "match" | "reveal"
  ) => Promise<boolean>;
  readonly detectClipBeats?: (clipId: string) => Promise<void>;
  readonly canDetectClipBeats?: (clip: TimelineClip | undefined) => boolean;
  readonly canTransformClip?: (clip: TimelineClip | undefined) => boolean;
  readonly workflowError?: (id: string) => string | null;
  readonly subscribeErrors?: (listener: () => void) => () => void;
  readonly openWorkflow?: (workflowId: string, sequenceId: string, clipId: string) => void;
  readonly applyOp?: (op: TimelineOp) => Promise<TimelineOpResult>;
  readonly inStudio?: boolean;
}

export const TimelineBindingsContext = createContext<TimelineBindings>({});
export const useTimelineBindings = (): TimelineBindings => useContext(TimelineBindingsContext);

function idle(): () => void {
  return () => {};
}

export function useClipError(workflowId?: string | null): string | null {
  const { subscribeErrors, workflowError } = useTimelineBindings();
  return useSyncExternalStore(
    workflowId && subscribeErrors ? subscribeErrors : idle,
    () => workflowId ? workflowError?.(workflowId) ?? null : null,
    () => null
  );
}

export function useReportTimelineError(): (message: string) => void {
  const { notify } = useHost();
  return useCallback(message => notify.notify({ severity: "error", message }), [notify]);
}
