/**
 * The picture on a project document card.
 *
 * A document shows what it is with what the summary carries: the stills a
 * board or a sketch has rendered, a board's planned shots, a script's opening
 * lines with their voicing state, a cut's frames over its tracks, a workflow's
 * graph, and a JS script's first lines. A kind that carries no glance of its
 * own shows the type's glyph.
 */

import { createContext, memo, useContext, useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";

import {
  BORDER_RADIUS,
  Box,
  Caption,
  FlexColumn,
  FlexRow,
  ResponsiveImage,
  SPACING,
  SPACING_PX,
  getSpacingPx,
  MediaThumbnail,
  StatusDot,
  TYPOGRAPHY
} from "../ui_primitives";
import {
  trackTypeAccent,
  trackTypeMeta
} from "@nodetool-ai/timeline-editor/components/Tracks/trackVisuals";
import useMetadataStore from "../../stores/MetadataStore";
import { colorForType } from "../../config/data_types";
import { TYPE_COLOR, TYPE_GLYPH } from "../workspace/tabTypeIdentity";
import type { ProjectDocument } from "./projectStatus";

/** Height of the media area, per the overview mockup's card geometry. */
const PREVIEW_HEIGHT = 120;

type Preview = NonNullable<ProjectDocument["preview"]>;
type ScriptPreview = Extract<Preview, { kind: "script" }>;
type TimelinePreview = Extract<Preview, { kind: "timeline" }>;
type StoryboardPreview = Extract<Preview, { kind: "storyboard" }>;
type WorkflowPreview = Extract<Preview, { kind: "workflow" }>;

/** True when the preview takes its parent's height instead of its own. */
const FillContext = createContext(false);

/** A line's dot: voiced reads as done, stale as needing another pass. */
const LINE_STATE_COLOR: Record<
  ScriptPreview["lines"][number]["state"],
  string
> = {
  voiced: "var(--palette-success-main)",
  stale: "var(--palette-warning-main)",
  draft: "var(--palette-text-disabled)"
};

const Frame = ({ children }: { children: ReactNode }) => {
  const fill = useContext(FillContext);
  return (
    <Box
      sx={{
        height: fill ? "100%" : `${PREVIEW_HEIGHT}px`,
        bgcolor: "background.default",
        overflow: "hidden"
      }}
    >
      {children}
    </Box>
  );
};

/**
 * Pictures side by side. On a cover with room for it, the first of three or
 * more is large and the others stack beside it.
 */
const Montage = ({ count, children }: { count: number; children: ReactNode }) => {
  const lead = useContext(FillContext) && count > 2;
  return (
    <Box
      sx={{
        height: "100%",
        display: "grid",
        gap: SPACING.micro,
        gridTemplateColumns: lead
          ? `minmax(0, ${count - 1}fr) minmax(0, 1fr)`
          : `repeat(${count}, minmax(0, 1fr))`,
        gridTemplateRows: lead
          ? `repeat(${count - 1}, minmax(0, 1fr))`
          : "minmax(0, 1fr)",
        "& > :first-of-type": lead ? { gridRow: "1 / -1" } : undefined
      }}
    >
      {children}
    </Box>
  );
};

const fillSx = { width: "100%", height: "100%" } as const;

const Stills = ({ document }: { document: ProjectDocument }) => (
  <Frame>
    <Montage count={document.thumbnails.length}>
      {document.thumbnails.map((still, index) => (
        <ResponsiveImage
          key={still.asset_id ?? still.uri ?? index}
          locator={still}
          preferThumbnail
          alt=""
          fit="cover"
          sx={fillSx}
        />
      ))}
    </Montage>
  </Frame>
);

/** A board with no still yet: its opening shots as empty panels. */
const ShotPanels = ({ preview }: { preview: StoryboardPreview }) => {
  const fill = useContext(FillContext);
  const shots = fill ? preview.shots : preview.shots.slice(0, 2);
  return (
    <Frame>
      <Box
        sx={{
          height: "100%",
          p: SPACING.lg,
          display: "grid",
          gap: SPACING.md,
          gridTemplateColumns: `repeat(${Math.min(shots.length, 2)}, minmax(0, 1fr))`,
          gridAutoRows: "minmax(0, 1fr)"
        }}
      >
        {shots.map((shot, index) => (
          <Box
            key={index}
            sx={{
              p: SPACING.md,
              overflow: "hidden",
              bgcolor: "background.paper",
              border: "1px solid",
              borderColor: "divider",
              borderRadius: BORDER_RADIUS.sm
            }}
          >
            <Caption
              color="secondary"
              sx={{
                display: "-webkit-box",
                WebkitLineClamp: 3,
                WebkitBoxOrient: "vertical",
                overflow: "hidden"
              }}
            >
              <Box component="span" sx={{ color: TYPE_COLOR.storyboard }}>
                {index + 1}
              </Box>{" "}
              {shot.text}
            </Caption>
          </Box>
        ))}
      </Box>
    </Frame>
  );
};

const ScriptLines = ({ preview }: { preview: ScriptPreview }) => {
  const { t } = useTranslation();
  return (
    <Frame>
      <FlexColumn
        gap={SPACING.md}
        sx={{ p: SPACING.lg, minHeight: "100%", bgcolor: "background.paper" }}
      >
        {preview.lines.map((line, index) => (
          <FlexRow
            key={index}
            align="center"
            gap={SPACING.md}
            sx={{ minWidth: 0 }}
          >
            <StatusDot sx={{ bgcolor: LINE_STATE_COLOR[line.state] }} />
            {line.speaker && (
              <Box
                component="span"
                sx={{ ...TYPOGRAPHY.mono.caption, color: "text.secondary" }}
              >
                {line.speaker}
              </Box>
            )}
            <Caption
              sx={{
                flex: 1,
                minWidth: 0,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap"
              }}
            >
              {line.text}
            </Caption>
            {line.state === "stale" && (
              <Box
                component="span"
                sx={{
                  ...TYPOGRAPHY.mono.caption,
                  color: "warning.main"
                }}
              >
                {t("pass3_33.projects.documentPreview.stale")}
              </Box>
            )}
          </FlexRow>
        ))}
      </FlexColumn>
    </Frame>
  );
};

/** Where the faint time grid falls behind each lane, as a share of the span. */
const GRID_STOPS = [0.25, 0.5, 0.75];

/** Width of the track-name column; wide enough for "V1 Main" before it ellipsizes. */
const TRACK_LABEL_WIDTH = `${SPACING_PX.xxxl * 2}px`;

/**
 * The time the lanes cover. A cut with no duration recorded still has clips,
 * so they are laid out against the span they cover, never against zero.
 */
const timelineSpan = (preview: TimelinePreview): number =>
  preview.durationMs > 0
    ? preview.durationMs
    : preview.tracks.reduce(
        (max, track) =>
          track.clips.reduce(
            (end, clip) => Math.max(end, clip.startMs + clip.durationMs),
            max
          ),
        0
      );

const clipBox = (
  clip: TimelinePreview["tracks"][number]["clips"][number],
  span: number
) => ({
  position: "absolute" as const,
  top: 0,
  bottom: 0,
  left: `${(clip.startMs / span) * 100}%`,
  width: `${Math.max((clip.durationMs / span) * 100, 1)}%`
});

/** A cut that uses pictures: its frames, with the tracks as thin lanes under. */
const CutFrames = ({
  preview,
  frames
}: {
  preview: TimelinePreview;
  frames: NonNullable<TimelinePreview["frames"]>;
}) => {
  const theme = useTheme();
  const span = timelineSpan(preview);
  return (
    <Frame>
      <FlexColumn fullHeight>
        <Box sx={{ flex: 1, minHeight: 0 }}>
          <Montage count={frames.length}>
            {frames.map((frame, index) => (
              <MediaThumbnail
                key={frame.asset_id ?? index}
                locator={frame}
                alt=""
                aspectRatio="auto"
                borderRadius={0}
                sx={fillSx}
              />
            ))}
          </Montage>
        </Box>
        <FlexColumn
          gap={SPACING.xs}
          sx={{ px: SPACING.md, py: SPACING.sm, bgcolor: "background.paper" }}
        >
          {preview.tracks.map((track, trackIndex) => (
            <Box
              key={trackIndex}
              sx={{ position: "relative", height: getSpacingPx(SPACING.xs) }}
            >
              {span > 0 &&
                track.clips.map((clip, index) => (
                  <Box
                    key={index}
                    data-testid="preview-clip"
                    sx={{
                      ...clipBox(clip, span),
                      borderRadius: BORDER_RADIUS.xs,
                      bgcolor: trackTypeAccent(theme, track.type),
                      // The gap keeps back-to-back clips readable as two.
                      borderRight: "1px solid",
                      borderColor: "background.paper"
                    }}
                  />
                ))}
            </Box>
          ))}
        </FlexColumn>
      </FlexColumn>
    </Frame>
  );
};

const TrackBars = ({ preview }: { preview: TimelinePreview }) => {
  const theme = useTheme();
  const span = timelineSpan(preview);
  return (
    <Frame>
      <FlexColumn
        gap={SPACING.sm}
        justify="center"
        fullHeight
        sx={{ px: SPACING.lg, py: SPACING.md }}
      >
        {preview.tracks.map((track, trackIndex) => {
          const accent = trackTypeAccent(theme, track.type);
          return (
            <FlexRow
              key={`${trackIndex}-${track.name}`}
              align="center"
              gap={SPACING.md}
              sx={{
                flex: 1,
                minHeight: 0,
                maxHeight: getSpacingPx(SPACING.xxl)
              }}
            >
              <FlexRow
                align="center"
                gap={SPACING.sm}
                sx={{ flex: `0 0 ${TRACK_LABEL_WIDTH}`, minWidth: 0 }}
              >
                <StatusDot sx={{ bgcolor: accent }} />
                <Box
                  component="span"
                  title={track.name || trackTypeMeta(track.type).label}
                  sx={{
                    ...TYPOGRAPHY.sans.caption,
                    color: "text.secondary",
                    minWidth: 0,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap"
                  }}
                >
                  {track.name || trackTypeMeta(track.type).label}
                </Box>
              </FlexRow>
              <Box
                sx={{
                  position: "relative",
                  flex: 1,
                  alignSelf: "stretch",
                  borderRadius: BORDER_RADIUS.xs,
                  bgcolor: `color-mix(in srgb, ${accent} 6%, transparent)`,
                  overflow: "hidden"
                }}
              >
                {GRID_STOPS.map((stop) => (
                  <Box
                    key={stop}
                    aria-hidden
                    sx={{
                      position: "absolute",
                      top: 0,
                      bottom: 0,
                      left: `${stop * 100}%`,
                      borderLeft: "1px solid",
                      borderColor: "divider",
                      opacity: 0.5
                    }}
                  />
                ))}
                {span > 0 &&
                  track.clips.map((clip, index) => (
                    <Box
                      key={index}
                      data-testid="preview-clip"
                      sx={{
                        ...clipBox(clip, span),
                        minWidth: getSpacingPx(SPACING.xs),
                        borderRadius: BORDER_RADIUS.xs,
                        bgcolor: `color-mix(in srgb, ${accent} 32%, transparent)`,
                        borderLeft: "2px solid",
                        borderColor: accent,
                        // A hairline of lane colour between butted clips keeps
                        // back-to-back cuts readable as separate clips.
                        boxShadow: `inset -1px 0 0 color-mix(in srgb, ${accent} 12%, transparent)`
                      }}
                    />
                  ))}
              </Box>
            </FlexRow>
          );
        })}
      </FlexColumn>
    </Frame>
  );
};

/** Empty canvas around a graph, and the least a miniature shows, in canvas units. */
const GRAPH_PADDING = 80;
const GRAPH_MIN_WIDTH = 1100;
const GRAPH_MIN_HEIGHT = 620;
/** Height of the coloured strip on a node, in canvas units. */
const NODE_HEADER_HEIGHT = 36;
const NODE_RADIUS = 16;

/** A workflow's graph: each node in the colour of what it makes. */
const GraphMiniature = ({ preview }: { preview: WorkflowPreview }) => {
  const metadata = useMetadataStore((state) => state.metadata);
  const viewBox = useMemo(() => {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const node of preview.nodes) {
      left = Math.min(left, node.x);
      top = Math.min(top, node.y);
      right = Math.max(right, node.x + node.width);
      bottom = Math.max(bottom, node.y + node.height);
    }
    // A graph of one or two nodes keeps their size instead of filling the card.
    const width = Math.max(right - left + GRAPH_PADDING * 2, GRAPH_MIN_WIDTH);
    const height = Math.max(bottom - top + GRAPH_PADDING * 2, GRAPH_MIN_HEIGHT);
    return [
      (left + right - width) / 2,
      (top + bottom - height) / 2,
      width,
      height
    ].join(" ");
  }, [preview.nodes]);
  const colors = preview.nodes.map((node) =>
    colorForType(metadata[node.type]?.outputs[0]?.type.type ?? "any")
  );
  return (
    <Frame>
      <Box
        component="svg"
        viewBox={viewBox}
        aria-hidden
        sx={{
          display: "block",
          ...fillSx,
          "& .edge": { fill: "none", strokeWidth: 1.5, opacity: 0.7 },
          "& .node": { fill: "var(--palette-background-paper)", strokeWidth: 1 }
        }}
      >
        {preview.edges.map(({ source, target }, index) => {
          const from = preview.nodes[source];
          const to = preview.nodes[target];
          const x1 = from.x + from.width;
          const y1 = from.y + from.height / 2;
          const y2 = to.y + to.height / 2;
          const bend = Math.max(Math.abs(to.x - x1) / 2, GRAPH_PADDING / 2);
          return (
            <path
              key={index}
              className="edge"
              d={`M${x1} ${y1} C${x1 + bend} ${y1} ${to.x - bend} ${y2} ${to.x} ${y2}`}
              stroke={colors[source]}
              vectorEffect="non-scaling-stroke"
            />
          );
        })}
        {preview.nodes.map((node, index) => (
          <g key={index} data-testid="preview-node">
            <rect
              className="node"
              x={node.x}
              y={node.y}
              width={node.width}
              height={node.height}
              rx={NODE_RADIUS}
              stroke={colors[index]}
              vectorEffect="non-scaling-stroke"
            />
            <rect
              x={node.x}
              y={node.y}
              width={node.width}
              height={Math.min(NODE_HEADER_HEIGHT, node.height)}
              rx={NODE_RADIUS}
              fill={colors[index]}
            />
          </g>
        ))}
      </Box>
    </Frame>
  );
};

/** The first lines of a source file. */
const CodeLines = ({ lines }: { lines: readonly string[] }) => (
  <Frame>
    <Box
      component="pre"
      sx={{
        ...TYPOGRAPHY.mono.caption,
        m: 0,
        p: SPACING.lg,
        color: "text.secondary"
      }}
    >
      {lines.join("\n")}
    </Box>
  </Frame>
);

const GlyphPlaceholder = ({ document }: { document: ProjectDocument }) => (
  <Frame>
    <FlexRow align="center" justify="center" fullHeight>
      <Box
        component="span"
        aria-hidden
        sx={{ color: TYPE_COLOR[document.type], ...TYPOGRAPHY.sans.title }}
      >
        {TYPE_GLYPH[document.type]}
      </Box>
    </FlexRow>
  </Frame>
);

const previewContent = (document: ProjectDocument): ReactNode => {
  if (document.thumbnails.length > 0) {
    return <Stills document={document} />;
  }
  const { preview } = document;
  switch (preview?.kind) {
    case "storyboard":
      return preview.shots.some((shot) => shot.text) ? (
        <ShotPanels preview={preview} />
      ) : null;
    case "script":
      return preview.lines.some((line) => line.text) ? (
        <ScriptLines preview={preview} />
      ) : null;
    case "timeline":
      if (preview.frames && preview.frames.length > 0) {
        return <CutFrames preview={preview} frames={preview.frames} />;
      }
      return preview.tracks.some((track) => track.clips.length > 0) ? (
        <TrackBars preview={preview} />
      ) : null;
    case "workflow":
      return <GraphMiniature preview={preview} />;
    case "code":
      return <CodeLines lines={preview.lines} />;
    default:
      return null;
  }
};

interface ProjectDocumentPreviewProps {
  document: ProjectDocument;
  /** Take the parent's height instead of the card strip's. */
  fill?: boolean;
  /** Shown when the document has nothing to draw. Default: the type's glyph. */
  placeholder?: ReactNode;
}

const ProjectDocumentPreview = ({
  document,
  fill = false,
  placeholder
}: ProjectDocumentPreviewProps) => (
  <FillContext.Provider value={fill}>
    {previewContent(document) ??
      placeholder ?? <GlyphPlaceholder document={document} />}
  </FillContext.Provider>
);

export default memo(ProjectDocumentPreview);
