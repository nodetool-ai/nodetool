import { Box, FlexRow } from "../../components/ui_primitives";
import ScriptCastPanel from "../../editor_host/script/ScriptCastPanel";
import ScriptDocumentPane from "../../editor_host/script/ScriptDocumentPane";
import type { ScriptCastDoc } from "./docCastTypes";
import "./ScriptEditorSurface.css";

/** The script editor as the workspace lays it out: cast rail, then lines. */
export function ScriptEditorSurface({
  scriptId,
  doc
}: {
  scriptId: string;
  doc: ScriptCastDoc;
}): React.JSX.Element {
  return (
    <FlexRow fullHeight className="nt-web-script-editor-surface-c3cda1-sx-1">
      <Box
        data-focus-id="script-cast"
        className="nt-web-script-editor-surface-c3cda1-sx-2"
      >
        <ScriptCastPanel scriptId={scriptId} cast={doc.cast} readOnly />
      </Box>
      <Box className="nt-web-script-editor-surface-c3cda1-sx-3">
        <ScriptDocumentPane scriptId={scriptId} readOnly />
      </Box>
    </FlexRow>
  );
}
