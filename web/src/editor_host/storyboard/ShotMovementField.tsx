import { memo } from "react";
import { ShotMovementField as Portable, type ShotMovementFieldProps } from "@nodetool-ai/storyboard-editor";
import { presetCatalog } from "../../lib/presets/catalog";

export const ShotMovementField = memo(function ShotMovementField(props: Omit<ShotMovementFieldProps, "catalog" | "entityField">) {
  return <Portable {...props} catalog={presetCatalog} />;
});

export default ShotMovementField;
