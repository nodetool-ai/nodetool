/** @jsxImportSource @emotion/react */
import React, { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useShallow } from "zustand/react/shallow";
import AddIcon from "@mui/icons-material/AddOutlined";
import ForumOutlinedIcon from "@mui/icons-material/ForumOutlined";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import {
  EditorMenu,
  MenuItemPrimitive,
  PanelHeader,
  ToolbarIconButton,
  Popover,
  ScrollArea
} from "../../ui_primitives";
import useGlobalChatStore from "../../../stores/GlobalChatStore";
import { useNotificationStore } from "../../../stores/NotificationStore";
import ThreadList from "../thread/ThreadList";
import type { ThreadInfo } from "../types/thread.types";
import { threadPreview } from "../utils/threadUtils";
import { useWorkspaceTabsStore } from "../../../stores/WorkspaceTabsStore";

interface ChatPanelHeaderProps {
  /** Start a fresh chat. Panel-specific (the app builder re-binds its workflow). */
  onNewChat: () => void;
  /** Select an existing thread. Defaults to the store's switchThread. */
  onSelectThread?: (id: string) => void;
  /** Conversation displayed by this panel instance. */
  threadId?: string | null;
  /** Optional label shown on the left of the header. */
  title?: React.ReactNode;
  /** Short explanation shown when the title is hovered. */
  description?: string;
  /** Limit the conversation picker to one project's threads. */
  projectId?: string;
  /** Additional controls rendered at the start of the header action strip. */
  extraActions?: React.ReactNode;
}

/**
 * Canonical header for the embedded chat panels (timeline editor, app
 * builder, …). One menu holds new chat, the thread list, and a hand-off of the
 * open thread to a workspace chat tab, so the header stays one control wide
 * beside the editor. All three operate on the shared GlobalChatStore.
 */
const ChatPanelHeader: React.FC<ChatPanelHeaderProps> = ({
  onNewChat,
  onSelectThread,
  threadId,
  title,
  description,
  projectId,
  extraActions
}) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  const menuAnchorRef = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [threadsOpen, setThreadsOpen] = useState(false);
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );

  const { threads, currentThreadId, messageCache, switchThread, deleteThread } =
    useGlobalChatStore(
      useShallow((state) => ({
        threads: state.threads,
        currentThreadId: state.currentThreadId,
        messageCache: state.messageCache,
        switchThread: state.switchThread,
        deleteThread: state.deleteThread
      }))
    );
  const selectedThreadId = threadId ?? currentThreadId;

  const getThreadPreview = useCallback(
    (threadId: string) =>
      threads?.[threadId]
        ? threadPreview(threads[threadId].title, messageCache[threadId])
        : t("i18n-next11.chat.emptyConversation"),
    [threads, messageCache, t]
  );

  const threadsWithMessages: Record<string, ThreadInfo> = useMemo(() => {
    if (!threads) return {};
    return Object.fromEntries(
      Object.entries(threads)
        .filter(
          ([, thread]) =>
            projectId === undefined ||
            (thread.project_id ?? "default") === projectId
        )
        .map(([id, thread]) => [
          id,
          {
            id: thread.id,
            title: thread.title ?? undefined,
            updatedAt: thread.updated_at,
            messages: messageCache[id] || []
          }
        ])
    );
  }, [threads, messageCache, projectId]);

  const handleSelectThread = useCallback(
    (id: string) => {
      (onSelectThread ?? switchThread)(id);
      setThreadsOpen(false);
    },
    [onSelectThread, switchThread]
  );

  const handleDeleteThread = useCallback(
    (id: string) => {
      deleteThread(id).catch((error) => {
        console.error("Failed to delete thread:", error);
        addNotification({
          type: "error",
          content: t("i18n-next11.chat.deleteConversationError")
        });
      });
    },
    [deleteThread, addNotification, t]
  );

  const handleOpenAsTab = useCallback(() => {
    if (selectedThreadId) {
      openTab({
        type: "chat",
        ref: selectedThreadId,
        mode: "view",
        projectId: useGlobalChatStore.getState().threads[selectedThreadId]?.project_id
      });
    }
    navigate("/workspace");
  }, [openTab, navigate, selectedThreadId]);

  const openMenu = useCallback(() => setMenuOpen(true), []);
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const handleMenuNewChat = useCallback(() => {
    setMenuOpen(false);
    onNewChat();
  }, [onNewChat]);
  const handleMenuConversations = useCallback(() => {
    setMenuOpen(false);
    setThreadsOpen(true);
  }, []);
  const handleMenuOpenAsTab = useCallback(() => {
    setMenuOpen(false);
    handleOpenAsTab();
  }, [handleOpenAsTab]);

  return (
    <PanelHeader
      title={title}
      description={description}
      sx={{
        // Match the header's own title icon instead of MUI's 20px "small".
        "& .panel-header-actions svg": { fontSize: "var(--fontSizeNormal)" }
      }}
      actions={
        <>
          {extraActions}
          <ToolbarIconButton
            ref={menuAnchorRef}
            onClick={openMenu}
            tooltip={t("i18n-next103.documentBar.moreActions")}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            icon={<MoreVertIcon fontSize="small" />}
          />
        </>
      }
    >
      <EditorMenu
        anchorEl={menuAnchorRef.current}
        open={menuOpen}
        onClose={closeMenu}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
      >
        <MenuItemPrimitive
          label={t("i18n-next11.chat.newChat")}
          icon={<AddIcon fontSize="small" />}
          onClick={handleMenuNewChat}
        />
        <MenuItemPrimitive
          label={t("i18n-next11.chat.conversations")}
          icon={<ForumOutlinedIcon fontSize="small" />}
          onClick={handleMenuConversations}
        />
        <MenuItemPrimitive
          label={t("i18n-next11.chat.openInWorkspaceTab")}
          icon={<OpenInNewIcon fontSize="small" />}
          onClick={handleMenuOpenAsTab}
        />
      </EditorMenu>
      <Popover
        anchorEl={menuAnchorRef.current}
        open={threadsOpen}
        onClose={() => setThreadsOpen(false)}
        placement="bottom-right"
        paperSx={{ width: 320, maxHeight: 420 }}
      >
        <ScrollArea style={{ maxHeight: 420 }}>
          <ThreadList
            threads={threadsWithMessages}
            currentThreadId={selectedThreadId}
            onNewThread={onNewChat}
            onSelectThread={handleSelectThread}
            onDeleteThread={handleDeleteThread}
            getThreadPreview={getThreadPreview}
          />
        </ScrollArea>
      </Popover>
    </PanelHeader>
  );
};

export default ChatPanelHeader;
