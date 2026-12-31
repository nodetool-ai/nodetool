import { forwardRef, memo, type ComponentPropsWithoutRef } from "react";
import { PresetPicker as Control } from "@nodetool-ai/editor-kit/presets";
import { resolveStaticMediaUri } from "../../utils/resolveMediaUri";

export type PresetPickerProps = ComponentPropsWithoutRef<typeof Control>;

export const PresetPicker = memo(forwardRef<HTMLDivElement, PresetPickerProps>(
  function PresetPicker(props, ref) {
    return <Control ref={ref} resolvePreview={resolveStaticMediaUri} {...props} />;
  }
));
