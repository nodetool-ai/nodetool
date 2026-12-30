import { useMemo } from "react";

import { useTimelineStore } from "../TimelineStore";

/** The storyboard ids the open cut's shot clips come from, sorted. */
export const useLinkedBoardIds = (): string[] => {
  const key = useTimelineStore((state) => {
    const ids = new Set<string>();
    for (const clip of state.clips) {
      if (clip.storyboardBoardId && clip.storyboardShotId && !clip.scriptLineId) {
        ids.add(clip.storyboardBoardId);
      }
    }
    return [...ids].sort().join("\n");
  });
  return useMemo(() => (key ? key.split("\n") : []), [key]);
};

export default useLinkedBoardIds;
