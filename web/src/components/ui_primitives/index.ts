export * from "@nodetool-ai/ui";

export type SelectChangeEvent<T = string> = {
  target: { value: T; name?: string };
};

// Keep web-specific host behavior at the compatibility entry.
export { ThemeRoot, type ThemeRootProps } from "./ThemeRoot";
export { ConfirmDialog, type ConfirmDialogProps } from "./ConfirmDialog";
export { SearchInput, type SearchInputProps } from "./SearchInput";
export { TextArea, type TextAreaProps } from "./TextArea";
export { CopyButton, type CopyButtonProps } from "./CopyButton";
export { BatchedColorInput, type BatchedColorInputProps } from "./BatchedColorInput";
export { MobileBottomSheet, type MobileBottomSheetProps } from "./MobileBottomSheet";
export { DocumentListPanel, type DocumentListPanelProps } from "./DocumentListPanel";
export { ResponsiveImage, type ResponsiveImageProps } from "./ResponsiveImage";
export { VideoPlayer, type VideoPlayerProps } from "./VideoPlayer";
export { AudioPlayback, type AudioPlaybackProps } from "./AudioPlayback";
export { PresetPicker, type PresetPickerProps } from "./PresetPicker";
export { PresetCard, presetFamilies, type PresetCardProps } from "./PresetCard";
export {
  MediaThumbnail,
  mediaKindFromContentType,
  type MediaThumbnailProps,
  type MediaThumbnailAsset,
  type MediaThumbnailKind
} from "./MediaThumbnail";
