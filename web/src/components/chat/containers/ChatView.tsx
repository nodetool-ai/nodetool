/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import type { Theme } from "@mui/material/styles";
import { useCallback, useEffect, useMemo, useRef, useState, memo } from "react";
import { useTranslation } from "react-i18next";
import { isModelSelected, type ChatSource } from "@nodetool-ai/protocol";
import {
  Node,
  Edge,
  Message,
  MessageContent,
  PlanningUpdate,
  TaskUpdate,
  LogUpdate,
  LanguageModel,
  TodoItem
} from "../../../stores/ApiTypes";
import AddIcon from "@mui/icons-material/AddOutlined";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import {
  FlexColumn,
  FlexRow,
  SPACING,
  ToolbarIconButton,
  getSpacingPx,
  Z_INDEX
} from "../../ui_primitives";
import ChatThreadView from "../thread/ChatThreadView";
import { isCompactionMessage } from "../message/CompactionCard";
import ChatInputSection from "./ChatInputSection";
import ChatTitleMenu from "./ChatTitleMenu";
import ChatErrorBanner from "./ChatErrorBanner";
import { TaskDock } from "../composer/TaskDock";
import useGlobalChatStore from "../../../stores/GlobalChatStore";
import { getThreadRuntime } from "../../../core/chat/threadRuntime";
import { useNotificationStore } from "../../../stores/NotificationStore";
import { useThreadVersions } from "../../../serverState/useThreadVersions";
import { useCombo } from "../../../stores/KeyPressedStore";
import { useClipboard } from "../../../hooks/browser/useClipboard";
import { canTakeFocus, isTextInputActive } from "../../../utils/browser";
import {
  resolveUiContext,
  type UiContextInput
} from "../../../lib/chat/uiContext";
import {
  CHAT_COLUMN_MAX_WIDTH,
  type ChatCommand,
  type ChatStatus
} from "../types/chat.types";
import { conversationToMarkdown } from "../utils/conversationMarkdown";
import { isTitleFromQuestion, titleFromQuestion } from "../utils/threadUtils";
import type {
  ChatOutgoingMessage,
  MediaGenerationRequest
} from "../../../stores/MediaGenerationStore";

const styles = (theme: Theme) =>
  css({
    "&": {
      position: "relative",
      height: "100%",
      maxHeight: "100%",
      width: "100%",
      display: "flex",
      flexDirection: "row",
      overflow: "hidden",
      minHeight: 0,
      padding: theme.spacing(0, 6, 6, 6),
      // On a phone the 24px gutters plus the assistant turn's own inset
      // leave the reply a narrow strip down the middle of the screen.
      [theme.breakpoints.down("sm")]: {
        padding: theme.spacing(0, SPACING.md, SPACING.md)
      },
      "&[data-media-category]": {
        padding: 0,
        ".chat-thread-container": {
          maxWidth: "none",
          paddingBottom: 0,
          width: "100%",
          height: "100%"
        },
        ".chat-input-section": {
          position: "absolute",
          bottom: theme.spacing(3),
          left: "50%",
          transform: "translateX(-50%)",
          zIndex: Z_INDEX.dropdown,
          width: `calc(100% - ${theme.spacing(4)})`,
          maxWidth: `${CHAT_COLUMN_MAX_WIDTH}px`
        }
      }
    },
    ".chat-main": {
      position: "relative",
      flex: 1,
      minWidth: 0,
      display: "flex",
      flexDirection: "column",
      overflow: "hidden",
      paddingRight: 0
    },
    // Floats over the thread rather than reserving a row of its own.
    ".chat-overlay-actions": {
      position: "absolute",
      top: getSpacingPx(SPACING.md),
      right: getSpacingPx(SPACING.lg),
      zIndex: Z_INDEX.dropdown,
      "& svg": { fontSize: "var(--fontSizeNormal)" }
    },
    ".chat-overlay-title": {
      position: "absolute",
      top: getSpacingPx(SPACING.md),
      left: getSpacingPx(SPACING.lg),
      zIndex: Z_INDEX.dropdown,
      maxWidth: "50%",
      minWidth: 0,
      "& .chat-title-button": { maxWidth: "100%", minWidth: 0 }
    },
    "&::before": {
      content: '""',
      position: "absolute",
      inset: 0,
      pointerEvents: "none",
      background: `radial-gradient(circle at top center, rgb(${theme.vars.palette.common.whiteChannel} / 0.035), transparent 38%)`
    },
    ".chat-thread-container": {
      flex: 1,
      minHeight: 0,
      display: "flex",
      flexDirection: "column",
      paddingBottom: theme.spacing(2),
      width: "100%",
      maxWidth: `${CHAT_COLUMN_MAX_WIDTH}px`,
      alignSelf: "center"
    },
    // The conversation scrolls across the whole panel, so the wheel works over
    // the margins and the scrollbar sits at the panel edge. The message list
    // keeps itself to the reading column.
    ".chat-thread-container.has-thread": {
      maxWidth: "none"
    },
    // The new chat: greeting and composer as one block in the middle, a
    // little above centre so the composer sits at eye height.
    ".chat-main.empty-centered": {
      justifyContent: "center",
      paddingBottom: "12vh",
      // A phone keeps the composer at the bottom, where the thumb reaches
      // and where it stays once the first message is sent.
      [theme.breakpoints.down("sm")]: {
        justifyContent: "flex-end",
        paddingBottom: 0
      }
    },
    ".chat-main.empty-centered .chat-thread-container": {
      flex: "0 1 auto",
      paddingBottom: theme.spacing(SPACING.xl)
    },
    ".chat-main.empty-centered .chat-welcome": {
      flex: "0 1 auto",
      paddingTop: 0,
      paddingBottom: 0
    },
    ".chat-main.empty-centered .chat-input-section": {
      marginTop: 0
    },
    ".chat-controls": {
      padding: "0",
      marginTop: "auto",
      zIndex: Z_INDEX.dropdown,
      display: "flex",
      alignItems: "center",
      gap: getSpacingPx(SPACING.md)
    },
    ".chat-composer-wrapper": {
      flex: 1,
      minWidth: 0,
      width: "100%",
      maxWidth: `${CHAT_COLUMN_MAX_WIDTH}px`,
      alignSelf: "center"
    }
  });

type ChatViewProps = {
  status: ChatStatus;
  /** Elapsed reply time supplied by a deterministic demo replay. */
  replayElapsedSeconds?: number;
  progress: number;
  total: number;
  messages: Array<Message>;
  model?: LanguageModel;
  graph?: {
    nodes: Node[];
    edges: Edge[];
  };
  sendMessage: (message: Message) => Promise<void>;
  progressMessage: string | null;
  onModelChange?: (model: LanguageModel) => void;
  onStop?: () => void;
  onNewChat?: () => void;
  /** Context-specific system-prompt addendum appended to the base chat prompt. */
  systemPrompt?: string;
  /**
   * Overrides for the `ui_context` sent with each message. Surfaces that aren't
   * workspace tabs (the App Builder) name their focused document here; surfaces
   * with a selection worth telling the agent about pass it too. When omitted the
   * context is derived from the open workspace tabs. Pass a function to read
   * the selection at send time.
   */
  uiContext?: UiContextInput;
  /** Chat surface that sent this turn. Always attached to `ui_context.source`. */
  chatSource?: ChatSource;
  currentPlanningUpdate?: PlanningUpdate | null;
  currentTaskUpdate?: TaskUpdate | null;
  currentLogUpdate?: LogUpdate | null;
  runningToolCallId?: string | null;
  /**
   * Optional React node to display when there are no messages yet.
   */
  noMessagesPlaceholder?: React.ReactNode;
  /**
   * Before the first message, sit the placeholder and the composer together
   * in the middle of the panel, as Claude's new chat does.
   */
  centerEmptyState?: boolean;
  onInsertCode?: (text: string, language?: string) => void;
  allowedProviders?: string[];
  /** Hide non-tool-capable models in the composer's language model picker. */
  requireToolSupport?: boolean;
  workflowId?: string | null;
  /** Override the composer's textarea placeholder. */
  composerPlaceholder?: string;
  /** Hide the language-model chip (the Studio shell pins the model). */
  hideModelPicker?: boolean;
  /**
   * Show a "New chat" button above the thread. For surfaces with no chrome of
   * their own (the workspace chat tab); panels that already carry a header
   * with its own new-chat button leave it off. Defaults to off.
   */
  showNewChatButton?: boolean;
  /**
   * Show the thread title with a menu (rename, copy, delete) at the top of a
   * conversation, as claude.ai does. Surfaces whose own header names the
   * thread leave it off.
   */
  showTitleMenu?: boolean;
  /**
   * Bind thread-scoped store reads (todos) to this thread instead of the
   * store's current one. Pass it when the surface renders a specific thread
   * (e.g. a workspace chat tab) that may not be `currentThreadId`. `null`
   * means the surface has no thread yet; leave it out to follow the current one.
   */
  threadId?: string | null;
  focusMessage?: { messageId: string; requestId: number } | null;
  /** A deterministic replay owns thread scrolling. */
  externalScroll?: boolean;
  /**
   * A prompt to send on the user's behalf as soon as the view is connected
   * and has a model. `claim` returns false when another surface already sent
   * it, so two mounted views never send it twice.
   */
  autoSend?: ChatAutoSend | null;
};

export interface ChatAutoSend {
  prompt: string;
  claim: () => boolean;
  /** Told once whether the claimed prompt reached the server. */
  onSettled?: (sent: boolean) => void;
}

/**
 * Only a surface that names no thread follows the store's current one. `null`
 * is a thread not created yet: an isolated agent panel falling through to the
 * current thread would take a chat tab's composer seeds and show its todos.
 */
const resolveThreadId = (
  threadId: string | null | undefined,
  currentThreadId: string | null
): string | null => (threadId === undefined ? currentThreadId : threadId);

// Stable empty-array sentinel so the Zustand selector below returns the same
// reference across renders when the current thread has no todos — returning a
// fresh `[]` triggered React's "Maximum update depth exceeded" loop.
const NO_TODOS: TodoItem[] = [];

/** A thought block is the model's, not the user's; a resend carries the rest. */
const isSendableBlock = (
  block: Extract<Message["content"], unknown[]>[number]
): block is MessageContent => block.type !== "thought";

/** A user turn's content, normalized to the block list a resend needs. */
const messageBlocks = (message: Message): MessageContent[] | null => {
  if (Array.isArray(message.content)) {
    return message.content.filter(isSendableBlock);
  }
  if (typeof message.content === "string") {
    return [{ type: "text", text: message.content }];
  }
  return null;
};

const ChatView = ({
  status,
  replayElapsedSeconds,
  progress,
  total,
  messages,
  model,
  sendMessage,
  progressMessage,
  onModelChange,
  onStop,
  onNewChat,
  systemPrompt,
  uiContext,
  chatSource,
  currentPlanningUpdate,
  currentTaskUpdate,
  currentLogUpdate,
  externalScroll = false,
  noMessagesPlaceholder,
  centerEmptyState = false,
  graph,
  onInsertCode,
  runningToolCallId,
  allowedProviders,
  requireToolSupport,
  workflowId,
  composerPlaceholder,
  hideModelPicker,
  showNewChatButton = false,
  showTitleMenu = false,
  threadId,
  focusMessage,
  autoSend
}: ChatViewProps) => {
  const theme = useTheme();
  const { t } = useTranslation();
  const cssStyles = useMemo(() => styles(theme), [theme]);
  const rootRef = useRef<HTMLDivElement>(null);

  const buildOutgoing = useCallback(
    (
      content: MessageContent[],
      mediaGeneration?: MediaGenerationRequest
    ): ChatOutgoingMessage => {
      const isMedia = Boolean(
        mediaGeneration && mediaGeneration.mode !== "chat"
      );
      return {
        type: "message",
        name: "",
        role: "user",
        provider: isMedia
          ? (mediaGeneration?.provider ?? model?.provider)
          : model?.provider,
        model: isMedia ? (mediaGeneration?.model ?? model?.id) : model?.id,
        content,
        system_prompt: systemPrompt,
        ui_context: resolveUiContext(uiContext, chatSource),
        graph: isMedia ? undefined : graph,
        workflow_id: workflowId ?? undefined,
        workflow_target: !isMedia && graph ? "workflow" : undefined,
        media_generation: isMedia ? mediaGeneration : null
      };
    },
    [model, systemPrompt, uiContext, chatSource, graph, workflowId]
  );

  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );

  const effectiveThreadId = useGlobalChatStore((state) =>
    resolveThreadId(threadId, state.currentThreadId)
  );
  const [failedSubmission, setFailedSubmission] = useState<{
    threadId: string | null;
  } | null>(null);

  const handleSendMessage = useCallback(
    async (
      content: MessageContent[],
      _prompt?: string,
      mediaGeneration?: MediaGenerationRequest
    ) => {
      try {
        await sendMessage(buildOutgoing(content, mediaGeneration));
        setFailedSubmission(null);
        return true;
      } catch (error) {
        setFailedSubmission({ threadId: effectiveThreadId });
        console.error("Error sending message:", error);
        addNotification({
          type: "error",
          content: t("i18n-next23.chat.errors.sendMessage", {
            error: error instanceof Error ? error.message : String(error)
          })
        });
        return false;
      }
    },
    [sendMessage, buildOutgoing, addNotification, effectiveThreadId, t]
  );

  const autoSentRef = useRef<ChatAutoSend | null>(null);
  // A failed turn leaves the thread in "error" until the next send, so waiting
  // for "connected" there would hold the prompt forever.
  const autoSendReady =
    (status === "connected" || status === "error") && isModelSelected(model);
  useEffect(() => {
    if (!autoSend || !autoSendReady || autoSentRef.current === autoSend) {
      return;
    }
    autoSentRef.current = autoSend;
    if (autoSend.claim()) {
      void handleSendMessage([{ type: "text", text: autoSend.prompt }]).then(
        (sent) => autoSend.onSettled?.(sent)
      );
    }
  }, [autoSend, autoSendReady, handleSendMessage]);

  const compactThread = useGlobalChatStore((state) => state.compactThread);
  const handleCompact = useCallback(async () => {
    if (!effectiveThreadId) {
      return;
    }
    try {
      await compactThread(effectiveThreadId);
    } catch (error) {
      addNotification({
        type: "error",
        content: t("i18n-next23.chat.errors.compact", {
          error: error instanceof Error ? error.message : String(error)
        })
      });
    }
  }, [compactThread, effectiveThreadId, addNotification, t]);

  const todos = useGlobalChatStore((state) => {
    const id = resolveThreadId(threadId, state.currentThreadId);
    return (id && state.todosByThread[id]) || NO_TODOS;
  });
  // The thread's own error, plus the top-level one when this surface renders
  // the current thread — a protocol error that arrives without a thread id
  // lands there and nowhere else.
  const chatError = useGlobalChatStore((state) => {
    if (replayElapsedSeconds !== undefined) {
      return null;
    }
    const id = resolveThreadId(threadId, state.currentThreadId);
    return (
      getThreadRuntime(state, id).error ??
      (id === state.currentThreadId ? state.error : null)
    );
  });
  const clearError = useGlobalChatStore((state) => state.clearError);

  // Copying a conversation is a desktop gesture and the button crowds the
  // phone header. New chat stays: the composer has no new-chat action.
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const hasAgentExecutionMessages = useMemo(
    () => messages.some((message) => message.role === "agent_execution"),
    [messages]
  );
  const isBusy = status === "loading" || status === "streaming";
  // The running agent task takes the dock while it runs. An agent_execution
  // message already renders it inline, so the dock stays on the todos then.
  const dockTaskUpdate =
    isBusy && currentTaskUpdate && !hasAgentExecutionMessages
      ? currentTaskUpdate
      : null;

  const { writeClipboard } = useClipboard();
  const handleCopyConversation = useCallback(async () => {
    try {
      await writeClipboard(conversationToMarkdown(messages), true);
      addNotification({
        type: "info",
        content: t("i18n-next23.chat.notifications.copiedMessages", {
          count: messages.length
        })
      });
    } catch (error) {
      console.error("Failed to copy the conversation:", error);
      addNotification({
        type: "error",
        content: t("i18n-next23.chat.errors.copyConversation")
      });
    }
  }, [messages, writeClipboard, addNotification, t]);

  const titleMenuThreadId =
    showTitleMenu && messages.length > 0 ? effectiveThreadId : null;
  const showCopyButton =
    !isMobile && messages.length > 0 && !titleMenuThreadId;

  const lastUserMessage = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index--) {
      if (messages[index].role === "user") {
        return messages[index] as ChatOutgoingMessage;
      }
    }
    return null;
  }, [messages]);

  const handleDismissError = useCallback(() => {
    clearError(effectiveThreadId ?? undefined);
  }, [clearError, effectiveThreadId]);

  // Regenerate, edit and Retry share one move: rewind the thread to just
  // before a user message, then send that message again (with new text for an
  // edit). The rewind is what keeps the old answer out of the new turn's
  // history and off the screen.
  const rewindThread = useGlobalChatStore((state) => state.rewindThread);
  const handleResendFrom = useCallback(
    async (message: Message, text?: string) => {
      const blocks = messageBlocks(message);
      if (!blocks || !effectiveThreadId) {
        return;
      }
      const content: MessageContent[] =
        text === undefined
          ? blocks
          : [
              { type: "text", text },
              ...blocks.filter((block) => block.type !== "text")
            ];
      // UX research study 15: an edited opening question kept the old
      // question as the tab's title. A title the person chose stays.
      const { threads, messageCache, updateThreadTitle } =
        useGlobalChatStore.getState();
      const firstQuestion = messageCache[effectiveThreadId]?.find(
        (cached) => cached.role === "user"
      );
      const oldText = blocks.find((block) => block.type === "text");
      const currentTitle = threads[effectiveThreadId]?.title;
      const retitle =
        text !== undefined &&
        firstQuestion !== undefined &&
        firstQuestion.id === message.id &&
        oldText?.type === "text" &&
        Boolean(currentTitle) &&
        isTitleFromQuestion(currentTitle ?? "", oldText.text ?? "");
      if (message.id) {
        try {
          await rewindThread(effectiveThreadId, message.id);
        } catch (error) {
          addNotification({
            type: "error",
            content: t("i18n-next23.chat.errors.rewindConversation", {
              error: error instanceof Error ? error.message : String(error)
            })
          });
          return;
        }
      }
      if (retitle && text !== undefined) {
        void updateThreadTitle(effectiveThreadId, titleFromQuestion(text));
      }
      const mediaGeneration =
        (message as ChatOutgoingMessage).media_generation ?? undefined;
      await handleSendMessage(content, undefined, mediaGeneration);
    },
    [effectiveThreadId, rewindThread, addNotification, handleSendMessage, t]
  );

  const handleRetry = useCallback(() => {
    if (lastUserMessage) {
      void handleResendFrom(lastUserMessage);
    }
  }, [lastUserMessage, handleResendFrom]);
  // A demo replay owns its messages, and a running turn would keep writing
  // into the history a rewind cuts.
  const canResend = !isBusy && !externalScroll && Boolean(effectiveThreadId);

  // Edit and Retry keep the turns they replace as an earlier version, which
  // the message where the versions part shows as "‹ 1/2 ›". A message the
  // server never stored (a local placeholder) cannot be a fork yet, and a
  // brand-new local thread has no server row until its first message lands.
  const storedMessageIds = useMemo(
    () =>
      messages.map((message) =>
        message.id && !message.id.startsWith("local-stream-") ? message.id : ""
      ),
    [messages]
  );
  const versionsSignature = storedMessageIds.join(",");
  const hasStoredMessages = storedMessageIds.some((id) => id.length > 0);
  const handleSwitchError = useCallback(
    (error: unknown) => {
      addNotification({
        type: "error",
        content: t("i18n-next23.chat.errors.switchVersion", {
          error: error instanceof Error ? error.message : String(error)
        })
      });
    },
    [addNotification, t]
  );
  const { navByMessageId: versionNavByMessageId } = useThreadVersions(
    effectiveThreadId,
    versionsSignature,
    canResend && hasStoredMessages,
    handleSwitchError
  );

  // `/rewind` takes back the last prompt. A compaction record is stored as a
  // user message, but it is not a prompt the user can take back.
  const lastPrompt = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index];
      if (message.role === "user" && !isCompactionMessage(message)) {
        return message;
      }
    }
    return null;
  }, [messages]);
  const handleRewind = useCallback(async (): Promise<string | void> => {
    if (!effectiveThreadId || !lastPrompt?.id) {
      return;
    }
    try {
      await rewindThread(effectiveThreadId, lastPrompt.id);
    } catch (error) {
      addNotification({
        type: "error",
        content: t("i18n-next23.chat.errors.rewindConversation", {
          error: error instanceof Error ? error.message : String(error)
        })
      });
      return;
    }
    // The prompt's text returns to the composer, ready to edit and send.
    return (messageBlocks(lastPrompt) ?? [])
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("\n");
  }, [effectiveThreadId, lastPrompt, rewindThread, addNotification, t]);

  const commands = useMemo((): ChatCommand[] => {
    const list: ChatCommand[] = [];
    if (onNewChat) {
      list.push({
        name: "new",
        description: t("i18n-next54.composer.commands.new"),
        run: onNewChat,
        whileBusy: true
      });
    }
    // A demo replay owns its messages, so it takes no thread command.
    if (effectiveThreadId && !externalScroll) {
      list.push({
        name: "compact",
        description: t("i18n-next54.composer.commands.compact"),
        run: handleCompact
      });
      if (lastPrompt?.id) {
        list.push({
          name: "rewind",
          description: t("i18n-next54.composer.commands.rewind"),
          run: handleRewind
        });
      }
    }
    return list;
  }, [
    onNewChat,
    effectiveThreadId,
    externalScroll,
    lastPrompt,
    handleCompact,
    handleRewind,
    t
  ]);

  // Every open workspace tab stays mounted and inactive ones are `inert`, so
  // a shortcut must only act for the ChatView the user can actually see.
  const shortcutTarget = useCallback(() => rootRef.current, []);

  const handleNewChatShortcut = useCallback(() => {
    onNewChat?.();
  }, [onNewChat]);
  useCombo(["Control", "Shift", "O"], handleNewChatShortcut, true, Boolean(onNewChat), {
    target: shortcutTarget,
    allowInInputs: true
  });
  useCombo(["Meta", "Shift", "O"], handleNewChatShortcut, true, Boolean(onNewChat), {
    target: shortcutTarget,
    allowInInputs: true
  });

  const handleFocusComposer = useCallback(() => {
    // The shared focus contract for a key listener that moves focus: never
    // steal a keystroke from a field, never focus into a hidden tab.
    if (isTextInputActive()) {
      return;
    }
    const textarea = rootRef.current?.querySelector<HTMLTextAreaElement>(
      "textarea.media-compose-input"
    );
    if (!canTakeFocus(textarea)) {
      return;
    }
    textarea?.focus();
  }, []);
  useCombo(["Control", "Shift", "L"], handleFocusComposer, true, true, {
    target: shortcutTarget
  });
  useCombo(["Meta", "Shift", "L"], handleFocusComposer, true, true, {
    target: shortcutTarget
  });

  return (
    <div
      className="chat-view"
      css={cssStyles}
      ref={rootRef}
    >
      <div
        className={`chat-main${
          centerEmptyState && messages.length === 0 ? " empty-centered" : ""
        }`}
      >
        {titleMenuThreadId && (
          <div className="chat-overlay-title">
            <ChatTitleMenu
              threadId={titleMenuThreadId}
              onCopyConversation={handleCopyConversation}
            />
          </div>
        )}
        {(showCopyButton || (showNewChatButton && onNewChat)) && (
          <FlexRow className="chat-overlay-actions" align="center" gap={SPACING.md}>
            {showCopyButton && (
              <ToolbarIconButton
                onClick={handleCopyConversation}
                tooltip={t("i18n-next23.chat.actions.copyMarkdown")}
                icon={<ContentCopyIcon fontSize="small" />}
              />
            )}
            {showNewChatButton && onNewChat && (
              <ToolbarIconButton
                onClick={onNewChat}
                tooltip={t("i18n-next23.chat.actions.newChat")}
                icon={<AddIcon fontSize="small" />}
              />
            )}
          </FlexRow>
        )}
        <div
          className={`chat-thread-container${messages.length > 0 ? " has-thread" : ""}`}
        >
          {messages.length > 0 ? (
            <ChatThreadView
              threadId={effectiveThreadId}
              focusMessage={focusMessage}
              messages={messages}
              status={status}
              replayElapsedSeconds={replayElapsedSeconds}
              progress={progress}
              total={total}
              progressMessage={progressMessage}
              runningToolCallId={runningToolCallId}
              currentPlanningUpdate={currentPlanningUpdate}
              currentTaskUpdate={currentTaskUpdate}
              currentLogUpdate={currentLogUpdate}
              onInsertCode={onInsertCode}
              showTaskUpdate={false}
              externalScroll={externalScroll}
              onResendFrom={canResend ? handleResendFrom : undefined}
              versionNavByMessageId={
                externalScroll ? undefined : versionNavByMessageId
              }
            />
          ) : (
            noMessagesPlaceholder ?? <div style={{ flex: 1 }} />
          )}
        </div>

        {chatError && (
          <FlexColumn
            fullWidth
            sx={{
              maxWidth: `${CHAT_COLUMN_MAX_WIDTH}px`,
              alignSelf: "center",
              pb: SPACING.sm,
              zIndex: Z_INDEX.dropdown
            }}
          >
            <ChatErrorBanner
              error={chatError}
              onDismiss={handleDismissError}
              onRetry={!isBusy && failedSubmission?.threadId !== effectiveThreadId && lastUserMessage ? handleRetry : undefined}
              model={model}
              onModelChange={hideModelPicker ? undefined : onModelChange}
              allowedProviders={allowedProviders}
              requireToolSupport={requireToolSupport}
            />
          </FlexColumn>
        )}

        <ChatInputSection
          status={status}
          onSendMessage={handleSendMessage}
          commands={commands}
          onStop={onStop}
          selectedModel={model}
          onModelChange={onModelChange}
          allowedProviders={allowedProviders}
          requireToolSupport={requireToolSupport}
          placeholder={composerPlaceholder}
          hideModelPicker={hideModelPicker}
          threadId={effectiveThreadId}
          aboveComposer={
            <TaskDock todos={todos} taskUpdate={dockTaskUpdate} />
          }
        />
      </div>
    </div>
  );
};

export default memo(ChatView);
