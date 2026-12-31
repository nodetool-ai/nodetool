import { Box, FlexColumn, SPACING } from "../../components/ui_primitives";
import { StoryboardBoard } from "../../editor_host/storyboard/StoryboardBoard";
import { ShotEditTable } from "../../editor_host/storyboard/ShotEditTable";
import { draftFromShot } from "@nodetool-ai/storyboard-editor/shotDraft";
import type { StoryboardCastDoc } from "./docCastTypes";
import "./StoryboardEditorSurface.css";

/** Keeps the board and its first shot's real direction fields visible together. */
export function StoryboardEditorSurface({
  boardId,
  doc
}: {
  boardId: string;
  doc: StoryboardCastDoc;
}): React.JSX.Element {
  const shot = doc.shots[0];
  return (
    <FlexColumn fullHeight gap={SPACING.md} className="nt-web-storyboard-editor-surface-308a13-sx-1">
      <Box className="nt-web-storyboard-editor-surface-308a13-sx-2">
        <StoryboardBoard boardId={boardId} readOnly />
      </Box>
      <Box className="nt-web-storyboard-editor-surface-308a13-sx-3">
        {shot && (
          <Box data-focus-id="storyboard-shot-direction">
            <ShotEditTable
              draft={draftFromShot(shot, null)}
              onChange={() => undefined}
              linksLines={false}
              takesDuration={null}
              readOnly
            />
          </Box>
        )}
      </Box>
    </FlexColumn>
  );
}
