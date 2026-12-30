import { memo } from "react";
import { ShotEditTable as Portable, type ShotEditTableProps } from "@nodetool-ai/storyboard-editor";
import { presetCatalog } from "../../lib/presets/catalog";
import EntityMentionTextArea from "../../components/entities/EntityMentionTextArea";

export { ShotAdvancedFields } from "@nodetool-ai/storyboard-editor";

export const ShotEditTable = memo(function ShotEditTable(props: Omit<ShotEditTableProps, "catalog" | "entityField">) {
  return <Portable {...props} catalog={presetCatalog} entityField={EntityMentionTextArea} />;
});

export default ShotEditTable;
