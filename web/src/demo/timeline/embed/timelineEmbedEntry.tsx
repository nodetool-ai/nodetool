/** The marketing iframe loads its film and fonts from /embed/timeline/. */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactDOM from "react-dom/client";
import {
  createReadOnlyMemoryHost, type ReadOnlyMemoryHost
} from "@nodetool-ai/editor-host-memory/readOnly";
import type { TimelineSequence } from "@nodetool-ai/timeline";
import { TimelineViewer } from "@nodetool-ai/timeline-editor/viewer";
import {
  BORDER_RADIUS, Caption, FlexColumn, LoadingSpinner, MOTION, SPACING, ThemeRoot
} from "@nodetool-ai/ui-mui-compat";
import { ThemeNodetool } from "@nodetool-ai/ui-mui-compat/themes";

import "../../../styles/bootstrap.css";
import "../../../styles/base.css";
import "@nodetool-ai/timeline-editor/fonts.css";

interface ExampleBundle {
  name: string;
  fps: number;
  width: number;
  height: number;
  durationMs: number;
  document: Pick<TimelineSequence, "tracks" | "clips" | "markers"> &
    Partial<Pick<TimelineSequence, "camera2d" | "source">>;
}

/** Example timelines made only of shapes, text and effects: no media to fetch. */
const EMBED_FILMS: Record<string, () => Promise<{ default: unknown }>> = {
  kite: () => import("../../../../../packages/base-nodes/nodetool/examples/timelines/kite.timeline.json"),
  serein: () => import("../../../../../packages/base-nodes/nodetool/examples/timelines/serein.timeline.json"),
  cadence: () => import("../../../../../packages/base-nodes/nodetool/examples/timelines/cadence.timeline.json")
};

/** Where the playhead starts: a full frame, not the fade in from black. */
const START_MS: Record<string, number> = { kite: 6300, serein: 11000, cadence: 8000 };

/** Tracks take this share of the frame, within the bounds below. */
const TRACKS_SHARE = 0.42;
const MIN_TRACKS_PX = 150;
const MAX_TRACKS_PX = 320;
const NOTE_VISIBLE_MS = 2600;

function toSequence(slug: string, bundle: ExampleBundle): TimelineSequence {
  const { document } = bundle;
  return {
    id: `embed-${slug}`,
    projectId: "embed",
    name: bundle.name,
    fps: bundle.fps,
    width: bundle.width,
    height: bundle.height,
    durationMs: bundle.durationMs,
    tracks: document.tracks,
    clips: document.clips,
    markers: document.markers,
    camera2d: document.camera2d ?? null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z"
  };
}

function useViewportHeight(): number {
  const [height, setHeight] = useState(() => window.innerHeight);
  useEffect(() => {
    const onResize = (): void => setHeight(window.innerHeight);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return height;
}

interface Film {
  readonly slug: string;
  readonly id: string;
  readonly host: ReadOnlyMemoryHost;
}

function Embed({ slug, id, host }: Film): React.JSX.Element {
  const viewportHeight = useViewportHeight();
  const [noteShown, setNoteShown] = useState(false);
  const hideTimer = useRef<number | undefined>(undefined);

  const showNote = useCallback(() => {
    setNoteShown(true);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setNoteShown(false), NOTE_VISIBLE_MS);
  }, []);
  const services = useMemo(() => ({ onReadOnlyAttempt: showNote }), [showNote]);

  useEffect(() => () => window.clearTimeout(hideTimer.current), []);

  const tracksHeight = Math.round(
    Math.min(MAX_TRACKS_PX, Math.max(MIN_TRACKS_PX, viewportHeight * TRACKS_SHARE))
  );

  return (
    <FlexColumn fullWidth fullHeight sx={{ overflow: "hidden", position: "relative" }}>
      <TimelineViewer
        host={host}
        documentId={id}
        services={services}
        tracksHeight={tracksHeight}
        initialTimeMs={START_MS[slug]}
      />
      <FlexColumn
        role="status"
        aria-live="polite"
        sx={{
          position: "absolute",
          left: "50%",
          top: (theme) => theme.spacing(SPACING.md),
          transform: "translateX(-50%)",
          pointerEvents: "none",
          opacity: noteShown ? 1 : 0,
          transition: MOTION.opacity,
          bgcolor: "background.paper",
          border: 1,
          borderColor: "divider",
          borderRadius: BORDER_RADIUS.sm,
          px: SPACING.md,
          py: SPACING.xs
        }}
      >
        {noteShown && <Caption>This demo is read-only. Open NodeTool to edit a copy.</Caption>}
      </FlexColumn>
    </FlexColumn>
  );
}

function App(): React.JSX.Element {
  const [film, setFilm] = useState<Film | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get("film") ?? "kite";
    const slug = Object.hasOwn(EMBED_FILMS, requested) ? requested : "kite";
    let host: ReadOnlyMemoryHost | undefined;
    let cancelled = false;
    void EMBED_FILMS[slug]()
      .then((module) => {
        if (cancelled) {
          return;
        }
        const sequence = toSequence(slug, module.default as ExampleBundle);
        host = createReadOnlyMemoryHost({
          projectId: sequence.projectId,
          documents: [{ id: sequence.id, kind: "timeline", document: sequence }]
        });
        setFilm({ slug, id: sequence.id, host });
      })
      .catch(() => {
        if (!cancelled) {
          setFailed(true);
        }
      });
    return () => {
      cancelled = true;
      host?.dispose();
    };
  }, []);

  return (
    <ThemeRoot theme={ThemeNodetool}>
      {film ? (
        <Embed {...film} />
      ) : (
        <FlexColumn fullWidth fullHeight align="center" justify="center">
          {failed ? <Caption role="alert">The timeline couldn&apos;t load. Reload the page to try again.</Caption> : <LoadingSpinner />}
        </FlexColumn>
      )}
    </ThemeRoot>
  );
}

const root = document.getElementById("root");
if (root) {
  ReactDOM.createRoot(root).render(<App />);
}
