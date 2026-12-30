import { memo, type ComponentProps } from "react";
import { ScriptSaveIndicator as Portable } from "@nodetool-ai/script-editor";
import { WebScriptTools } from "../scriptTools";


const ScriptSaveIndicator = memo(function ScriptSaveIndicator(props: ComponentProps<typeof Portable>) {
  return <WebScriptTools><Portable {...props} /></WebScriptTools>;
});

export default ScriptSaveIndicator;
