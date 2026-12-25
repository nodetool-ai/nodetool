/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import ArrowForwardOutlinedIcon from "@mui/icons-material/ArrowForwardOutlined";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import KeyRoundedIcon from "@mui/icons-material/KeyRounded";
import {
  isModelSelected,
  type ChatSource,
  type UiContext,
  type UiDocumentRef
} from "@nodetool-ai/protocol";

import {
  BORDER_RADIUS,
  Box,
  EditorButton,
  FlexColumn,
  LoadingSpinner,
  MOTION,
  Text,
  SPACING,
  focusRing,
  getSpacingPx
} from "../../ui_primitives";
import ChatView, { type ChatAutoSend } from "../containers/ChatView";
import ChatPanelHeader from "../containers/ChatPanelHeader";
import type { Message } from "../../../stores/ApiTypes";
import useGlobalChatStore from "../../../stores/GlobalChatStore";
import { useChatDraftStore } from "../../../stores/ChatDraftStore";
import { openProviderOnboarding } from "../../../stores/ProviderOnboardingStore";
import { useChatViewThread } from "../../../hooks/chat/useChatViewThread";
import { useLanguageModelProviders } from "../../../hooks/useProviders";
import useThreadModel from "../../../hooks/chat/useThreadModel";
import { isElectron, isLocalhost } from "../../../lib/env";
import { useInStudio } from "../../../studio/StudioContext";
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

export interface AssistantStarterPrompt {
  readonly label: string;
  readonly prompt: string;
  /**
   * `"send"` (default) sends immediately when a model is ready; `"draft"`
   * prefills the composer so the user can review before sending.
   */
  readonly mode?: "send" | "draft";
}

/** Adds to a message what the surface knows, such as a picture of its canvas. */
export type PrepareMessage = (message: Message) => Promise<Message>;

interface AssistantChatPanelProps {
  chatSource: ChatSource;
  focused?: UiDocumentRef | null;
  getSelection?: () => UiContext["selection"];
  workflowId?: string | null;
  systemPrompt?: string;
  welcomeTitle: string;
  welcomeBody: string;
  /** Skip the repeated big title in the empty welcome state when the header already names the panel. */
  hideWelcomeTitle?: boolean;
  WelcomeIcon?: typeof AutoAwesomeIcon;
  /** Optional quick-start prompt cards shown in the empty welcome state. */
  starterPrompts?: readonly AssistantStarterPrompt[];
  /** Optional title shown in the panel header. */
  headerTitle?: ReactNode;
  /**
   * Optional host element (e.g. a mobile tab bar row) into which the header
   * overflow menu is portaled instead of rendering a dedicated header strip.
   */
  compactHeaderHost?: HTMLElement | null;
  composerPlaceholder?: string;
  requireToolSupport?: boolean;
  onThreadId?: (threadId: string | null) => void;
  /** Runs before each message is sent, such as saving an open draft. */
  beforeSend?: () => Promise<void>;
  /** Changes each message before it is sent. On failure the original goes out. */
  prepareMessage?: PrepareMessage;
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
  hideWelcomeTitle = false,
  WelcomeIcon = AutoAwesomeIcon,
  starterPrompts,
  headerTitle,
  compactHeaderHost,
  composerPlaceholder,
  requireToolSupport = true,
  onThreadId,
  beforeSend,
  prepareMessage,
  focusMessage,
  documentEditMode,
  headerActions,
  autoSend
}: AssistantChatPanelProps) => {
  const theme = useTheme();
  const { t } = useTranslation();
  const cssStyles = useMemo(() => styles(theme), [theme]);
  const hideModelPicker = useInStudio();
  const {
    providers: languageModelProviders,
    isLoading: providersLoading,
    error: providersError
  } = useLanguageModelProviders();
  const noProvider =
    !hideModelPicker &&
    !providersLoading &&
    !providersError &&
    languageModelProviders.length === 0;

  const handleConnectProvider = useCallback(() => {
    openProviderOnboarding({
      capability: "generate_message",
      reason:
        isElectron || isLocalhost
          ? t("i18n-next23.chat.welcome.onboarding.localReason")
          : t("i18n-next23.chat.welcome.onboarding.hostedReason")
    });
  }, [t]);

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

  const [clickedStarter, setClickedStarter] = useState<ChatAutoSend | null>(null);
  const effectiveAutoSend = autoSend ?? clickedStarter;

  // No model to send with: once the wait is over, the prompt lands in the
  // composer of a new conversation so one click sends it.
  const modelReady = isModelSelected(model);
  useEffect(() => {
    if (!effectiveAutoSend || modelReady) {
      return undefined;
    }
    const timer = setTimeout(() => {
      if (!effectiveAutoSend.claim()) {
        return;
      }
      void createThread()
        .then((id) =>
          useChatDraftStore.getState().setDraft(id, effectiveAutoSend.prompt)
        )
        .catch((err) => {
          console.error(`Failed to draft ${chatSource} prompt:`, err);
        });
    }, AUTO_SEND_MODEL_WAIT_MS);
    return () => clearTimeout(timer);
  }, [effectiveAutoSend, chatSource, createThread, modelReady]);

  const chatStatus =
    runtime.status === "idle" || runtime.status === "stopping"
      ? "connected"
      : runtime.status;

  const handleStarterClick = useCallback(
    (starter: AssistantStarterPrompt) => {
      const { prompt, mode = "send" } = starter;
      if (mode === "send" && modelReady && chatStatus === "connected") {
        let claimed = false;
        setClickedStarter({
          prompt,
          claim: () => {
            if (claimed) {
              return false;
            }
            claimed = true;
            return true;
          }
        });
        return;
      }
      if (threadId) {
        useChatDraftStore.getState().setDraft(threadId, prompt);
        return;
      }
      void createThread()
        .then((id) => useChatDraftStore.getState().setDraft(id, prompt))
        .catch((err) => {
          console.error(`Failed to draft ${chatSource} starter:`, err);
        });
    },
    [chatSource, chatStatus, createThread, modelReady, threadId]
  );

  const handleNewChat = useCallback(async () => {
    try {
      await createThread();
    } catch (err) {
      console.error(`Failed to start new ${chatSource} chat:`, err);
    }
  }, [createThread, chatSource]);

  const send = useCallback<typeof sendMessage>(
    async (message) => {
      if (beforeSend) {
        try {
          await beforeSend();
        } catch (err) {
          console.error(`Failed to prepare ${chatSource} message:`, err);
        }
      }
      let outgoing = message;
      if (prepareMessage) {
        try {
          outgoing = await prepareMessage(message);
        } catch (err) {
          console.error(`Failed to prepare ${chatSource} message:`, err);
        }
      }
      return sendMessage(outgoing);
    },
    [beforeSend, prepareMessage, chatSource, sendMessage]
  );

  const uiContext = useCallback((): BuildUiContextOptions => {
    return {
      focused: focused ?? undefined,
      selection: getSelection?.() ?? undefined,
      documentEditMode: documentEditMode ?? undefined
    };
  }, [documentEditMode, focused, getSelection]);

  const welcomePlaceholder = useMemo(
    () =>
      noProvider ? (
        <FlexColumn
          align="center"
          justify="center"
          fullHeight
          padding={SPACING.xl}
          gap={SPACING.md}
          sx={{ textAlign: "center" }}
        >
          <KeyRoundedIcon
            fontSize="medium"
            sx={{ color: theme.vars.palette.primary.main, opacity: 0.75 }}
          />
          <FlexColumn align="center" gap={SPACING.xs}>
            <Text size="big" weight={600}>
              {t("i18n-next23.chat.welcome.connectProviderTitle")}
            </Text>
            <Text size="small" color="secondary" sx={{ maxWidth: 280 }}>
              {isElectron || isLocalhost
                ? t("i18n-next23.chat.welcome.onboarding.localSubtitle")
                : t("i18n-next23.chat.welcome.onboarding.hostedSubtitle")}
            </Text>
          </FlexColumn>
          <EditorButton
            variant="contained"
            color="primary"
            size="small"
            startIcon={<KeyRoundedIcon />}
            onClick={handleConnectProvider}
          >
            {t("i18n-next23.chat.welcome.connectProviderButton")}
          </EditorButton>
        </FlexColumn>
      ) : (
        <FlexColumn
          align="center"
          justify="center"
          fullHeight
          padding={SPACING.xl}
          gap={SPACING.md}
          sx={{ textAlign: "center" }}
        >
          <WelcomeIcon
            fontSize={hideWelcomeTitle ? "medium" : "large"}
            sx={{ opacity: 0.5 }}
          />
          <FlexColumn align="center" gap={SPACING.xs}>
            {!hideWelcomeTitle && <Text size="big">{welcomeTitle}</Text>}
            <Text size="small" color="secondary" sx={{ maxWidth: 280 }}>
              {welcomeBody}
            </Text>
          </FlexColumn>
          {starterPrompts && starterPrompts.length > 0 && (
            <FlexColumn
              gap={SPACING.sm}
              sx={{
                width: "100%",
                maxWidth: 300,
                mt: SPACING.sm
              }}
            >
              {starterPrompts.map((starter) => {
                const isDraft = starter.mode === "draft";
                return (
                  <Box
                    key={starter.label}
                    component="button"
                    type="button"
                    onClick={() => handleStarterClick(starter)}
                    sx={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: SPACING.sm,
                      width: "100%",
                      px: SPACING.md,
                      py: SPACING.sm,
                      borderRadius: BORDER_RADIUS.md,
                      border: `1px solid ${theme.vars.palette.divider}`,
                      backgroundColor: theme.vars.palette.background.paper,
                      color: theme.vars.palette.text.primary,
                      textAlign: "left",
                      cursor: "pointer",
                      transition: `${MOTION.background}, ${MOTION.border}`,
                      "&:hover": {
                        backgroundColor: theme.vars.palette.action.hover,
                        borderColor: theme.vars.palette.text.secondary
                      },
                      "&:focus-visible": focusRing(theme)
                    }}
                  >
                    <Text size="small" weight={500}>
                      {starter.label}
                    </Text>
                    <Box
                      component="span"
                      aria-hidden
                      sx={{
                        display: "inline-flex",
                        alignItems: "center",
                        color: theme.vars.palette.text.secondary,
                        flexShrink: 0
                      }}
                    >
                      {isDraft ? (
                        <EditOutlinedIcon fontSize="small" />
                      ) : (
                        <ArrowForwardOutlinedIcon fontSize="small" />
                      )}
                    </Box>
                  </Box>
                );
              })}
            </FlexColumn>
          )}
        </FlexColumn>
      ),
    [
      noProvider,
      handleConnectProvider,
      t,
      WelcomeIcon,
      welcomeTitle,
      welcomeBody,
      hideWelcomeTitle,
      starterPrompts,
      handleStarterClick,
      theme
    ]
  );

  const headerNode = (
    <ChatPanelHeader
      title={compactHeaderHost ? undefined : headerTitle}
      onNewChat={handleNewChat}
      onSelectThread={selectThread}
      threadId={threadId}
      extraActions={headerActions}
    />
  );

  return (
    <div css={cssStyles}>
      {compactHeaderHost ? createPortal(headerNode, compactHeaderHost) : headerNode}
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
          autoSend={effectiveAutoSend}
        />
      </div>
    </div>
  );
};

export default memo(AssistantChatPanel);
