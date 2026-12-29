import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { FlexColumn, LoadingSpinner } from "../ui_primitives";
import LazyModel3DViewer from "../asset_viewer/LazyModel3DViewer";
import { isEditableModel3DAsset } from "../model_editor/isEditableModel3D";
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
import { BASE_URL } from "../../stores/BASE_URL";

import DocumentLoadStatus from "./DocumentLoadStatus";
import { WithDocumentBar, workspaceDocumentBar } from "./documentBarParts";

const Model3DEditor = React.lazy(() => import("../model_editor/Model3DEditor"));

interface Model3DSurfaceProps {
  refId: string;
  mode: WorkspaceTabMode;
  active: boolean;
  /** The workspace tab, whose document bar tops the surface. */
  tab: WorkspaceTab;
}

/**
 * Normalize an API media URL for the three.js loaders. Relative paths
 * (e.g. /api/assets/...) need the API origin when VITE_API_URL is set;
 * absolute/data/blob URLs pass through. Mirrors AssetEditor's resolver.
 */
const resolveMediaUrl = (url: string | null | undefined): string | null => {
  if (url == null) {
    return null;
  }
  const trimmed = url.trim();
  if (trimmed === "") {
    return null;
  }
  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("data:") ||
    trimmed.startsWith("blob:")
  ) {
    return trimmed;
  }
  if (trimmed.startsWith("/")) {
    return `${BASE_URL}${trimmed}`;
  }
  return trimmed;
};

const blobToBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result as string;
      resolve(result.split(",")[1]);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });

/**
 * The URL the editor loads, fixed for as long as the editor stays open on
 * one asset. Cloud storage signs a new `get_url` on every asset fetch, and the
 * asset is refetched after each save and on window focus. Passing each new
 * URL through would reload the editor and drop its unsaved edits and history.
 */
const usePinnedUrl = (key: string | null, url: string | null): string | null => {
  const [pinned, setPinned] = useState<{ key: string; url: string } | null>(null);
  if (key === null || url === null) {
    if (key === null && pinned !== null) {
      setPinned(null);
    }
    return null;
  }
  if (pinned?.key !== key) {
    setPinned({ key, url });
    return url;
  }
  return pinned.url;
};

/**
 * Make a reload fetch the new file. A local storage URL stays the same across
 * writes and is served without Cache-Control, so the browser may answer it
 * from cache. A signed cloud URL already changes on every fetch, and an extra
 * parameter could break its signature.
 */
const withVersion = (url: string, version: string): string =>
  url.includes("?") ? url : `${url}?v=${encodeURIComponent(version)}`;

/**
 * Version key for detecting external file writes on the same asset id.
 * Combines `updated_at` with `content_hash` or `size` when present so rapid
 * saves within the same timestamp tick still trigger a reload.
 */
const assetVersion = (asset: {
  updated_at?: string | null;
  content_hash?: string | null;
  size?: number | null;
}): string | null => {
  if (!asset.updated_at) {
    return null;
  }
  if (asset.content_hash) {
    return `${asset.updated_at}:${asset.content_hash}`;
  }
  if (typeof asset.size === "number") {
    return `${asset.updated_at}:${asset.size}`;
  }
  return asset.updated_at;
};

/**
 * Workspace surface for a 3D model asset tab. `refId` is the Asset id.
 *
 * In "edit" mode it mounts the real Model3DEditor (lazily) when the asset is an
 * editable .glb/.gltf with a resolvable download URL, persisting saved blobs
 * back to the asset. For "view" mode — or any model the editor can't open — it
 * falls back to the lazy 3D viewer. Mirrors how AssetEditor wires Model3DEditor,
 * but loads the asset here and passes data down so no editor edits are needed.
 * The editor draws the tab's document bar; the viewer and the load states get
 * the bar with the title and View/Edit.
 */
const Model3DSurface = ({ refId, mode, active, tab }: Model3DSurfaceProps) => {
  // "Edit set" on a timeline clip opens the set at the shot's camera.
  const viewRequest = useModel3DViewRequestStore((s) => s.requests[refId]);
  const { t } = useTranslation();
  const { data: asset, isPending, refetch } = useAssetById(refId);

  const updateAsset = useAssetStore((state) => state.update);
  const invalidateQueries = useAssetStore((state) => state.invalidateQueries);

  const editorUrl = useMemo(() => {
    if (!asset || !isEditableModel3DAsset(asset)) {
      return null;
    }
    return resolveMediaUrl(asset.get_url);
  }, [asset]);
  // Bumped to reopen the editor on a file written from elsewhere.
  const [reloadCount, setReloadCount] = useState(0);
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
  const version = asset ? assetVersion(asset) : null;
  const pinnedEditorUrl = usePinnedUrl(
    editorOpened && asset ? `${asset.id}:${reloadCount}` : null,
    editorUrl && version && reloadCount > 0
      ? withVersion(editorUrl, version)
      : editorUrl
  );

  // Publish unsaved edits so closing the tab or the window asks first.
  const documentTabId = tabId("model3d", refId);
  const [dirty, setDirty] = useState(false);
  const handleDirtyChange = useCallback(
    (next: boolean) => {
      setDirty(next);
      useDocumentDraftStore.getState().setDirty(documentTabId, next);
    },
    [documentTabId]
  );

  // The asset's version as of the file the editor holds. Another writer
  // (the agent's edit_model3d, another tab) moves it. A clean editor reloads,
  // and a dirty one shows a warning, so a save does not silently replace the
  // other change. Tracked during render, as `usePinnedUrl` does.
  const [saving, setSaving] = useState(false);
  const [externallyChanged, setExternallyChanged] = useState(false);
  const [known, setKnown] = useState<{ id: string; version: string } | null>(null);
  const watchedId = editorOpened && asset && version !== null ? asset.id : null;
  if (watchedId === null || version === null) {
    if (known !== null) {
      setKnown(null);
      setExternallyChanged(false);
    }
  } else if (known?.id !== watchedId) {
    setKnown({ id: watchedId, version });
  } else if (version !== known.version && !saving) {
    setKnown({ id: watchedId, version });
    if (dirty) {
      setExternallyChanged(true);
    } else {
      setReloadCount((count) => count + 1);
    }
  }

  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const savingRef = useRef(saving);
  savingRef.current = saving;
  const knownUpdatedAtRef = useRef<string | null>(asset?.updated_at ?? null);
  if (asset?.updated_at && !saving) {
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

  const reloadExternal = useCallback(() => {
    setExternallyChanged(false);
    setReloadCount((count) => count + 1);
  }, []);
  const dismissExternal = useCallback(() => setExternallyChanged(false), []);

  const persistBlob = useCallback(
    async (blob: Blob) => {
      if (!asset) {
        throw new Error(t("i18n-next51.model3d.assetNotLoaded"));
      }
      const drafts = useDocumentDraftStore.getState();
      drafts.setSaving(documentTabId, true);
      setSaving(true);
      try {
        const base64Data = await blobToBase64(blob);
        const saved = await updateAsset({
          id: asset.id,
          data: base64Data,
          data_encoding: "base64",
          content_type: "model/gltf-binary"
        });
        // This write is the editor's own, not an external change.
        const savedVersion = saved ? assetVersion(saved) : null;
        if (savedVersion) {
          setKnown({ id: asset.id, version: savedVersion });
        }
        if (saved?.updated_at) {
          knownUpdatedAtRef.current = saved.updated_at;
        }
        setExternallyChanged(false);
      } finally {
        setSaving(false);
        drafts.setSaving(documentTabId, false);
      }
      invalidateQueries(["asset", asset.id]);
      // The bytes changed under the same id: timeline clips drawing this
      // model load it again.
      useAssetRevisionStore.getState().bump(asset.id);
      if (asset.parent_id) {
        invalidateQueries(["assets", { parent_id: asset.parent_id }]);
      }
      useNotificationStore.getState().addNotification({
        type: "success",
        content: t("i18n-next51.model3d.saved", { name: asset.name || t("i18n-next51.model3d.model") })
      });
    },
    [asset, updateAsset, invalidateQueries, documentTabId]
  );

  if (!asset) {
    return (
      <WithDocumentBar tab={tab}>
        <DocumentLoadStatus
          state={isPending ? "loading" : "error"}
          label={t("i18n-next51.model3d.asset")}
          onRetry={() => { void refetch(); }}
          onClose={() => useWorkspaceTabsStore.getState().closeTab(tabId("model3d", refId))}
        />
      </WithDocumentBar>
    );
  }

  const showEditor = mode === "edit" && Boolean(pinnedEditorUrl);

  return (
    <>
      {editorOpened && pinnedEditorUrl && (
        <FlexColumn
          fullWidth
          fullHeight
          sx={{ minHeight: 0, display: showEditor ? "flex" : "none" }}
        >
          <Suspense
            fallback={
              <WithDocumentBar tab={tab}>
                <FlexColumn
                  fullWidth
                  fullHeight
                  sx={{ alignItems: "center", justifyContent: "center" }}
                >
                  <LoadingSpinner />
                </FlexColumn>
              </WithDocumentBar>
            }
          >
            <Model3DEditor
              key={reloadCount}
              url={pinnedEditorUrl}
              name={asset.name}
              onSave={persistBlob}
              active={active && showEditor}
              documentBar={workspaceDocumentBar(tab)}
              onDirtyChange={handleDirtyChange}
              externallyChanged={externallyChanged}
              onReloadExternal={reloadExternal}
              onDismissExternal={dismissExternal}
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
