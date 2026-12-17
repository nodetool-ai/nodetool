import { useEffect, useState } from "react";
import {
  Navigate,
  useLocation,
  useParams,
  useSearchParams
} from "react-router-dom";

import { trpcClient } from "../../trpc/client";
import { openChatThread } from "./openChatThread";
import { LOOSE_PROJECT_ID, useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import { usePanelStore } from "../../stores/PanelStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import {
  LEGACY_SETTINGS_TAB_SECTIONS,
  SETTINGS_SECTIONS,
  useSettingsPageStore,
  type SettingsSection
} from "../../stores/SettingsPageStore";

/**
 * Legacy `/editor/:workflow` links now resolve into the workspace: open the
 * workflow as a tab, then redirect to `/workspace`. This lets every existing
 * `navigate("/editor/" + id)` call site funnel into the new shell without
 * touching them.
 */
export const WorkflowEditorRedirect = () => {
  const { workflowId, workflow } = useParams<{
    workflowId?: string;
    workflow?: string;
  }>();
  const ref = workflowId ?? workflow;
  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  const setActiveProjectId = useWorkspaceTabsStore((state) => state.setActiveProjectId);
  const addNotification = useNotificationStore((state) => state.addNotification);
  const [resolved, setResolved] = useState(false);

  useEffect(() => {
    if (!ref) {
      setResolved(true);
      return;
    }
    const controller = new AbortController();
    void trpcClient.workflows.get.query({ id: ref }, { signal: controller.signal })
      .then((workflow) => {
        if (controller.signal.aborted) return;
        setActiveProjectId(workflow.project_id ?? null);
        openTab({
          type: "workflow", ref: workflow.id, mode: "edit",
          projectId: workflow.project_id ?? LOOSE_PROJECT_ID
        });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          addNotification({
            type: "error", alert: true,
            content: `Could not open workflow: ${error instanceof Error ? error.message : String(error)}`
          });
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setResolved(true);
      });
    return () => controller.abort();
  }, [ref, openTab, setActiveProjectId, addNotification]);

  return resolved ? <Navigate to="/workspace" replace /> : null;
};

const isSettingsSection = (value: string): value is SettingsSection =>
  (SETTINGS_SECTIONS as readonly string[]).includes(value);

const parseHashAnchor = (hash: string): string | null => {
  if (!hash || hash === "#") {
    return null;
  }
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  try {
    const decoded = decodeURIComponent(raw).trim();
    return decoded || null;
  } catch {
    const trimmed = raw.trim();
    return trimmed || null;
  }
};

/**
 * Settings used to be its own page at `/settings?tab=<n>`. It is a workspace
 * tab now, so the old links — Electron deep links, bookmarks — open that tab
 * and land in the workspace. Supports legacy numeric `?tab=<n>`, named
 * `?tab=<section>`, and `#<anchor>` fragments.
 */
export const SettingsRedirect = () => {
  const [searchParams] = useSearchParams();
  const { hash } = useLocation();
  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  const navigateTo = useSettingsPageStore((state) => state.navigateTo);
  const rawTab = searchParams.get("tab")?.trim() ?? "";

  useEffect(() => {
    let section: SettingsSection = "general";
    if (rawTab) {
      if (isSettingsSection(rawTab)) {
        section = rawTab;
      } else {
        const legacyTab = Number(rawTab);
        if (Number.isInteger(legacyTab)) {
          section = LEGACY_SETTINGS_TAB_SECTIONS[legacyTab] ?? "general";
        }
      }
    }
    const anchor = parseHashAnchor(hash);
    navigateTo(section, anchor);
    openTab({ type: "page", ref: "settings", mode: "view", title: "Settings" });
  }, [rawTab, hash, openTab, navigateTo]);

  return <Navigate to="/workspace" replace />;
};

/**
 * `/chat/:thread_id?` used to open a fullscreen chat that took over the screen.
 * A conversation is now a workspace document: open the thread as a chat tab
 * (or reveal the Chats panel when the link carries no thread) and land in the
 * workspace.
 */
export const ChatThreadRedirect = () => {
  const { thread_id: threadId } = useParams<{ thread_id?: string }>();
  const addNotification = useNotificationStore((state) => state.addNotification);
  const handleViewChange = usePanelStore((state) => state.handleViewChange);
  const [resolved, setResolved] = useState(false);

  useEffect(() => {
    if (!threadId) {
      handleViewChange("chats");
      setResolved(true);
      return;
    }
    const controller = new AbortController();
    void openChatThread(threadId, controller.signal)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          addNotification({
            type: "error", alert: true,
            content: `Could not open chat: ${error instanceof Error ? error.message : String(error)}`
          });
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setResolved(true);
      });
    return () => controller.abort();
  }, [threadId, handleViewChange, addNotification]);

  return resolved ? <Navigate to="/workspace" replace /> : null;
};

/**
 * `/workspaces` used to manage workspace folders. A project's folder is its
 * Files section now, so the old route opens the left panel on Files for the
 * selected project and lands in the workspace shell.
 */
export const ProjectFilesRedirect = () => {
  const setActiveView = usePanelStore((state) => state.setActiveView);
  const setVisibility = usePanelStore((state) => state.setVisibility);

  useEffect(() => {
    setActiveView("files");
    setVisibility(true);
  }, [setActiveView, setVisibility]);

  return <Navigate to="/workspace" replace />;
};
