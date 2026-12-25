/**
 * Live-linked NodeTool assets and documents on the creative canvas.
 *
 * Each card subscribes to its live tRPC / asset query rather than copying
 * bytes, so edits in another workspace tab or by an agent appear here live.
 * Double-clicking (or choosing "Open in tab") opens the source document.
 */

import React, { Suspense, lazy, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Handle, NodeResizer, Position, type NodeProps } from "@xyflow/react";
import { useTheme } from "@mui/material/styles";
import AddIcon from "@mui/icons-material/AddOutlined";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import LinkIcon from "@mui/icons-material/Link";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import CheckIcon from "@mui/icons-material/Check";
import CloseIcon from "@mui/icons-material/CloseOutlined";
import type { Shot } from "@nodetool-ai/protocol";
import { embedKindFromContentType } from "@nodetool-ai/protocol";
import type {
  ScriptDocumentSchema,
  ScriptSection
} from "@nodetool-ai/protocol/api-schemas/scripts.js";

import { useCreativeCanvas, useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import type { CanvasNode } from "./CanvasNodes";
import { newId } from "./layout";
import {
  buildUpdatedScriptDocument,
  renameLinkedResource,
  saveLinkedDocumentText,
  saveLinkedScriptDocument,
  type DraftScriptSection,
  type SavedScriptResponse
} from "./linkedEdits";
import type { CanvasItem, LinkedItem } from "./types";
import { trpc, type RouterOutputs } from "../../trpc/client";
import { queryClient } from "../../queryClient";
import { useResolvedMedia } from "../../hooks/useResolvedMediaUri";
import { assetLocator } from "../../utils/mediaRef";
import { isTextAsset } from "../../utils/assetLanguage";
import { getErrorMessage } from "../../utils/errorHandling";
import { useNotificationStore } from "../../stores/NotificationStore";
import { useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import { assetTabType } from "../workspace/assetTabType";
import {
  resolveSketchDocument,
  resolveTimelineSequence
} from "../node/outputValueResolvers";
import LazyModel3DViewer from "../asset_viewer/LazyModel3DViewer";
import ErrorBanner from "../support/ErrorBanner";
import {
  AudioPlayback,
  BORDER_RADIUS,
  Box,
  Caption,
  EditorButton,
  FlexColumn,
  FlexRow,
  ICON_SIZE,
  InlineEditableText,
  LoadingSpinner,
  MOTION,
  ResponsiveImage,
  SPACING,
  Text,
  TextInput,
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

type TextLoadState = "loading" | "loaded" | "error";

const LiveTextDocumentBody = ({
  assetId,
  url,
  urlPending,
  assetLoading,
  assetError,
  assetUpdatedAt,
  revisionKey,
  onRetryAsset,
  title,
  editing,
  onDoneEditing
}: {
  assetId: string;
  url: string | undefined;
  urlPending: boolean;
  assetLoading: boolean;
  assetError: string | null;
  assetUpdatedAt: string | undefined;
  revisionKey: string | undefined;
  onRetryAsset: () => void;
  title: string;
  editing: boolean;
  onDoneEditing: () => void;
}): React.ReactElement => {
  const theme = useTheme();
  const [loadState, setLoadState] = useState<TextLoadState>("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [content, setContent] = useState<string | null>(null);
  const [loadedRevision, setLoadedRevision] = useState<string | undefined>(undefined);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const contentRef = useRef<string | null>(null);
  contentRef.current = content;
  const wasEditingRef = useRef(false);
  const editBaseRevisionRef = useRef<string | undefined>(undefined);
  const localSavedRef = useRef<{ fromRevision: string | undefined } | null>(null);

  useEffect(() => {
    if (assetError) {
      if (contentRef.current === null) {
        setLoadState("error");
        setLoadError(assetError);
      }
      return;
    }
    if (!url) {
      if (!urlPending && !assetLoading) {
        if (contentRef.current === null) {
          setLoadState("error");
          setLoadError("Could not load document.");
        }
      } else if (contentRef.current === null) {
        setLoadState("loading");
      }
      return;
    }

    let cancelled = false;
    if (contentRef.current === null) {
      setLoadState("loading");
      setLoadError(null);
    }
    const sep = url.includes("?") ? "&" : "?";
    const fetchUrl = revisionKey ? `${url}${sep}v=${encodeURIComponent(revisionKey)}` : url;
    const fetchedRevision = assetUpdatedAt;

    fetch(fetchUrl)
      .then((res) => (res.ok ? res.text() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((text) => {
        if (cancelled) {
          return;
        }
        if (
          localSavedRef.current &&
          localSavedRef.current.fromRevision === fetchedRevision
        ) {
          return;
        }
        localSavedRef.current = null;
        setContent(text);
        setLoadedRevision(fetchedRevision);
        setLoadState("loaded");
        setLoadError(null);
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        if (contentRef.current === null) {
          setLoadState("error");
          setLoadError(getErrorMessage(error, "Could not load document."));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [url, urlPending, assetLoading, assetError, assetUpdatedAt, revisionKey, retryNonce]);

  const canEdit = loadState === "loaded" && content !== null;
  const isEditing = editing && canEdit;

  useEffect(() => {
    if (editing && loadState === "error") {
      onDoneEditing();
    }
  }, [editing, loadState, onDoneEditing]);

  useEffect(() => {
    if (isEditing && !wasEditingRef.current) {
      setDraft(content ?? "");
      editBaseRevisionRef.current = loadedRevision;
      setSaveError(null);
    }
    wasEditingRef.current = isEditing;
  }, [isEditing, content, loadedRevision]);

  const handleRetryLoad = useCallback(() => {
    setLoadState("loading");
    setLoadError(null);
    onRetryAsset();
    void queryClient.invalidateQueries({ queryKey: ["asset", assetId] });
    setRetryNonce((count) => count + 1);
  }, [assetId, onRetryAsset]);

  const handleSave = useCallback(async () => {
    if (!canEdit || saving) {
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const nextUpdatedAt = await saveLinkedDocumentText(
        assetId,
        draft,
        editBaseRevisionRef.current
      );
      localSavedRef.current = { fromRevision: assetUpdatedAt };
      setContent(draft);
      if (nextUpdatedAt) {
        setLoadedRevision(nextUpdatedAt);
        editBaseRevisionRef.current = nextUpdatedAt;
      }
      onDoneEditing();
    } catch (error) {
      console.error("Failed to save linked document:", error);
      setSaveError(getErrorMessage(error, "Could not save document"));
    } finally {
      setSaving(false);
    }
  }, [assetId, assetUpdatedAt, canEdit, draft, onDoneEditing, saving]);

  return (
    <FlexColumn
      sx={{
        width: "100%",
        height: "100%",
        p: SPACING.lg,
        gap: SPACING.sm,
        bgcolor: theme.vars.palette.background.paper,
        border: `1px solid ${isEditing ? theme.vars.palette.primary.main : theme.vars.palette.divider}`,
        borderRadius: BORDER_RADIUS.md,
        overflow: "hidden",
        boxSizing: "border-box"
      }}
    >
      <FlexRow sx={{ alignItems: "center", justifyContent: "space-between", gap: SPACING.sm }}>
        <Text size="normal" weight={600} lineClamp={1}>
          {title}
        </Text>
        {isEditing && (
          <FlexRow className="nodrag nopan" sx={{ gap: SPACING.xs }}>
            <ToolbarIconButton
              icon={<CheckIcon />}
              tooltip="Save document"
              shortcut={["Mod", "S"]}
              size="small"
              variant="primary"
              disabled={!canEdit || saving}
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
      {saveError && (
        <Box className="nodrag nopan">
          <ErrorBanner
            compact
            report={{
              source: "operation-failure",
              summary: "Failed to save linked document",
              errorText: saveError
            }}
            onDismiss={() => setSaveError(null)}
          >
            {saveError}
          </ErrorBanner>
        </Box>
      )}
      {loadState === "error" && loadError ? (
        <Box className="nodrag nopan">
          <ErrorBanner
            compact
            report={{
              source: "operation-failure",
              summary: "Failed to load linked document",
              errorText: loadError
            }}
            onRetry={(event) => {
              event.stopPropagation();
              handleRetryLoad();
            }}
          >
            {loadError}
          </ErrorBanner>
        </Box>
      ) : isEditing ? (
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
      ) : loadState === "loading" || content === null ? (
        <FlexRow sx={{ alignItems: "center", justifyContent: "center", flex: 1 }}>
          <LoadingSpinner size="small" />
        </FlexRow>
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
          {content.slice(0, 1200) || "(Empty document)"}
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
  const {
    data: asset,
    isLoading: assetLoading,
    isError: assetIsError,
    error: assetQueryError,
    refetch: refetchAsset
  } = trpc.assets.get.useQuery({ id: item.refId }, { staleTime: 10_000 });
  const locator = assetLocator(item.refId);
  const resolved = useResolvedMedia(locator);

  const liveTitle = asset?.name || item.title || "Asset";
  const contentType = asset?.content_type ?? resolved.contentType ?? item.contentType ?? "";
  const assetUpdatedAt = asset?.updated_at ?? undefined;
  const revisionKey = asset?.updated_at ?? asset?.created_at ?? undefined;
  const assetError = assetIsError
    ? getErrorMessage(assetQueryError, "Could not load document.")
    : null;
  const handleRetryAsset = useCallback(() => {
    void refetchAsset();
  }, [refetchAsset]);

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
        urlPending={resolved.pending}
        assetLoading={assetLoading}
        assetError={assetError}
        assetUpdatedAt={assetUpdatedAt}
        revisionKey={revisionKey}
        onRetryAsset={handleRetryAsset}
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

const toDraftSections = (
  sections: readonly ScriptSection[]
): DraftScriptSection[] => {
  if (sections.length === 0) {
    return [
      {
        id: newId(),
        lines: [{ id: newId(), speakerId: null, text: "" }]
      }
    ];
  }
  return sections.map((section) => {
    const draftSection: DraftScriptSection = {
      id: section.id,
      lines: (section.lines ?? []).map((line) => ({
        id: line.id,
        speakerId: line.speakerId ?? null,
        text: line.text ?? ""
      }))
    };
    if (section.title !== undefined) {
      draftSection.title = section.title;
    }
    return draftSection;
  });
};

type CachedScript = RouterOutputs["scripts"]["get"];

const mergeSavedScript = (
  current: CachedScript,
  nextDocument: ScriptDocumentSchema,
  updated?: SavedScriptResponse
): CachedScript => {
  if (!updated) {
    return {
      ...current,
      document: nextDocument
    };
  }
  const { replayed: _replayed, ...rest } = updated;
  return {
    ...current,
    ...rest,
    document: rest.document ?? nextDocument,
    updatedAt: rest.updatedAt ?? current.updatedAt
  };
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
  const utils = trpc.useUtils();
  const {
    data: script,
    isLoading,
    isError,
    error: queryError,
    refetch
  } = trpc.scripts.get.useQuery({ id: item.refId }, { staleTime: 5_000 });
  const sections = useMemo(
    () => script?.document.sections ?? [],
    [script?.document.sections]
  );
  const speakerNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const speaker of script?.document.cast ?? []) {
      if (speaker.name) {
        map.set(speaker.id, speaker.name);
      }
    }
    return map;
  }, [script?.document.cast]);
  const previewRows = useMemo(() => {
    const rows: Array<{ id: string; sectionTitle?: string; speaker?: string; text: string }> = [];
    for (const section of sections) {
      for (let i = 0; i < section.lines.length; i += 1) {
        const line = section.lines[i];
        rows.push({
          id: line.id,
          sectionTitle: i === 0 ? section.title : undefined,
          speaker: line.speakerId ? speakerNameById.get(line.speakerId) : undefined,
          text: line.text ?? ""
        });
      }
    }
    return rows;
  }, [sections, speakerNameById]);

  const [draftSections, setDraftSections] = useState<DraftScriptSection[]>([]);
  const [loadedRevision, setLoadedRevision] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const wasEditingRef = useRef(false);
  const editBaseRevisionRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (script?.name) {
      onTitle(script.name);
    }
  }, [script?.name, onTitle]);

  useEffect(() => {
    if (script?.updatedAt) {
      setLoadedRevision(script.updatedAt);
    }
  }, [script?.updatedAt]);

  const hasLoadError = isError && !script;
  const canEdit = !isLoading && !hasLoadError && Boolean(script);
  const isEditing = editing && canEdit;

  useEffect(() => {
    if (editing && hasLoadError) {
      onDoneEditing();
    }
  }, [editing, hasLoadError, onDoneEditing]);

  useEffect(() => {
    if (isEditing && !wasEditingRef.current) {
      setDraftSections(toDraftSections(sections));
      editBaseRevisionRef.current = loadedRevision ?? script?.updatedAt;
      setSaveError(null);
    }
    wasEditingRef.current = isEditing;
  }, [isEditing, loadedRevision, script?.updatedAt, sections]);

  const handleLineTextChange = useCallback(
    (sectionId: string, lineId: string, text: string) => {
      setDraftSections((prev) =>
        prev.map((section) =>
          section.id === sectionId
            ? {
                ...section,
                lines: section.lines.map((line) =>
                  line.id === lineId ? { ...line, text } : line
                )
              }
            : section
        )
      );
    },
    []
  );

  const handleInsertLineAfter = useCallback(
    (sectionId: string, afterLineId: string) => {
      setDraftSections((prev) =>
        prev.map((section) => {
          if (section.id !== sectionId) {
            return section;
          }
          const idx = section.lines.findIndex((line) => line.id === afterLineId);
          if (idx < 0) {
            return section;
          }
          const nextLines = [...section.lines];
          nextLines.splice(idx + 1, 0, {
            id: newId(),
            speakerId: null,
            text: ""
          });
          return { ...section, lines: nextLines };
        })
      );
    },
    []
  );

  const handleAppendLine = useCallback((sectionId: string) => {
    setDraftSections((prev) =>
      prev.map((section) =>
        section.id === sectionId
          ? {
              ...section,
              lines: [
                ...section.lines,
                { id: newId(), speakerId: null, text: "" }
              ]
            }
          : section
      )
    );
  }, []);

  const handleRemoveLine = useCallback((sectionId: string, lineId: string) => {
    setDraftSections((prev) =>
      prev.map((section) =>
        section.id === sectionId
          ? {
              ...section,
              lines: section.lines.filter((line) => line.id !== lineId)
            }
          : section
      )
    );
  }, []);

  const handleSave = useCallback(async () => {
    if (!canEdit || !script || saving) {
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const nextDocument = buildUpdatedScriptDocument(
        script.document,
        draftSections
      );
      const updated = await saveLinkedScriptDocument(
        item.refId,
        nextDocument,
        editBaseRevisionRef.current
      );
      const nextScript = mergeSavedScript(script, nextDocument, updated);
      utils.scripts.get.setData({ id: item.refId }, nextScript);
      if (nextScript.updatedAt) {
        setLoadedRevision(nextScript.updatedAt);
        editBaseRevisionRef.current = nextScript.updatedAt;
      }
      onDoneEditing();
    } catch (error) {
      console.error("Failed to save linked script:", error);
      setSaveError(getErrorMessage(error, "Could not save script"));
    } finally {
      setSaving(false);
    }
  }, [canEdit, draftSections, item.refId, onDoneEditing, saving, script, utils]);

  const loadErrorMessage = hasLoadError
    ? getErrorMessage(queryError, "Could not load script.")
    : null;

  return (
    <FlexColumn
      sx={{
        width: "100%",
        height: "100%",
        p: SPACING.lg,
        gap: SPACING.sm,
        bgcolor: theme.vars.palette.background.paper,
        border: `1px solid ${isEditing ? theme.vars.palette.primary.main : theme.vars.palette.divider}`,
        borderRadius: BORDER_RADIUS.md,
        overflow: "hidden",
        boxSizing: "border-box"
      }}
    >
      <FlexRow sx={{ alignItems: "center", justifyContent: "space-between", gap: SPACING.sm }}>
        <Text size="normal" weight={600} lineClamp={1}>
          {script?.name || item.title || "Script"}
        </Text>
        {isEditing ? (
          <FlexRow className="nodrag nopan" sx={{ gap: SPACING.xs }}>
            <ToolbarIconButton
              icon={<CheckIcon />}
              tooltip="Save script"
              shortcut={["Mod", "S"]}
              size="small"
              variant="primary"
              disabled={!canEdit || saving}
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
          <Caption color="secondary">{`${previewRows.length} line${previewRows.length === 1 ? "" : "s"}`}</Caption>
        )}
      </FlexRow>
      {saveError && (
        <Box className="nodrag nopan">
          <ErrorBanner
            compact
            report={{
              source: "operation-failure",
              summary: "Failed to save linked script",
              errorText: saveError
            }}
            onDismiss={() => setSaveError(null)}
          >
            {saveError}
          </ErrorBanner>
        </Box>
      )}
      {isLoading ? (
        <LoadingSpinner size="small" />
      ) : loadErrorMessage ? (
        <Box className="nodrag nopan">
          <ErrorBanner
            compact
            report={{
              source: "operation-failure",
              summary: "Failed to load linked script",
              errorText: loadErrorMessage
            }}
            onRetry={(event) => {
              event.stopPropagation();
              void refetch();
            }}
          >
            {loadErrorMessage}
          </ErrorBanner>
        </Box>
      ) : isEditing ? (
        <FlexColumn
          className="nodrag nopan nowheel"
          sx={{ gap: SPACING.sm, overflowY: "auto", flex: 1, minHeight: 0 }}
        >
          {draftSections.map((section, sectionIdx) => {
            const lineOffset = draftSections
              .slice(0, sectionIdx)
              .reduce((sum, prev) => sum + prev.lines.length, 0);
            return (
            <FlexColumn key={section.id} sx={{ gap: SPACING.xs }}>
              {section.title && (
                <Caption color="secondary" size="small">
                  {section.title}
                </Caption>
              )}
              {section.lines.map((line, lineIdx) => {
                const lineNumber = lineOffset + lineIdx + 1;
                const speakerName = line.speakerId
                  ? speakerNameById.get(line.speakerId)
                  : undefined;
                return (
                  <FlexRow key={line.id} sx={{ alignItems: "center", gap: SPACING.xs }}>
                    {speakerName && (
                      <Caption color="secondary" sx={{ flexShrink: 0 }}>
                        {`${speakerName}:`}
                      </Caption>
                    )}
                    <TextInput
                      size="small"
                      value={line.text}
                      autoFocus={sectionIdx === 0 && lineIdx === 0}
                      placeholder="Write a line…"
                      inputProps={{
                        "aria-label": speakerName
                          ? `${speakerName} line ${lineNumber}`
                          : `Script line ${lineNumber}`
                      }}
                      onChange={(event) =>
                        handleLineTextChange(section.id, line.id, event.target.value)
                      }
                      onKeyDown={(event: React.KeyboardEvent) => {
                        event.stopPropagation();
                        if (event.key === "Escape") {
                          onDoneEditing();
                        } else if (
                          (event.metaKey || event.ctrlKey) &&
                          event.key.toLowerCase() === "s"
                        ) {
                          event.preventDefault();
                          void handleSave();
                        } else if (event.key === "Enter" && !event.shiftKey) {
                          event.preventDefault();
                          handleInsertLineAfter(section.id, line.id);
                        }
                      }}
                    />
                    <ToolbarIconButton
                      icon={<DeleteOutlineIcon />}
                      tooltip="Remove line"
                      size="small"
                      onClick={() => handleRemoveLine(section.id, line.id)}
                    />
                  </FlexRow>
                );
              })}
              <FlexRow>
                <EditorButton
                  size="small"
                  variant="text"
                  startIcon={<AddIcon />}
                  onClick={() => handleAppendLine(section.id)}
                >
                  Add line
                </EditorButton>
              </FlexRow>
            </FlexColumn>
            );
          })}
        </FlexColumn>
      ) : previewRows.length === 0 ? (
        <Caption color="secondary">(Empty script)</Caption>
      ) : (
        <FlexColumn sx={{ gap: SPACING.xs, overflow: "hidden", flex: 1 }}>
          {previewRows.slice(0, 6).map((row) => (
            <React.Fragment key={row.id}>
              {row.sectionTitle && sections.length > 1 && (
                <Caption color="secondary" size="small">
                  {row.sectionTitle}
                </Caption>
              )}
              <Text size="small" color="secondary" lineClamp={2}>
                {row.speaker ? `${row.speaker}: ${row.text}` : row.text}
              </Text>
            </React.Fragment>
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
      const previousTitle = liveTitle;
      const previousItemTitle = item.title;
      setLiveTitle(trimmed);
      store.getState().updateItem(id, { title: trimmed } as Partial<CanvasItem>, false);
      void renameLinkedResource(item, trimmed).catch((error: unknown) => {
        console.error("Failed to rename linked resource:", error);
        setLiveTitle((current) => (current === trimmed ? previousTitle : current));
        const latest = store.getState().itemsById[id];
        if (latest?.type === "linked" && latest.title === trimmed) {
          store
            .getState()
            .updateItem(id, { title: previousItemTitle } as Partial<CanvasItem>, false);
        }
        useNotificationStore.getState().addNotification({
          type: "error",
          alert: true,
          dismissable: true,
          content: `Failed to rename ${KIND_LABELS[item.kind].toLowerCase()}: ${getErrorMessage(error, "Unknown error")}`
        });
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
        <LinkIcon sx={{ fontSize: ICON_SIZE.xs }} />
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
