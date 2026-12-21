/**
 * Route entry for the creative canvas prototype: `/canvas/:canvasId`.
 * `/canvas/new` creates a server-backed board and redirects to its id.
 */

import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ReactFlowProvider } from "@xyflow/react";
import { useTheme } from "@mui/material/styles";
import type { StoreApi } from "zustand";

import {
  CreativeCanvasStoreContext,
  createCreativeCanvasStore,
  serializeDocument,
  useCreativeCanvas,
  type CreativeCanvasState
} from "./CreativeCanvasStore";
import {
  createServerCanvas,
  loadServerCanvas,
  saveServerCanvas
} from "./canvasPersistence";
import { CreativeCanvas } from "./CreativeCanvas";
import {
  BORDER_RADIUS,
  Box,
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
  const [store, setStore] = useState<StoreApi<CreativeCanvasState> | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const serverUpdatedAtRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  const initialTitleRef = useRef(initialTitle);
  const onTitleChangeRef = useRef(onTitleChange);
  onTitleChangeRef.current = onTitleChange;

  useEffect(() => {
    let cancelled = false;
    setStore(null);
    setLoadError(null);
    dirtyRef.current = false;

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
        serverUpdatedAtRef.current = loaded.serverUpdatedAt;
        setStore(createCreativeCanvasStore(doc));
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
  }, [canvasId, projectId]);

  useEffect(() => {
    if (!store) {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let saving = false;
    let pendingFlush = false;
    let disposed = false;

    const flushSave = async (): Promise<void> => {
      if (saving) {
        pendingFlush = true;
        return;
      }
      saving = true;
      dirtyRef.current = false;
      if (!disposed) {
        store.getState().setSaveStatus("saving");
      }
      try {
        const nextUpdatedAt = await saveServerCanvas(
          serializeDocument(store.getState()),
          serverUpdatedAtRef.current
        );
        serverUpdatedAtRef.current = nextUpdatedAt;
        if (!disposed) {
          store.getState().setSaveStatus("saved");
        }
      } catch (error) {
        console.error("Canvas save failed", error);
        dirtyRef.current = true;
        if (!disposed) {
          store.getState().setSaveStatus("error");
        }
      } finally {
        saving = false;
        if (pendingFlush && !disposed) {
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
      dirtyRef.current = true;
      clearTimeout(timer);
      timer = setTimeout(() => {
        void flushSave();
      }, SAVE_DELAY_MS);
    });

    return () => {
      disposed = true;
      clearTimeout(timer);
      unsubscribe();
      if (dirtyRef.current) {
        void saveServerCanvas(
          serializeDocument(store.getState()),
          serverUpdatedAtRef.current
        ).catch((error) => {
          console.error("Canvas flush on unmount failed", error);
        });
      }
    };
  }, [store]);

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

  if (!store) {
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
    <CreativeCanvasStoreContext.Provider value={store}>
      <ReactFlowProvider>
        <FlexRow sx={{ position: "relative", width: "100%", height: "100%", minHeight: 0 }}>
          <CreativeCanvas active={active} />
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
