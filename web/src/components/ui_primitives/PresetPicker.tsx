import { forwardRef, memo, type ComponentPropsWithoutRef } from "react";
import { PresetPicker as Control } from "@nodetool-ai/editor-kit/presets";
import { withMuiSx } from "@nodetool-ai/ui-mui-compat";
import { resolveStaticMediaUri } from "../../utils/resolveMediaUri";

const PresetPickerWithSx = withMuiSx(Control, "PresetPicker");
export type PresetPickerProps = ComponentPropsWithoutRef<typeof PresetPickerWithSx>;

export const PresetPicker = memo(forwardRef<HTMLDivElement, PresetPickerProps>(
  function PresetPicker(props, ref) {
    return <PresetPickerWithSx ref={ref} resolvePreview={resolveStaticMediaUri} {...props} />;
  }
));
