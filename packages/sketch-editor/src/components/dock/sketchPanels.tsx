import { AspectRatioOutlinedIcon, BrushOutlinedIcon, HistoryOutlinedIcon, LayersOutlinedIcon, PaletteOutlinedIcon, SmartToyOutlinedIcon, TuneOutlinedIcon } from "@nodetool-ai/ui/icons";
import type { TFunction } from "i18next";

import type { DockPanelRegistration } from "@nodetool-ai/editor-kit/dock";
import type { SketchPanelId } from "../../stores/SketchDockLayout.js";

export type SketchPanelRegistration = DockPanelRegistration & { readonly id: SketchPanelId };

const icon = { fontSize: "small" } as const;

/** The panels the sketch dock can hold, in the order the Layout menu lists them. */
export function sketchPanelRegistrations(t: TFunction<"sketch-editor">): readonly SketchPanelRegistration[] {
  return [
    { id: "canvas", title: t("i18n-next4.sketch.dock.canvas"), icon: <BrushOutlinedIcon {...icon} />, defaultRegion: "viewport" },
    { id: "color", title: t("i18n-next4.sketch.color.title"), icon: <PaletteOutlinedIcon {...icon} />, defaultRegion: "right" },
    { id: "layers", title: t("i18n-next4.sketch.layers"), icon: <LayersOutlinedIcon {...icon} />, defaultRegion: "right" },
    { id: "history", title: t("i18n-next4.sketch.history"), icon: <HistoryOutlinedIcon {...icon} />, defaultRegion: "right" },
    { id: "properties", title: t("i18n-next4.sketch.dock.properties"), icon: <TuneOutlinedIcon {...icon} />, defaultRegion: "right" },
    { id: "canvasSize", title: t("i18n-next4.sketch.dock.canvasSize"), icon: <AspectRatioOutlinedIcon {...icon} />, defaultRegion: "right" },
    { id: "assistant", title: t("i18n-next4.sketch.assistant"), icon: <SmartToyOutlinedIcon {...icon} />, defaultRegion: "left" }
  ];
}
