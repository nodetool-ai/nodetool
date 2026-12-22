/**
 * Live-linked NodeTool assets and documents on the creative canvas.
 *
 * Each card subscribes to its live tRPC / asset query rather than copying
 * bytes, so edits in another workspace tab or by an agent appear here live.
 * Double-clicking (or choosing "Open in tab") opens the source document.
 */

import React, { Suspense, lazy, memo, useCallback, useEffect, useMemo, useState } from "react";
import { Handle, NodeResizer, Position, type NodeProps } from "@xyflow/react";
import { useTheme } from "@mui/material/styles";
import LinkIcon from "@mui/icons-material/Link";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import CheckIcon from "@mui/icons-material/Check";
import CloseIcon from "@mui/icons-material/CloseOutlined";
import type { Shot } from "@nodetool-ai/protocol";
import { embedKindFromContentType } from "@nodetool-ai/protocol";

import { useCreativeCanvas, useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import type { CanvasNode } from "./CanvasNodes";
import {
  renameLinkedResource,
  saveLinkedDocumentText,
  saveLinkedScriptDocument
} from "./linkedEdits";
import type { CanvasItem, LinkedItem } from "./types";
import { trpc } from "../../trpc/client";
import { useResolvedMedia } from "../../hooks/useResolvedMediaUri";
import { assetLocator } from "../../utils/mediaRef";
import { isTextAsset } from "../../utils/assetLanguage";
import { useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import { assetTabType } from "../workspace/assetTabType";
import {
  resolveSketchDocument,
  resolveTimelineSequence
} from "../node/outputValueResolvers";
import LazyModel3DViewer from "../asset_viewer/LazyModel3DViewer";
import {
  AudioPlayback,
  BORDER_RADIUS,
  Box,
  Caption,
  FlexColumn,
  FlexRow,
  InlineEditableText,
  LoadingSpinner,
  MOTION,
  ResponsiveImage,
  SPACING,
  Text,
  ToolbarIconButton,
  VideoPlayer,
  reducedMotion
} from "../ui_primitives";

const LazySketchRenderer = lazy(() => import("../sketch/SketchRenderer"));
const LazyTimelineRenderer = lazy(() => import("../timeline/TimelineRenderer"));

const RESIZE_HANDLE_STYLE = { width: 8, height: 8, borderRadius: BORDER_RADIUS.xs };

const hiddenHandleSx = {
  opacity: 0,
  pointerEvents: "none",
  top: "50%",
  left: "50%",
  width: 1,
  height: 1,
  minWidth: 0,
  minHeight: 0,
  border: 0
} as const;

const KIND_LABELS: Record<LinkedItem["kind"], string> = {
  asset: "Asset",
  sketch: "Sketch",
  storyboard: "Storyboard",
  shot: "Shot",
  timeline: "Timeline",
  script: "Script",
  workflow: "Workflow",
  document: "Document",
  entity: "Reference"
};

/** Open a linked canvas item in its native workspace tab. */
export const openLinkedItemInTab = (item: LinkedItem): void => {
  const openTab = useWorkspaceTabsStore.getState().openTab;
  const title = item.title || KIND_LABELS[item.kind];
  const project = item.projectId ? { projectId: item.projectId } : {};
  switch (item.kind) {
    case "sketch":
      openTab({ type: "sketch", ref: item.refId, mode: "edit", title, ...project });
      return;
    case "storyboard":
    case "shot":
      openTab({ type: "storyboard", ref: item.refId, mode: "edit", title, ...project });
      return;
    case "timeline":
      openTab({ type: "timeline", ref: item.refId, mode: "edit", title, ...project });
      return;
    case "script":
      openTab({ type: "script", ref: item.refId, mode: "edit", title, ...project });
      return;
    case "workflow":
      openTab({ type: "workflow", ref: item.refId, mode: "edit", title, ...project });
      return;
    case "entity":
      openTab({ type: "entity", ref: item.refId, mode: "edit", title, ...project });
      return;
    case "document":
      openTab({ type: "text", ref: item.refId, mode: "edit", title, ...project });
      return;
    case "asset": {
      const tabType = assetTabType({ content_type: item.contentType, name: item.title });
      if (tabType) {
        openTab({ type: tabType, ref: item.refId, mode: "edit", title, ...project });
      }
    }
  }
};

/* ----------------------------------------------------- per-kind bodies */

const LiveTextDocumentBody = ({
  assetId,
  url,
  revisionKey,
  title,
  editing,
  onDoneEditing
}: {
  assetId: string;
  url: string | undefined;
  revisionKey: string | undefined;
  title: string;
  editing: boolean;
  onDoneEditing: () => void;
}): React.ReactElement => {
  const theme = useTheme();
  const [content, setContent] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!url) {
      return;
    }
    let cancelled = false;
    const sep = url.includes("?") ? "&" : "?";
    const fetchUrl = revisionKey ? `${url}${sep}v=${encodeURIComponent(revisionKey)}` : url;
    fetch(fetchUrl)
      .then((res) => (res.ok ? res.text() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((text) => {
        if (!cancelled) {
          setContent(text);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setContent(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [url, revisionKey]);

  useEffect(() => {
    if (editing) {
      setDraft(content ?? "");
    }
  }, [editing, content]);

  const handleSave = useCallback(async () => {
    setSaving(true);
    try {
      await saveLinkedDocumentText(assetId, draft);
      setContent(draft);
      onDoneEditing();
    } catch (error) {
      console.error("Failed to save linked document:", error);
    } finally {
      setSaving(false);
    }
  }, [assetId, draft, onDoneEditing]);

  return (
    <FlexColumn
      sx={{
        width: "100%",
        height: "100%",
        p: SPACING.lg,
        gap: SPACING.sm,
        bgcolor: theme.vars.palette.background.paper,
        border: `1px solid ${editing ? theme.vars.palette.primary.main : theme.vars.palette.divider}`,
        borderRadius: BORDER_RADIUS.md,
        overflow: "hidden",
        boxSizing: "border-box"
      }}
    >
      <FlexRow sx={{ alignItems: "center", justifyContent: "space-between", gap: SPACING.sm }}>
        <Text size="normal" weight={600} lineClamp={1}>
          {title}
        </Text>
        {editing && (
          <FlexRow className="nodrag nopan" sx={{ gap: SPACING.xs }}>
            <ToolbarIconButton
              icon={<CheckIcon />}
              tooltip="Save document"
              shortcut={["Mod", "S"]}
              size="small"
              variant="primary"
              loading={saving}
              onClick={() => void handleSave()}
            />
            <ToolbarIconButton
              icon={<CloseIcon />}
              tooltip="Cancel"
              shortcut={["Esc"]}
              size="small"
              onClick={onDoneEditing}
            />
          </FlexRow>
        )}
      </FlexRow>
      {editing ? (
        <Box
          component="textarea"
          className="nodrag nopan nowheel"
          value={draft}
          autoFocus
          onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) => setDraft(event.target.value)}
          onKeyDown={(event: React.KeyboardEvent) => {
            event.stopPropagation();
            if (event.key === "Escape") {
              onDoneEditing();
            } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
              event.preventDefault();
              void handleSave();
            }
          }}
          sx={{
            flex: 1,
            minHeight: 0,
            width: "100%",
            resize: "none",
            border: "none",
            outline: "none",
            background: "transparent",
            color: theme.vars.palette.text.primary,
            fontFamily: "inherit",
            fontSize: "var(--fontSizeSmall)",
            lineHeight: 1.5,
            p: 0
          }}
        />
      ) : (
        <Box
          sx={{
            flex: 1,
            minHeight: 0,
            overflow: "hidden",
            color: theme.vars.palette.text.secondary,
            fontSize: "var(--fontSizeSmall)",
            lineHeight: 1.5,
            whiteSpace: "pre-wrap",
            wordBreak: "break-word"
          }}
        >
          {content === null ? "Loading…" : content.slice(0, 1200) || "(Empty document)"}
        </Box>
      )}
    </FlexColumn>
  );
};

const LinkedAssetBody = ({
  item,
  editing,
  onDoneEditing,
  onTitle
}: {
  item: LinkedItem;
  editing: boolean;
  onDoneEditing: () => void;
  onTitle: (title: string) => void;
}): React.ReactElement => {
  const theme = useTheme();
  const { data: asset } = trpc.assets.get.useQuery({ id: item.refId }, { staleTime: 10_000 });
  const locator = assetLocator(item.refId);
  const resolved = useResolvedMedia(locator);

  const liveTitle = asset?.name || item.title || "Asset";
  const contentType = asset?.content_type ?? resolved.contentType ?? item.contentType ?? "";
  const revisionKey = asset?.updated_at ?? asset?.created_at ?? undefined;

  useEffect(() => {
    if (asset?.name) {
      onTitle(asset.name);
    }
  }, [asset?.name, onTitle]);

  const mediaKind = embedKindFromContentType(contentType);
  if (mediaKind === "image") {
    return (
      <ResponsiveImage
        locator={locator}
        alt={liveTitle}
        fit="cover"
        sx={{ width: "100%", height: "100%", pointerEvents: "none" }}
      />
    );
  }
  if (mediaKind === "video") {
    return (
      <Box className="nodrag nopan" sx={{ width: "100%", height: "100%", bgcolor: theme.vars.palette.background.paper }}>
        <VideoPlayer locator={locator} label={liveTitle} />
      </Box>
    );
  }
  if (mediaKind === "audio") {
    return (
      <FlexColumn
        className="nodrag nopan"
        sx={{
          width: "100%",
          height: "100%",
          p: SPACING.lg,
          justifyContent: "center",
          gap: SPACING.sm,
          bgcolor: theme.vars.palette.background.paper,
          border: `1px solid ${theme.vars.palette.divider}`,
          borderRadius: BORDER_RADIUS.md,
          boxSizing: "border-box"
        }}
      >
        <Text size="small" weight={600} lineClamp={1}>
          {liveTitle}
        </Text>
        <AudioPlayback locator={locator} label={liveTitle} />
      </FlexColumn>
    );
  }
  if (mediaKind === "model3d") {
    return (
      <Box className="nodrag nopan" sx={{ width: "100%", height: "100%", bgcolor: theme.vars.palette.background.paper }}>
        {resolved.url ? <LazyModel3DViewer url={resolved.url} compact /> : <LoadingSpinner size="small" />}
      </Box>
    );
  }
  if (item.kind === "document" || isTextAsset({ content_type: contentType, name: liveTitle })) {
    return (
      <LiveTextDocumentBody
        assetId={item.refId}
        url={resolved.url || undefined}
        revisionKey={revisionKey}
        title={liveTitle}
        editing={editing}
        onDoneEditing={onDoneEditing}
      />
    );
  }

  return (
    <FlexColumn
      sx={{
        width: "100%",
        height: "100%",
        p: SPACING.lg,
        justifyContent: "center",
        gap: SPACING.xs,
        bgcolor: theme.vars.palette.background.paper,
        border: `1px solid ${theme.vars.palette.divider}`,
        borderRadius: BORDER_RADIUS.md,
        boxSizing: "border-box"
      }}
    >
      <Text size="normal" weight={600} lineClamp={2}>
        {liveTitle}
      </Text>
      <Caption color="secondary">{contentType || "Linked asset"}</Caption>
    </FlexColumn>
  );
};

const LinkedSketchBody = ({
  item,
  onTitle
}: {
  item: LinkedItem;
  onTitle: (title: string) => void;
}): React.ReactElement => {
  const theme = useTheme();
  const query = trpc.sketch.get.useQuery({ id: item.refId }, { staleTime: 5_000 });
  const document = useMemo(() => resolveSketchDocument(query.data), [query.data]);

  useEffect(() => {
    const name = (query.data as { name?: string } | undefined)?.name;
    if (name) {
      onTitle(name);
    }
  }, [query.data, onTitle]);

  if (document) {
    return (
      <Box sx={{ width: "100%", height: "100%", bgcolor: theme.vars.palette.background.paper, pointerEvents: "none" }}>
        <Suspense fallback={<LoadingSpinner size="small" />}>
          <LazySketchRenderer document={document} ariaLabel={item.title ?? "Sketch"} />
        </Suspense>
      </Box>
    );
  }
  return (
    <FlexColumn
      sx={{
        width: "100%",
        height: "100%",
        alignItems: "center",
        justifyContent: "center",
        bgcolor: theme.vars.palette.background.paper,
        border: `1px solid ${theme.vars.palette.divider}`,
        borderRadius: BORDER_RADIUS.md
      }}
    >
      {query.isLoading ? <LoadingSpinner size="small" /> : <Caption color="secondary">Sketch unavailable</Caption>}
    </FlexColumn>
  );
};

const LinkedTimelineBody = ({
  item,
  onTitle
}: {
  item: LinkedItem;
  onTitle: (title: string) => void;
}): React.ReactElement => {
  const theme = useTheme();
  const query = trpc.timeline.get.useQuery({ id: item.refId }, { staleTime: 5_000 });
  const sequence = useMemo(() => resolveTimelineSequence(query.data), [query.data]);

  useEffect(() => {
    const name = (query.data as { name?: string } | undefined)?.name;
    if (name) {
      onTitle(name);
    }
  }, [query.data, onTitle]);

  if (sequence) {
    return (
      <Box sx={{ width: "100%", height: "100%", bgcolor: theme.vars.palette.background.paper, overflow: "hidden" }}>
        <Suspense fallback={<LoadingSpinner size="small" />}>
          <LazyTimelineRenderer sequence={sequence} ariaLabel={item.title ?? "Timeline"} showMetadata />
        </Suspense>
      </Box>
    );
  }
  return (
    <FlexColumn
      sx={{
        width: "100%",
        height: "100%",
        alignItems: "center",
        justifyContent: "center",
        bgcolor: theme.vars.palette.background.paper,
        border: `1px solid ${theme.vars.palette.divider}`,
        borderRadius: BORDER_RADIUS.md
      }}
    >
      {query.isLoading ? <LoadingSpinner size="small" /> : <Caption color="secondary">Timeline unavailable</Caption>}
    </FlexColumn>
  );
};

const shotMediaLocator = (shot: Shot): { locator: string; isVideo: boolean } | null => {
  const clip = (shot as { clip?: { asset_id?: string; uri?: string } }).clip;
  if (clip?.asset_id) {
    return { locator: assetLocator(clip.asset_id), isVideo: true };
  }
  if (clip?.uri) {
    return { locator: clip.uri, isVideo: true };
  }
  const keyframe = (shot as { keyframe?: { asset_id?: string; uri?: string } }).keyframe;
  if (keyframe?.asset_id) {
    return { locator: assetLocator(keyframe.asset_id), isVideo: false };
  }
  if (keyframe?.uri) {
    return { locator: keyframe.uri, isVideo: false };
  }
  return null;
};

const LinkedStoryboardBody = ({
  item,
  onTitle
}: {
  item: LinkedItem;
  onTitle: (title: string) => void;
}): React.ReactElement => {
  const theme = useTheme();
  const { data: board, isLoading } = trpc.storyboards.get.useQuery({ id: item.refId }, { staleTime: 5_000 });
  const shots = (board?.document.shots ?? []) as Shot[];

  useEffect(() => {
    if (board?.name) {
      onTitle(board.name);
    }
  }, [board?.name, onTitle]);

  if (item.kind === "shot") {
    const shot = shots.find((candidate) => candidate.id === item.shotId);
    const shotTitle = (shot as { title?: string; name?: string } | undefined)?.title
      ?? (shot as { name?: string } | undefined)?.name
      ?? item.title;
    const media = shot ? shotMediaLocator(shot) : null;
    if (media?.isVideo) {
      return (
        <Box className="nodrag nopan" sx={{ width: "100%", height: "100%", bgcolor: theme.vars.palette.background.paper }}>
          <VideoPlayer locator={media.locator} label={shotTitle} />
        </Box>
      );
    }
    if (media) {
      return (
        <ResponsiveImage
          locator={media.locator}
          alt={shotTitle || "Shot"}
          fit="cover"
          sx={{ width: "100%", height: "100%", pointerEvents: "none" }}
        />
      );
    }
  }

  return (
    <FlexColumn
      sx={{
        width: "100%",
        height: "100%",
        p: SPACING.lg,
        gap: SPACING.md,
        bgcolor: theme.vars.palette.background.paper,
        border: `1px solid ${theme.vars.palette.divider}`,
        borderRadius: BORDER_RADIUS.md,
        overflow: "hidden",
        boxSizing: "border-box"
      }}
    >
      <FlexRow sx={{ alignItems: "baseline", justifyContent: "space-between", gap: SPACING.sm }}>
        <Text size="normal" weight={600} lineClamp={1}>
          {board?.name || item.title || "Storyboard"}
        </Text>
        <Caption color="secondary">{`${shots.length} shot${shots.length === 1 ? "" : "s"}`}</Caption>
      </FlexRow>
      {isLoading ? (
        <LoadingSpinner size="small" />
      ) : (
        <Box
          sx={{
            flex: 1,
            minHeight: 0,
            display: "grid",
            gridTemplateColumns: "repeat(3, 1fr)",
            gap: SPACING.sm,
            overflow: "hidden"
          }}
        >
          {shots.slice(0, 6).map((shot, idx) => {
            const media = shotMediaLocator(shot);
            return (
              <FlexRow
                key={shot.id}
                align="center"
                justify="center"
                sx={{
                  borderRadius: BORDER_RADIUS.xs,
                  overflow: "hidden",
                  bgcolor: theme.vars.palette.background.default
                }}
              >
                {media && !media.isVideo ? (
                  <ResponsiveImage
                    locator={media.locator}
                    preferThumbnail
                    alt={(shot as { title?: string; name?: string }).title ?? (shot as { name?: string }).name ?? `Shot ${idx + 1}`}
                    fit="cover"
                    sx={{ width: "100%", height: "100%", pointerEvents: "none" }}
                  />
                ) : (
                  <Caption color="secondary">{`${idx + 1}`}</Caption>
                )}
              </FlexRow>
            );
          })}
        </Box>
      )}
    </FlexColumn>
  );
};

const LinkedScriptBody = ({
  item,
  editing,
  onDoneEditing,
  onTitle
}: {
  item: LinkedItem;
  editing: boolean;
  onDoneEditing: () => void;
  onTitle: (title: string) => void;
}): React.ReactElement => {
  const theme = useTheme();
  const { data: script, isLoading } = trpc.scripts.get.useQuery({ id: item.refId }, { staleTime: 5_000 });
  const rawDoc = (script?.document ?? {}) as Record<string, unknown>;
  const lines = useMemo(
    () =>
      (rawDoc.lines as Array<{ id?: string; speaker?: string; text?: string }> | undefined) ?? [],
    [rawDoc.lines]
  );
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (script?.name) {
      onTitle(script.name);
    }
  }, [script?.name, onTitle]);

  useEffect(() => {
    if (editing) {
      setDraft(
        lines
          .map((line) => (line.speaker ? `${line.speaker}: ${line.text ?? ""}` : (line.text ?? "")))
          .join("\n")
      );
    }
  }, [editing, lines]);

  const handleSave = useCallback(async () => {
    setSaving(true);
    try {
      const nextLines = draft
        .split("\n")
        .filter((row) => row.trim().length > 0)
        .map((row, index) => {
          const existing = lines[index] ?? {};
          const colon = row.indexOf(":");
          if (colon > 0 && colon < 32) {
            return { ...existing, speaker: row.slice(0, colon).trim(), text: row.slice(colon + 1).trim() };
          }
          return { ...existing, text: row.trim() };
        });
      await saveLinkedScriptDocument(item.refId, { ...rawDoc, lines: nextLines });
      onDoneEditing();
    } catch (error) {
      console.error("Failed to save linked script:", error);
    } finally {
      setSaving(false);
    }
  }, [draft, item.refId, lines, onDoneEditing, rawDoc]);

  return (
    <FlexColumn
      sx={{
        width: "100%",
        height: "100%",
        p: SPACING.lg,
        gap: SPACING.sm,
        bgcolor: theme.vars.palette.background.paper,
        border: `1px solid ${editing ? theme.vars.palette.primary.main : theme.vars.palette.divider}`,
        borderRadius: BORDER_RADIUS.md,
        overflow: "hidden",
        boxSizing: "border-box"
      }}
    >
      <FlexRow sx={{ alignItems: "center", justifyContent: "space-between", gap: SPACING.sm }}>
        <Text size="normal" weight={600} lineClamp={1}>
          {script?.name || item.title || "Script"}
        </Text>
        {editing ? (
          <FlexRow className="nodrag nopan" sx={{ gap: SPACING.xs }}>
            <ToolbarIconButton
              icon={<CheckIcon />}
              tooltip="Save script"
              shortcut={["Mod", "S"]}
              size="small"
              variant="primary"
              loading={saving}
              onClick={() => void handleSave()}
            />
            <ToolbarIconButton
              icon={<CloseIcon />}
              tooltip="Cancel"
              shortcut={["Esc"]}
              size="small"
              onClick={onDoneEditing}
            />
          </FlexRow>
        ) : (
          <Caption color="secondary">{`${lines.length} line${lines.length === 1 ? "" : "s"}`}</Caption>
        )}
      </FlexRow>
      {isLoading ? (
        <LoadingSpinner size="small" />
      ) : editing ? (
        <Box
          component="textarea"
          className="nodrag nopan nowheel"
          value={draft}
          autoFocus
          onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) => setDraft(event.target.value)}
          onKeyDown={(event: React.KeyboardEvent) => {
            event.stopPropagation();
            if (event.key === "Escape") {
              onDoneEditing();
            } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
              event.preventDefault();
              void handleSave();
            }
          }}
          sx={{
            flex: 1,
            minHeight: 0,
            width: "100%",
            resize: "none",
            border: "none",
            outline: "none",
            background: "transparent",
            color: theme.vars.palette.text.primary,
            fontFamily: "inherit",
            fontSize: "var(--fontSizeSmall)",
            lineHeight: 1.5,
            p: 0
          }}
        />
      ) : (
        <FlexColumn sx={{ gap: SPACING.xs, overflow: "hidden", flex: 1 }}>
          {lines.slice(0, 6).map((line, index) => (
            <Text key={line.id ?? index} size="small" color="secondary" lineClamp={2}>
              {line.speaker ? `${line.speaker}: ${line.text ?? ""}` : (line.text ?? "")}
            </Text>
          ))}
        </FlexColumn>
      )}
    </FlexColumn>
  );
};

const LinkedWorkflowBody = ({
  item,
  onTitle
}: {
  item: LinkedItem;
  onTitle: (title: string) => void;
}): React.ReactElement => {
  const theme = useTheme();
  const { data: workflow, isLoading } = trpc.workflows.get.useQuery({ id: item.refId }, { staleTime: 5_000 });
  const nodeCount = workflow?.graph?.nodes?.length ?? 0;

  useEffect(() => {
    if (workflow?.name) {
      onTitle(workflow.name);
    }
  }, [workflow?.name, onTitle]);

  return (
    <FlexColumn
      sx={{
        width: "100%",
        height: "100%",
        p: SPACING.lg,
        gap: SPACING.sm,
        bgcolor: theme.vars.palette.background.paper,
        border: `1px solid ${theme.vars.palette.divider}`,
        borderRadius: BORDER_RADIUS.md,
        overflow: "hidden",
        boxSizing: "border-box"
      }}
    >
      <Text size="normal" weight={600} lineClamp={1}>
        {workflow?.name || item.title || "Workflow"}
      </Text>
      {isLoading ? (
        <LoadingSpinner size="small" />
      ) : (
        <>
          <Caption color="secondary">{`${nodeCount} node${nodeCount === 1 ? "" : "s"}`}</Caption>
          {workflow?.description && (
            <Text size="small" color="secondary" lineClamp={4}>
              {workflow.description}
            </Text>
          )}
        </>
      )}
    </FlexColumn>
  );
};

/* ----------------------------------------------------------- main node */

const LinkedNodeViewInner = ({ id, data, selected }: NodeProps<CanvasNode>): React.ReactElement => {
  const item = data.item as LinkedItem;
  const theme = useTheme();
  const store = useCreativeCanvasStoreApi();
  const editing = useCreativeCanvas((state) => state.editingId === id);
  const [liveTitle, setLiveTitle] = useState(item.title ?? KIND_LABELS[item.kind]);
  const [renaming, setRenaming] = useState(false);

  const onResizeStart = useCallback(() => store.getState().checkpoint(), [store]);
  const onDoneEditing = useCallback(() => store.getState().setEditing(null), [store]);
  const handleTitle = useCallback((next: string) => {
    setLiveTitle((current) => (current === next ? current : next));
  }, []);
  const handleRename = useCallback(
    (next: string) => {
      const trimmed = next.trim();
      if (!trimmed || trimmed === liveTitle) {
        return;
      }
      setLiveTitle(trimmed);
      store.getState().updateItem(id, { title: trimmed } as Partial<CanvasItem>, false);
      void renameLinkedResource(item, trimmed).catch((error: unknown) => {
        console.error("Failed to rename linked resource:", error);
      });
    },
    [id, item, liveTitle, store]
  );

  const picked = item.status === "picked";
  const setAside = item.status === "set_aside";

  const body = (): React.ReactElement => {
    switch (item.kind) {
      case "sketch":
        return <LinkedSketchBody item={item} onTitle={handleTitle} />;
      case "timeline":
        return <LinkedTimelineBody item={item} onTitle={handleTitle} />;
      case "storyboard":
      case "shot":
        return <LinkedStoryboardBody item={item} onTitle={handleTitle} />;
      case "script":
        return (
          <LinkedScriptBody
            item={item}
            editing={editing}
            onDoneEditing={onDoneEditing}
            onTitle={handleTitle}
          />
        );
      case "workflow":
        return <LinkedWorkflowBody item={item} onTitle={handleTitle} />;
      case "asset":
      case "document":
      case "entity":
        return (
          <LinkedAssetBody
            item={item}
            editing={editing}
            onDoneEditing={onDoneEditing}
            onTitle={handleTitle}
          />
        );
    }
  };

  return (
    <Box sx={{ position: "relative", width: "100%", height: "100%" }}>
      <NodeResizer
        isVisible={selected}
        minWidth={120}
        minHeight={80}
        onResizeStart={onResizeStart}
        lineStyle={{ borderColor: theme.vars.palette.primary.main }}
        handleStyle={RESIZE_HANDLE_STYLE}
      />
      <Handle type="source" position={Position.Top} style={hiddenHandleSx} isConnectable={false} />
      <Handle type="target" position={Position.Top} style={hiddenHandleSx} isConnectable={false} />

      <Box
        sx={{
          width: "100%",
          height: "100%",
          overflow: "hidden",
          borderRadius: BORDER_RADIUS.md,
          outline: picked ? `3px solid ${theme.vars.palette.success.main}` : "none",
          outlineOffset: 3,
          opacity: setAside ? 0.32 : 1,
          filter: setAside ? "grayscale(0.9)" : "none",
          transition: MOTION.all,
          ...reducedMotion({ transition: MOTION.none })
        }}
      >
        {body()}
      </Box>

      {/* Live link badge (hidden while editing inline so Save/Cancel stay clear) */}
      {!editing && (
      <FlexRow
        sx={{
          position: "absolute",
          top: SPACING.sm,
          right: SPACING.sm,
          alignItems: "center",
          gap: SPACING.micro,
          px: SPACING.sm,
          py: SPACING.micro,
          borderRadius: BORDER_RADIUS.pill,
          bgcolor: `rgb(${theme.vars.palette.background.defaultChannel} / 0.78)`,
          color: theme.vars.palette.text.secondary,
          pointerEvents: selected ? "auto" : "none"
        }}
      >
        <LinkIcon sx={{ fontSize: 12 }} />
        <Text size="smaller" color="inherit">
          {KIND_LABELS[item.kind]}
        </Text>
        {selected && (
          <ToolbarIconButton
            icon={<OpenInNewIcon />}
            tooltip="Open in tab"
            size="small"
            nodrag
            onClick={(event) => {
              event.stopPropagation();
              openLinkedItemInTab(item);
            }}
          />
        )}
      </FlexRow>
      )}

      {(picked || setAside) && (
        <Box
          sx={{
            position: "absolute",
            top: SPACING.sm,
            left: SPACING.sm,
            px: SPACING.sm,
            py: SPACING.micro,
            borderRadius: BORDER_RADIUS.pill,
            bgcolor: picked ? theme.vars.palette.success.main : theme.vars.palette.background.paper,
            color: picked ? theme.vars.palette.success.contrastText : theme.vars.palette.text.primary
          }}
        >
          <Text size="smaller" weight={600} color="inherit">
            {picked ? "Picked" : "Set aside"}
          </Text>
        </Box>
      )}

      <FlexColumn
        className="nodrag nopan"
        sx={{
          position: "absolute",
          top: "100%",
          left: 0,
          right: 0,
          pt: SPACING.sm,
          gap: SPACING.micro,
          opacity: setAside ? 0.5 : 1
        }}
      >
        <InlineEditableText
          value={liveTitle}
          editing={renaming}
          onEditingChange={setRenaming}
          onCommit={handleRename}
          ariaLabel={`Rename ${KIND_LABELS[item.kind]}`}
          stopPropagation
        />
        {item.reason && (
          <Text size="small" color={theme.vars.palette.success.main} lineClamp={2}>
            {`Why: ${item.reason}`}
          </Text>
        )}
      </FlexColumn>
    </Box>
  );
};

export const LinkedNodeView = memo(LinkedNodeViewInner);
