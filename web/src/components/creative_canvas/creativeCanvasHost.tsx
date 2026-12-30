/**
 * Dependency-inversion boundary for editor-host services used by Creative Canvas.
 *
 * `web/src/components/creative_canvas/` never imports from `web/src/editor_host/`.
 * Instead, the `F5` workspace shell (`web/src/components/workspace/creativeCanvasHostBridge.tsx`)
 * provides the live web host implementation via `CreativeCanvasHostProvider` and
 * `registerCreativeCanvasHost`.
 */

import React, { createContext, useContext } from "react";
import { useStore } from "zustand";
import {
  takeNotesOf,
  type ClipEditMark,
  type ClipTakeOrigin,
  type ClipVersion,
  type SceneClipDirection,
  type Shot,
  type TakeNote,
  type VideoRef
} from "@nodetool-ai/protocol";
import {
  createStoryboardStore,
  type StoryboardStore,
  type StoryboardStoreState
} from "@nodetool-ai/storyboard-editor/store";
import {
  createSceneClipPlaybackStore,
  type SceneClipPlaybackState
} from "@nodetool-ai/storyboard-editor/SceneClipPlaybackStore";
import type { SketchDocument } from "@nodetool-ai/sketch-editor";
import type { TimelineSequence } from "@nodetool-ai/timeline";

export type CreativeCanvasSceneClipPlaybackStore = ReturnType<
  typeof createSceneClipPlaybackStore
>;

export interface CreativeCanvasTakeTarget {
  boardId: string;
  shotId: string;
}

export interface CreativeCanvasTakeDirection {
  text: string;
  written: boolean;
}

export interface CreativeCanvasTakeRender {
  prompt: string;
  modelName: string | null;
  seconds: number;
  cost: number | null;
  blocker: string | null;
  send: (origin: ClipTakeOrigin) => Promise<void>;
}

export interface CreativeCanvasShotJobState {
  shotId: string;
  boardId: string;
  jobId: string;
  status: "queued" | "running" | "stopped" | "failed" | "completed";
  progress?: number;
  errorMessage?: string;
  take?: ClipTakeOrigin;
}

export interface CreativeCanvasStoryboardGenerationState {
  shotJobs: Record<string, CreativeCanvasShotJobState>;
  requestRecords: Record<
    string,
    CreativeCanvasShotJobState & { startedAt?: number }
  >;
}

export interface CreativeCanvasSceneClipDraft {
  sceneShots: Shot[];
  clip: SceneClipDirection;
  saved: boolean;
}

export interface CreativeCanvasSceneClipBracketOptions {
  boardId: string;
  surfaceId?: string;
  readOnly?: boolean;
  onOpenDraft: (draft: CreativeCanvasSceneClipDraft) => void;
  onOpenClip?: (args: {
    boardId: string;
    ownerShotId: string;
    atSeconds: number;
  }) => void;
  openClipLabel?: string;
  onChange?: () => void;
}

export interface CreativeCanvasSceneClipStageProps {
  locator: VideoRef;
  paused: boolean;
  cue: { seconds: number };
  onTimeUpdate: (seconds: number) => void;
  onToggle: () => void;
}

export interface CreativeCanvasSceneClipDialogProps {
  boardId: string;
  sceneShots: readonly Shot[];
  clip: SceneClipDirection;
  saved: boolean;
  onClose: () => void;
}

/** Opaque per-shot bracket cell descriptor rendered by `SceneClipBracket`. */
export interface CreativeCanvasSceneClipCell {
  readonly groupId: string;
}

export interface CreativeCanvasSceneClipBracketProps {
  cell: CreativeCanvasSceneClipCell;
  overhang: number;
}

export interface CreativeCanvasSceneClipBrackets {
  cells: ReadonlyMap<string, CreativeCanvasSceneClipCell>;
  groupable: ReadonlyMap<string, () => void>;
  stage: (CreativeCanvasSceneClipStageProps & { currentShotId: string }) | null;
}

export type CreativeCanvasMarkTool = "pen" | "note";

export interface CreativeCanvasClipStageProps {
  clip: VideoRef;
  aspect: number;
  onElement: (element: HTMLVideoElement | null) => void;
  overlayAssetId?: string | null;
  onOverlayElement: (element: HTMLVideoElement | null) => void;
  stillAssetId?: string | null;
  marks: readonly ClipEditMark[];
  tool: CreativeCanvasMarkTool | null;
  onStroke: (points: [number, number][]) => void;
  onNote: (x: number, y: number, text: string) => void;
}

export interface CreativeCanvasSketchRendererProps {
  document: SketchDocument;
  ariaLabel?: string;
}

export interface CreativeCanvasTimelineRendererProps {
  sequence: TimelineSequence;
  ariaLabel?: string;
  showMetadata?: boolean;
}

export interface CreativeCanvasHostServices {
  storyboardStore: StoryboardStore;
  sceneClipPlaybackStore: CreativeCanvasSceneClipPlaybackStore;
  useStoryboardServerSync: (boardId: string) => void;
  useStoryboardGenerationSubscriptions: (boardId: string) => void;
  useStoryboardGenerationSelector: <T>(
    selector: (state: CreativeCanvasStoryboardGenerationState) => T
  ) => T;
  cancelShotGeneration: (boardId: string, shotId: string) => void;
  useGenerateShot: () => {
    retryFailedRequest: (jobId: string) => Promise<unknown>;
  };
  useRenderTake: (
    boardId: string,
    shot: Shot,
    stillAssetId?: string
  ) => CreativeCanvasTakeRender;
  sameMomentSeconds: number;
  markTake: (
    target: CreativeCanvasTakeTarget,
    takeAssetId: string,
    seconds: number,
    mark?: ClipEditMark
  ) => string;
  changeTakeNote: (
    target: CreativeCanvasTakeTarget,
    noteId: string,
    change: Partial<Pick<TakeNote, "text" | "marks">>
  ) => void;
  removeTakeNote: (target: CreativeCanvasTakeTarget, noteId: string) => void;
  pickTake: (
    target: CreativeCanvasTakeTarget,
    takeAssetId: string
  ) => Promise<void>;
  writeTakeDirection: (
    target: CreativeCanvasTakeTarget,
    take: ClipVersion,
    input: {
      prompt: string;
      clipSeconds: number;
      pictures: ReadonlyMap<string, string>;
    },
    signal?: AbortSignal
  ) => Promise<CreativeCanvasTakeDirection>;
  sceneClipBracketHeight: number;
  useSceneClipBrackets: (
    options: CreativeCanvasSceneClipBracketOptions
  ) => CreativeCanvasSceneClipBrackets;
  SceneClipBracket: React.ComponentType<CreativeCanvasSceneClipBracketProps>;
  SceneClipGroupHint: React.ComponentType<{ onGroup: () => void }>;
  SceneClipStage: React.ComponentType<CreativeCanvasSceneClipStageProps>;
  SceneClipDialog: React.ComponentType<CreativeCanvasSceneClipDialogProps>;
  ClipStage: React.ComponentType<CreativeCanvasClipStageProps>;
  SketchRenderer: React.ComponentType<CreativeCanvasSketchRendererProps>;
  TimelineRenderer: React.ComponentType<CreativeCanvasTimelineRendererProps>;
  renameOpenSketchDocument: (sketchId: string, name: string) => Promise<boolean>;
}

const DEFAULT_SAME_MOMENT_SECONDS = 0.05;
const DEFAULT_SCENE_CLIP_BRACKET_HEIGHT = 80;

const EMPTY_GENERATION_STATE: CreativeCanvasStoryboardGenerationState = {
  shotJobs: {},
  requestRecords: {}
};

const EMPTY_SCENE_CLIP_BRACKETS: CreativeCanvasSceneClipBrackets = {
  cells: new Map(),
  groupable: new Map(),
  stage: null
};

const NullComponent = (): null => null;

export function createFallbackCreativeCanvasHost(
  overrides: Partial<CreativeCanvasHostServices> = {}
): CreativeCanvasHostServices {
  const storyboardStore = overrides.storyboardStore ?? createStoryboardStore();
  const sceneClipPlaybackStore =
    overrides.sceneClipPlaybackStore ?? createSceneClipPlaybackStore();
  const sameMomentSeconds =
    overrides.sameMomentSeconds ?? DEFAULT_SAME_MOMENT_SECONDS;

  const shotOf = ({ boardId, shotId }: CreativeCanvasTakeTarget): Shot => {
    const shot = storyboardStore
      .getState()
      .getBoard(boardId)
      ?.shots.find((candidate) => candidate.id === shotId);
    if (!shot) {
      throw new Error("This shot no longer exists.");
    }
    return shot;
  };

  const changeTakeNote: CreativeCanvasHostServices["changeTakeNote"] = (
    target,
    noteId,
    change
  ) => {
    storyboardStore
      .getState()
      .setShotTakeNotes(target.boardId, target.shotId, (notes) =>
        notes.map((note) => (note.id === noteId ? { ...note, ...change } : note))
      );
  };

  const removeTakeNote: CreativeCanvasHostServices["removeTakeNote"] = (
    target,
    noteId
  ) => {
    storyboardStore
      .getState()
      .setShotTakeNotes(target.boardId, target.shotId, (notes) =>
        notes.filter((note) => note.id !== noteId)
      );
  };

  const markTake: CreativeCanvasHostServices["markTake"] = (
    target,
    takeAssetId,
    seconds,
    mark
  ) => {
    const existing = takeNotesOf(shotOf(target), takeAssetId).find(
      (note) => Math.abs(note.seconds - seconds) < sameMomentSeconds
    );
    if (existing) {
      if (mark) {
        changeTakeNote(target, existing.id, {
          marks: [...existing.marks, mark]
        });
      }
      return existing.id;
    }
    const id = crypto.randomUUID();
    storyboardStore
      .getState()
      .setShotTakeNotes(target.boardId, target.shotId, (notes) => [
        ...notes,
        {
          id,
          take_asset_id: takeAssetId,
          seconds,
          text: "",
          marks: mark ? [mark] : [],
          created_by: "user"
        }
      ]);
    return id;
  };

  return {
    storyboardStore,
    sceneClipPlaybackStore,
    useStoryboardServerSync: () => undefined,
    useStoryboardGenerationSubscriptions: () => undefined,
    useStoryboardGenerationSelector: (selector) =>
      selector(EMPTY_GENERATION_STATE),
    cancelShotGeneration: () => undefined,
    useGenerateShot: () => ({
      retryFailedRequest: async () => undefined
    }),
    useRenderTake: () => ({
      prompt: "",
      modelName: null,
      seconds: 0,
      cost: null,
      blocker: null,
      send: async () => undefined
    }),
    sameMomentSeconds,
    markTake,
    changeTakeNote,
    removeTakeNote,
    pickTake: async () => undefined,
    writeTakeDirection: async () => ({ text: "", written: false }),
    sceneClipBracketHeight: DEFAULT_SCENE_CLIP_BRACKET_HEIGHT,
    useSceneClipBrackets: () => EMPTY_SCENE_CLIP_BRACKETS,
    SceneClipBracket: NullComponent,
    SceneClipGroupHint: NullComponent,
    SceneClipStage: NullComponent,
    SceneClipDialog: NullComponent,
    ClipStage: NullComponent,
    SketchRenderer: NullComponent,
    TimelineRenderer: NullComponent,
    renameOpenSketchDocument: async () => false,
    ...overrides
  };
}

let registeredHost: CreativeCanvasHostServices | null = null;
let fallbackHost: CreativeCanvasHostServices | null = null;

export function getCreativeCanvasHost(): CreativeCanvasHostServices {
  if (registeredHost) {
    return registeredHost;
  }
  fallbackHost ??= createFallbackCreativeCanvasHost();
  return fallbackHost;
}

export function registerCreativeCanvasHost(
  services: CreativeCanvasHostServices | null
): void {
  registeredHost = services;
}

const CreativeCanvasHostContext =
  createContext<CreativeCanvasHostServices | null>(null);

export interface CreativeCanvasHostProviderProps {
  value: CreativeCanvasHostServices;
  children: React.ReactNode;
}

export const CreativeCanvasHostProvider = ({
  value,
  children
}: CreativeCanvasHostProviderProps): React.ReactElement => (
  <CreativeCanvasHostContext.Provider value={value}>
    {children}
  </CreativeCanvasHostContext.Provider>
);

export function useCreativeCanvasHost(): CreativeCanvasHostServices {
  return useContext(CreativeCanvasHostContext) ?? getCreativeCanvasHost();
}

export function getCanvasStoryboardStore(): StoryboardStore {
  return getCreativeCanvasHost().storyboardStore;
}

export function useCanvasStoryboardStore<T>(
  selector: (state: StoryboardStoreState) => T
): T {
  const store = useCreativeCanvasHost().storyboardStore;
  return useStore(store, selector);
}

export function useCanvasSceneClipPlaybackStore<T>(
  selector: (state: SceneClipPlaybackState) => T
): T {
  const store = useCreativeCanvasHost().sceneClipPlaybackStore;
  return useStore(store, selector);
}
