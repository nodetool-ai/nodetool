import { useEffect, useMemo } from "react";
import { useWorkflowManagerStore } from "../contexts/WorkflowManagerContext";
import {
  useWorkspaceTabsStore,
  tabsToCloseOthers,
  type WorkspaceTab
} from "../stores/WorkspaceTabsStore";
import { useDocumentDraftStore } from "../stores/DocumentDraftStore";
import { requestConfirm } from "../stores/ConfirmStore";
import { closeWorkspaceDocuments } from "../components/workspace/closeWorkspaceDocuments";
import { discardCloudWindowDraft } from "../lib/cloud/cloudWindowDrafts";

interface WorkspaceDocumentClose {
  closeDocument: (tab: WorkspaceTab) => void;
  closeOtherDocuments: (tab: WorkspaceTab) => void;
  closeAllDocuments: () => void;
}

export function useWorkspaceDocumentClose(): WorkspaceDocumentClose {
  const manager = useWorkflowManagerStore();
  const hasUnsavedChanges = useMemo(
    () =>
      (tab: WorkspaceTab): boolean => {
        if (
          useDocumentDraftStore.getState().dirtyTabs[tab.id] ||
          useDocumentDraftStore.getState().savingTabs[tab.id]
        ) {
          return true;
        }
        if (tab.type === "workflow") {
          const managerState = manager.getState();
          const nodeState = managerState.getNodeStore(tab.ref)?.getState();
          return Boolean(
            managerState.isSavingWorkflow?.(tab.ref) ||
            managerState.unsavedWorkflowIds[tab.ref] ||
            nodeState?.workflowIsDirty ||
            nodeState?.hasUnsavedChanges?.() ||
            nodeState?.liveHasPendingMutations ||
            (nodeState?.liveFailedCount ?? 0) > 0 ||
            nodeState?.liveRecoveryError
          );
        }
        return false;
      },
    [manager]
  );
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent): void => {
      if (useWorkspaceTabsStore.getState().tabs.some(hasUnsavedChanges)) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [hasUnsavedChanges]);
  return useMemo(() => {
    const cleanup = (tab: WorkspaceTab, discarded: boolean): void => {
      useDocumentDraftStore.getState().discardDraft(tab.id);
      if (discarded) {
        // In the cloud window the unsaved edits are also a stored draft.
        void discardCloudWindowDraft(tab.type, tab.ref);
      }
      if (tab.type === "workflow") {
        manager.getState().removeWorkflow(tab.ref);
      }
    };
    /** Close `tabs`, discarding only the dirty ones the user approved. */
    const closeApproved = (
      tabs: readonly WorkspaceTab[],
      approved: ReadonlySet<string>
    ): boolean =>
      closeWorkspaceDocuments(tabs, {
        isDirty: hasUnsavedChanges,
        // A tab that turned dirty while the dialog was open was never
        // approved, so the close is abandoned rather than losing it.
        confirmDiscard: (dirty) => dirty.every((tab) => approved.has(tab.id)),
        cleanup: (tab) => cleanup(tab, approved.has(tab.id))
      });
    const needsLiveWorkflowFlush = (tab: WorkspaceTab): boolean => {
      if (tab.type !== "workflow") {
        return false;
      }
      const managerState = manager.getState();
      const nodeState = managerState.getNodeStore(tab.ref)?.getState();
      const session = nodeState?.liveSession;
      return Boolean(
        session &&
        !session.isDisposed() &&
        !managerState.unsavedWorkflowIds[tab.ref] &&
        !nodeState?.workflowIsDirty &&
        !useDocumentDraftStore.getState().dirtyTabs[tab.id] &&
        (nodeState?.liveFailedCount ?? 0) === 0 &&
        !nodeState?.liveRecoveryError &&
        (nodeState?.liveHasPendingMutations || session.hasPendingMutations())
      );
    };
    const tryFlushLiveWorkflows = async (
      tabs: readonly WorkspaceTab[]
    ): Promise<WorkspaceTab[]> => {
      const remaining: WorkspaceTab[] = [];
      for (const tab of tabs) {
        if (needsLiveWorkflowFlush(tab)) {
          const session = manager
            .getState()
            .getNodeStore(tab.ref)
            ?.getState()?.liveSession;
          if (session) {
            try {
              await session.flush();
              if (!hasUnsavedChanges(tab)) {
                continue;
              }
            } catch {
              // Flush failed: fall through to explicit discard confirmation.
            }
          }
        }
        if (hasUnsavedChanges(tab)) {
          remaining.push(tab);
        }
      }
      return remaining;
    };
    const close = (
      tabs: readonly WorkspaceTab[],
      onClosed?: () => void
    ): void => {
      const dirty = tabs.filter(hasUnsavedChanges);
      if (dirty.length === 0) {
        if (closeApproved(tabs, new Set())) {
          onClosed?.();
        }
        return;
      }
      const confirmClose = (stillDirty: readonly WorkspaceTab[]): void => {
        if (stillDirty.length === 0) {
          if (closeApproved(tabs, new Set())) {
            onClosed?.();
          }
          return;
        }
        void requestConfirm({
          title:
            stillDirty.length === 1
              ? "Close document with unsaved changes?"
              : "Close documents with unsaved changes?",
          content: `Unsaved changes or saves in progress may be lost. Close ${stillDirty.map((tab) => `“${tab.title}”`).join(", ")}?`,
          confirmText: "Close anyway",
          cancelText: "Keep open",
          destructive: true
        }).then((confirmed) => {
          if (
            confirmed &&
            closeApproved(tabs, new Set(stillDirty.map((tab) => tab.id)))
          ) {
            onClosed?.();
          }
        });
      };
      if (!dirty.some(needsLiveWorkflowFlush)) {
        confirmClose(dirty);
        return;
      }
      void tryFlushLiveWorkflows(dirty).then(confirmClose);
    };
    return {
      closeDocument: (tab) => {
        close([tab]);
      },
      closeOtherDocuments: (tab) => {
        close(
          tabsToCloseOthers(useWorkspaceTabsStore.getState().tabs, tab.id),
          () => useWorkspaceTabsStore.getState().setActiveTab(tab.id)
        );
      },
      closeAllDocuments: () => {
        close(useWorkspaceTabsStore.getState().tabs);
      }
    };
  }, [hasUnsavedChanges, manager]);
}
