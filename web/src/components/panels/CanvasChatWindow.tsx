import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useState
} from "react";
import { useShallow } from "zustand/react/shallow";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { AutoAwesomeIcon, EditNoteIcon, HistoryIcon, OpenInFullIcon, CloseOutlinedIcon as CloseIcon, ForumOutlinedIcon } from "@nodetool-ai/ui/icons";

import {
  EditorButton,
  FlexColumn,
  Text,
  Tooltip,
  FlexRow,
  ScrollArea,
  SearchInput,
  SPACING,
  getSpacingPx,
  ResizeHandle
} from "../ui_primitives";
import useGlobalChatStore from "../../stores/GlobalChatStore";
import { useChatDraftStore } from "../../stores/ChatDraftStore";
import useCanvasChatDockStore, {
  type DockPosition
} from "../../stores/CanvasChatDockStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import {
  useCanvasDockResize,
  useCanvasDockEdgeResize
} from "../../hooks/handlers/useCanvasDockResize";
import ChatThreadView from "../chat/thread/ChatThreadView";
import ThreadList from "../chat/thread/ThreadList";
import type { ThreadInfo } from "../chat/types/thread.types";
import { threadPreview } from "../chat/utils/threadUtils";
import type { Message } from "../../stores/ApiTypes";
import { useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import { useDraggable } from "../../hooks/useDraggable";
import { cn } from "../editor_ui/editorUtils";
import ChatErrorBanner from "../chat/containers/ChatErrorBanner";
import CanvasMediaComposer from "./CanvasMediaComposer";
import "./CanvasChatWindow.css";

type ThreadStatus = React.ComponentProps<typeof ChatThreadView>["status"];

const EMPTY_MESSAGES: Message[] = [];

const TOOL_BUILDER_STARTERS = [
  {
    key: "exposeInputs",
    label: "Expose inputs to reuse as a tool",
    prompt:
      "Review this workflow and expose clean input and output nodes so I can run it again with different inputs."
  },
  {
    key: "addStep",
    label: "Add a step after the output",
    prompt:
      "Add another processing step to this workflow and connect it cleanly to the output."
  },
  {
    key: "makeApp",
    label: "Turn this into a reusable app",
    prompt:
      "Help me turn this workflow into a clean app form with the right input fields and output display."
  }
] as const;

/** Shift a drag offset so the window's rect stays inside the viewport. */
const clampToViewport = (
  node: HTMLElement | null,
  pos: DockPosition
): DockPosition => {
  if (!node || typeof window === "undefined") {
    return pos;
  }
  const rect = node.getBoundingClientRect();
  const margin = 8;
  let { x, y } = pos;
  if (rect.left < margin) x += margin - rect.left;
  if (rect.right > window.innerWidth - margin)
    x -= rect.right - (window.innerWidth - margin);
  if (rect.top < margin) y += margin - rect.top;
  if (rect.bottom > window.innerHeight - margin)
    y -= rect.bottom - (window.innerHeight - margin);
  return { x, y };
};

interface CanvasChatWindowProps {
  /** Whether the window is shown. A closed window stays mounted. */
  open: boolean;
  onClose: () => void;
  /** Anchor offsets (px) of the window's top-right corner in the viewport,
   *  and the most height the canvas leaves it above the workflow toolbar. */
  anchor: { top: number; right: number; maxHeight: string };
  /** Phones pin the window as a sheet above the toolbar; no drag or resize. */
  isMobile: boolean;
}

const MOBILE_POSITION: DockPosition = { x: 0, y: 0 };

/**
 * The canvas chat as its own floating window: a header with the thread
 * title and thread controls, the live thread (reusing {@link ChatThreadView}
 * so messages, media output and streaming indicators render as in a chat
 * tab), and the prompt at the foot.
 *
 * The header drags the window, the left and bottom edges resize it, and the
 * threads button reveals the conversation list inline. The expand button hands
 * the thread off to a workspace chat tab.
 */
const CanvasChatWindow: React.FC<CanvasChatWindowProps> = ({
  open,
  onClose,
  anchor,
  isMobile
}) => {
  const { t } = useTranslation();

  const {
    windowWidth,
    windowHeight,
    storePosition,
    setStorePosition,
    resetPosition,
    threadsOpen,
    setThreadsOpen
  } = useCanvasChatDockStore(
    useShallow((s) => ({
      windowWidth: s.windowWidth,
      windowHeight: s.windowHeight,
      storePosition: s.position,
      setStorePosition: s.setPosition,
      resetPosition: s.resetPosition,
      threadsOpen: s.threadsOpen,
      setThreadsOpen: s.setThreadsOpen
    }))
  );

  // Draggable window. `useDraggable` owns the transform; the final offset is
  // clamped on-screen and persisted on release so it survives reloads.
  const windowRef = useDraggable<HTMLDivElement>({
    handle: ".chat-window-header",
    cancel: "button, input, textarea",
    position: isMobile ? MOBILE_POSITION : storePosition,
    disabled: isMobile,
    onStop: (pos) => setStorePosition(clampToViewport(windowRef.current, pos))
  });
  const startResize = useCanvasDockResize(windowRef);
  const edgeResize = useCanvasDockEdgeResize(windowRef);

  // Keep the window on-screen when the viewport shrinks. Skipped on mobile,
  // where the window is pinned and a desktop offset must not be overwritten.
  useEffect(() => {
    if (typeof window === "undefined" || isMobile) {
      return undefined;
    }
    const onResize = () => {
      setStorePosition(
        clampToViewport(
          windowRef.current,
          useCanvasChatDockStore.getState().position
        )
      );
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [setStorePosition, windowRef, isMobile]);

  const { chatError, clearChatError } = useGlobalChatStore(
    useShallow((state) => ({
      chatError: state.error,
      clearChatError: state.clearError
    }))
  );

  const navigate = useNavigate();
  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  const [searchQuery, setSearchQuery] = useState("");

  // Keep the thread list populated for the inline threads panel. `fetchThreads`
  // is the one loader: the query hook that used to live here fetched the same
  // rows and wrote them into this store, so the two raced on the same state.
  const { threadsLoaded, fetchThreads } = useGlobalChatStore(
    useShallow((state) => ({
      threadsLoaded: state.threadsLoaded,
      fetchThreads: state.fetchThreads
    }))
  );
  useEffect(() => {
    if (!threadsLoaded) {
      void fetchThreads();
    }
  }, [threadsLoaded, fetchThreads]);

  const {
    messages,
    rawStatus,
    current,
    total,
    statusMessage,
    runningToolCallId,
    currentPlanningUpdate,
    currentTaskUpdate,
    currentLogUpdate
  } = useGlobalChatStore(
    useShallow((state) => ({
      messages: state.currentThreadId
        ? (state.messageCache[state.currentThreadId] ?? EMPTY_MESSAGES)
        : EMPTY_MESSAGES,
      rawStatus: state.status,
      current: state.progress.current,
      total: state.progress.total,
      statusMessage: state.statusMessage,
      runningToolCallId: state.currentRunningToolCallId,
      currentPlanningUpdate: state.currentPlanningUpdate,
      currentTaskUpdate: state.currentTaskUpdate,
      currentLogUpdate: state.currentLogUpdate
    }))
  );

  const {
    currentThreadId,
    threads,
    threadWorkflowId,
    workflowId,
    messageCache,
    title,
    createNewThread,
    switchThread,
    deleteThread
  } = useGlobalChatStore(
    useShallow((state) => ({
      currentThreadId: state.currentThreadId,
      threads: state.threads,
      threadWorkflowId: state.threadWorkflowId,
      workflowId: state.workflowId,
      messageCache: state.messageCache,
      title: state.currentThreadId
        ? (state.threads[state.currentThreadId]?.title ?? null)
        : null,
      createNewThread: state.createNewThread,
      switchThread: state.switchThread,
      deleteThread: state.deleteThread
    }))
  );

  // ChatThreadView's status union excludes "stopping" — map it like GlobalChat.
  const status: ThreadStatus =
    rawStatus === "stopping" ? "connected" : rawStatus;

  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );

  const handleNewConversation = useCallback(async () => {
    try {
      const id = await createNewThread();
      switchThread(id);
      setThreadsOpen(false);
    } catch (err) {
      console.error("Failed to create new conversation:", err);
    }
  }, [createNewThread, switchThread, setThreadsOpen]);

  const handleSelectThread = useCallback(
    (id: string) => {
      switchThread(id);
      setThreadsOpen(false);
    },
    [switchThread, setThreadsOpen]
  );

  const handleDeleteThread = useCallback(
    (id: string) => {
      deleteThread(id).catch((err) => {
        console.error("Failed to delete conversation:", err);
        addNotification({
          type: "error",
          content: t("i18n-next5.conversation.deleteFailed")
        });
      });
    },
    [deleteThread, addNotification, t]
  );

  const handleExpand = useCallback(() => {
    if (currentThreadId) {
      openTab({
        type: "chat",
        ref: currentThreadId,
        mode: "view",
        projectId:
          useGlobalChatStore.getState().threads[currentThreadId]?.project_id
      });
    }
    navigate("/workspace");
  }, [openTab, navigate, currentThreadId]);

  const getThreadPreview = useCallback(
    (threadId: string) =>
      threads[threadId]
        ? threadPreview(threads[threadId].title, messageCache[threadId])
        : t("i18n-next5.conversation.emptyPreview"),
    [threads, messageCache, t]
  );

  // Scope the editor's thread list to the open workflow: a thread belongs to
  // it if the server bound it (`workflow_id`) or the client did before it was
  // persisted (`threadWorkflowId`). With no workflow bound, show everything.
  const threadsWithMessages = useMemo<Record<string, ThreadInfo>>(() => {
    const query = searchQuery.trim().toLowerCase();
    const result: Record<string, ThreadInfo> = {};
    for (const [id, thread] of Object.entries(threads)) {
      if (workflowId) {
        const threadWorkflow =
          thread.workflow_id ?? threadWorkflowId[id] ?? null;
        if (threadWorkflow !== workflowId) continue;
      }
      if (query) {
        const preview = getThreadPreview(id).toLowerCase();
        if (
          !preview.includes(query) &&
          !(thread.title || "").toLowerCase().includes(query)
        )
          continue;
      }
      result[id] = {
        id: thread.id,
        title: thread.title ?? undefined,
        updatedAt: thread.updated_at,
        messages: messageCache[id] || []
      };
    }
    return result;
  }, [
    threads,
    threadWorkflowId,
    workflowId,
    messageCache,
    searchQuery,
    getThreadPreview
  ]);

  const handleStarterPrompt = useCallback(
    (prompt: string) => {
      if (currentThreadId) {
        useChatDraftStore.getState().setDraft(currentThreadId, prompt);
        return;
      }
      void createNewThread()
        .then((id) => {
          if (id) {
            useChatDraftStore.getState().setDraft(id, prompt);
          }
        })
        .catch((err) => {
          console.error("Failed to draft tool-builder prompt:", err);
        });
    },
    [createNewThread, currentThreadId]
  );

  return (
    <div
      ref={windowRef}
      className={cn(
        "canvas-chat-window",
        !open && "closed",
        isMobile && "mobile"
      )}
      role="dialog"
      aria-label={t("i18n-next5.conversation.title")}
      style={
        isMobile
          ? {
              left: getSpacingPx(SPACING.sm),
              right: getSpacingPx(SPACING.sm),
              top: anchor.top,
              height: `min(${windowHeight}px, ${anchor.maxHeight})`
            }
          : {
              top: anchor.top,
              right: anchor.right,
              width: `min(${windowWidth}px, calc(100vw - 32px))`,
              height: `min(${windowHeight}px, ${anchor.maxHeight})`
            }
      }
    >
      {!isMobile && (
        <>
          <ResizeHandle
            orientation="vertical"
            edge="start"
            invert
            invisible
            thickness={SPACING.md}
            ariaLabel={t("i18n-next5.conversation.resizeWidth")}
            className="chat-window-resize-left"
            {...edgeResize.left}
          />
          <ResizeHandle
            orientation="horizontal"
            edge="end"
            invisible
            thickness={SPACING.md}
            ariaLabel={t("i18n-next5.conversation.resizeHeight")}
            className="chat-window-resize-bottom"
            {...edgeResize.bottom}
          />
          <div
            className="chat-window-resize-corner"
            onMouseDown={startResize("bottom-left")}
            aria-hidden
          />
        </>
      )}

      <div
        className="chat-window-header"
        onDoubleClick={isMobile ? undefined : resetPosition}
      >
        <span className="chat-window-mark" aria-hidden>
          <AutoAwesomeIcon />
        </span>
        <Text
          size="small"
          className="nt-web-canvas-chat-window-7d92c3-sx-1"
        >
          {title || t("i18n-next5.conversation.title")}
        </Text>
        <FlexRow gap={SPACING.micro} align="center" className="nt-web-canvas-chat-window-7d92c3-sx-2">
          <Tooltip title={t("i18n-next5.conversation.openWorkspaceTab")}>
            <button
              type="button"
              className="chat-window-btn"
              onClick={handleExpand}
              aria-label={t("i18n-next5.conversation.openWorkspaceTab")}
            >
              <OpenInFullIcon />
            </button>
          </Tooltip>
          <Tooltip title={t("i18n-next5.conversation.showThreads")}>
            <button
              type="button"
              className={cn("chat-window-btn", threadsOpen && "active")}
              onClick={() => setThreadsOpen(!threadsOpen)}
              aria-label={t("i18n-next5.conversation.showThreads")}
              aria-pressed={threadsOpen}
            >
              <HistoryIcon />
            </button>
          </Tooltip>
          <Tooltip title={t("i18n-next5.conversation.newConversation")}>
            <button
              type="button"
              className="chat-window-btn"
              onClick={() => void handleNewConversation()}
              aria-label={t("i18n-next5.conversation.newConversation")}
            >
              <EditNoteIcon />
            </button>
          </Tooltip>
          <Tooltip title={t("i18n-next5.conversation.close")}>
            <button
              type="button"
              className="chat-window-btn"
              onClick={onClose}
              aria-label={t("i18n-next5.conversation.close")}
            >
              <CloseIcon />
            </button>
          </Tooltip>
        </FlexRow>
      </div>

      <div className="chat-window-body">
        {messages.length === 0 &&
        status !== "loading" &&
        status !== "streaming" ? (
          <div className="chat-window-empty">
            <ForumOutlinedIcon />
            <Text
              size="small"
              className="nt-web-canvas-chat-window-7d92c3-sx-3"
            >
              {t("i18n-next5.conversation.toolBuilderTitle", "Tool builder")}
            </Text>
            <Text size="small" className="nt-web-canvas-chat-window-7d92c3-sx-4">
              {t(
                "i18n-next5.conversation.toolBuilderDescription",
                "Edit this workflow, expose inputs so anyone can reuse it, or turn it into an app."
              )}
            </Text>
            <FlexColumn
              gap={SPACING.xs}
              className="nt-web-canvas-chat-window-7d92c3-sx-5"
            >
              {TOOL_BUILDER_STARTERS.map((starter) => (
                <EditorButton
                  key={starter.key}
                  variant="outlined"
                  color="inherit"
                  density="compact"
                  onClick={() => handleStarterPrompt(starter.prompt)}
                  className="nt-web-canvas-chat-window-7d92c3-sx-6"
                >
                  {t(
                    `i18n-next5.conversation.toolBuilderStarters.${starter.key}`,
                    starter.label
                  )}
                </EditorButton>
              ))}
            </FlexColumn>
          </div>
        ) : (
          <ChatThreadView
            messages={messages}
            status={status}
            progress={current}
            total={total}
            progressMessage={statusMessage}
            runningToolCallId={runningToolCallId}
            currentPlanningUpdate={currentPlanningUpdate}
            currentTaskUpdate={currentTaskUpdate}
            currentLogUpdate={currentLogUpdate}
          />
        )}
        {threadsOpen && (
          <div className="chat-window-threads">
            <div className="chat-window-threads-head">
              <SearchInput
                placeholder={t("i18n-next5.conversation.searchThreads")}
                value={searchQuery}
                onChange={setSearchQuery}
                fullWidth
                showClear={false}
              />
              <Tooltip title={t("i18n-next5.conversation.closeThreads")}>
                <button
                  type="button"
                  className="chat-window-btn"
                  onClick={() => setThreadsOpen(false)}
                  aria-label={t("i18n-next5.conversation.closeThreads")}
                >
                  <CloseIcon />
                </button>
              </Tooltip>
            </div>
            <ScrollArea fullHeight>
              <ThreadList
                threads={threadsWithMessages}
                currentThreadId={currentThreadId}
                onNewThread={() => void handleNewConversation()}
                onSelectThread={handleSelectThread}
                onDeleteThread={handleDeleteThread}
                getThreadPreview={getThreadPreview}
              />
            </ScrollArea>
          </div>
        )}
      </div>

      <div className="chat-window-composer">
        {chatError && (
          <ChatErrorBanner error={chatError} onDismiss={clearChatError} />
        )}
        <CanvasMediaComposer />
      </div>
    </div>
  );
};

export default memo(CanvasChatWindow);
