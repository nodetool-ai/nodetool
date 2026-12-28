/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import { useMediaQuery } from "@mui/material";

import { useAssetById } from "../../serverState/useAssetById";
import { trpcClient } from "../../trpc/client";
import { useAssetStore } from "../../stores/AssetStore";
import { useDocumentDraftStore } from "../../stores/DocumentDraftStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import { normalizeAssetUrls } from "../../utils/normalizeAsset";
import { getErrorMessage } from "../../utils/errorHandling";
import {
  useWorkspaceTabsStore,
  type WorkspaceTab,
  type WorkspaceTabMode
} from "../../stores/WorkspaceTabsStore";
import ErrorBanner from "../support/ErrorBanner";
import {
  AlertBanner,
  Button,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  ResizableDock,
  SaveStatus,
  SPACING,
  UndoRedoButtons,
  EmptyState,
  AssistantToggle
} from "../ui_primitives";
import MonacoPane from "./MonacoPane";
import SvgPreview from "./SvgPreview";
import AssetAgentPanel from "./AssetAgentPanel";
import { setSvgAgentHandler, type SvgSnapshot } from "./svgAgentBridge";
import {
  WithDocumentBar,
  explicitSaveStatus,
  useMonacoHistory } from "./documentBarParts";
import { useDebouncedAutosave } from "./useDebouncedAutosave";

const SVG_CONTENT_TYPE = "image/svg+xml";

const isSvgConflictError = (error: unknown): boolean => {
  if (typeof error === "object" && error !== null && "data" in error) {
    const data = (error as { data?: { code?: unknown; apiCode?: unknown } })
      .data;
    if (data?.code === "CONFLICT" || data?.apiCode === "ALREADY_EXISTS") {
      return true;
    }
  }
  return /modified since last read|modified concurrently|optimistic concurrency conflict/i.test(
    getErrorMessage(error, "")
  );
};

const svgCopyFileName = (name: string | undefined): string => {
  const base = (name || "image.svg").trim() || "image.svg";
  if (/\.svg$/i.test(base)) {
    return `${base.slice(0, -4)} (Copy).svg`;
  }
  return `${base} (Copy).svg`;
};

interface SvgSurfaceProps {
  refId: string;
  mode: WorkspaceTabMode;
  /**
   * Part of the surface contract. Unused: nothing here drives a singleton
   * store, so an inactive tab can stay mounted with its editor live.
   */
  active: boolean;
  /** The workspace tab, whose document bar tops the surface. */
  tab: WorkspaceTab;
}

const svgAssetKey = (id: string) => ["svgAsset", id] as const;

const ASSISTANT_WIDTH = 340;

const styles = (theme: Theme) =>
  css({
    width: "100%",
    height: "100%",
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    backgroundColor: theme.vars.palette.background.default,
    ".panes": {
      flex: 1,
      minHeight: 0,
      display: "flex"
    },
    ".source-pane": {
      flex: "1 1 50%",
      minWidth: 0,
      position: "relative",
      borderRight: `1px solid ${theme.vars.palette.divider}`
    },
    ".preview-pane": {
      flex: "1 1 50%",
      minWidth: 0
    }
  });

/**
 * The document surface for an SVG asset tab. `refId` is an Asset id.
 *
 * An SVG is a picture and a text file at once, which is why it has a surface of
 * its own rather than sharing the image tab: view mode paints the vector, edit
 * mode puts the markup in Monaco beside a live preview of what the unsaved text
 * renders to. Edits save themselves a moment after typing stops (Cmd/Ctrl+S
 * saves at once). In edit mode the document bar carries the save status,
 * Undo/Redo of the markup and the assistant toggle. The assistant edits the same draft through the `ui_svg_*`
 * tools, which this surface serves while it is in edit mode.
 */
const SvgSurface = ({ refId, mode, tab }: SvgSurfaceProps) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const surfaceStyles = useMemo(() => styles(theme), [theme]);
  const queryClient = useQueryClient();
  const { data: asset, isLoading, error, refetch: refetchAsset } = useAssetById(refId);
  const setTabTitle = useWorkspaceTabsStore((state) => state.setTitle);
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );

  const history = useMonacoHistory();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const [assistantOpen, setAssistantOpen] = useState(true);
  const [content, setContent] = useState<string | null>(null);
  const [savedContent, setSavedContent] = useState<string | null>(null);
  const [conflicted, setConflicted] = useState(false);
  const [copying, setCopying] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  // The agent tools and serialized saves read/write between renders, so they go through refs.
  const contentRef = useRef(content);
  contentRef.current = content;
  const savedContentRef = useRef(savedContent);
  savedContentRef.current = savedContent;
  const baselineUpdatedAtRef = useRef<string | null>(null);
  const isSavingRef = useRef(false);

  const handleContentChange = useCallback((next: string) => {
    contentRef.current = next;
    setContent(next);
  }, []);

  useEffect(() => {
    if (!asset) return;
    setTabTitle(refId, "svg", asset.name || t("i18n-next51.svg.untitled"));
  }, [asset, refId, setTabTitle, t]);

  const getUrl = asset?.get_url ?? undefined;
  const assetUpdatedAt = asset?.updated_at ?? null;
  const currentSvgQueryKey = useMemo(
    () => [...svgAssetKey(refId), assetUpdatedAt, reloadNonce] as const,
    [refId, assetUpdatedAt, reloadNonce]
  );
  const {
    data: loadedSvg,
    isLoading: markupLoading,
    error: markupError
  } = useQuery({
    queryKey: currentSvgQueryKey,
    enabled: !!getUrl,
    queryFn: async () => {
      if (!getUrl) throw new Error("SVG asset has no download URL");
      const response = await fetch(getUrl);
      if (!response.ok) {
        throw new Error(`Failed to load SVG: ${response.status}`);
      }
      const markup = await response.text();
      return { markup, updatedAt: assetUpdatedAt };
    }
  });

  useEffect(() => {
    if (loadedSvg === undefined) return;
    if (contentRef.current === null || savedContentRef.current === null) {
      contentRef.current = loadedSvg.markup;
      savedContentRef.current = loadedSvg.markup;
      baselineUpdatedAtRef.current = loadedSvg.updatedAt;
      setContent(loadedSvg.markup);
      setSavedContent(loadedSvg.markup);
      setConflicted(false);
      return;
    }
    const revisionChanged =
      loadedSvg.updatedAt !== null &&
      loadedSvg.updatedAt !== baselineUpdatedAtRef.current;
    const markupChanged = loadedSvg.markup !== savedContentRef.current;
    if (!revisionChanged && !markupChanged) {
      return;
    }
    if (contentRef.current === savedContentRef.current && !isSavingRef.current) {
      contentRef.current = loadedSvg.markup;
      savedContentRef.current = loadedSvg.markup;
      baselineUpdatedAtRef.current = loadedSvg.updatedAt;
      setContent(loadedSvg.markup);
      setSavedContent(loadedSvg.markup);
      setConflicted(false);
    } else if (!isSavingRef.current) {
      setConflicted(true);
    }
  }, [loadedSvg]);

  // Re-derive when the tab is pointed at a different asset.
  const previousRef = useRef(refId);
  useEffect(() => {
    if (previousRef.current === refId) return;
    previousRef.current = refId;
    contentRef.current = null;
    savedContentRef.current = null;
    baselineUpdatedAtRef.current = null;
    setContent(null);
    setSavedContent(null);
    setConflicted(false);
  }, [refId]);

  const saveMutation = useMutation({
    mutationFn: async (markup: string) => {
      const payload: Parameters<typeof trpcClient.assets.update.mutate>[0] = {
        id: refId,
        name: asset?.name,
        parent_id: asset?.parent_id ?? undefined,
        content_type: asset?.content_type ?? SVG_CONTENT_TYPE,
        data: markup
      };
      if (baselineUpdatedAtRef.current) {
        payload.expected_updated_at = baselineUpdatedAtRef.current;
      }
      const updated = await trpcClient.assets.update.mutate(payload);
      return { updated, markup };
    },
    onSuccess: ({ updated, markup }) => {
      const nextUpdatedAt = updated?.updated_at ?? baselineUpdatedAtRef.current;
      baselineUpdatedAtRef.current = nextUpdatedAt;
      savedContentRef.current = markup;
      setSavedContent(markup);
      setConflicted(false);
      if (updated) {
        const assetStore = useAssetStore.getState();
        if (typeof assetStore.add === "function") {
          assetStore.add(normalizeAssetUrls(updated));
        }
      }
      queryClient.setQueryData(
        [...svgAssetKey(refId), nextUpdatedAt, reloadNonce],
        { markup, updatedAt: nextUpdatedAt }
      );
    },
    onError: (saveError) => {
      if (isSvgConflictError(saveError)) {
        setConflicted(true);
        addNotification({
          type: "warning",
          alert: true,
          content:
            "This SVG changed in another session. Save as a copy or reload the latest version.",
          dismissable: true
        });
        return;
      }
      addNotification({
        type: "error",
        alert: true,
        content: `Failed to save SVG: ${saveError.message}`,
        dismissable: false
      });
    }
  });

  const isDirty = content !== null && content !== savedContent;
  const isSaving = saveMutation.isPending;
  isSavingRef.current = isSaving;

  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;
  const conflictedRef = useRef(conflicted);
  conflictedRef.current = conflicted;
  useEffect(() => {
    const drafts = useDocumentDraftStore.getState();
    drafts.setDirty(tab.id, isDirty || conflicted);
    drafts.setSaving(tab.id, isSaving);
  }, [tab.id, isDirty, isSaving, conflicted]);

  useEffect(() => {
    return () => {
      const drafts = useDocumentDraftStore.getState();
      if ((!isDirtyRef.current && !isSavingRef.current) || conflictedRef.current) {
        drafts.setDirty(tab.id, false);
        drafts.setSaving(tab.id, false);
      }
    };
  }, [tab.id]);

  const persistMarkup = useCallback(
    (markup: string | null) => {
      if (markup === null || markup === savedContentRef.current || conflictedRef.current) {
        return;
      }
      return saveMutation.mutateAsync(markup);
    },
    [saveMutation]
  );

  const { saveNow } = useDebouncedAutosave({
    value: content,
    enabled: mode === "edit" && content !== null,
    dirty: isDirty,
    saving: isSaving,
    failed: saveMutation.isError,
    blocked: conflicted,
    tabId: tab.id,
    save: persistMarkup
  });

  const handleSave = useCallback(() => {
    if (content === null || content === savedContent || isSaving || conflicted) {
      return;
    }
    saveNow();
  }, [content, savedContent, isSaving, conflicted, saveNow]);

  const handleReloadLatest = useCallback(() => {
    contentRef.current = null;
    savedContentRef.current = null;
    baselineUpdatedAtRef.current = null;
    setContent(null);
    setSavedContent(null);
    setConflicted(false);
    saveMutation.reset();
    void refetchAsset?.();
    setReloadNonce((count) => count + 1);
  }, [refetchAsset, saveMutation]);

  const handleSaveCopy = useCallback(async () => {
    const markup = contentRef.current;
    if (markup === null) {
      return;
    }
    setCopying(true);
    try {
      const file = new File([markup], svgCopyFileName(asset?.name), {
        type: asset?.content_type ?? SVG_CONTENT_TYPE
      });
      const created = await useAssetStore
        .getState()
        .createAsset(
          file,
          undefined,
          asset?.parent_id ?? undefined,
          undefined,
          undefined,
          tab.projectId
        );
      addNotification({
        type: "success",
        alert: true,
        content: `Saved your SVG changes as "${created.name}".`,
        dismissable: true
      });
    } catch (copyError) {
      addNotification({
        type: "error",
        alert: true,
        content: `Failed to save SVG copy: ${getErrorMessage(copyError, "Unknown error")}`,
        dismissable: true
      });
    } finally {
      setCopying(false);
    }
  }, [asset?.name, asset?.content_type, asset?.parent_id, tab.projectId, addNotification]);

  const saveAsync = saveMutation.mutateAsync;
  const assetName = asset?.name ?? "";
  const loaded = content !== null;
  useEffect(() => {
    if (mode !== "edit" || !loaded) return;
    const snapshot = (): SvgSnapshot => {
      const markup = contentRef.current ?? "";
      return {
        assetId: refId,
        name: assetName,
        markup,
        dirty: markup !== savedContentRef.current
      };
    };
    const handler = {
      getSnapshot: snapshot,
      setMarkup: (markup: string) => {
        contentRef.current = markup;
        setContent(markup);
        return snapshot();
      },
      save: async () => {
        const markup = contentRef.current;
        if (markup !== null && markup !== savedContentRef.current) {
          await saveAsync(markup);
          savedContentRef.current = markup;
        }
        return snapshot();
      }
    };
    setSvgAgentHandler(refId, handler);
    return () => setSvgAgentHandler(refId, null);
  }, [mode, loaded, refId, assetName, saveAsync]);

  const body = () => {
    if (isLoading) {
      return (
        <FlexColumn fullWidth fullHeight align="center" justify="center">
          <LoadingSpinner />
        </FlexColumn>
      );
    }

    if (error || !asset) {
      return (
        <FlexColumn fullWidth fullHeight align="center" justify="center">
          {error ? (
            <ErrorBanner
              report={{
                source: "operation-failure",
                summary: "SVG asset failed to load",
                errorText: error.message
              }}
            >
              {t("i18n-next51.svg.loadError")}
            </ErrorBanner>
          ) : (
            <EmptyState
              variant="no-data"
              title={t("i18n-next51.svg.notFound")}
              description={t("i18n-next51.svg.mayHaveBeenDeleted")}
            />
          )}
        </FlexColumn>
      );
    }

    if (markupError) {
      return (
        <FlexColumn fullWidth fullHeight align="center" justify="center">
          <ErrorBanner
            report={{
              source: "operation-failure",
              summary: "SVG content failed to load",
              errorText: markupError.message
            }}
          >
            {t("i18n-next51.svg.contentLoadError")}
          </ErrorBanner>
        </FlexColumn>
      );
    }

    if (markupLoading || content === null) {
      return (
        <FlexColumn fullWidth fullHeight align="center" justify="center">
          <LoadingSpinner />
        </FlexColumn>
      );
    }

    if (mode !== "edit") {
      return <SvgPreview markup={content} />;
    }

    return (
      <div css={surfaceStyles}>
        {conflicted && (
          <AlertBanner
            severity="warning"
            compact
            action={
              <FlexRow gap={SPACING.xs} align="center">
                <Button
                  size="small"
                  variant="outlined"
                  disabled={copying}
                  onClick={() => void handleSaveCopy()}
                >
                  {copying ? "Saving copy…" : "Save as copy"}
                </Button>
                <Button
                  size="small"
                  variant="contained"
                  onClick={handleReloadLatest}
                >
                  Reload latest
                </Button>
              </FlexRow>
            }
          >
            This SVG changed in another session. Autosave paused so neither set
            of edits is overwritten.
          </AlertBanner>
        )}
        <div className="panes">
          <div className="source-pane">
            <MonacoPane
              value={content}
              language="xml"
              onChange={handleContentChange}
              onSave={handleSave}
              onEditorMount={history.onEditorMount}
            />
          </div>
          <div className="preview-pane">
            <SvgPreview markup={content} />
          </div>
          {assistantOpen && !isMobile && (
            <ResizableDock
              storageKey="svg_assistant"
              defaultWidth={ASSISTANT_WIDTH}
              ariaLabel={t("i18n-next51.svg.resizeAssistant")}
            >
              <FlexColumn
                fullWidth
                sx={{ flex: 1, minHeight: 0, overflow: "hidden" }}
              >
                <AssetAgentPanel
                  type="svg"
                  assetId={refId}
                  title={asset.name}
                />
              </FlexColumn>
            </ResizableDock>
          )}
        </div>
      </div>
    );
  };

  const editing = mode === "edit" && content !== null;
  return (
    <WithDocumentBar
      tab={tab}
      status={
        editing ? (
          <SaveStatus
            state={explicitSaveStatus({
              saving: isSaving,
              dirty: isDirty,
              failed: saveMutation.isError
            })}
            onRetry={handleSave}
          />
        ) : undefined
      }
      view={
        editing && !isMobile ? (
          <AssistantToggle
            open={assistantOpen}
            onToggle={() => setAssistantOpen((open) => !open)}
          />
        ) : undefined
      }
      history={
        editing ? (
          <UndoRedoButtons
            canUndo={history.canUndo}
            canRedo={history.canRedo}
            onUndo={history.undo}
            onRedo={history.redo}
          />
        ) : undefined
      }
    >
      {body()}
    </WithDocumentBar>
  );
};

export default SvgSurface;
