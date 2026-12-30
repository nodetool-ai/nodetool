import type { ComponentType } from "react";
import type { CapturePass, ShotPose, ShotSettings } from "./aiRender.js";
import type { BlenderCameraMode } from "./blenderRender.js";
import type { Model3DToolHandler } from "./model3DToolBridge.js";
import type { ViewPreset } from "./ViewportHelpers.js";

export type ModelStorage = Pick<Storage, "getItem" | "setItem">;

export interface ViewportCapture {
  image: string;
  width: number;
  height: number;
}

export interface ShotCamera {
  view(view: ViewPreset): void;
  frameAll(): void;
  current(): ShotPose | null;
  restore(pose: ShotPose): void;
}

export interface ModelWorkflowProps {
  file: Blob;
  name: string;
  onClose(): void;
  onImport(url: string, name: string): void;
}

export interface ModelCommand {
  id: string;
  label: string;
  run(): void;
  keywords?: string[];
  shortcut?: string;
}

export interface ShortcutOptions {
  callback(): void;
  preventDefault: boolean;
  allowInInputs: boolean;
  target(): HTMLElement | null;
}

export interface Model3DSlots {
  storage?: ModelStorage;
  registerAgent?: (handler: Model3DToolHandler) => () => void;
  registerShortcut?: (combo: string, options: ShortcutOptions) => () => void;
  commands?: ComponentType<{
    heading: string;
    commands: ModelCommand[];
    active: boolean;
  }>;
  assistant?: ComponentType;
  workflow?: ComponentType<ModelWorkflowProps>;
  aiRender?: ComponentType<{
    capture(pass: CapturePass): ViewportCapture;
    shot: ShotSettings;
    onShotChange(shot: ShotSettings): void;
    camera: ShotCamera;
  }>;
  blenderRender?: ComponentType<{
    exportScene(camera: BlenderCameraMode, aspect: number): Promise<Blob>;
    viewAspect(): number;
    name: string;
  }>;
  reportError?: ComponentType<{
    context: {
      source: "operation-failure";
      summary: string;
      errorText?: string;
    };
    size?: "small";
    variant?: "outlined";
  }>;
  drag?: {
    mime: string;
    read(data: DataTransfer): { name: string; url: string | null } | undefined;
  };
  download?: (blob: Blob, filename: string) => void;
}
