/**
 * Typed dependency-injection boundary for cross-editor services that the
 * timeline host consumes from peer editors (script and storyboard).
 *
 * The F5 workspace shell (`web/src/components/workspace/timelineCrossEditorBridge.tsx`)
 * provides the live implementations; standalone embeds and isolated timeline
 * tests fall back to safe no-op defaults without importing sibling editor hosts.
 */

import React, { createContext, useContext, useMemo } from "react";
import type { StoreApi, UseBoundStore } from "zustand";
import type { Entity, Shot } from "@nodetool-ai/protocol";
import type { TimelineClip } from "@nodetool-ai/timeline";
import {
  createScriptStore,
  type ScriptDraft,
  type ScriptStoreState
} from "@nodetool-ai/script-editor/store";
import {
  createStoryboardStore,
  type StoryboardStoreState
} from "@nodetool-ai/storyboard-editor/store";
import type { DocumentLoadState } from "../../stores/documentSync";
import type { ClipBlockoutSource } from "../../lib/storyboard/blockoutRequest";

export type TimelineShotRenderStep = "still" | "clip";

export interface TimelineShotRenderBlockout {
  cameraMove: string;
  durationMs?: number;
  prepare: (takesReferenceVideo: boolean) => Promise<ClipBlockoutSource>;
}

export interface TimelineShotRenderDialogProps {
  boardId: string;
  shot: Shot;
  step: TimelineShotRenderStep;
  onClose: () => void;
  blockout?: TimelineShotRenderBlockout;
}

export interface TimelineShotTakesGalleryProps {
  boardId: string;
  shot: Shot;
  readOnly?: boolean;
  activeMedium?: "still" | "clip";
}

export interface TimelineShotStatusPillProps {
  shot: Shot;
  hideCovered?: boolean;
}

export interface TimelineEntityTilesFieldProps {
  entities: readonly Entity[];
  selectedIds: readonly string[];
  onPick: (entity: Entity) => void;
  onRemove: (entity: Entity) => void;
  removeLabel: (name: string) => string;
  emptyText: string;
  label?: string;
  readOnly?: boolean;
  extraAction?: React.ReactNode;
  "data-testid"?: string;
}

export interface TimelineExtractScriptResult {
  extract: (
    timelineId: string,
    liveClips?: TimelineClip[]
  ) => Promise<{ scriptId: string; lineCount: number }>;
  extracting: boolean;
  error: string | null;
}

export interface TimelineCrossEditorServices {
  useScriptStore: UseBoundStore<StoreApi<ScriptStoreState>>;
  useLinkedScriptId: (sequenceId: string | null) => string | null;
  useLinkedScriptSync: (scriptId: string) => DocumentLoadState;
  useScriptTimelineLink: () => (
    scriptId: string,
    timelineId: string | null
  ) => Promise<void>;
  voiceLine: (scriptId: string, lineId: string) => Promise<unknown>;
  scriptSpeed: (script: Pick<ScriptDraft, "setup">) => number | null;
  useExtractScript: () => TimelineExtractScriptResult;

  useStoryboardStore: UseBoundStore<StoreApi<StoryboardStoreState>>;
  useStoryboards: (projectId?: string) => {
    data?: ReadonlyArray<{ id: string; name?: string | null }>;
    isLoading: boolean;
  };
  useStoryboardServerSync: (boardId: string) => DocumentLoadState;
  hasStoryboardSaver: (boardId: string) => boolean;
  subscribeStoryboardSavers: (listener: () => void) => () => void;
  useLinkedShotTakes: (boardIds: readonly string[]) => void;
  useTimelineShotError: (boardId: string, shotId: string) => string | null;

  ShotRenderDialog: React.ComponentType<TimelineShotRenderDialogProps>;
  ShotTakesGallery: React.ComponentType<TimelineShotTakesGalleryProps>;
  ShotStatusPill: React.ComponentType<TimelineShotStatusPillProps>;
  EntityTilesField: React.ComponentType<TimelineEntityTilesFieldProps>;
}

const fallbackScriptStore = createScriptStore();
const fallbackStoryboardStore = createStoryboardStore();

const EmptyComponent: React.FC = () => null;
const noopUnsubscribe = (): void => undefined;
const noopExtract: TimelineExtractScriptResult = {
  extract: async () => {
    throw new Error("The host does not support script extraction.");
  },
  extracting: false,
  error: null
};
const unsupportedScriptLink = async (): Promise<void> => {
  throw new Error("The host does not support script links.");
};

const DEFAULT_TIMELINE_CROSS_EDITOR_SERVICES: TimelineCrossEditorServices = {
  useScriptStore: fallbackScriptStore,
  useLinkedScriptId: () => null,
  useLinkedScriptSync: () => "ready",
  useScriptTimelineLink: () => unsupportedScriptLink,
  voiceLine: async () => {
    throw new Error("The host does not support script voicing.");
  },
  scriptSpeed: () => null,
  useExtractScript: () => noopExtract,

  useStoryboardStore: fallbackStoryboardStore,
  useStoryboards: () => ({ data: undefined, isLoading: false }),
  useStoryboardServerSync: () => "ready",
  hasStoryboardSaver: () => false,
  subscribeStoryboardSavers: () => noopUnsubscribe,
  useLinkedShotTakes: () => undefined,
  useTimelineShotError: () => null,

  ShotRenderDialog: EmptyComponent as React.ComponentType<TimelineShotRenderDialogProps>,
  ShotTakesGallery: EmptyComponent as React.ComponentType<TimelineShotTakesGalleryProps>,
  ShotStatusPill: EmptyComponent as React.ComponentType<TimelineShotStatusPillProps>,
  EntityTilesField: EmptyComponent as React.ComponentType<TimelineEntityTilesFieldProps>
};

const TimelineCrossEditorContext = createContext<TimelineCrossEditorServices>(
  DEFAULT_TIMELINE_CROSS_EDITOR_SERVICES
);

export const TimelineCrossEditorProvider: React.FC<{
  services?: Partial<TimelineCrossEditorServices>;
  children: React.ReactNode;
}> = ({ services, children }) => {
  const parent = useContext(TimelineCrossEditorContext);
  const merged = useMemo<TimelineCrossEditorServices>(
    () => (services ? { ...parent, ...services } : parent),
    [parent, services]
  );
  return (
    <TimelineCrossEditorContext.Provider value={merged}>
      {children}
    </TimelineCrossEditorContext.Provider>
  );
};

export const useTimelineCrossEditor = (): TimelineCrossEditorServices =>
  useContext(TimelineCrossEditorContext);
