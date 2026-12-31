import { CAMERA_PRESETS } from "../../lib/presets/catalog";

export * from "@nodetool-ai/storyboard-editor/cameraOptions";

const cameraPresets = CAMERA_PRESETS;

export const MOVEMENT_OPTIONS: readonly string[] = Array.from(new Set([
  ...cameraPresets.filter((preset) => preset.slot === "move").map((preset) => preset.name),
  ...cameraPresets.flatMap((preset) => preset.aliases)
]));
