import { forwardRef, memo } from "react";
import { PresetPicker as Control, type PresetPickerProps } from "@nodetool-ai/editor-kit/presets";
import { resolveStaticMediaUri } from "../../utils/resolveMediaUri";

export type { PresetPickerProps };

export const PresetPicker = memo(forwardRef<HTMLDivElement, PresetPickerProps>(
  function PresetPicker(props, ref) {
    return <Control ref={ref} resolvePreview={resolveStaticMediaUri} {...props} />;
  }
));
