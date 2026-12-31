/**
 * GeneratedClipTopBar
 *
 * The always-visible top of a generated-clip inspector: the identity row plus
 * the clip action toolbar, pinned to the top of the (scrolling) panel. Keeping
 * actions docked here — rather than in a collapsible section at the bottom —
 * mirrors how editors like Premiere keep clip operations on a persistent
 * toolbar / right-click menu instead of buried in a scrollable inspector.
 */

import React, { memo } from "react";

import type { TimelineClip } from "@nodetool-ai/timeline";
import { Toolbar } from "../../../../components/ui_primitives";
import { GeneratedClipHeader } from "@nodetool-ai/timeline-editor/inspector";
import { ClipActions } from "./ClipActions";
import "./GeneratedClipTopBar.css";

interface GeneratedClipTopBarProps {
  clip: TimelineClip;
}

export const GeneratedClipTopBar: React.FC<GeneratedClipTopBarProps> = memo(
  ({ clip }) => (
    <Toolbar className="nt-generated-clip-top-bar">
      <GeneratedClipHeader clip={clip} />
      <ClipActions clipId={clip.id} />
    </Toolbar>
  )
);

GeneratedClipTopBar.displayName = "GeneratedClipTopBar";
