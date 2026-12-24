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
  createServerCanvas,
  isCanvasConflictError,
  loadServerCanvas,
  saveServerCanvas,
  saveServerCanvasCopy
} from "./canvasPersistence";
import { CreativeCanvas } from "./CreativeCanvas";
import { useNotificationStore } from "../../stores/NotificationStore";
import { getErrorMessage } from "../../utils/errorHandling";
import {
  AlertBanner,
  BORDER_RADIUS,
  Box,
  Button,
  FlexRow,
  LoadingSpinner,
  SPACING,
  Text,
  Z_INDEX,
  getSpacingPx
} from "../ui_primitives";

const CanvasAgentPanel = lazy(() => import("./CanvasAgentPanel"));

const SAVE_DELAY_MS = 400;
const AGENT_PANEL_WIDTH = 380;
const EDGE = getSpacingPx(SPACING.xl);

interface LoadedSession {
  store: StoreApi<CreativeCanvasState>;
  serverUpdatedAt: string | null;
}

const AgentDock = (): React.ReactElement => {
  const theme = useTheme();
  const open = useCreativeCanvas((state) => state.agentOpen);
  return (
    <Box
      sx={{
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
        display: open ? "flex" : "none",
        flexDirection: "column",
        minHeight: 0
      }}
    >
      <Suspense fallback={null}>
        <CanvasAgentPanel />
      </Suspense>
    </Box>
  );
};

const CanvasConflictBanner = ({
  projectId,
  onReload
}: {
  projectId?: string;
  onReload: () => void;
}): React.ReactElement | null => {
  const store = useCreativeCanvasStoreApi();
  const saveStatus = useCreativeCanvas((state) => state.saveStatus);
  const [copying, setCopying] = useState(false);

  const handleSaveCopy = useCallback(async () => {
    setCopying(true);
    try {
      const saved = await saveServerCanvasCopy(
        serializeDocument(store.getState()),
        projectId
      );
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
  }, [store, projectId]);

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
  const [reloadNonce, setReloadNonce] = useState(0);
  const initialTitleRef = useRef(initialTitle);
  const onTitleChangeRef = useRef(onTitleChange);
  onTitleChangeRef.current = onTitleChange;

  const handleReloadLatest = useCallback(() => {
    setReloadNonce((count) => count + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setSession(null);
    setLoadError(null);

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
    let saving = false;
    let pendingFlush = false;
    let dirty = false;
    let disposed = false;
    let conflicted = false;

    const flushSave = async (): Promise<void> => {
      if (conflicted) {
        return;
      }
      if (saving) {
        pendingFlush = true;
        return;
      }
      saving = true;
      dirty = false;
      if (!disposed) {
        store.getState().setSaveStatus("saving");
      }
      try {
        const nextUpdatedAt = await saveServerCanvas(
          serializeDocument(store.getState()),
          serverUpdatedAt
        );
        serverUpdatedAt = nextUpdatedAt;
        if (!disposed && !pendingFlush && !dirty) {
          store.getState().setSaveStatus("saved");
        }
      } catch (error) {
        dirty = true;
        if (isCanvasConflictError(error)) {
          conflicted = true;
          pendingFlush = false;
          if (!disposed) {
            store.getState().setSaveStatus("conflict");
            useNotificationStore.getState().addNotification({
              type: "warning",
              alert: true,
              dismissable: true,
              content:
                "Canvas changed in another tab. Save as a copy or reload the latest version."
            });
          }
        } else {
          console.error("Canvas save failed", error);
          if (!disposed) {
            store.getState().setSaveStatus("error");
          }
        }
      } finally {
        saving = false;
        // Keep the serialized queue alive past unmount until the final dirty
        // revision settles so an in-flight write can never commit after a newer one.
        if (pendingFlush && !conflicted) {
          pendingFlush = false;
          void flushSave();
        }
      }
    };

    const unsubscribe = store.subscribe((state, previous) => {
      if (state.title !== previous.title) {
        onTitleChangeRef.current?.(state.title);
      }
      if (state.revision === previous.revision && state.viewport === previous.viewport) {
        return;
      }
      dirty = true;
      if (conflicted) {
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(() => {
        void flushSave();
      }, SAVE_DELAY_MS);
    });

    return () => {
      disposed = true;
      clearTimeout(timer);
      unsubscribe();
      if ((dirty || pendingFlush) && !conflicted) {
        void flushSave();
      }
    };
  }, [session]);

  if (loadError) {
    return (
      <FlexRow
        sx={{
          width: "100%",
          height: "100%",
          alignItems: "center",
          justifyContent: "center"
        }}
      >
        <Text color="error">{loadError}</Text>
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
          <CanvasConflictBanner projectId={projectId} onReload={handleReloadLatest} />
          <AgentDock />
        </FlexRow>
      </ReactFlowProvider>
    </CreativeCanvasStoreContext.Provider>
  );
};

const NewCanvasRedirect = (): React.ReactElement => {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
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
  }, [navigate]);

  return (
    <FlexRow
      sx={{
        width: "100%",
        height: "100%",
        alignItems: "center",
        justifyContent: "center"
      }}
    >
      {error ? <Text color="error">{error}</Text> : <LoadingSpinner />}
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
