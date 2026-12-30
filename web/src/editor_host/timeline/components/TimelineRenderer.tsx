/** @jsxImportSource @emotion/react */
import { timelineColorSpaceError } from "@nodetool-ai/timeline";
import { UnsupportedTimeline } from "./UnsupportedTimeline";
import { css } from "@emotion/react";
import React, { memo, useEffect, useLayoutEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import type { TimelineSequence } from "@nodetool-ai/timeline";

import {
  BORDER_RADIUS,
  Caption,
  FlexColumn,
  PADDING,
  SPACING,
  Z_INDEX
} from "../../../components/ui_primitives";
import {
  createTimelineInstance,
  TimelineProvider
} from "../TimelineInstance";
import { PreviewArea } from "@nodetool-ai/timeline-editor/views/preview/PreviewArea";

const rendererStyles = (theme: Theme) =>
  css({
    "&.timeline-renderer": {
      position: "relative",
      width: "100%",
      height: "100%",
      minHeight: 0,
      overflow: "hidden",
      borderRadius: BORDER_RADIUS.sm,
      border: `1px solid ${theme.vars.palette.divider}`,
      backgroundColor: theme.vars.palette.background.default
    },
    ".timeline-renderer__meta": {
      position: "absolute",
      right: theme.spacing(SPACING.xs),
      top: theme.spacing(SPACING.xs),
      pointerEvents: "none",
      backgroundColor: `rgba(${theme.vars.palette.background.defaultChannel} / 0.72)`,
      border: `1px solid ${theme.vars.palette.divider}`,
      borderRadius: BORDER_RADIUS.sm,
      color: theme.vars.palette.text.secondary,
      zIndex: Z_INDEX.raised
    }
  });

interface TimelineRendererProps {
  sequence: TimelineSequence;
  className?: string;
  ariaLabel?: string;
  showMetadata?: boolean;
}

const firstPreviewTime = (sequence: TimelineSequence): number => {
  const starts = sequence.clips
    .map((clip) => clip.startMs)
    .filter((startMs) => Number.isFinite(startMs) && startMs >= 0);
  return starts.length > 0 ? Math.min(...starts) : 0;
};

const TimelineRendererContent: React.FC<TimelineRendererProps> = ({
  sequence,
  className,
  ariaLabel,
  showMetadata = false
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const styles = useMemo(() => rendererStyles(theme), [theme]);

  const rootClassName = className
    ? `timeline-renderer ${className}`
    : "timeline-renderer";

  return (
    <div
      css={styles}
      className={rootClassName}
      role="img"
      aria-label={ariaLabel ?? t("timeline.renderer.preview")}
      data-testid="timeline-renderer"
    >
      <PreviewArea
        fps={sequence.fps}
        sequenceWidth={sequence.width}
        sequenceHeight={sequence.height}
        showDuration={false}
        showFps={false}
      />
      {showMetadata && (
        <FlexColumn className="timeline-renderer__meta" padding={PADDING.micro}>
          <Caption>
            {t("timeline.renderer.metadata", {
              width: sequence.width,
              height: sequence.height,
              count: sequence.clips.length
            })}
          </Caption>
        </FlexColumn>
      )}
    </div>
  );
};

const SupportedTimelineRenderer: React.FC<TimelineRendererProps> = (props) => {
  // First sequence only — identity changes reload in useLayoutEffect.
  const instance = useMemo(() => {
    const next = createTimelineInstance();
    next.doc.getState().loadSequence(props.sequence);
    next.playback.getState().seek(firstPreviewTime(props.sequence));
    return next;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    instance.doc.getState().loadSequence(props.sequence);
    instance.playback.getState().seek(firstPreviewTime(props.sequence));
  }, [instance, props.sequence]);

  useEffect(() => {
    return () => {
      instance.playback.getState().stop();
      instance.doc.getState().reset();
    };
  }, [instance]);

  return (
    <TimelineProvider instance={instance} active={false}>
      <TimelineRendererContent {...props} />
    </TimelineProvider>
  );
};

const TimelineRenderer: React.FC<TimelineRendererProps> = (props) =>
  timelineColorSpaceError(props.sequence)
    ? <UnsupportedTimeline sequence={props.sequence} />
    : <SupportedTimelineRenderer {...props} />;

export default memo(TimelineRenderer);
