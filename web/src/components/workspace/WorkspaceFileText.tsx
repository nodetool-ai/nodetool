/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";

import { trpcClient } from "../../trpc/client";
import { useNotificationStore } from "../../stores/NotificationStore";
import { useDocumentDraftStore } from "../../stores/DocumentDraftStore";
import { languageFromAsset } from "../../utils/assetLanguage";
import MarkdownRenderer from "../../utils/MarkdownRenderer";
import MonacoPane from "./MonacoPane";
import { CsvTableView } from "./CsvTableView";
import { buildWorkspaceFileRef, workspaceFileName } from "./workspaceFileRef";
import type { WorkspaceFileKind } from "./workspaceFileKind";
import {
  tabId as buildTabId,
  type WorkspaceTabMode
} from "../../stores/WorkspaceTabsStore";
import ErrorBanner from "../support/ErrorBanner";
import { useClipboard } from "../../hooks/browser/useClipboard";
import {
  AlertBanner,
  Button,
  DocumentBar,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  MenuItemPrimitive,
  ScrollArea,
  getSpacingPx,
  SPACING,
  SaveStatus,
  UndoRedoButtons
} from "../ui_primitives";
import type { DocumentBarRender } from "../ui_primitives";
import {
  DocumentMoreMenu,
  DocumentSaveButton,
  explicitSaveStatus,
  useMonacoHistory
} from "./documentBarParts";
import { useDebouncedAutosave } from "./useDebouncedAutosave";

interface WorkspaceFileTextProps {
  workspaceId: string;
  path: string;
  kind: WorkspaceFileKind;
  mode: WorkspaceTabMode;
  /** Owning workspace tab id for unsaved-document protection. */
  tabId?: string;
  /** Draws the document bar. Defaults to a bar titled with the file name. */
  documentBar?: DocumentBarRender;
}

class WorkspaceFileConflictError extends Error {
  readonly latestContent: string;
  readonly latestModifiedAt: string;
  readonly latestContentHash: string | null;

  constructor(
    latestContent: string,
    latestModifiedAt: string,
    latestContentHash: string | null = null
  ) {
    super("File was modified on disk since it was loaded");
    this.name = "WorkspaceFileConflictError";
    this.latestContent = latestContent;
    this.latestModifiedAt = latestModifiedAt;
    this.latestContentHash = latestContentHash;
  }
}

interface ExternalFileChange {
  content: string;
  modifiedAt: string;
  contentHash: string | null;
}

interface ConflictDetailsPayload {
  content?: unknown;
  modified_at?: unknown;
  content_hash?: unknown;
}

const extractWorkspaceFileConflict = (
  error: unknown
): {
  isConflict: boolean;
  content: string | null;
  modifiedAt: string;
  contentHash: string | null;
} | null => {
  if (!error || typeof error !== "object" || !("data" in error)) {
    return null;
  }
  const data = (error as { data?: unknown }).data;
  if (!data || typeof data !== "object") {
    return null;
  }
  const record = data as {
    code?: unknown;
    conflictCode?: unknown;
    currentUpdatedAt?: unknown;
    details?: ConflictDetailsPayload;
  };
  if (
    record.conflictCode !== "WORKSPACE_FILE_CONFLICT" &&
    record.code !== "CONFLICT"
  ) {
    return null;
  }
  const details =
    record.details && typeof record.details === "object"
      ? record.details
      : undefined;
  return {
    isConflict: true,
    content: typeof details?.content === "string" ? details.content : null,
    modifiedAt:
      typeof details?.modified_at === "string"
        ? details.modified_at
        : typeof record.currentUpdatedAt === "string"
          ? record.currentUpdatedAt
          : "",
    contentHash:
      typeof details?.content_hash === "string" ? details.content_hash : null
  };
};

const workspaceFileTextKey = (workspaceId: string, path: string) =>
  ["workspaceFile", workspaceId, path] as const;

const styles = (theme: Theme) =>
  css({
    width: "100%",
    height: "100%",
    backgroundColor: theme.vars.palette.background.default,
    ".file-body": {
      flex: 1,
      minHeight: 0
    },
    ".csv-note": {
      padding: `${getSpacingPx(SPACING.md)} ${getSpacingPx(SPACING.xl)}`
    },
    ".status": {
      width: "100%",
      height: "100%",
      alignItems: "center",
      justifyContent: "center"
    }
  });

/**
 * The text half of a `workspace-file` tab: reads the file through
 * `workspace.readFile`, renders it per kind in view mode (markdown rendered,
 * CSV/TSV as a table, everything else in read-only Monaco) and edits it in
 * Monaco in edit mode, saving through `workspace.writeFile` on Cmd/Ctrl+S or
 * the document bar's Save. CSV/TSV files save themselves a moment after
 * typing stops instead, like the other table and picture editors, and show
 * only the save status. Copy sits in the bar's ⋮ menu.
 *
 * A file the backend truncated is read-only: saving would write the prefix
 * back over the whole file.
 */
const WorkspaceFileText = ({
  workspaceId,
  path,
  kind,
  mode,
  tabId: explicitTabId,
  documentBar
}: WorkspaceFileTextProps) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const paneStyles = useMemo(() => styles(theme), [theme]);
  const queryClient = useQueryClient();
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );

  const { writeClipboard } = useClipboard();
  const history = useMonacoHistory();
  const name = workspaceFileName(path);
  const language = useMemo(
    () => languageFromAsset({ name }) ?? "plaintext",
    [name]
  );
  const documentTabId =
    explicitTabId ??
    buildTabId("workspace-file", buildWorkspaceFileRef(workspaceId, path));

  const queryKey = workspaceFileTextKey(workspaceId, path);
  const { data, isLoading, error } = useQuery({
    queryKey,
    queryFn: () =>
      trpcClient.workspace.readFile.query({ id: workspaceId, path })
  });

  const loadedText = data?.content;
  const loadedModifiedAt = data?.modified_at ?? null;
  const loadedContentHash = data?.content_hash ?? null;
  const truncated = data?.truncated ?? false;

  const [content, setContent] = useState<string | null>(null);
  const [savedContent, setSavedContent] = useState<string | null>(null);
  const [externalChange, setExternalChange] =
    useState<ExternalFileChange | null>(null);

  const contentRef = useRef<string | null>(content);
  contentRef.current = content;
  const savedContentRef = useRef<string | null>(savedContent);
  savedContentRef.current = savedContent;
  const knownModifiedAtRef = useRef<string | null>(null);
  const knownContentHashRef = useRef<string | null>(null);
  const isSavingRef = useRef(false);

  const handleContentChange = useCallback((next: string) => {
    contentRef.current = next;
    setContent(next);
  }, []);

  useEffect(() => {
    if (loadedText === undefined) {
      return;
    }
    if (contentRef.current === null || savedContentRef.current === null) {
      contentRef.current = loadedText;
      savedContentRef.current = loadedText;
      knownModifiedAtRef.current = loadedModifiedAt;
      knownContentHashRef.current = loadedContentHash;
      setContent(loadedText);
      setSavedContent(loadedText);
      setExternalChange(null);
      return;
    }
    if (loadedText === savedContentRef.current) {
      if (loadedModifiedAt) {
        knownModifiedAtRef.current = loadedModifiedAt;
      }
      if (loadedContentHash) {
        knownContentHashRef.current = loadedContentHash;
      }
      return;
    }
    if (contentRef.current === savedContentRef.current && !isSavingRef.current) {
      contentRef.current = loadedText;
      savedContentRef.current = loadedText;
      knownModifiedAtRef.current = loadedModifiedAt;
      knownContentHashRef.current = loadedContentHash;
      setContent(loadedText);
      setSavedContent(loadedText);
      setExternalChange(null);
    } else {
      setExternalChange({
        content: loadedText,
        modifiedAt: loadedModifiedAt ?? "",
        contentHash: loadedContentHash
      });
    }
  }, [loadedText, loadedModifiedAt, loadedContentHash]);

  // Re-derive when the tab is pointed at a different file. Guarded by a ref so
  // it cannot run in the same flush as the seed above and blank a cache hit.
  const previousFile = useRef(`${workspaceId}::${path}`);
  useEffect(() => {
    const current = `${workspaceId}::${path}`;
    if (previousFile.current === current) {
      return;
    }
    previousFile.current = current;
    contentRef.current = null;
    savedContentRef.current = null;
    knownModifiedAtRef.current = null;
    knownContentHashRef.current = null;
    setContent(null);
    setSavedContent(null);
    setExternalChange(null);
  }, [workspaceId, path]);

  // Tables save as you type (the status dot says so), so a toast per
  // autosave would be noise.
  const autosave = kind === "csv";
  const saveMutation = useMutation({
    mutationFn: async ({
      text,
      force = false
    }: {
      text: string;
      force?: boolean;
    }) => {
      const payload: {
        id: string;
        path: string;
        content: string;
        expected_content_hash?: string;
        expected_modified_at?: string;
      } = {
        id: workspaceId,
        path,
        content: text
      };
      if (!force) {
        if (knownContentHashRef.current !== null) {
          payload.expected_content_hash = knownContentHashRef.current;
        } else if (knownModifiedAtRef.current !== null) {
          payload.expected_modified_at = knownModifiedAtRef.current;
        }
      }
      try {
        const entry = await trpcClient.workspace.writeFile.mutate(payload);
        return { entry, text };
      } catch (err) {
        const conflict = extractWorkspaceFileConflict(err);
        if (conflict) {
          if (conflict.content !== null) {
            throw new WorkspaceFileConflictError(
              conflict.content,
              conflict.modifiedAt,
              conflict.contentHash
            );
          }
          const latest = await trpcClient.workspace.readFile.query({
            id: workspaceId,
            path
          });
          throw new WorkspaceFileConflictError(
            latest.content,
            latest.modified_at,
            latest.content_hash ?? null
          );
        }
        throw err;
      }
    },
    onSuccess: ({ entry, text }) => {
      savedContentRef.current = text;
      knownModifiedAtRef.current = entry.modified_at;
      knownContentHashRef.current = entry.content_hash ?? null;
      setSavedContent(text);
      setExternalChange(null);
      queryClient.setQueryData(queryKey, (previous) =>
        previous
          ? {
              ...previous,
              content: text,
              size: entry.size,
              modified_at: entry.modified_at,
              ...(entry.content_hash !== undefined && {
                content_hash: entry.content_hash
              })
            }
          : previous
      );
      if (!autosave) {
        addNotification({
          type: "success",
          alert: true,
          content: `Saved ${name}`,
          dismissable: false
        });
      }
    },
    onError: (saveError: Error) => {
      if (saveError instanceof WorkspaceFileConflictError) {
        setExternalChange({
          content: saveError.latestContent,
          modifiedAt: saveError.latestModifiedAt,
          contentHash: saveError.latestContentHash
        });
        queryClient.setQueryData(queryKey, (previous) =>
          previous
            ? {
                ...previous,
                content: saveError.latestContent,
                modified_at: saveError.latestModifiedAt,
                ...(saveError.latestContentHash !== null && {
                  content_hash: saveError.latestContentHash
                })
              }
            : previous
        );
        addNotification({
          type: "warning",
          alert: true,
          content: `${name} changed on disk. Reload from disk or overwrite to save your changes.`,
          dismissable: true
        });
        return;
      }
      addNotification({
        type: "error",
        alert: true,
        content: `Failed to save ${name}: ${saveError.message}`,
        dismissable: false
      });
    }
  });

  const isSaving = saveMutation.isPending;
  isSavingRef.current = isSaving;
  const isDirty = content !== null && content !== savedContent;
  const hasExternalConflict = externalChange !== null;
  const canSave = isDirty && !isSaving && !truncated && !hasExternalConflict;

  // Publish dirty and saving status so workspace close and beforeunload warn
  // before discarding unsaved edits on manually saved and autosaved files.
  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;
  const hasConflictRef = useRef(hasExternalConflict);
  hasConflictRef.current = hasExternalConflict;
  useEffect(() => {
    const drafts = useDocumentDraftStore.getState();
    drafts.setDirty(documentTabId, isDirty || hasExternalConflict);
    drafts.setSaving(documentTabId, isSaving);
  }, [documentTabId, isDirty, isSaving, hasExternalConflict]);

  useEffect(() => {
    return () => {
      const drafts = useDocumentDraftStore.getState();
      if (!autosave || (!isDirtyRef.current && !isSavingRef.current && !hasConflictRef.current)) {
        drafts.setDirty(documentTabId, false);
        drafts.setSaving(documentTabId, false);
      } else if (hasConflictRef.current && !isSavingRef.current) {
        drafts.setDirty(documentTabId, false);
        drafts.setSaving(documentTabId, false);
      }
    };
  }, [autosave, documentTabId]);

  const persistText = useCallback(
    (nextText: string | null) => {
      if (
        nextText === null ||
        nextText === savedContentRef.current ||
        truncated ||
        hasExternalConflict
      ) {
        return;
      }
      return saveMutation.mutateAsync({ text: nextText });
    },
    [truncated, hasExternalConflict, saveMutation]
  );

  const { saveNow } = useDebouncedAutosave({
    value: content,
    enabled: autosave && mode === "edit" && content !== null && !truncated,
    dirty: isDirty,
    saving: isSaving,
    failed: saveMutation.isError,
    blocked: hasExternalConflict,
    tabId: autosave ? documentTabId : undefined,
    save: persistText
  });

  const handleSave = useCallback(() => {
    if (
      content === null ||
      content === savedContent ||
      isSaving ||
      truncated ||
      hasExternalConflict
    ) {
      return;
    }
    if (autosave) {
      saveNow();
      return;
    }
    saveMutation.mutate({ text: content });
  }, [
    content,
    savedContent,
    isSaving,
    truncated,
    hasExternalConflict,
    autosave,
    saveNow,
    saveMutation
  ]);

  const handleReloadFromDisk = useCallback(() => {
    if (!externalChange) {
      return;
    }
    contentRef.current = externalChange.content;
    savedContentRef.current = externalChange.content;
    knownModifiedAtRef.current = externalChange.modifiedAt || null;
    knownContentHashRef.current = externalChange.contentHash;
    setContent(externalChange.content);
    setSavedContent(externalChange.content);
    setExternalChange(null);
    saveMutation.reset();
  }, [externalChange, saveMutation]);

  const handleOverwriteDisk = useCallback(() => {
    if (content === null || isSaving || truncated) {
      return;
    }
    saveMutation.mutate({ text: content, force: true });
  }, [content, isSaving, truncated, saveMutation]);

  const body = () => {
    if (error) {
      return (
        <FlexColumn className="status">
          <ErrorBanner
            report={{
              source: "operation-failure",
              summary: "Workspace file failed to load",
              errorText: error.message
            }}
          >
            {t("i18n-next51.workspaceFile.loadError", { name })}
          </ErrorBanner>
        </FlexColumn>
      );
    }
    if (isLoading || content === null) {
      return (
        <FlexColumn className="status">
          <LoadingSpinner />
        </FlexColumn>
      );
    }

    if (mode === "edit") {
      return (
        <MonacoPane
          value={content}
          language={language}
          readOnly={truncated}
          onChange={handleContentChange}
          onSave={handleSave}
          onEditorMount={history.onEditorMount}
        />
      );
    }

    switch (kind) {
      case "markdown":
        return (
          <ScrollArea
            direction="vertical"
            sx={{ width: "100%", height: "100%" }}
          >
            <MarkdownRenderer content={content} fillContainer />
          </ScrollArea>
        );
      case "csv":
        return <CsvTableView text={content} name={name} />;
      default:
        return <MonacoPane value={content} language={language} readOnly />;
    }
  };

  const editing = mode === "edit";
  const barSlots = {
    status: !editing ? undefined : truncated ? (
      <SaveStatus state="readOnly" />
    ) : (
      <SaveStatus
        state={explicitSaveStatus({
          saving: isSaving,
          dirty: isDirty,
          failed: saveMutation.isError
        })}
        onRetry={handleSave}
      />
    ),
    history:
      editing && !truncated ? (
        <UndoRedoButtons
          canUndo={history.canUndo}
          canRedo={history.canRedo}
          onUndo={history.undo}
          onRedo={history.redo}
        />
      ) : undefined,
    actions: (
      <>
        {editing && !truncated && !autosave && (
          <DocumentSaveButton
            onSave={handleSave}
            saving={isSaving}
            disabled={!canSave}
          />
        )}
        <DocumentMoreMenu
          items={(close) => [
            <MenuItemPrimitive
              key="copy"
              icon={<ContentCopyIcon fontSize="small" />}
              label={t("i18n-next103.documentBar.copyContents")}
              disabled={content === null}
              onClick={() => {
                close();
                if (content !== null) void writeClipboard(content, true);
              }}
            />
          ]}
        />
      </>
    )
  };

  return (
    <FlexColumn css={paneStyles} sx={{ width: "100%", height: "100%" }}>
      {documentBar ? (
        documentBar(barSlots)
      ) : (
        <DocumentBar title={name} {...barSlots} />
      )}
      {truncated && (
        <AlertBanner severity="warning" compact>
          Showing the first part of this file only — it is too large to load in
          full, so editing is disabled.
        </AlertBanner>
      )}
      {hasExternalConflict && (
        <AlertBanner
          severity="warning"
          compact
          action={
            <FlexRow gap={SPACING.xs} align="center">
              <Button
                size="small"
                variant="outlined"
                disabled={isSaving}
                onClick={handleReloadFromDisk}
              >
                Reload from disk
              </Button>
              <Button
                size="small"
                variant="contained"
                disabled={isSaving || truncated}
                onClick={handleOverwriteDisk}
              >
                Overwrite disk
              </Button>
            </FlexRow>
          }
        >
          This file changed on disk while you had unsaved edits. Reload from
          disk or overwrite it with your changes.
        </AlertBanner>
      )}
      <div className="file-body">{body()}</div>
    </FlexColumn>
  );
};

export default WorkspaceFileText;
