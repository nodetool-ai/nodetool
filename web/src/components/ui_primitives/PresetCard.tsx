import { forwardRef, memo, type ComponentPropsWithoutRef } from "react";
import { PresetCard as Control } from "@nodetool-ai/editor-kit/presets";
import { withMuiSx } from "@nodetool-ai/ui-mui-compat";
import { resolveStaticMediaUri } from "../../utils/resolveMediaUri";

export { presetFamilies } from "@nodetool-ai/editor-kit/presets";

const PresetCardWithSx = withMuiSx(Control, "PresetCard");
export type PresetCardProps = ComponentPropsWithoutRef<typeof PresetCardWithSx>;

export const PresetCard = memo(forwardRef<HTMLButtonElement, PresetCardProps>(
  function PresetCard(props, ref) {
    return <PresetCardWithSx ref={ref} resolvePreview={resolveStaticMediaUri} {...props} />;
  }
));
