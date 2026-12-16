/**
 * A Create tab: a prompt bar over a grid of image, video and audio takes.
 *
 * A tab is a Create session, a thread row of kind "create". It submits
 * through `generate_media`, one request per take, each tagged with the
 * session's thread, so a take makes no message row and a running render is
 * not stopped by a chat. The grid shows the session's takes (This tab) or
 * every take (All takes). It reads GenerationActivityStore, which lists every
 * generation the app started, and fills the rest from the server, so the tab
 * survives a reload with everything it showed.
 *
 * The Create view opened before tabs had sessions has no thread, and always
 * shows every take.
 */
import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import AutoAwesomeOutlinedIcon from "@mui/icons-material/AutoAwesomeOutlined";

import { ContextMenuProvider } from "../../providers/ContextMenuProvider";
import { useWorkflowManager } from "../../contexts/WorkflowManagerContext";
import { useEditVideoAsset } from "../../hooks/useEditVideoAsset";
import { useOnboardingStore } from "../../stores/OnboardingStore";
import { useAssetStore } from "../../stores/AssetStore";
import type { Asset } from "../../stores/ApiTypes";
import { useNotificationStore } from "../../stores/NotificationStore";
import {
  GLOBAL_CREATE_SESSION,
  createDraftOf,
  useCreateViewStore,
  CREATE_KINDS,
  type CreateKind,
  type CreateScope
} from "../../stores/CreateViewStore";
import { useAuth } from "../../stores/useAuth";
import {
  LOOSE_PROJECT_ID,
  creationProjectId,
  useWorkspaceTabsStore
} from "../../stores/WorkspaceTabsStore";
import ErrorBanner from "../support/ErrorBanner";
import { openPageTab } from "../workspace/openPageTab";
import {
  AutoGrid,
  BORDER_RADIUS,
  Box,
  EmptyState,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  MOTION,
  reducedMotion,
  ScrollArea,
  SHADOW,
  SPACING,
  TextLink,
  ToggleGroup,
  ToggleOption,
  TYPOGRAPHY,
  Z_INDEX
} from "../ui_primitives";
import CreateGridItem, { type CreateGridItemActions } from "./CreateGridItem";
import CreatePromptBar from "./CreatePromptBar";
import {
  applyTakeToPrompt,
  canOpenAsWorkflow,
  generationToWorkflowGraph,
  referenceFromItem,
  retakeRequest
} from "./createActions";
import type { CreateFeedItem } from "./createFeed";
import { nameSessionAfterPrompt } from "./openCreateSession";
import { submitCreateBatch } from "./submitCreateBatch";
import { useCreateFeed } from "./useCreateFeed";
import HomeStarters from "../simple_mode/HomeStarters";
import { noteFirstResult } from "../../lib/firstResult";

// The viewer carries the asset editors and renderers, so it loads on first open.
const AssetViewer = lazy(() => import("../assets/AssetViewer"));

/** Narrowest tile before the grid drops a column. */
const TILE_MIN_WIDTH = 200;
/** Widest the floating prompt bar grows, in px. */
const FLOATING_PROMPT_WIDTH = 720;
/** Room left under the grid so its last row scrolls clear of the floating bar. */
const FLOATING_PROMPT_CLEARANCE = "240px";

const errorText = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

interface CreateSurfaceProps {
  /** The session's thread id, or null for the Create view that has none. */
  sessionId?: string | null;
  /** The project the session's takes are filed into. */
  projectId?: string;
  /**
   * Set when the session is a media thread from before Create sessions. Its
   * tab starts in that kind and keeps the thread's title.
   */
  mediaThreadKind?: CreateKind;
  /**
   * Home feed: the grid lists all media, uploads
   * included, and the prompt bar floats over its foot instead of heading it.
   */
  home?: boolean;
  /** Active project name (kept for caller compatibility; top bar displays project context). */
  projectName?: string;
  /**
   * Optional action rendered right-aligned on Home's filter row (or top-right
   * when the filter row is hidden on an empty Home feed) until the user sees
   * their first result (`OnboardingStore.firstResult`).
   */
  headerAction?: React.ReactNode;
}

const CreateSurface = ({
  sessionId = null,
  projectId,
  mediaThreadKind,
  home = false,
  headerAction
}: CreateSurfaceProps) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const draftId = sessionId ?? GLOBAL_CREATE_SESSION;
  useEffect(() => {
    if (!sessionId || !mediaThreadKind) {
      return;
    }
    const store = useCreateViewStore.getState();
    if (!store.drafts[sessionId]) {
      store.startSession(sessionId, { mode: mediaThreadKind });
    }
    store.markTitled(sessionId);
  }, [sessionId, mediaThreadKind]);
  const scope = useCreateViewStore((s) => createDraftOf(s, draftId).scope);
  // A prompt carried in from Home or a starter is already written, so the
  // empty grid points at Generate instead of asking for a prompt (UX review,
  // Home F7).
  const promptWritten = useCreateViewStore(
    (s) => createDraftOf(s, draftId).prompt.trim().length > 0
  );
  const setScope = useCreateViewStore((s) => s.setScope);
  const workspaceProjectId = useWorkspaceTabsStore(
    (s) => s.activeProjectId ?? s.personalProjectId
  );
  const authUserId = useAuth((s) => s.user?.id ?? null);
  const activeProjectId =
    workspaceProjectId && workspaceProjectId !== LOOSE_PROJECT_ID
      ? workspaceProjectId
      : authUserId
        ? `personal:${authUserId}`
        : LOOSE_PROJECT_ID;
  const scopedProjectId =
    projectId ??
    (workspaceProjectId && workspaceProjectId !== LOOSE_PROJECT_ID
      ? workspaceProjectId
      : home
        ? activeProjectId
        : undefined);
  const effectiveProjectId = projectId ?? scopedProjectId;
  const showsSession = sessionId !== null && scope === "session";
  // Both Home and Create's "All takes" merge generated takes with the project's
  // Library assets so every result lands in one unified media feed.
  const feed = useCreateFeed(showsSession ? sessionId : null, {
    includeUploads: !showsSession,
    projectId: scopedProjectId
  });
  const focusRequest = useCreateViewStore((s) => (home ? s.focusRequest : 0));
  useEffect(() => {
    if (home && focusRequest > 0) {
      promptRef.current?.focus();
    }
  }, [home, focusRequest]);
  const floatingPrompt = home;
  // Home only: show one kind of media, or all of it. Reset when switching projects.
  const [kindFilter, setKindFilter] = useState<CreateKind | "all">("all");
  useEffect(() => {
    if (home) {
      setKindFilter("all");
    }
  }, [home, scopedProjectId]);
  const items = useMemo(
    () =>
      kindFilter === "all"
        ? feed.items
        : feed.items.filter((item) => item.kind === kindFilter),
    [feed.items, kindFilter]
  );
  // A finished take in this tab — or a freshly generated take on Home — is a
  // first result: it retires Home's first-run starters (UX review, Home F1).
  // Older library uploads (which carry no live `generation`) never trigger it.
  const hasFinishedTake =
    (showsSession && feed.items.some((item) => item.status === "generated")) ||
    (home &&
      feed.items.some(
        (item) => item.generation !== null && item.status === "generated"
      ));
  useEffect(() => {
    if (hasFinishedTake) {
      noteFirstResult("create");
    }
  }, [hasFinishedTake]);
  const requestTags = useMemo(() => {
    if (!sessionId && !effectiveProjectId) {
      return undefined;
    }
    return {
      ...(sessionId && { thread_id: sessionId }),
      ...(effectiveProjectId && { project_id: effectiveProjectId })
    };
  }, [sessionId, effectiveProjectId]);
  const addNotification = useNotificationStore((s) => s.addNotification);
  const createWorkflow = useWorkflowManager((s) => s.createNew);
  const openForegroundTab = useWorkspaceTabsStore((s) => s.openForegroundTab);
  const editVideoAsset = useEditVideoAsset();
  const [viewing, setViewing] = useState<Asset | null>(null);

  const fail = useCallback(
    (message: string) =>
      addNotification({ type: "error", content: message, alert: true }),
    [addNotification]
  );

  const loadAsset = useCallback(
    async (item: CreateFeedItem): Promise<Asset | null> => {
      if (item.asset) {
        return item.asset;
      }
      if (!item.assetId) {
        return null;
      }
      try {
        return await useAssetStore.getState().get(item.assetId);
      } catch (cause) {
        fail(t("create_view.item.loadFailed", { reason: errorText(cause) }));
        return null;
      }
    },
    [fail, t]
  );

  const actions = useMemo<CreateGridItemActions>(
    () => ({
      onOpen: (item) => {
        void loadAsset(item).then((asset) => asset && setViewing(asset));
      },
      onUse: (item) => {
        if (item.request !== null) {
          applyTakeToPrompt(item, draftId);
        } else {
          const reference = referenceFromItem(item, t);
          if (reference) {
            useCreateViewStore.getState().addReferences(draftId, [reference]);
          } else if (item.prompt) {
            useCreateViewStore.getState().setPrompt(draftId, item.prompt);
          }
        }
        promptRef.current?.focus();
      },
      onEdit: (item) => {
        if (canOpenAsWorkflow(item)) {
          void (async () => {
            try {
              const targetProjectId = creationProjectId();
              const workflow = await createWorkflow(targetProjectId, {
                name: item.prompt?.slice(0, 60) || t("create_view.item.workflowName"),
                graph: generationToWorkflowGraph(item)
              });
              openForegroundTab({
                type: "workflow",
                ref: workflow.id,
                mode: "edit",
                title: workflow.name,
                projectId: targetProjectId
              });
            } catch (cause) {
              fail(t("create_view.item.workflowFailed", { reason: errorText(cause) }));
            }
          })();
          return;
        }
        if (item.kind === "video") {
          void loadAsset(item).then((asset) => asset && editVideoAsset(asset));
          return;
        }
        if (item.assetId && item.kind === "image") {
          openForegroundTab({
            type: "image",
            ref: item.assetId,
            mode: "edit",
            title: item.prompt?.slice(0, 40) || t("create_view.item.sketchTitle"),
            projectId: creationProjectId()
          });
        }
      },
      onDownload: (item) => {
        const assetId = item.assetId;
        if (!assetId) {
          return;
        }
        void useAssetStore
          .getState()
          .download([assetId])
          .then(() =>
            addNotification({
              type: "success",
              content: t("create_view.item.downloaded", {
                name: item.prompt ?? assetId
              }),
              alert: true
            })
          )
          .catch((cause: unknown) =>
            fail(t("create_view.item.downloadFailed", { reason: errorText(cause) }))
          );
      },
      onRetake: (item) => {
        const request = retakeRequest(item);
        if (!request) {
          return;
        }
        const tagged =
          effectiveProjectId && request.project_id === undefined
            ? { ...request, project_id: effectiveProjectId }
            : request;
        void submitCreateBatch([tagged]).then(({ error }) => {
          if (error) {
            fail(t("create_view.retakeFailed", { reason: error.message }));
          }
        });
      },
      onSendToTimeline: (item) => {
        void loadAsset(item).then((asset) => asset && editVideoAsset(asset));
      },
      onOpenAsWorkflow: (item) => {
        void (async () => {
          try {
            const projectId = creationProjectId();
            const workflow = await createWorkflow(projectId, {
              name: item.prompt?.slice(0, 60) || t("create_view.item.workflowName"),
              graph: generationToWorkflowGraph(item)
            });
            openForegroundTab({
              type: "workflow",
              ref: workflow.id,
              mode: "edit",
              title: workflow.name,
              projectId
            });
          } catch (cause) {
            fail(t("create_view.item.workflowFailed", { reason: errorText(cause) }));
          }
        })();
      },
      onUseAsReference: (item) => {
        const reference = referenceFromItem(item, t);
        if (reference) {
          useCreateViewStore.getState().addReferences(draftId, [reference]);
          promptRef.current?.focus();
        }
      },
      onStartFrom: (item, mode) => {
        const reference = referenceFromItem(item, t);
        if (!reference) {
          return;
        }
        const store = useCreateViewStore.getState();
        store.setMode(draftId, mode);
        store.clearReferences(draftId);
        store.addReferences(draftId, [reference]);
        promptRef.current?.focus();
      },
      onOpenInSketch: (item) => {
        if (!item.assetId) {
          return;
        }
        openForegroundTab({
          type: "image",
          ref: item.assetId,
          mode: "edit",
          title: item.prompt?.slice(0, 40) || t("create_view.item.sketchTitle"),
          projectId: creationProjectId()
        });
      },
      onReusePrompt: (item) => {
        if (item.prompt) {
          useCreateViewStore.getState().setPrompt(draftId, item.prompt);
          promptRef.current?.focus();
        }
      },
      onStop: async (item) => {
        if (!item.generation) {
          return;
        }
        try {
          // Loaded on use: the tracker pulls in the chat store.
          const { cancelGeneration } = await import(
            "../../hooks/useGenerationActivityTracking"
          );
          await cancelGeneration(item.generation);
        } catch (cause) {
          fail(t("generations.stopFailed") + ` ${errorText(cause)}`);
        }
      }
    }),
    [addNotification, createWorkflow, draftId, editVideoAsset, effectiveProjectId, fail, loadAsset, openForegroundTab, t]
  );

  const handleClose = useCallback(() => setViewing(null), []);
  const focusPrompt = useCallback(() => promptRef.current?.focus(), []);
  const handleSent = useCallback(
    (prompt: string) => {
      if (sessionId) {
        void nameSessionAfterPrompt(sessionId, prompt).catch((cause: unknown) =>
          fail(t("create_view.renameFailed", { reason: errorText(cause) }))
        );
      }
    },
    [fail, sessionId, t]
  );
  const handleScope = useCallback(
    (_event: React.MouseEvent<HTMLElement>, next: CreateScope | null) => {
      if (next) {
        setScope(draftId, next);
      }
    },
    [draftId, setScope]
  );

  const handleKindFilter = useCallback(
    (_event: React.MouseEvent<HTMLElement>, next: CreateKind | "all" | null) => {
      if (next) {
        setKindFilter(next);
      }
    },
    []
  );
  const handleStarter = useCallback(
    (kind: CreateKind, prompt: string) => {
      const store = useCreateViewStore.getState();
      store.setKind(draftId, kind);
      store.setPrompt(draftId, prompt);
      promptRef.current?.focus();
    },
    [draftId]
  );
  const handleOpenDocuments = useCallback(() => {
    openPageTab("documents");
  }, []);
  const handleOpenExamples = useCallback(() => {
    openPageTab("examples");
  }, []);
  const firstResult = useOnboardingStore((s) => s.firstResult);
  const showHeaderAction = Boolean(headerAction && !firstResult);
  const hasDesktopHeaderContent = feed.items.length > 0 || showHeaderAction;
  const showStarters = home && feed.items.length === 0 && !feed.loadingOlder;

  const promptBar = (
    <CreatePromptBar
      promptRef={promptRef}
      sessionId={draftId}
      requestTags={requestTags}
      onSent={handleSent}
      floating={floatingPrompt}
    />
  );

  return (
    <FlexColumn
      fullWidth
      fullHeight
      className="create-surface"
      aria-label={t("create_view.title")}
      sx={{ overflow: "hidden", position: "relative" }}
    >
      {!floatingPrompt && promptBar}
      {sessionId !== null && (
        <FlexRow justify="flex-end" sx={{ px: SPACING.lg, pb: SPACING.sm }}>
          <ToggleGroup
            segmented
            exclusive
            size="small"
            value={scope}
            onChange={handleScope}
            aria-label={t("create_view.scope.label")}
          >
            <ToggleOption value="session">{t("create_view.scope.session")}</ToggleOption>
            <ToggleOption value="all">{t("create_view.scope.all")}</ToggleOption>
          </ToggleGroup>
        </FlexRow>
      )}
      {home && (
        <Box
          className="create-home-header"
          sx={(tTheme) => ({
            display: "flex",
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: SPACING.md,
            px: SPACING.lg,
            pt: SPACING.lg,
            ...(!hasDesktopHeaderContent && {
              [tTheme.breakpoints.up("md")]: {
                display: "none"
              }
            }),
            [tTheme.breakpoints.down("sm")]: {
              flexDirection: "column",
              alignItems: "stretch",
              gap: SPACING.sm
            }
          })}
        >
          {feed.items.length > 0 && (
            <ToggleGroup
              segmented
              exclusive
              size="small"
              value={kindFilter}
              onChange={handleKindFilter}
              aria-label={t("simple_entry.filter.label")}
              sx={(tTheme) => ({
                [tTheme.breakpoints.down("sm")]: {
                  width: "100%",
                  "& .MuiToggleButton-root": { flex: 1 }
                }
              })}
            >
              <ToggleOption value="all">{t("simple_entry.filter.all")}</ToggleOption>
              {CREATE_KINDS.map((kind) => (
                <ToggleOption key={kind} value={kind}>
                  {t(`simple_entry.filter.${kind}`)}
                </ToggleOption>
              ))}
            </ToggleGroup>
          )}
          <FlexRow
            align="center"
            justify="space-between"
            gap={SPACING.md}
            sx={(tTheme) => ({
              flex: 1,
              minWidth: 0,
              ...(!showHeaderAction && {
                [tTheme.breakpoints.up("md")]: {
                  display: "none"
                }
              }),
              [tTheme.breakpoints.down("sm")]: {
                flex: "none",
                width: "100%"
              }
            })}
          >
            <Box
              className="create-home-documents-link"
              sx={(tTheme) => ({
                display: "inline-flex",
                alignItems: "center",
                [tTheme.breakpoints.up("md")]: {
                  display: "none"
                }
              })}
            >
              <TextLink
                asButton
                type="button"
                onClick={handleOpenDocuments}
                sx={{
                  ...TYPOGRAPHY.sans.label,
                  color: theme.vars.palette.c_link ?? theme.vars.palette.primary.main,
                  whiteSpace: "nowrap"
                }}
              >
                {t("pass3_32.projects.home.viewAllDocuments", "View all documents")} →
              </TextLink>
            </Box>
            {showHeaderAction && (
              <Box sx={{ ml: "auto", flexShrink: 0 }}>{headerAction}</Box>
            )}
          </FlexRow>
        </Box>
      )}
      {feed.olderError && (
        <Box sx={{ px: SPACING.lg, pb: SPACING.sm }}>
          <ErrorBanner
            report={{
              source: "operation-failure",
              summary: showsSession
                ? "Create tab could not list its takes"
                : "Create view could not list older renders",
              errorText: feed.olderError.message
            }}
            onRetry={feed.refetchOlder}
          >
            {t(showsSession ? "create_view.sessionFailed" : "create_view.olderFailed")}
          </ErrorBanner>
        </Box>
      )}
      <ScrollArea
        sx={{
          flex: 1,
          minHeight: 0,
          px: SPACING.lg,
          // A phone already has the header gap above the grid.
          pt: floatingPrompt ? { xs: SPACING.sm, sm: SPACING.lg } : 0,
          // On a phone the bar docks below the grid instead of over it.
          pb: floatingPrompt
            ? { xs: SPACING.lg, sm: FLOATING_PROMPT_CLEARANCE }
            : SPACING.lg
        }}
      >
        {showStarters ? (
          <HomeStarters onPick={handleStarter} onOpenExamples={handleOpenExamples} />
        ) : items.length === 0 ? (
          feed.loadingOlder ? (
            <LoadingSpinner />
          ) : (
            <EmptyState
              icon={<AutoAwesomeOutlinedIcon />}
              title={t(showsSession ? "create_view.empty.sessionTitle" : "create_view.empty.title")}
              description={t(
                promptWritten
                  ? "create_view.empty.descriptionReady"
                  : "create_view.empty.description"
              )}
              actionText={promptWritten ? undefined : t("create_view.empty.action")}
              onAction={promptWritten ? undefined : focusPrompt}
            />
          )
        ) : (
          <AutoGrid
            minItemWidth={TILE_MIN_WIDTH}
            gap={SPACING.sm}
            role="list"
            aria-label={t("create_view.gridLabel")}
            // Home on a phone: two columns, as a photo library shows them.
            sx={
              home
                ? (theme) => ({
                    [theme.breakpoints.down("sm")]: {
                      gridTemplateColumns: "repeat(2, minmax(0, 1fr))"
                    }
                  })
                : undefined
            }
          >
            {items.map((item) => (
              <Box key={item.key} role="listitem" sx={{ minWidth: 0 }}>
                <CreateGridItem item={item} actions={actions} compact={home} />
              </Box>
            ))}
          </AutoGrid>
        )}
      </ScrollArea>
      {floatingPrompt && (
        <>
          <Box
            aria-hidden="true"
            className="create-floating-fade"
            sx={(tTheme) => ({
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              height: "112px",
              pointerEvents: "none",
              zIndex: Z_INDEX.sticky - 1,
              background: `linear-gradient(to bottom, transparent 0%, ${tTheme.vars.palette.background.default} 88%)`,
              [tTheme.breakpoints.down("sm")]: {
                display: "none"
              }
            })}
          />
          <Box
            className="create-floating-prompt"
            sx={(tTheme) => ({
              position: "absolute",
              bottom: tTheme.spacing(SPACING.xl),
              left: "50%",
              transform: "translateX(-50%)",
              width: `min(${FLOATING_PROMPT_WIDTH}px, calc(100% - ${tTheme.spacing(SPACING.xl * 2)}))`,
              zIndex: Z_INDEX.sticky,
              bgcolor: "background.paper",
              border: "1px solid",
              borderColor: "divider",
              borderRadius: BORDER_RADIUS.xl,
              boxShadow: SHADOW(tTheme).lg,
              transition: MOTION.border,
              ...reducedMotion({ transition: MOTION.none }),
              "&:focus-within": { borderColor: "primary.main" },
              // A phone has no room to float the bar over the grid: it docks
              // at the foot, full width, and the grid scrolls above it.
              [tTheme.breakpoints.down("sm")]: {
                position: "static",
                transform: "none",
                width: "100%",
                border: "none",
                borderTop: "1px solid",
                borderTopColor: "divider",
                borderRadius: 0,
                boxShadow: "none"
              }
            })}
          >
            {promptBar}
          </Box>
        </>
      )}
      {viewing && (
        <ContextMenuProvider active={false}>
          <Suspense fallback={null}>
            <AssetViewer asset={viewing} open onClose={handleClose} />
          </Suspense>
        </ContextMenuProvider>
      )}
    </FlexColumn>
  );
};

export default React.memo(CreateSurface);
