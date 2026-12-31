import { memo } from "react";
import { ScriptSpeakerPicker as Portable, type ScriptSpeakerPickerProps } from "@nodetool-ai/script-editor";
import { WebScriptTools } from "../scriptTools";

export { SPEAKER_GUTTER, type ScriptSpeakerPickerProps } from "@nodetool-ai/script-editor";
export const ScriptSpeakerPicker = memo(function ScriptSpeakerPicker(props: ScriptSpeakerPickerProps) {
  return <WebScriptTools><Portable {...props} /></WebScriptTools>;
});

export default ScriptSpeakerPicker;
