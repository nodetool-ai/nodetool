/** @jsxImportSource @emotion/react */
/**
 * StandaloneSketchEditor
 *
 * Loads a persisted sketch document by id and mounts the full `SketchEditor`
 * (the same component used in the in-node modal) once the document resolves.
 * Used by both the `/sketch/:documentId` page and the embedded workspace image
 * tab.
 *
 * ## Seed-once contract
 *
 * `useStandaloneSketchDocument` hydrates the global sketch store from the
 * initial document/session state when the id first resolves. React Query
 * background refetches would replace that initial seed and clobber in-progress
 * edits managed by the autosave system, so this component:
 *
 *   1. Disables all background refetches for the load query.
 *   2. Captures the first non-null payload per `documentId` into local state
 *      and feeds *that* stable reference to `SketchEditor`. Subsequent query
 *      data is ignored for the lifetime of the mount, and a new `documentId`
 *      resets the seed.
 */

import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useGlobalCombo } from "../../stores/KeyPressedStore";
import { css } from "@emotion/react";
import FileDownloadOutlinedIcon from "@mui/icons-material/FileDownloadOutlined";
import LayersOutlinedIcon from "@mui/icons-material/LayersOutlined";
import FileUploadOutlinedIcon from "@mui/icons-material/FileUploadOutlined";
import SaveOutlinedIcon from "@mui/icons-material/SaveOutlined";
import AddPhotoAlternateOutlinedIcon from "@mui/icons-material/AddPhotoAlternateOutlined";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";

import {
  ConflictBanner,
  EditorButton,
  EditorMenuItem,
  EmptyState,
  FlexColumn,
  ListItemIcon,
  ListItemText,
  LoadingSpinner,
  Z_INDEX
} from "../ui_primitives";
import type { DocumentBarRender } from "../ui_primitives";
import { useDocumentConflicts } from "../../hooks/useDocumentConflicts";
import SketchEditor, { type SketchEditorHandle } from "./SketchEditor";
import SaveToFolderMenu from "../assets/SaveToFolderMenu";
import { trpc } from "../../trpc/client";
import type { SketchDocument } from "./types";
import { useStandaloneSketchDocument } from "../../stores/sketch/SketchSessionStore";
import { useCloudWindowSketchDrafts } from "../../hooks/sketch/useCloudWindowSketchDrafts";
import {
  SketchProvider,
  useSketchSessionStoreApi
} from "../../stores/sketch/SketchInstance";
import {
  useWorkspaceTabsStore,
  tabId
} from "../../stores/WorkspaceTabsStore";
import { useSaveSketchDocument } from "../../hooks/sketch/useSaveSketchDocument";
import { useSaveSketchAsAsset } from "../../hooks/sketch/useSaveSketchAsAsset";

const containerStyles = (theme: Theme) =>
  css({
    // The conflict banner and the guided-flow overlay both position against
    // this box, so it has to be the containing block.
    position: "relative",
    width: "100%",
    height: "100%",
    overflow: "hidden",
    backgroundColor: theme.vars.palette.background.default
  });

const centered = { flex: 1, width: "100%", height: "100%" } as const;

interface StandaloneSketchEditorProps {
  documentId: string;
  /**
   * Compact actions rendered inline at the trailing edge of the tool bar, or
   * first in the document bar's Actions. With a document bar and none given,
   * Export PNG takes that place.
   */
  headerActions?: React.ReactNode;
  /**
   * Draws the document bar (a workspace tab). The document autosaves, so the
   * menu's Save goes away; Cmd/Ctrl+S still forces a save.
   */
  documentBar?: DocumentBarRender;
  /**
   * Puts Simple / Expert in the ⋮ menu instead of the bar, for a host whose
   * bar already shows View/Edit (an image tab). A bar shows one mode control.
   */
  modeInMenu?: boolean;
  /**
   * Whether this editor is the focused/visible surface. Drives which instance
   * the singleton sketch hooks resolve to. Defaults to `true` for the
   * standalone page; the workspace tab passes its active flag.
   */
  active?: boolean;
  /**
   * Rendered inside this editor's `SketchProvider`, over the canvas — the
   * guided image flow, which has to address this instance's stores rather than
   * whichever editor happens to be active.
   */
  overlay?: React.ReactNode;
  /**
   * Stops the editor's window shortcuts while something covers the canvas,
   * such as the guided image flow. Keys pressed there must not nudge, clear
   * or undo the hidden document.
   */
  suspendKeyboardShortcuts?: boolean;
  /**
   * Saves nothing, for a person who may only view the document. The canvas
   * still takes edits: they stay on this page.
   */
  readOnly?: boolean;
}

/**
 * The document-level conflict banner for this editor: lists the external
 * changes a merge refused and offers accept/discard per unit.
 */
const ConflictBannerHost: React.FC<{ documentId: string }> = ({ documentId }) => {
  const conflicts = useDocumentConflicts("imagedocument", documentId);
  if (conflicts.items.length === 0) return null;
  return (
    <ConflictBanner
      conflicts={conflicts.items}
      onAccept={conflicts.accept}
      onDiscard={conflicts.discard}
      sx={{
        position: "absolute",
        top: 16,
        left: 16,
        right: 16,
        zIndex: Z_INDEX.sticky,
        maxWidth: 640,
        margin: "0 auto"
      }}
    />
  );
};

const StandaloneSketchEditorBody: React.FC<StandaloneSketchEditorProps> = memo(
  function StandaloneSketchEditorBody({
    documentId,
    headerActions,
    documentBar,
    modeInMenu = false,
    overlay,
    active = true,
    suspendKeyboardShortcuts = false,
    readOnly = false
  }) {
    const theme = useTheme();
    const { t } = useTranslation();
    const styles = useMemo(() => containerStyles(theme), [theme]);
    const editorRef = useRef<SketchEditorHandle | null>(null);
    const { save, saving } = useSaveSketchDocument();
    const { saveAsAsset, saving: savingAsAsset } = useSaveSketchAsAsset();
    const [saveAsAssetAnchor, setSaveAsAssetAnchor] =
      useState<HTMLElement | null>(null);
    // Closes the tool bar's overflow menu once the folder popover is done —
    // the popover is anchored to a menu item, so the menu has to outlive it.
    const closeMenuRef = useRef<(() => void) | null>(null);

    const closeSaveAsAsset = useCallback(() => {
      setSaveAsAssetAnchor(null);
      closeMenuRef.current?.();
      closeMenuRef.current = null;
    }, []);

    const documentQuery = trpc.sketch.get.useQuery(
      { id: documentId },
      {
        enabled: !!documentId,
        // Background refetches would replace `initialDocument` and clobber
        // unsaved edits managed by the autosave system. Disable them here.
        staleTime: Infinity,
        refetchOnMount: false,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false
      }
    );

    // Seed the editor exactly once per documentId. Keyed by id so navigating
    // between documents in the same session correctly re-seeds.
    const [seed, setSeed] = useState<{
      id: string;
      document: SketchDocument;
    } | null>(null);

    const initialEditorState = useStandaloneSketchDocument(
      documentQuery.data,
      !!documentId,
      readOnly
    );
    useCloudWindowSketchDrafts(documentId);

    useEffect(() => {
      if (seed?.id === documentId) return;
      if (!initialEditorState) return;
      setSeed({ id: documentId, document: initialEditorState.document });
    }, [documentId, initialEditorState, seed?.id]);

    // Mirror the workspace tab title into the session name. Renaming the tab
    // persists immediately to the server, but the content autosave also writes
    // `session.name`; without this it would later revert the rename.
    const sessionStore = useSketchSessionStoreApi();
    const tabTitle = useWorkspaceTabsStore(
      (state) =>
        state.tabs.find((t) => t.id === tabId("sketch", documentId))?.title
    );
    useEffect(() => {
      if (tabTitle && tabTitle !== sessionStore.getState().name) {
        sessionStore.getState().setName(tabTitle);
      }
    }, [tabTitle, sessionStore]);

    const handleSave = useCallback(() => {
      if (!readOnly) {
        void save();
      }
    }, [readOnly, save]);

    // allowInInputs: Cmd/Ctrl+S must save from anywhere in the editor, including
    // its name field — the old capture-phase listener had no focus check.
    useGlobalCombo("control+s", handleSave, { allowInInputs: true });
    useGlobalCombo("meta+s", handleSave, { allowInInputs: true });

    const handleExportPng = () => {
      editorRef.current?.exportPng();
    };

    // With a document bar, the document's own primary action (Export PNG, or
    // the host's) sits in the bar, and Save leaves the menu (autosave).
    const exportPngInBar = !!documentBar && !headerActions;
    const primaryAction = documentBar
      ? (headerActions ?? (
          <EditorButton
            variant="contained"
            density="normal"
            startIcon={<FileDownloadOutlinedIcon />}
            onClick={handleExportPng}
            data-testid="sketch-export-png"
          >
            {t("i18n-next52.sketch.document.exportPng")}
          </EditorButton>
        ))
      : headerActions;

    const hiddenMenuKeys = new Set([
      ...(documentBar ? ["save"] : []),
      ...(exportPngInBar ? ["export-png"] : [])
    ]);
    // Document actions live in the tool bar's overflow menu so the editor
    // chrome stays one slim row. "Save as asset" opens a folder popover
    // anchored to its own menu item, so it leaves the menu open and closes
    // both once a folder is chosen.
    const documentMenuItems = (close: () => void) => [
      <EditorMenuItem
        key="save"
        onClick={() => {
          close();
          handleSave();
        }}
        disabled={saving}
        data-testid="sketch-save-document"
      >
        <ListItemIcon>
          <SaveOutlinedIcon fontSize="small" />
        </ListItemIcon>
        <ListItemText>{saving ? t("i18n-next52.sketch.document.saving") : t("i18n-next52.sketch.document.save")}</ListItemText>
      </EditorMenuItem>,
      <EditorMenuItem
        key="save-as-asset"
        onClick={(e) => {
          closeMenuRef.current = close;
          setSaveAsAssetAnchor(e.currentTarget);
        }}
        disabled={savingAsAsset}
        data-testid="sketch-save-as-asset"
      >
        <ListItemIcon>
          <AddPhotoAlternateOutlinedIcon fontSize="small" />
        </ListItemIcon>
        <ListItemText>
          {savingAsAsset ? t("i18n-next52.sketch.document.saving") : t("i18n-next52.sketch.document.saveAsAsset")}
        </ListItemText>
      </EditorMenuItem>,
      <EditorMenuItem
        key="export-png"
        onClick={() => {
          close();
          handleExportPng();
        }}
        data-testid="sketch-export-png"
      >
        <ListItemIcon>
          <FileDownloadOutlinedIcon fontSize="small" />
        </ListItemIcon>
        <ListItemText>{t("i18n-next52.sketch.document.exportPng")}</ListItemText>
      </EditorMenuItem>,
      <EditorMenuItem
        key="export-psd"
        onClick={() => {
          close();
          editorRef.current?.exportPsd();
        }}
        data-testid="sketch-export-psd"
      >
        <ListItemIcon>
          <LayersOutlinedIcon fontSize="small" />
        </ListItemIcon>
        <ListItemText>{t("i18n-next52.sketch.document.exportPsd")}</ListItemText>
      </EditorMenuItem>,
      <EditorMenuItem
        key="import-psd"
        onClick={() => {
          close();
          editorRef.current?.importPsd();
        }}
        data-testid="sketch-import-psd"
      >
        <ListItemIcon>
          <FileUploadOutlinedIcon fontSize="small" />
        </ListItemIcon>
        <ListItemText>{t("i18n-next52.sketch.document.importPsd")}</ListItemText>
      </EditorMenuItem>
    ].filter((item) => !hiddenMenuKeys.has(String(item.key)));

    // Show the spinner until we've captured a seed for this documentId.
    // Using `seed` (not the live query state) keeps the canvas mounted across
    // any future background query state changes.
    if (!seed || seed.id !== documentId) {
      const bar = documentBar?.({});
      if (documentQuery.isError) {
        return (
          <>
            {bar}
            <FlexColumn align="center" justify="center" sx={centered}>
              <EmptyState
                variant="error"
                title={t("i18n-next52.sketch.document.notFound")}
                description={t("i18n-next52.sketch.document.notFoundDescription")}
              />
            </FlexColumn>
          </>
        );
      }
      return (
        <>
          {bar}
          <FlexColumn align="center" justify="center" sx={centered}>
            <LoadingSpinner />
          </FlexColumn>
        </>
      );
    }

    return (
      <div className="sketch-editor-page" css={styles}>
        <ConflictBannerHost documentId={documentId} />
        {overlay}
        <SketchEditor
          ref={editorRef}
          documentId={documentId}
          initialDocument={seed.document}
          initialEditorState={initialEditorState ?? undefined}
          headerActions={primaryAction}
          menuItems={documentMenuItems}
          documentBar={documentBar}
          modeInMenu={modeInMenu}
          // Inactive workspace tabs stay mounted, so their window key
          // listeners must not act on keys meant for the focused tab.
          suspendKeyboardShortcuts={!active || suspendKeyboardShortcuts}
        />
        <SaveToFolderMenu
          anchorEl={saveAsAssetAnchor}
          open={!!saveAsAssetAnchor}
          onClose={closeSaveAsAsset}
          onSelectFolder={(folderId) => void saveAsAsset(folderId)}
        />
      </div>
    );
  }
);

StandaloneSketchEditorBody.displayName = "StandaloneSketchEditorBody";

/**
 * Wraps the editor body in a {@link SketchProvider} so each tab / page gets
 * its own isolated sketch stores (editor, session, canvas refs). The autosave
 * and save hooks run inside the body, under the provider, so they bind to this
 * instance's stores rather than a shared singleton.
 */
const StandaloneSketchEditor: React.FC<StandaloneSketchEditorProps> = ({
  active = true,
  ...bodyProps
}) => (
  <SketchProvider active={active}>
    <StandaloneSketchEditorBody active={active} {...bodyProps} />
  </SketchProvider>
);

StandaloneSketchEditor.displayName = "StandaloneSketchEditor";

export default StandaloneSketchEditor;
