/**
 * The workspace's creative canvas tab. Embeds the same freeform board as
 * `/canvas/:canvasId`, pauses window shortcuts while another tab is active,
 * and keeps the tab title in sync with the board's title.
 */

import { useCallback } from "react";

import {
  useWorkspaceTabsStore,
  type WorkspaceTab,
  type WorkspaceTabMode
} from "../../stores/WorkspaceTabsStore";
import { CanvasDocumentHost } from "../creative_canvas/CreativeCanvasPage";
import { WebCreativeCanvasHostProvider } from "./creativeCanvasHostBridge";

interface CanvasSurfaceProps {
  refId: string;
  mode: WorkspaceTabMode;
  active: boolean;
  tab: WorkspaceTab;
}

const CanvasSurface = ({ refId, active, tab }: CanvasSurfaceProps) => {
  const setTitle = useWorkspaceTabsStore((state) => state.setTitle);
  const handleTitleChange = useCallback(
    (title: string) => {
      setTitle(refId, "canvas", title);
    },
    [setTitle, refId]
  );

  return (
    <WebCreativeCanvasHostProvider>
      <CanvasDocumentHost
        canvasId={refId}
        projectId={tab.projectId}
        active={active}
        initialTitle={tab.title}
        onTitleChange={handleTitleChange}
      />
    </WebCreativeCanvasHostProvider>
  );
};

export default CanvasSurface;
