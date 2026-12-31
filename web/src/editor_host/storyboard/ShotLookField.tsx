import { memo } from "react";
import { ShotLookField as Portable, type ShotLookFieldProps } from "@nodetool-ai/storyboard-editor";
import { presetCatalog } from "../../lib/presets/catalog";

export const ShotLookField = memo(function ShotLookField(props: Omit<ShotLookFieldProps, "catalog" | "entityField">) {
  return <Portable {...props} catalog={presetCatalog} />;
});

export default ShotLookField;
