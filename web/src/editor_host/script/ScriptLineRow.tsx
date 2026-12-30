import { memo } from "react";
import { ScriptLineRow as Portable, type ScriptLineRowProps } from "@nodetool-ai/script-editor";
import { WebScriptTools } from "../scriptTools";

export { TEXT_INSET, type LineKeyNav } from "@nodetool-ai/script-editor";
const ScriptLineRow = memo(function ScriptLineRow(props: ScriptLineRowProps) {
  return <WebScriptTools><Portable {...props} /></WebScriptTools>;
});

export default ScriptLineRow;
