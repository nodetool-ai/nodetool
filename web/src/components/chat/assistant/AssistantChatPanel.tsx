/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import { memo, useCallback, useEffect, useMemo, type ReactNode } from "react";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import {
  isModelSelected,
  type ChatSource,
  type UiContext,
  type UiDocumentRef
} from "@nodetool-ai/protocol";

import {
  FlexColumn,
  LoadingSpinner,
  Text,
  SPACING,
  getSpacingPx
} from "../../ui_primitives";
import ChatView, { type ChatAutoSend } from "../containers/ChatView";
import ChatPanelHeader from "../containers/ChatPanelHeader";
import useGlobalChatStore from "../../../stores/GlobalChatStore";
import { useChatDraftStore } from "../../../stores/ChatDraftStore";
import { useChatViewThread } from "../../../hooks/chat/useChatViewThread";
import useThreadModel from "../../../hooks/chat/useThreadModel";
import { useInStudio } from "../../../studio/StudioContext";
import type { DocsTopic } from "../../../config/docsLinks";
import type { BuildUiContextOptions } from "../../../lib/chat/uiContext";

const styles = (_theme: Theme) =>
  css({
    "&": {
      height: "100%",
      minHeight: 0,
      display: "flex",
      flexDirection: "column"
    },
    // The dock's header actions sit 8px in from the window edge. The
    // composer lines up with them instead of touching the edge.
    "& .chat-view": {
      padding: `0 ${getSpacingPx(SPACING.md)} ${getSpacingPx(
        SPACING.md
      )} ${getSpacingPx(SPACING.md)}`
    },
    "& .chat-input-section": {
      width: "100%",
      maxWidth: "100%"
    },
    "& .chat-thread-container": {
      maxWidth: "100%",
      paddingBottom: getSpacingPx(SPACING.md)
    }
  });

interface AssistantChatPanelProps {
  chatSource: ChatSource;
  focused?: UiDocumentRef | null;
  getSelection?: () => UiContext["selection"];
  workflowId?: string | null;
  systemPrompt?: string;
  welcomeTitle: string;
  welcomeBody: string;
  WelcomeIcon?: typeof AutoAwesomeIcon;
  docsTopic?: DocsTopic;
  docsLabel?: string;
  composerPlaceholder?: string;
  requireToolSupport?: boolean;
  onThreadId?: (threadId: string | null) => void;
  /** Runs before each message is sent, such as saving an open draft. */
  beforeSend?: () => Promise<void>;
  focusMessage?: { threadId: string; messageId: string; requestId: number } | null;
  /** How assistant edits apply to the focused Markdown document. */
  documentEditMode?: "staged" | "direct" | null;
  /** Extra controls rendered at the start of the header action strip. */
  headerActions?: ReactNode;
  /**
   * A first turn to send for the user once the panel can. With no model
   * picked it lands in the composer instead, ready to send.
   */
  autoSend?: ChatAutoSend | null;
}

/** How long an auto-send waits for a model to load before it drafts instead. */
export const AUTO_SEND_MODEL_WAIT_MS = 3000;

/**
 * Shared chat chrome for every editor assistant. Each location only supplies
 * its welcome copy, focused document, and a send-time selection snapshot.
 */
const AssistantChatPanel = ({
  chatSource,
  focused,
  getSelection,
  workflowId,
  systemPrompt,
  welcomeTitle,
  welcomeBody,
  WelcomeIcon = AutoAwesomeIcon,
  docsTopic,
  docsLabel,
  composerPlaceholder,
  requireToolSupport = true,
  onThreadId,
  beforeSend,
  focusMessage,
  documentEditMode,
  headerActions,
  autoSend
}: AssistantChatPanelProps) => {
  const theme = useTheme();
  const cssStyles = useMemo(() => styles(theme), [theme]);
  const hideModelPicker = useInStudio();

  const connect = useGlobalChatStore((state) => state.connect);
  const loadMessages = useGlobalChatStore((state) => state.loadMessages);
  const {
    threadId,
    messages,
    isLoadingThread,
    runtime,
    selectThread,
    createThread,
    sendMessage,
    stopGeneration
  } = useChatViewThread({ isolated: true });

  // This panel's conversation keeps its own model, independent of the chat
  // tabs and the other assistant panels.
  const { model, setModel } = useThreadModel(threadId);

  useEffect(() => { onThreadId?.(threadId); }, [onThreadId, threadId]);

  useEffect(() => {
    if (!focusMessage?.threadId) return;
    const targetThread = focusMessage.threadId;
    const targetMessage = focusMessage.messageId;
    let cancelled = false;
    selectThread(targetThread);
    const loadUntilFound = async () => {
      const seenCursors = new Set<string>();
      let state = useGlobalChatStore.getState();
      if (!state.messageCache[targetThread]?.some((message) => message.id === targetMessage)) {
        await loadMessages(targetThread);
        state = useGlobalChatStore.getState();
      }
      while (!cancelled && !state.messageCache[targetThread]?.some((message) => message.id === targetMessage)) {
        const cursor = state.messageCursors[targetThread];
        if (!cursor || seenCursors.has(cursor)) break;
        seenCursors.add(cursor);
        await loadMessages(targetThread, cursor);
        state = useGlobalChatStore.getState();
      }
    };
    void loadUntilFound().catch((error) => console.error("Failed to load chat message:", error));
    return () => { cancelled = true; };
  }, [focusMessage?.threadId, focusMessage?.messageId, focusMessage?.requestId, loadMessages, selectThread]);

  useEffect(() => {
    connect().catch((err) => {
      console.error(`Failed to connect ${chatSource} chat:`, err);
    });
  }, [connect, chatSource]);

  // No model to send with: once the wait is over, the prompt lands in the
  // composer of a new conversation so one click sends it.
  const modelReady = isModelSelected(model);
  useEffect(() => {
    if (!autoSend || modelReady) {
      return undefined;
    }
    const timer = setTimeout(() => {
      if (!autoSend.claim()) {
        return;
      }
      void createThread()
        .then((id) => useChatDraftStore.getState().setDraft(id, autoSend.prompt))
        .catch((err) => {
          console.error(`Failed to draft ${chatSource} prompt:`, err);
        });
    }, AUTO_SEND_MODEL_WAIT_MS);
    return () => clearTimeout(timer);
  }, [autoSend, chatSource, createThread, modelReady]);

  const chatStatus =
    runtime.status === "idle" || runtime.status === "stopping"
      ? "connected"
      : runtime.status;

  const handleNewChat = useCallback(async () => {
    try {
      await createThread();
    } catch (err) {
      console.error(`Failed to start new ${chatSource} chat:`, err);
    }
  }, [createThread, chatSource]);

  const send = useCallback<typeof sendMessage>(
    async (...args) => {
      if (beforeSend) {
        try {
          await beforeSend();
        } catch (err) {
          console.error(`Failed to prepare ${chatSource} message:`, err);
        }
      }
      return sendMessage(...args);
    },
    [beforeSend, chatSource, sendMessage]
  );

  const uiContext = useCallback((): BuildUiContextOptions => {
    return {
      focused: focused ?? undefined,
      selection: getSelection?.() ?? undefined,
      documentEditMode: documentEditMode ?? undefined
    };
  }, [documentEditMode, focused, getSelection]);

  const welcomePlaceholder = useMemo(
    () => (
      <FlexColumn
        align="center"
        justify="center"
        fullHeight
        padding={3}
        sx={{ textAlign: "center" }}
      >
        <WelcomeIcon fontSize="large" sx={{ mb: 1.5, opacity: 0.5 }} />
        <Text size="big" sx={{ mb: 1 }}>
          {welcomeTitle}
        </Text>
        <Text size="small" color="secondary" sx={{ maxWidth: 280 }}>
          {welcomeBody}
        </Text>
      </FlexColumn>
    ),
    [WelcomeIcon, welcomeTitle, welcomeBody]
  );

  return (
    <div css={cssStyles}>
      <ChatPanelHeader
        onNewChat={handleNewChat}
        onSelectThread={selectThread}
        threadId={threadId}
        docsTopic={docsTopic}
        docsLabel={docsLabel}
        extraActions={headerActions}
      />
      <div style={{ flex: 1, minHeight: 0 }}>
        <ChatView
          status={chatStatus}
          messages={messages}
          workflowId={workflowId}
          sendMessage={send}
          progress={runtime.progress.current}
          total={runtime.progress.total}
          progressMessage={runtime.statusMessage}
          model={model}
          onModelChange={setModel}
          hideModelPicker={hideModelPicker}
          onStop={stopGeneration}
          onNewChat={handleNewChat}
          requireToolSupport={requireToolSupport}
          noMessagesPlaceholder={
            isLoadingThread ? (
              <LoadingSpinner size="medium" text="Loading chat" />
            ) : (
              welcomePlaceholder
            )
          }
          threadId={threadId}
          focusMessage={threadId === focusMessage?.threadId ? focusMessage : null}
          currentPlanningUpdate={runtime.planningUpdate}
          currentTaskUpdate={runtime.taskUpdate}
          currentLogUpdate={runtime.logUpdate}
          runningToolCallId={runtime.runningToolCallId}
          systemPrompt={systemPrompt}
          composerPlaceholder={composerPlaceholder}
          chatSource={chatSource}
          uiContext={uiContext}
          autoSend={autoSend}
        />
      </div>
    </div>
  );
};

export default memo(AssistantChatPanel);
