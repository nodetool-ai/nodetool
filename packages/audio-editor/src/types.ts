import type { ReactNode } from "react";
import type { EditorRootProps } from "@nodetool-ai/editor-kit/host";
import type { AudioAgentHandler } from "./agent.js";
import type { AudioSample } from "@nodetool-ai/editor-kit/audioSample";
import type { AssetResponse } from "@nodetool-ai/protocol/api-schemas/assets.js";
import type { Selection } from "./WaveformView.js";

export interface AudioDocumentControls {
  readonly dirty: boolean;
  readonly failed: boolean;
  readonly saving: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undo: () => void;
  readonly redo: () => void;
  readonly save: () => Promise<void>;
  readonly transform?: () => void;
}

export interface AudioTransform {
  /** Omitted when the editor still holds the original audio. */
  readonly editedWav?: string;
  readonly apply: (uri: string) => Promise<void>;
  readonly close: () => void;
}

export interface AudioEditorSlots {
  readonly documentBar?: (controls?: AudioDocumentControls) => ReactNode;
  readonly workflow?: (transform: AudioTransform) => ReactNode;
  readonly report?: (summary: string, error: string) => ReactNode;
  readonly registerAgent?: (
    id: string,
    handler: AudioAgentHandler
  ) => () => void;
}

export interface AudioEditorProps extends EditorRootProps<AudioEditorSlots> {
  readonly name?: string;
  readonly language?: string;
  /** A known media URL avoids fetching the same asset record again. */
  readonly sourceUri?: string | null;
  /** Exact updated_at of the asset that supplied sourceUri. Required to overwrite it. */
  readonly sourceUpdatedAt?: string;
  readonly active?: boolean;
  readonly initialSelection?: Selection;
  readonly onClose?: () => void;
  readonly onDirtyChange?: (id: string, dirty: boolean) => void;
  /** Refresh the embedding application's cached media after replacement. */
  readonly onAssetReplaced?: (asset: AssetResponse) => void;
  /** Override replacement for a host that saves an edited copy instead. */
  readonly onSaveSample?: (sample: AudioSample) => Promise<boolean>;
  /** Workspace tabs can own the window's Space shortcut while active. */
  readonly globalShortcuts?: boolean;
}
