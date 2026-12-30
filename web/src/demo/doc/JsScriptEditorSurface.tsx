import {
  Box,
  FlexColumn,
  FlexRow,
  SPACING
} from "../../components/ui_primitives";
import JsScriptEditorPane from "@nodetool-ai/jsscript-editor/JsScriptEditorPane";
import JsScriptRunConsole from "../../editor_host/jsScript/JsScriptRunConsole";
import JsScriptSettingsPanel from "@nodetool-ai/jsscript-editor/JsScriptSettingsPanel";
import "./JsScriptEditorSurface.css";

interface JsScriptEditorSurfaceProps {
  scriptId: string;
}

export function JsScriptEditorSurface({
  scriptId
}: JsScriptEditorSurfaceProps): React.JSX.Element {
  return (
    <FlexColumn fullHeight gap={SPACING.md} className="nt-web-js-script-editor-surface-0c8592-sx-1">
      <FlexRow
        gap={SPACING.md}
        className="nt-web-js-script-editor-surface-0c8592-sx-2"
      >
        <Box
          className="nt-web-js-script-editor-surface-0c8592-sx-3"
        >
          <JsScriptEditorPane
            scriptId={scriptId}
            readOnly
            deterministicReadOnly
          />
        </Box>
        <Box className="nt-web-js-script-editor-surface-0c8592-sx-4">
          <JsScriptSettingsPanel scriptId={scriptId} readOnly />
        </Box>
      </FlexRow>
      <Box data-focus-id="jsscript-tests" className="nt-web-js-script-editor-surface-0c8592-sx-5">
        <JsScriptRunConsole
          scriptId={scriptId}
          readOnly
          onRun={() => undefined}
          onTest={() => undefined}
        />
      </Box>
    </FlexColumn>
  );
}
