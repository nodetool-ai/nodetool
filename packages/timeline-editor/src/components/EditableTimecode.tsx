/**
 * EditableTimecode — the playhead timecode, and Premiere's way to move it:
 * click the readout, type a timecode or a "+"/"-" offset, press Enter.
 *
 * At rest the text follows the playhead through the playback store's
 * transient channel, written straight into the DOM, so playback does not
 * re-render it. See `parseTimecodeEntry` for what a typed value means.
 */

import React, { memo, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useTimelineStore } from "../stores/TimelineStore.js";
import { useTimelinePlaybackStoreApi } from "../stores/TimelinePlaybackStore.js";
import { Caption, cn, InlineEditableText } from "@nodetool-ai/ui";
import { formatTimecode } from "./Inspector/InspectorPrimitives.helpers.js";
import { parseTimecodeEntry } from "./timecodeEntry.js";

interface EditableTimecodeProps {
  className?: string;
  ariaLabel?: string;
  /** The frame rate to count in. Defaults to the sequence's. */
  fps?: number;
}

export const EditableTimecode: React.FC<EditableTimecodeProps> = memo(
  ({ className, ariaLabel, fps: fpsProp }) => {
    const { t } = useTranslation();
    const effectiveAriaLabel = ariaLabel ?? t("timeline.timecode.currentTime");
    const sequenceFps = useTimelineStore((s) => s.fps);
    const fps = fpsProp ?? sequenceFps;
    const playbackApi = useTimelinePlaybackStoreApi();
    const [editing, setEditing] = useState(false);
    const [value, setValue] = useState(() =>
      formatTimecode(playbackApi.getState().getTimeMs(), fps)
    );
    const textRef = useRef<HTMLElement>(null);

    useEffect(() => {
      const write = (ms: number) => {
        const node = textRef.current;
        if (node) node.textContent = formatTimecode(ms, fps);
      };
      write(playbackApi.getState().getTimeMs());
      return playbackApi.getState().subscribeTime(write);
    }, [playbackApi, fps, editing]);

    const startEditing = useCallback(() => {
      setValue(formatTimecode(playbackApi.getState().getTimeMs(), fps));
      setEditing(true);
    }, [playbackApi, fps]);

    const commit = useCallback(
      (next: string) => {
        const playback = playbackApi.getState();
        const ms = parseTimecodeEntry(next, fps, playback.getTimeMs());
        if (ms !== null) playback.seek(ms);
      },
      [playbackApi, fps]
    );

    const combinedClassName = cn("nt-timeline-editable-timecode", className);

    return (
      <InlineEditableText
        value={value}
        editing={editing}
        onEditingChange={setEditing}
        onCommit={commit}
        ariaLabel={effectiveAriaLabel}
        className={combinedClassName}
      >
        <Caption
          component="span"
          ref={textRef}
          role="button"
          tabIndex={0}
          aria-label={t("timeline.timecode.editAria", { label: effectiveAriaLabel })}
          title={t("timeline.timecode.editTitle")}
          onClick={startEditing}
          onKeyDown={(e: React.KeyboardEvent) => {
            if (e.key === "Enter") {
              e.preventDefault();
              startEditing();
            }
          }}
          className={combinedClassName}
        >
          {value}
        </Caption>
      </InlineEditableText>
    );
  }
);

EditableTimecode.displayName = "EditableTimecode";
