import { createContext, useContext, type ComponentType, type ReactNode, type RefObject } from "react";
import type { StoreApi } from "zustand";
import type { DockLayoutState } from "@nodetool-ai/editor-kit/dock";
import type { AssetResponse } from "@nodetool-ai/protocol/api-schemas/assets.js";
import type { SegmentModelSelection } from "./components/types/index.js";
import type { SamModelInfo, SegmentationRequest, SegmentationResponse } from "./components/sam/SamService.js";

export type SketchEditorMode = "simple" | "expert";
export type SketchDroppedAsset = Pick<AssetResponse, "id" | "name" | "content_type">;

export interface SketchCommand {
  id: string;
  label: string;
  keywords?: string[];
  shortcut?: string;
  run(): unknown;
}

export interface SketchSegmentation {
  checkModelAvailability(selection?: SegmentModelSelection | null): Promise<SamModelInfo>;
  runSegmentation(request: SegmentationRequest, signal?: AbortSignal): Promise<SegmentationResponse>;
}

interface DialogProps {
  open: boolean;
  onClose(): void;
}

/** Optional integrations supplied by a workspace inside the current editor. */
export interface SketchEditorSlots {
  readonly Assistant?: ComponentType;
  readonly GeneratedLayerSection?: ComponentType<{ emptyState?: ReactNode }>;
  readonly GeneratePopover?: ComponentType<DialogProps & { anchorEl: HTMLElement | null }>;
  readonly CreateGeneratedLayerDialog?: ComponentType<DialogProps>;
  readonly GenerateSvgLayerDialog?: ComponentType<DialogProps>;
  readonly SvgLayerImport?: ComponentType<{ inputRef: RefObject<HTMLInputElement | null> }>;
  readonly SelectionActionBar?: ComponentType<{ containerRef: RefObject<HTMLDivElement | null> }>;
  readonly Estimate?: ComponentType<{ title: string; ariaPrefix: string }>;
  readonly Transform?: ComponentType<{
    source: { kind: "image"; name: string; uri: string };
    onClose(): void;
    documentId: string | null;
  }>;
  readonly SegmentModelSelect?: ComponentType<{
    task: "segment"; value: string; provider?: string; onChange(value: SegmentModelSelection): void;
  }>;
  readonly segmentation?: SketchSegmentation;
  readonly directGeneration?: {
    start(layerId: string): void | Promise<unknown>;
    cancel(layerId: string): void;
  };
  readonly rememberedModel?: () => { model: string; provider: string } | null | undefined;
  readonly dockStore?: StoreApi<DockLayoutState>;
  readonly canvasResizeHandles?: { get(): boolean; set(enabled: boolean): void };
  readonly mode?: SketchEditorMode;
  readonly setMode?: (mode: SketchEditorMode) => void;
  readonly onModeChange?: (surface: "image" | "sketch", mode: SketchEditorMode) => void;
  readonly readDroppedAsset?: (data: DataTransfer) => SketchDroppedAsset | null;
  readonly isCommandMenuShortcut?: (event: KeyboardEvent) => boolean;
  readonly registerCommands?: (commands: readonly SketchCommand[]) => () => void;
  readonly subscribeMenu?: (listener: (event: { type: string }) => void) => () => void;
}

export const SketchSlots = createContext<SketchEditorSlots>({});

export function useSketchSlots(): SketchEditorSlots {
  return useContext(SketchSlots);
}
