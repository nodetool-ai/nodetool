import type { ReactElement } from "react";
import type { StoryboardPreview } from "@nodetool-ai/storyboard-editor/previewSequence";
import TimelineRenderer from "./timeline/components/TimelineRenderer";

export function WebStoryboardPlayer({ scene, ariaLabel }: {
  scene: StoryboardPreview;
  ariaLabel: string;
}): ReactElement {
  return <TimelineRenderer sequence={scene.sequence} showMetadata={false} ariaLabel={ariaLabel} />;
}
