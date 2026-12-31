import React, {
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";

import { FlexColumn, LoadingSpinner } from "../ui_primitives";
import LazyModel3DViewer from "../asset_viewer/LazyModel3DViewer";
import { isEditableModel3DAsset } from "@nodetool-ai/model3d-editor/isEditableModel3D";
import { useAssetById } from "../../serverState/useAssetById";
import { useAssetStore } from "../../stores/AssetStore";
import { useAssetRevisionStore } from "../../stores/AssetRevisionStore";
import { useModel3DViewRequestStore } from "../../stores/Model3DViewRequestStore";
import { useDocumentDraftStore } from "../../stores/DocumentDraftStore";
import { registerDocumentSync } from "../../stores/documentSync";
import { useNotificationStore } from "../../stores/NotificationStore";
import {
  tabId,
  useWorkspaceTabsStore,
  type WorkspaceTab,
  type WorkspaceTabMode
} from "../../stores/WorkspaceTabsStore";

import DocumentLoadStatus from "./DocumentLoadStatus";
import { WithDocumentBar, workspaceDocumentBar } from "./documentBarParts";
import "./Model3DSurface.css";

const Model3DEditor = React.lazy(
  () => import("../../editor_host/model3d/Model3DEditor")
);

interface Model3DSurfaceProps {
  refId: string;
  mode: WorkspaceTabMode;
  active: boolean;
  /** The workspace tab, whose document bar tops the surface. */
  tab: WorkspaceTab;
}

/** Keep the editor mounted while the workspace temporarily shows the viewer. */
const Model3DSurface = ({ refId, mode, active, tab }: Model3DSurfaceProps) => {
  // "Edit set" on a timeline clip opens the set at the shot's camera.
  const viewRequest = useModel3DViewRequestStore((s) => s.requests[refId]);
  const { t } = useTranslation();
  const { data: asset, isPending, refetch } = useAssetById(refId);

  const invalidateQueries = useAssetStore((state) => state.invalidateQueries);

  // Keep Model3DEditor mounted after its first edit activation (mirroring
  // AudioSurface) so switching to View and back preserves unsaved edits,
  // undo history, and dirty-tab close protection.
  const [editorOpenedFor, setEditorOpenedFor] = useState<string | null>(
    mode === "edit" ? refId : null
  );
  if (mode === "edit" && editorOpenedFor !== refId) {
    setEditorOpenedFor(refId);
  }
  const editorOpened = editorOpenedFor === refId;
  const editable = asset && isEditableModel3DAsset(asset);
  const version =
    asset && "content_hash" in asset && typeof asset.content_hash === "string"
      ? asset.content_hash
      : asset?.updated_at
        ? [asset.updated_at, asset.size].join(":")
        : undefined;

  // Publish unsaved edits so closing the tab or the window asks first.
  const documentTabId = tabId("model3d", refId);
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const handleDirtyChange = useCallback(
    (next: boolean) => {
      dirtyRef.current = next;
      useDocumentDraftStore.getState().setDirty(documentTabId, next);
    },
    [documentTabId]
  );

  // Legacy asset writes refresh the file metadata. Extras owns live changes.
  const knownUpdatedAtRef = useRef<string | null>(asset?.updated_at ?? null);
  if (asset?.updated_at && !savingRef.current) {
    knownUpdatedAtRef.current = asset.updated_at;
  }
  const refetchRef = useRef(refetch);
  refetchRef.current = refetch;

  useEffect(() => {
    if (!editorOpened) {
      return;
    }
    const triggerRefetch = () => {
      if (savingRef.current) {
        return;
      }
      void refetchRef.current?.();
    };
    return registerDocumentSync("asset", refId, {
      localRevision: () => knownUpdatedAtRef.current,
      isDirty: () => dirtyRef.current,
      reload: triggerRefetch,
      merge: triggerRefetch,
      onExternalChange: triggerRefetch
    });
  }, [editorOpened, refId]);

  const markSaving = useCallback(
    (saving: boolean) => {
      savingRef.current = saving;
      useDocumentDraftStore.getState().setSaving(documentTabId, saving);
    },
    [documentTabId]
  );
  const saved = useCallback(() => {
    invalidateQueries(["asset", refId]);
    useAssetRevisionStore.getState().bump(refId);
    if (asset?.parent_id) {
      invalidateQueries(["assets", { parent_id: asset.parent_id }]);
    }
    useNotificationStore.getState().addNotification({
      type: "success",
      content: t("i18n-next51.model3d.saved", {
        name: asset?.name || t("i18n-next51.model3d.model")
      })
    });
  }, [asset?.name, asset?.parent_id, invalidateQueries, refId, t]);

  if (!asset) {
    return (
      <WithDocumentBar tab={tab}>
        <DocumentLoadStatus
          state={isPending ? "loading" : "error"}
          label={t("i18n-next51.model3d.asset")}
          onRetry={() => {
            void refetch();
          }}
          onClose={() =>
            useWorkspaceTabsStore.getState().closeTab(tabId("model3d", refId))
          }
        />
      </WithDocumentBar>
    );
  }

  const showEditor = mode === "edit" && Boolean(editable);

  return (
    <>
      {editorOpened && editable && (
        <FlexColumn
          fullWidth
          fullHeight
          data-hidden={!showEditor ? "true" : undefined}
          className="nt-web-model3-dsurface-1e347e-sx-1"
        >
          <Suspense
            fallback={
              <WithDocumentBar tab={tab}>
                <FlexColumn
                  fullWidth
                  fullHeight
                  align="center" justify="center"
                >
                  <LoadingSpinner />
                </FlexColumn>
              </WithDocumentBar>
            }
          >
            <Model3DEditor
              documentId={refId}
              name={asset.name ?? undefined}
              fileVersion={version}
              onSaved={saved}
              onSavingChange={markSaving}
              fallback={
                <WithDocumentBar tab={tab}>
                  <LazyModel3DViewer asset={asset} />
                </WithDocumentBar>
              }
              active={active && showEditor}
              documentBar={workspaceDocumentBar(tab)}
              onDirtyChange={handleDirtyChange}
              viewRequest={viewRequest}
            />
          </Suspense>
        </FlexColumn>
      )}
      {!showEditor && (
        <WithDocumentBar tab={tab}>
          <LazyModel3DViewer asset={asset} />
        </WithDocumentBar>
      )}
    </>
  );
};

export default Model3DSurface;
