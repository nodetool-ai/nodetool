import { memo } from "react";
import { ScriptTakeGallery as Portable, type ScriptTakeGalleryProps } from "@nodetool-ai/script-editor";
import { WebScriptTools } from "../scriptTools";


const ScriptTakeGallery = memo(function ScriptTakeGallery(props: ScriptTakeGalleryProps) {
  return <WebScriptTools><Portable {...props} /></WebScriptTools>;
});

export default ScriptTakeGallery;
