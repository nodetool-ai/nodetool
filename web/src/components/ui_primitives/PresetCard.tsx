import { forwardRef, memo } from "react";
import { PresetCard as Control, type PresetCardProps } from "@nodetool-ai/editor-kit/presets";
import { resolveStaticMediaUri } from "../../utils/resolveMediaUri";

export { presetFamilies } from "@nodetool-ai/editor-kit/presets";
export type { PresetCardProps };

export const PresetCard = memo(forwardRef<HTMLButtonElement, PresetCardProps>(
  function PresetCard(props, ref) {
    return <Control ref={ref} resolvePreview={resolveStaticMediaUri} {...props} />;
  }
));
