/**
 * Route entry for the creative canvas prototype: `/canvas/:canvasId`.
 * `/canvas/new` creates a server-backed board and redirects to its id.
 */

import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ReactFlowProvider } from "@xyflow/react";
import { useTheme } from "@mui/material/styles";
import type { StoreApi } from "zustand";

import {
  CreativeCanvasStoreContext,
  createCreativeCanvasStore,
  serializeDocument,
  useCreativeCanvas,
  useCreativeCanvasStoreApi,
  type CreativeCanvasState
} from "./CreativeCanvasStore";
import {
  CanvasSaveConflictError,
  canvasDisplayTitle,
  createServerCanvas,
  isCanvasConflictError,
  loadServerCanvas,
  saveServerCanvas,
  saveServerCanvasCopy
} from "./canvasPersistence";
import {
  registerCanvasRenamer,
  type CanvasRenameHandler
} from "./canvasRenameRegistry";
import { CreativeCanvas } from "./CreativeCanvas";
import { useDocumentDraftStore } from "../../stores/DocumentDraftStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import { tabId } from "../../stores/WorkspaceTabsStore";
import { getErrorMessage } from "../../utils/errorHandling";
import { isPermanentSaveError } from "../../utils/saveErrors";
import ErrorBanner from "../support/ErrorBanner";
import {
  AlertBanner,
  BORDER_RADIUS,
  Box,
  Button,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  SPACING,
  Z_INDEX,
  getSpacingPx
} from "../ui_primitives";

const CanvasAgentPanel = lazy(() => import("./CanvasAgentPanel"));

const SAVE_DELAY_MS = 400;
const SAVE_RETRY_DELAYS_MS = [2_000, 5_000, 10_000] as const;
const AGENT_PANEL_WIDTH = 380;
const EDGE = getSpacingPx(SPACING.xl);

interface LoadedSession {
  store: StoreApi<CreativeCanvasState>;
  serverUpdatedAt: string | null;
}

interface CopySavedSnapshot {
  readonly revision: number;
  readonly viewport: CreativeCanvasState["viewport"];
}

const AgentDock = (): React.ReactElement => {
  const theme = useTheme();
  const open = useCreativeCanvas((state) => state.agentOpen);
  return (
    <FlexColumn
      sx={[
        {
          position: "absolute",
          top: 64,
          right: EDGE,
          bottom: EDGE,
          width: AGENT_PANEL_WIDTH,
          maxWidth: "calc(100% - 32px)",
          zIndex: Z_INDEX.sticky,
          borderRadius: BORDER_RADIUS.lg,
          border: `1px solid ${theme.vars.palette.divider}`,
          bgcolor: theme.vars.palette.background.paper,
          boxShadow: theme.shadows[8],
          overflow: "hidden",
          minHeight: 0
        },
        !open && { display: "none" }
      ]}
    >
      <Suspense fallback={null}>
        <CanvasAgentPanel />
      </Suspense>
    </FlexColumn>
  );
};

const CanvasConflictBanner = ({
  projectId,
  onReload,
  onCopySaved
}: {
  projectId?: string;
  onReload: () => void;
  onCopySaved?: (snapshot: CopySavedSnapshot) => void;
}): React.ReactElement | null => {
  const store = useCreativeCanvasStoreApi();
  const saveStatus = useCreativeCanvas((state) => state.saveStatus);
  const [copying, setCopying] = useState(false);

  const handleSaveCopy = useCallback(async () => {
    setCopying(true);
    try {
      const stateAtCopyStart = store.getState();
      const snapshot: CopySavedSnapshot = {
        revision: stateAtCopyStart.revision,
        viewport: stateAtCopyStart.viewport
      };
      const saved = await saveServerCanvasCopy(
        serializeDocument(stateAtCopyStart),
        projectId
      );
      onCopySaved?.(snapshot);
      useNotificationStore.getState().addNotification({
        type: "success",
        alert: true,
        dismissable: true,
        content: `Saved your changes as "${saved.title}".`
      });
    } catch (error) {
      useNotificationStore.getState().addNotification({
        type: "error",
        alert: true,
        dismissable: true,
        content: getErrorMessage(error, "Could not save canvas copy")
      });
    } finally {
      setCopying(false);
    }
  }, [store, projectId, onCopySaved]);

  if (saveStatus !== "conflict") {
    return null;
  }

  return (
    <Box
      sx={{
        position: "absolute",
        top: 56,
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: Z_INDEX.sticky,
        maxWidth: "min(640px, calc(100% - 32px))"
      }}
    >
      <AlertBanner
        severity="warning"
        compact
        action={
          <FlexRow sx={{ gap: SPACING.xs, alignItems: "center" }}>
            <Button
              size="small"
              variant="outlined"
              disabled={copying}
              onClick={() => void handleSaveCopy()}
            >
              {copying ? "Saving copy…" : "Save as copy"}
            </Button>
            <Button size="small" variant="contained" onClick={onReload}>
              Reload latest
            </Button>
          </FlexRow>
        }
      >
        This canvas changed in another tab. Autosave paused so neither set of edits is overwritten.
      </AlertBanner>
    </Box>
  );
};

const CanvasSaveErrorBanner = ({
  error,
  onRetry,
  onDismiss
}: {
  error: string | null;
  onRetry: () => void;
  onDismiss: () => void;
}): React.ReactElement | null => {
  const saveStatus = useCreativeCanvas((state) => state.saveStatus);
  if (!error || saveStatus !== "error") {
    return null;
  }

  return (
    <Box
      sx={{
        position: "absolute",
        top: 56,
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: Z_INDEX.sticky,
        maxWidth: "min(640px, calc(100% - 32px))"
      }}
    >
      <ErrorBanner
        compact
        report={{
          source: "operation-failure",
          summary: "Failed to save creative canvas",
          errorText: error
        }}
        retryLabel="Retry save"
        onRetry={onRetry}
        onDismiss={onDismiss}
      >
        {`Could not save your latest changes: ${error}`}
      </ErrorBanner>
    </Box>
  );
};

export interface CanvasDocumentHostProps {
  canvasId: string;
  /** Project this canvas belongs to, when opened inside a workspace tab. */
  projectId?: string;
  /** False when hosted in an inactive workspace tab, so global shortcuts pause. */
  active?: boolean;
  /** Initial title from the workspace tab when creating a fresh board. */
  initialTitle?: string;
  /** Called whenever the user renames the canvas so the tab bar stays in sync. */
  onTitleChange?: (title: string) => void;
}

export const CanvasDocumentHost = ({
  canvasId,
  projectId,
  active = true,
  initialTitle,
  onTitleChange
}: CanvasDocumentHostProps): React.ReactElement => {
  const [session, setSession] = useState<LoadedSession | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const initialTitleRef = useRef(initialTitle);
  const onTitleChangeRef = useRef(onTitleChange);
  onTitleChangeRef.current = onTitleChange;
  const retrySaveRef = useRef<(() => void) | null>(null);
  const markCopySavedRef = useRef<((snapshot: CopySavedSnapshot) => void) | null>(null);
  const documentTabId = tabId("canvas", canvasId);

  const handleReloadLatest = useCallback(() => {
    const drafts = useDocumentDraftStore.getState();
    drafts.setDirty(documentTabId, false);
    drafts.setSaving(documentTabId, false);
    setReloadNonce((count) => count + 1);
  }, [documentTabId]);

  const handleCopySaved = useCallback((snapshot: CopySavedSnapshot) => {
    markCopySavedRef.current?.(snapshot);
  }, []);

  const handleManualRetrySave = useCallback(() => {
    retrySaveRef.current?.();
  }, []);

  const handleDismissSaveError = useCallback(() => {
    setSaveError(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setSession(null);
    setLoadError(null);
    setSaveError(null);

    void loadServerCanvas(canvasId, projectId)
      .then((loaded) => {
        if (cancelled) {
          return;
        }
        const doc = { ...loaded.doc };
        if (
          initialTitleRef.current &&
          doc.revision === 0 &&
          doc.title === "Untitled canvas"
        ) {
          doc.title = initialTitleRef.current;
        }
        setSession({
          store: createCreativeCanvasStore(doc),
          serverUpdatedAt: loaded.serverUpdatedAt
        });
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        setLoadError(
          error instanceof Error ? error.message : "Could not load canvas"
        );
      });

    return () => {
      cancelled = true;
    };
  }, [canvasId, projectId, reloadNonce]);

  useEffect(() => {
    if (!session) {
      return;
    }
    const { store } = session;
    let serverUpdatedAt = session.serverUpdatedAt;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retryAttempt = 0;
    let saving = false;
    let inFlightPromise: Promise<void> | null = null;
    let pendingFlush = false;
    let dirty = false;
    let disposed = false;
    let conflicted = false;
    let copySavedForConflict = false;
    let suppressNextAutosave = false;

    const syncClosePolicy = (): void => {
      const drafts = useDocumentDraftStore.getState();
      const saveFailed = store.getState().saveStatus === "error";
      const hasUnprotectedConflict = conflicted && !copySavedForConflict;
      const needsProtection =
        dirty || pendingFlush || saveFailed || hasUnprotectedConflict;
      drafts.setDirty(documentTabId, needsProtection);
      drafts.setSaving(documentTabId, saving);
    };

    syncClosePolicy();

    const clearDebounceTimer = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };

    const clearRetryTimer = (): void => {
      if (retryTimer !== undefined) {
        clearTimeout(retryTimer);
        retryTimer = undefined;
      }
    };

    const handleSaveError = (error: unknown, logContext: string): void => {
      const message = getErrorMessage(error, "Could not save canvas");
      console.error(logContext, error);
      if (!disposed) {
        store.getState().setSaveStatus("error");
        setSaveError(message);
        if (
          !isPermanentSaveError(error) &&
          retryAttempt < SAVE_RETRY_DELAYS_MS.length
        ) {
          const delay = SAVE_RETRY_DELAYS_MS[retryAttempt];
          retryAttempt += 1;
          clearRetryTimer();
          retryTimer = setTimeout(() => {
            retryTimer = undefined;
            if (!disposed && !conflicted && dirty) {
              void flushSave();
            }
          }, delay);
        }
      } else if (!pendingFlush) {
        useNotificationStore.getState().addNotification({
          type: "error",
          alert: true,
          dismissable: true,
          content: `Could not save canvas changes: ${message}`
        });
      }
    };

    const flushSave = async (): Promise<void> => {
      if (conflicted) {
        return;
      }
      if (saving) {
        pendingFlush = true;
        return;
      }
      clearDebounceTimer();
      clearRetryTimer();
      saving = true;
      dirty = false;
      syncClosePolicy();
      if (!disposed) {
        store.getState().setSaveStatus("saving");
      }
      const run = (async () => {
        try {
          const nextUpdatedAt = await saveServerCanvas(
            serializeDocument(store.getState()),
            serverUpdatedAt
          );
          serverUpdatedAt = nextUpdatedAt;
          retryAttempt = 0;
          if (!disposed) {
            setSaveError(null);
            if (!pendingFlush && !dirty) {
              store.getState().setSaveStatus("saved");
            }
          }
        } catch (error) {
          dirty = true;
          if (isCanvasConflictError(error)) {
            conflicted = true;
            copySavedForConflict = false;
            pendingFlush = false;
            clearRetryTimer();
            if (!disposed) {
              setSaveError(null);
              store.getState().setSaveStatus("conflict");
              useNotificationStore.getState().addNotification({
                type: "warning",
                alert: true,
                dismissable: true,
                content:
                  "Canvas changed in another tab. Save as a copy or reload the latest version."
              });
            } else {
              useNotificationStore.getState().addNotification({
                type: "error",
                alert: true,
                dismissable: true,
                content:
                  "Could not save canvas changes because the canvas changed in another tab."
              });
            }
          } else {
            handleSaveError(error, "Canvas save failed");
          }
        } finally {
          saving = false;
          inFlightPromise = null;
          // Keep the serialized queue alive past unmount until the final dirty
          // revision settles so an in-flight write can never commit after a newer one.
          if (pendingFlush && !conflicted) {
            pendingFlush = false;
            void flushSave();
          } else if (disposed) {
            const drafts = useDocumentDraftStore.getState();
            drafts.setSaving(documentTabId, false);
            drafts.setDirty(documentTabId, false);
          } else {
            syncClosePolicy();
          }
        }
      })();
      inFlightPromise = run;
      await run;
    };

    const renameHandler: CanvasRenameHandler = async (nextTitle: string) => {
      const cleanTitle = canvasDisplayTitle(nextTitle);
      while (inFlightPromise) {
        await inFlightPromise;
      }
      if (disposed) {
        return;
      }
      if (conflicted) {
        throw new CanvasSaveConflictError(
          "Canvas changed in another tab. Reload or save as a copy before renaming."
        );
      }

      const previousTitle = store.getState().title;
      const hadPendingEdits = dirty;
      const previousSaveStatus = store.getState().saveStatus;
      clearDebounceTimer();
      clearRetryTimer();

      suppressNextAutosave = true;
      try {
        store.getState().setTitle(cleanTitle);
      } finally {
        suppressNextAutosave = false;
      }

      saving = true;
      dirty = false;
      syncClosePolicy();
      if (!disposed) {
        store.getState().setSaveStatus("saving");
      }

      let failed = false;
      let caughtError: unknown = null;
      const run = (async () => {
        try {
          const nextUpdatedAt = await saveServerCanvas(
            serializeDocument(store.getState()),
            serverUpdatedAt
          );
          serverUpdatedAt = nextUpdatedAt;
          retryAttempt = 0;
          if (!disposed) {
            setSaveError(null);
            if (!pendingFlush && !dirty) {
              store.getState().setSaveStatus("saved");
            }
          }
        } catch (error) {
          failed = true;
          caughtError = error;
          if (store.getState().title === cleanTitle) {
            suppressNextAutosave = true;
            try {
              store.setState({ title: previousTitle });
            } finally {
              suppressNextAutosave = false;
            }
          }
          if (isCanvasConflictError(error)) {
            conflicted = true;
            copySavedForConflict = false;
            pendingFlush = false;
            dirty = true;
            clearRetryTimer();
            if (!disposed) {
              setSaveError(null);
              store.getState().setSaveStatus("conflict");
            } else {
              useNotificationStore.getState().addNotification({
                type: "error",
                alert: true,
                dismissable: true,
                content:
                  "Could not save canvas changes because the canvas changed in another tab."
              });
            }
          } else if (hadPendingEdits) {
            dirty = true;
            handleSaveError(error, "Canvas rename save failed");
          } else {
            console.error("Canvas rename save failed", error);
            if (!disposed) {
              store.getState().setSaveStatus(previousSaveStatus);
            }
          }
        } finally {
          saving = false;
          inFlightPromise = null;
          if (pendingFlush && !conflicted) {
            pendingFlush = false;
            void flushSave();
          } else if (disposed) {
            const drafts = useDocumentDraftStore.getState();
            drafts.setSaving(documentTabId, false);
            drafts.setDirty(documentTabId, false);
          } else {
            syncClosePolicy();
          }
        }
      })();
      inFlightPromise = run;
      await run;
      if (failed) {
        throw caughtError;
      }
    };

    retrySaveRef.current = () => {
      if (disposed || conflicted) {
        return;
      }
      clearDebounceTimer();
      clearRetryTimer();
      retryAttempt = 0;
      dirty = true;
      void flushSave();
    };

    markCopySavedRef.current = (snapshot) => {
      if (!conflicted) {
        return;
      }
      const current = store.getState();
      if (
        current.revision === snapshot.revision &&
        current.viewport === snapshot.viewport
      ) {
        copySavedForConflict = true;
        dirty = false;
        syncClosePolicy();
      }
    };

    registerCanvasRenamer(canvasId, renameHandler);

    const unsubscribe = store.subscribe((state, previous) => {
      if (state.title !== previous.title) {
        onTitleChangeRef.current?.(state.title);
      }
      if (suppressNextAutosave) {
        return;
      }
      if (state.revision === previous.revision && state.viewport === previous.viewport) {
        return;
      }
      dirty = true;
      copySavedForConflict = false;
      retryAttempt = 0;
      clearRetryTimer();
      syncClosePolicy();
      if (conflicted) {
        return;
      }
      clearDebounceTimer();
      timer = setTimeout(() => {
        timer = undefined;
        void flushSave();
      }, SAVE_DELAY_MS);
    });

    return () => {
      disposed = true;
      clearDebounceTimer();
      clearRetryTimer();
      retrySaveRef.current = null;
      markCopySavedRef.current = null;
      registerCanvasRenamer(canvasId, null, renameHandler);
      unsubscribe();
      const willFlush = (dirty || pendingFlush) && !conflicted;
      if (willFlush) {
        void flushSave();
      } else if (!saving) {
        const drafts = useDocumentDraftStore.getState();
        drafts.setSaving(documentTabId, false);
        drafts.setDirty(documentTabId, false);
      }
    };
  }, [canvasId, documentTabId, session]);

  if (loadError) {
    return (
      <FlexRow
        sx={{
          width: "100%",
          height: "100%",
          alignItems: "center",
          justifyContent: "center",
          p: SPACING.xl
        }}
      >
        <Box sx={{ maxWidth: 480, width: "100%" }}>
          <ErrorBanner
            title="Could not load canvas"
            report={{
              source: "operation-failure",
              summary: "Failed to load creative canvas",
              errorText: loadError
            }}
            onRetry={handleReloadLatest}
          >
            {loadError}
          </ErrorBanner>
        </Box>
      </FlexRow>
    );
  }

  if (!session) {
    return (
      <FlexRow
        sx={{
          width: "100%",
          height: "100%",
          alignItems: "center",
          justifyContent: "center"
        }}
      >
        <LoadingSpinner />
      </FlexRow>
    );
  }

  return (
    <CreativeCanvasStoreContext.Provider value={session.store}>
      <ReactFlowProvider>
        <FlexRow sx={{ position: "relative", width: "100%", height: "100%", minHeight: 0 }}>
          <CreativeCanvas active={active} />
          <CanvasConflictBanner
            projectId={projectId}
            onReload={handleReloadLatest}
            onCopySaved={handleCopySaved}
          />
          <CanvasSaveErrorBanner
            error={saveError}
            onRetry={handleManualRetrySave}
            onDismiss={handleDismissSaveError}
          />
          <AgentDock />
        </FlexRow>
      </ReactFlowProvider>
    </CreativeCanvasStoreContext.Provider>
  );
};

const NewCanvasRedirect = (): React.ReactElement => {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    void createServerCanvas({ title: "Untitled canvas" })
      .then((created) => {
        if (!cancelled) {
          void navigate(`/canvas/${created.id}`, { replace: true });
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Could not create canvas");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [navigate, retryNonce]);

  return (
    <FlexRow
      sx={{
        width: "100%",
        height: "100%",
        alignItems: "center",
        justifyContent: "center",
        p: SPACING.xl
      }}
    >
      {error ? (
        <Box sx={{ maxWidth: 480, width: "100%" }}>
          <ErrorBanner
            title="Could not create canvas"
            report={{
              source: "operation-failure",
              summary: "Failed to create creative canvas",
              errorText: error
            }}
            onRetry={() => setRetryNonce((count) => count + 1)}
          >
            {error}
          </ErrorBanner>
        </Box>
      ) : (
        <LoadingSpinner />
      )}
    </FlexRow>
  );
};

const CreativeCanvasPage = (): React.ReactElement => {
  const { canvasId } = useParams<{ canvasId: string }>();
  if (!canvasId || canvasId === "new") {
    return <NewCanvasRedirect />;
  }
  return <CanvasDocumentHost key={canvasId} canvasId={canvasId} />;
};

export default CreativeCanvasPage;
