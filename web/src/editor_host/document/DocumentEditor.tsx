/**
 * The document editor (document editor PRD): a formatted page over a
 * Markdown file. Typing formats as in a word processor, the toolbar and
 * shortcuts cover the rest, and the Markdown view edits the same file as
 * text. Edits autosave; blocks nobody touched keep their exact bytes.
 *
 * Operates in two workspace modes (R31):
 * - Default Mode (two panels): editable document + full-height side panel.
 * - Snapshots Mode (three panels): editable document + read-only center snapshot
 *   viewer + right column split vertically between Snapshot List and side panel.
 * The side panel switches between the assistant and the heading outline
 * (Document Structure), which has a tree for the live document and one for
 * the selected snapshot.
 *
 * Staged assistant proposals appear for review/edit/accept/reject by default
 * (D2, R8, R9), while direct-apply mode marks changed blocks with per-block
 * revert. Selecting text keeps its highlight on blur (R7) and opens a selection
 * prompt (R10). Display zoom and paper theme are view-only (R30), and Save As
 * writes to a chosen folder and format (R18).
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties
} from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { useTheme } from "@mui/material/styles";
import { $getRoot, $getSelection, $isRangeSelection } from "lexical";
import {
  DocumentEditor as PackagedDocumentEditor,
  DocumentPage,
  type DocumentWorkspace,
  type DocumentView,
  type MarkdownSaveStatus
} from "@nodetool-ai/document-editor";
import { useWebEditorHost } from "../webEditorHost";
import DocumentEmbed from "./nodes/DocumentEmbed";
import ArticleOutlinedIcon from "@mui/icons-material/ArticleOutlined";
import CodeOutlinedIcon from "@mui/icons-material/CodeOutlined";
import HistoryIcon from "@mui/icons-material/History";
import { useMediaQuery } from "@mui/material";

import type { Asset } from "../../stores/ApiTypes";
import { useDocumentProposalStore } from "../../stores/DocumentProposalStore";
import { useGlobalCombo } from "../../stores/KeyPressedStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import { useProjectFolder } from "../../hooks/useProjectFolder";
import { useRenameDocument } from "../../hooks/useRenameDocument";
import { useTextDocumentExport } from "../../serverState/useTextDocumentTransfer";
import {
  saveAutosaveVersion,
  savePreTurnVersion,
  textDocumentVersionsKey,
  useTextDocumentVersionContent,
  useTextDocumentVersions
} from "../../serverState/useTextDocumentVersions";
import { notifyMutationError } from "../../utils/notifyMutationError";
import ErrorBanner from "../../components/support/ErrorBanner";
import MonacoPane from "../../components/workspace/MonacoPane";
import { CodeHighlightPlugin } from "../../components/textEditor/CodeHighlightPlugin";
import {
  ConflictBanner,
  DocumentBar,
  EditorButton,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  MenuItemPrimitive,
  ModeSwitch,
  ResizableDock,
  ResizeHandle,
  SaveStatus,
  UndoRedoButtons,
  cn,
  type DocumentBarRender,
  type SaveStatusValue
} from "../../components/ui_primitives";
import { DocumentLocationProvider } from "./documentEditorContext";
import DocumentTitleHeader from "./DocumentTitleHeader";
import {
  documentDisplayMenuItems,
  documentPaperThemeClass,
  useDocumentDisplayPreferences
} from "./DocumentDisplayControls";
import { DocumentMoreMenu } from "../../components/workspace/documentBarParts";
import DocumentSaveAsDialog from "./DocumentSaveAsDialog";
import DocumentProposalPanel, {
  reconcileProposalWithCurrent
} from "./DocumentProposalPanel";
import DocumentSnapshotViewer from "./DocumentSnapshotViewer";
import DocumentSnapshotsList from "./DocumentSnapshotsList";
import { DocumentChangesBar } from "@nodetool-ai/document-editor/lexical";
import { DocumentSelectionAssistPlugin } from "./DocumentSelectionAssistPlugin";
import DocumentSidePanel from "./DocumentSidePanel";
import {
  DocumentOutlinePlugin,
  type DocumentOutline
} from "@nodetool-ai/document-editor/lexical";
import DocumentEmbedDialog from "./DocumentEmbedDialog";
import { DocumentEmbedDropPlugin } from "./DocumentEmbedDropPlugin";

/** How often an edited document records an interval version (R11). */
const AUTOSAVE_VERSION_INTERVAL_MS = 10 * 60 * 1000;

const SIDE_PANEL_WIDTH = 360;

const SNAPSHOT_SPLIT_STORAGE_KEY = "nodetool.documentSnapshotsSplitHeight";
const SNAPSHOT_SPLIT_DEFAULT = 260;
const SNAPSHOT_SPLIT_MIN = 140;
const SNAPSHOT_SPLIT_MAX = 560;

const SAVE_STATUS: Record<MarkdownSaveStatus, SaveStatusValue> = {
  saved: "saved",
  reloaded: "saved",
  unsaved: "dirty",
  saving: "saving",
  error: "error"
};

function clampSnapshotSplit(value: number): number {
  return Math.min(SNAPSHOT_SPLIT_MAX, Math.max(SNAPSHOT_SPLIT_MIN, value));
}

function readStoredSnapshotSplit(): number {
  if (typeof window === "undefined") {
    return SNAPSHOT_SPLIT_DEFAULT;
  }
  try {
    const raw = window.localStorage.getItem(SNAPSHOT_SPLIT_STORAGE_KEY);
    const parsed = raw === null ? NaN : Number(raw);
    return Number.isFinite(parsed)
      ? clampSnapshotSplit(parsed)
      : SNAPSHOT_SPLIT_DEFAULT;
  } catch {
    return SNAPSHOT_SPLIT_DEFAULT;
  }
}

function writeStoredSnapshotSplit(height: number): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(
      SNAPSHOT_SPLIT_STORAGE_KEY,
      String(Math.round(height))
    );
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

function parentDirectoryOfPath(path: string | null | undefined): string {
  if (!path) {
    return "";
  }
  const trimmed = path.trim().replace(/^\/+|\/+$/g, "");
  const slash = trimmed.lastIndexOf("/");
  return slash > 0 ? trimmed.slice(0, slash) : "";
}

interface DocumentEditorProps {
  asset: Asset;
  /** Draws the document bar. Defaults to a bar titled with the asset name. */
  documentBar?: DocumentBarRender;
}

const DocumentEditorBody = ({
  asset,
  documentBar,
  workspace
}: DocumentEditorProps & { workspace: DocumentWorkspace }) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const {
    editor,
    binding,
    sync,
    history,
    view,
    source,
    changeView,
    handleSourceChange,
    setSource,
    flushDraft,
    flushSource
  } = workspace;
  const {
    loadState,
    status,
    applySource,
    getSource,
    flush,
    changes,
    revertChange,
    dismissChanges,
    expectOwnWrite,
    cancelOwnWrite,
    conflicts
  } = sync;
  const currentAsset = asset;
  const display = useDocumentDisplayPreferences();
  const renameDocument = useRenameDocument();
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );
  const { folder } = useProjectFolder(currentAsset.project_id ?? "");
  const workspaceId = currentAsset.project_id
    ? (folder?.workspace_id ?? null)
    : null;

  const proposal = useDocumentProposalStore(
    (state) => state.proposals[asset.id]
  );
  const queuedProposal = useDocumentProposalStore(
    (state) => state.queuedProposals[asset.id]
  );
  const updateDraft = useDocumentProposalStore((state) => state.updateDraft);
  const acceptQueuedProposal = useDocumentProposalStore(
    (state) => state.acceptQueuedProposal
  );
  const dismissQueuedProposal = useDocumentProposalStore(
    (state) => state.dismissQueuedProposal
  );
  const clearProposal = useDocumentProposalStore(
    (state) => state.clearProposal
  );

  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const pageRef = useRef<HTMLDivElement | null>(null);
  const savingSnapshotRef = useRef(false);
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down("sm"));

  const [snapshotsMode, setSnapshotsMode] = useState(false);
  const [selectedSnapshot, setSelectedSnapshot] = useState<number | null>(null);
  const [snapshotSplitHeight, setSnapshotSplitHeight] = useState<number>(
    readStoredSnapshotSplit
  );
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [savingSnapshot, setSavingSnapshot] = useState(false);
  const [applyingProposal, setApplyingProposal] = useState(false);
  const [currentOutline, setCurrentOutline] = useState<DocumentOutline | null>(
    null
  );
  const [snapshotOutline, setSnapshotOutline] =
    useState<DocumentOutline | null>(null);

  const versions = useTextDocumentVersions(
    asset.id,
    snapshotsMode && !narrow && loadState === "ready"
  );
  const sortedVersions = useMemo(
    () => [...versions.versions].sort((a, b) => b.version - a.version),
    [versions.versions]
  );

  useEffect(() => {
    if (!snapshotsMode || versions.isLoading) {
      return;
    }
    if (sortedVersions.length === 0) {
      if (selectedSnapshot !== null) {
        setSelectedSnapshot(null);
      }
      return;
    }
    const exists =
      selectedSnapshot !== null &&
      sortedVersions.some((item) => item.version === selectedSnapshot);
    if (!exists) {
      setSelectedSnapshot(sortedVersions[0].version);
    }
  }, [selectedSnapshot, snapshotsMode, sortedVersions, versions.isLoading]);

  const activeSnapshot = useMemo(
    () =>
      selectedSnapshot === null
        ? null
        : (sortedVersions.find((item) => item.version === selectedSnapshot) ??
          null),
    [selectedSnapshot, sortedVersions]
  );
  const snapshotContent = useTextDocumentVersionContent(
    asset.id,
    snapshotsMode && !narrow ? (activeSnapshot?.version ?? null) : null
  );

  const handleSnapshotSplitResize = useCallback((delta: number) => {
    setSnapshotSplitHeight((current) => {
      const next = clampSnapshotSplit(current + delta);
      writeStoredSnapshotSplit(next);
      return next;
    });
  }, []);

  // The last selected text survives a click into the assistant's composer.
  const selectedText = useRef("");
  const [, bumpLiveContent] = useState(0);
  const hasProposalRef = useRef(false);
  hasProposalRef.current = Boolean(proposal);
  useEffect(
    () =>
      editor.registerUpdateListener(
        ({ editorState, dirtyElements, dirtyLeaves }) => {
          editorState.read(() => {
            const selection = $getSelection();
            if ($isRangeSelection(selection)) {
              selectedText.current = selection.isCollapsed()
                ? ""
                : selection.getTextContent();
            }
          });
          if (
            hasProposalRef.current &&
            (dirtyElements.size > 0 || dirtyLeaves.size > 0)
          ) {
            bumpLiveContent((rev) => rev + 1);
          }
        }
      ),
    [editor]
  );
  const getSelectedText = useCallback(() => selectedText.current, []);

  // An interval version while the user edits (R11). The server skips one
  // whose content equals the newest version.
  const editedSinceVersion = useRef(false);
  if (status === "unsaved" || status === "saving") {
    editedSinceVersion.current = true;
  }
  useEffect(() => {
    const timer = setInterval(() => {
      if (!editedSinceVersion.current) {
        return;
      }
      editedSinceVersion.current = false;
      void flush()
        .then(() => saveAutosaveVersion(asset.id))
        .catch((error: unknown) =>
          console.error("Failed to save an interval version", error)
        );
    }, AUTOSAVE_VERSION_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [asset.id, flush]);

  const textOfBlock = useCallback(
    (blockId: string) =>
      binding
        .serialize(editor.getEditorState())
        .blocks.find((block) => block.id === blockId)?.text ?? null,
    [binding, editor]
  );
  // A new document opens empty: put the caret in it.
  useEffect(() => {
    if (loadState !== "ready") {
      return;
    }
    const empty = editor
      .getEditorState()
      .read(() => $getRoot().getTextContent() === "");
    if (empty) {
      editor.focus();
    }
  }, [loadState, editor]);

  const { exportDocument, exporting } = useTextDocumentExport(
    asset.id,
    flushDraft
  );

  const handleRename = useCallback(
    (nextName: string) => {
      void renameDocument(
        {
          type: "text",
          ref: asset.id,
          currentName: currentAsset.name ?? ""
        },
        nextName
      );
    },
    [asset.id, currentAsset.name, renameDocument]
  );

  const handleTakeSnapshot = useCallback(async () => {
    if (
      loadState !== "ready" ||
      savingSnapshotRef.current ||
      savingSnapshot ||
      versions.isSaving
    ) {
      return;
    }
    savingSnapshotRef.current = true;
    setSavingSnapshot(true);
    try {
      await flushDraft();
      await versions.saveVersion();
      addNotification({
        type: "success",
        content: t("documentEditor.bar.snapshotSaved", "Snapshot saved")
      });
    } catch (cause) {
      notifyMutationError(t("documentEditor.bar.snapshot", "Snapshot"), cause);
    } finally {
      savingSnapshotRef.current = false;
      setSavingSnapshot(false);
    }
  }, [addNotification, flushDraft, loadState, savingSnapshot, t, versions]);

  const triggerSnapshotShortcut = useCallback(() => {
    void handleTakeSnapshot();
  }, [handleTakeSnapshot]);
  const getWorkspaceTarget = useCallback(() => workspaceRef.current, []);
  const snapshotShortcutOptions = useMemo(
    () => ({
      active: loadState === "ready" && !saveAsOpen,
      allowInInputs: true,
      target: getWorkspaceTarget
    }),
    [getWorkspaceTarget, loadState, saveAsOpen]
  );
  useGlobalCombo("meta+s", triggerSnapshotShortcut, snapshotShortcutOptions);
  useGlobalCombo("control+s", triggerSnapshotShortcut, snapshotShortcutOptions);

  const handleRestoreSnapshot = useCallback(
    async (version: number) => {
      await flushDraft();
      expectOwnWrite();
      try {
        await versions.restoreVersion(version);
      } catch (error) {
        cancelOwnWrite();
        throw error;
      }
    },
    [cancelOwnWrite, expectOwnWrite, flushDraft, versions]
  );

  const handleDeleteSnapshot = useCallback(
    async (version: number) => {
      await versions.deleteVersion(version);
      if (selectedSnapshot === version) {
        const remaining = sortedVersions.filter(
          (item) => item.version !== version
        );
        setSelectedSnapshot(remaining[0]?.version ?? null);
      }
    },
    [selectedSnapshot, sortedVersions, versions]
  );

  const handleAcceptProposal = useCallback(
    async (approvedContent: string, options?: { forceOverwrite?: boolean }) => {
      if (applyingProposal || !proposal) {
        return;
      }
      setApplyingProposal(true);
      try {
        flushSource();
        const contentBeforeAsync = getSource();
        const initialReconciliation = reconcileProposalWithCurrent(
          proposal.baseContent,
          contentBeforeAsync,
          proposal.draftContent
        );
        if (
          initialReconciliation.kind === "conflict" &&
          !options?.forceOverwrite
        ) {
          addNotification({
            type: "warning",
            content: t(
              "documentEditor.proposal.acceptConflictAborted",
              "The document changed before the proposal was applied. Review the updated diff before accepting."
            )
          });
          return;
        }
        await flush();
        try {
          await savePreTurnVersion(asset.id);
          await queryClient.invalidateQueries({
            queryKey: textDocumentVersionsKey(asset.id)
          });
        } catch (cause) {
          console.error(
            "Failed to record pre-turn version before accepting proposal",
            cause
          );
        }
        const liveSource = getSource();
        const changedDuringAccept = liveSource !== contentBeforeAsync;
        const liveReconciliation = reconcileProposalWithCurrent(
          proposal.baseContent,
          liveSource,
          proposal.draftContent
        );
        if (
          liveReconciliation.kind === "conflict" &&
          (!options?.forceOverwrite || changedDuringAccept)
        ) {
          addNotification({
            type: "warning",
            content: t(
              "documentEditor.proposal.acceptConflictAborted",
              "The document changed before the proposal was applied. Review the updated diff before accepting."
            )
          });
          return;
        }
        const contentToApply =
          liveReconciliation.kind === "merged"
            ? liveReconciliation.mergedContent
            : approvedContent;
        applySource(contentToApply);
        if (view === "markdown") {
          setSource(contentToApply);
        }
        await flush();
        clearProposal(asset.id);
      } catch (cause) {
        notifyMutationError(
          t("documentEditor.proposal.accept", "Accept"),
          cause
        );
      } finally {
        setApplyingProposal(false);
      }
    },
    [
      addNotification,
      applyingProposal,
      applySource,
      asset.id,
      clearProposal,
      flush,
      flushSource,
      getSource,
      proposal,
      queryClient,
      setSource,
      t,
      view
    ]
  );

  // The page is hidden in the Markdown view, so a jump shows it first.
  const revealCurrentHeading = useCallback(
    (key: string) => {
      if (!currentOutline) {
        return;
      }
      if (view === "markdown") {
        changeView("formatted");
        requestAnimationFrame(() => currentOutline.reveal(key));
        return;
      }
      currentOutline.reveal(key);
    },
    [changeView, currentOutline, view]
  );

  const location = useMemo(
    () => ({
      projectId: currentAsset.project_id ?? null,
      path: currentAsset.workspace_path ?? null
    }),
    [currentAsset.project_id, currentAsset.workspace_path]
  );
  const handleEmbedError = useCallback(
    (cause: unknown) =>
      notifyMutationError(t("documentEditor.embed.title"), cause),
    [t]
  );

  const defaultDirectory = parentDirectoryOfPath(currentAsset.workspace_path);
  const baseName = currentAsset.name ?? "";

  const barSlots = {
    status: (
      <SaveStatus
        state={SAVE_STATUS[status]}
        onRetry={() => void sync.flush()}
      />
    ),
    history:
      view === "formatted" ? (
        <UndoRedoButtons
          canUndo={history.canUndo}
          canRedo={history.canRedo}
          onUndo={history.undo}
          onRedo={history.redo}
        />
      ) : undefined,
    mode: (
      <ModeSwitch<DocumentView>
        iconOnly
        ariaLabel={t("documentEditor.view.label")}
        options={[
          {
            value: "formatted",
            label: t("documentEditor.view.formatted"),
            icon: <ArticleOutlinedIcon fontSize="small" />
          },
          {
            value: "markdown",
            label: t("documentEditor.view.markdown"),
            icon: <CodeOutlinedIcon fontSize="small" />
          }
        ]}
        value={view}
        onChange={changeView}
      />
    ),
    // The bar keeps one action: Export. Version history and the page view
    // (zoom, paper) sit in ⋮, the same place every other editor keeps them.
    actions: (
      <>
        <EditorButton
          variant="outlined"
          density="compact"
          disabled={loadState !== "ready"}
          onClick={() => setSaveAsOpen(true)}
        >
          {t("documentEditor.bar.export", "Export…")}
        </EditorButton>
        <DocumentMoreMenu
          items={(close) => [
            <MenuItemPrimitive
              key="versions"
              icon={<HistoryIcon fontSize="small" />}
              label={t("documentEditor.versions.toggle", "Version history")}
              checkable="checkbox"
              checked={snapshotsMode}
              disabled={loadState !== "ready" || narrow}
              dividerAfter
              onClick={() => {
                close();
                setSnapshotsMode((current) => !current);
              }}
            />,
            ...documentDisplayMenuItems({
              zoom: display.zoom,
              onZoomIn: display.zoomIn,
              onZoomOut: display.zoomOut,
              onResetZoom: display.resetZoom,
              paperTheme: display.paperTheme,
              onPaperThemeChange: display.setPaperTheme,
              close,
              t
            })
          ]}
        />
      </>
    )
  };

  const body = () => {
    if (loadState === "error") {
      return (
        <FlexColumn
          fullWidth
          fullHeight
          sx={{ alignItems: "center", justifyContent: "center" }}
        >
          <ErrorBanner
            report={{
              source: "operation-failure",
              summary: "Document failed to load",
              errorText: `Document ${asset.id} could not be read`
            }}
          >
            {t("documentEditor.loadError")}
          </ErrorBanner>
        </FlexColumn>
      );
    }
    return null;
  };

  const scrollZoomStyle = {
    "--doc-zoom": String(display.zoom)
  } as CSSProperties;

  return (
    <DocumentLocationProvider value={location}>
      {documentBar ? (
        documentBar(barSlots)
      ) : (
        <DocumentBar title={currentAsset.name ?? ""} {...barSlots} />
      )}
      <FlexRow ref={workspaceRef} sx={{ flex: 1, minHeight: 0 }}>
        <FlexColumn sx={{ flex: 1, minWidth: 0, minHeight: 0 }}>
          <DocumentTitleHeader
            title={currentAsset.name ?? ""}
            onRename={handleRename}
            disabled={loadState === "error"}
          />
          {conflicts.conflicts.length > 0 && <ConflictBanner {...conflicts} />}
          {proposal && loadState === "ready" && (
            <DocumentProposalPanel
              proposal={proposal}
              queuedProposal={queuedProposal ?? null}
              currentContent={view === "markdown" ? source : getSource()}
              applying={applyingProposal}
              onDraftChange={(draft) => updateDraft(asset.id, draft)}
              onAccept={handleAcceptProposal}
              onReject={() => clearProposal(asset.id)}
              onAcceptQueued={() => acceptQueuedProposal(asset.id)}
              onDismissQueued={() => dismissQueuedProposal(asset.id)}
            />
          )}
          <DocumentChangesBar
            changes={changes}
            textOf={textOfBlock}
            onRevert={revertChange}
            onDismiss={dismissChanges}
          />
          {body()}
          {loadState === "loading" && (
            <FlexColumn
              fullWidth
              fullHeight
              sx={{ alignItems: "center", justifyContent: "center" }}
            >
              <LoadingSpinner />
            </FlexColumn>
          )}
          {view === "markdown" && loadState === "ready" && (
            <FlexColumn sx={{ flex: 1, minHeight: 0, position: "relative" }}>
              <MonacoPane
                value={source}
                language="markdown"
                placeholder={t("documentEditor.placeholder")}
                onChange={handleSourceChange}
                onSave={triggerSnapshotShortcut}
              />
            </FlexColumn>
          )}
          <DocumentPage
            workspace={workspace}
            name={currentAsset.name ?? undefined}
            pageRef={pageRef}
            className={cn(
              "doc-scroll",
              documentPaperThemeClass(display.paperTheme)
            )}
            scrollStyle={scrollZoomStyle}
            zoom={display.zoom}
            onSave={triggerSnapshotShortcut}
            embedPicker={(picker) => (
              <DocumentEmbedDialog
                open={picker.open}
                onClose={picker.onClose}
                onInsert={picker.onInsert}
              />
            )}
          />
        </FlexColumn>
        {snapshotsMode && !narrow && loadState === "ready" && (
          <FlexColumn
            sx={{
              flex: 1,
              minWidth: 0,
              minHeight: 0,
              borderLeft: 1,
              borderColor: "divider"
            }}
          >
            <DocumentSnapshotViewer
              version={activeSnapshot}
              content={snapshotContent.content}
              isLoading={snapshotContent.isLoading}
              error={snapshotContent.error}
              paperTheme={display.paperTheme}
              zoom={display.zoom}
              onOutlineChange={setSnapshotOutline}
            />
          </FlexColumn>
        )}
        {!narrow && loadState === "ready" && (
          <ResizableDock
            storageKey="document_side_panel"
            defaultWidth={SIDE_PANEL_WIDTH}
            ariaLabel={t("documentEditor.resizePanel")}
          >
            {snapshotsMode && (
              <>
                <FlexColumn
                  fullWidth
                  sx={{
                    height: snapshotSplitHeight,
                    flexShrink: 0,
                    minHeight: 0,
                    overflow: "hidden"
                  }}
                >
                  <DocumentSnapshotsList
                    versions={sortedVersions}
                    selectedVersion={selectedSnapshot}
                    isLoading={versions.isLoading}
                    error={versions.error}
                    onSelect={setSelectedSnapshot}
                    onRename={versions.renameVersion}
                    onRestore={handleRestoreSnapshot}
                    onDelete={handleDeleteSnapshot}
                    onSaveVersion={() => void handleTakeSnapshot()}
                    isSavingVersion={savingSnapshot || versions.isSaving}
                    onClose={() => setSnapshotsMode(false)}
                    isMutating={
                      versions.isRenaming ||
                      versions.isRestoring ||
                      versions.isDeleting
                    }
                  />
                </FlexColumn>
                <ResizeHandle
                  orientation="horizontal"
                  grip
                  value={snapshotSplitHeight}
                  min={SNAPSHOT_SPLIT_MIN}
                  max={SNAPSHOT_SPLIT_MAX}
                  onResize={handleSnapshotSplitResize}
                  ariaLabel={t(
                    "documentEditor.snapshots.resizeSplit",
                    "Resize snapshots list and assistant"
                  )}
                />
              </>
            )}
            <FlexColumn
              fullWidth
              sx={{
                flex: 1,
                minHeight: 0,
                overflow: "hidden",
                borderTop: snapshotsMode ? 1 : 0,
                borderColor: "divider"
              }}
            >
              <DocumentSidePanel
                assetId={asset.id}
                title={currentAsset.name}
                flush={flushDraft}
                getSelectedText={getSelectedText}
                currentOutline={currentOutline}
                snapshotOutline={snapshotOutline}
                snapshotsOpen={snapshotsMode}
                hasSnapshot={activeSnapshot !== null}
                onRevealCurrent={revealCurrentHeading}
              />
            </FlexColumn>
          </ResizableDock>
        )}
      </FlexRow>
      <CodeHighlightPlugin />
      <DocumentOutlinePlugin onChange={setCurrentOutline} />
      {view === "formatted" && (
        <DocumentSelectionAssistPlugin getMarkdown={getSource} />
      )}
      <DocumentEmbedDropPlugin location={location} onError={handleEmbedError} />
      <DocumentSaveAsDialog
        open={saveAsOpen}
        onClose={() => setSaveAsOpen(false)}
        defaultName={baseName}
        defaultDirectory={defaultDirectory}
        workspaceId={workspaceId}
        saving={exporting !== null}
        onSaveAs={async ({ format, directory, name }) => {
          const ok = await exportDocument(format, { directory, name });
          if (!ok) {
            throw new Error(
              t("documentEditor.saveAs.error", "Could not save the document.")
            );
          }
        }}
      />
    </DocumentLocationProvider>
  );
};

const DocumentEditor = (props: DocumentEditorProps) => {
  const host = useWebEditorHost();
  const queryClient = useQueryClient();
  return (
    <PackagedDocumentEditor
      host={host}
      documentId={props.asset.id}
      name={props.asset.name ?? undefined}
      onConfirmed={(snapshot) => {
        queryClient.setQueryData(
          ["textAsset", props.asset.id],
          snapshot.document.text
        );
        void queryClient.invalidateQueries({
          queryKey: ["asset", props.asset.id]
        });
      }}
      slots={{
        layout: (workspace) => (
          <DocumentEditorBody {...props} workspace={workspace} />
        ),
        embed: DocumentEmbed
      }}
    />
  );
};

export default DocumentEditor;
