import { memo, type ComponentProps } from "react";
import { ScriptShotChip as Portable } from "@nodetool-ai/script-editor";
import { WebScriptTools } from "../scriptTools";


const ScriptShotChip = memo(function ScriptShotChip(props: ComponentProps<typeof Portable>) {
  return <WebScriptTools><Portable {...props} /></WebScriptTools>;
});

export default ScriptShotChip;
