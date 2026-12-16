/**
 * Opens the backing workflow behind a tool (user app or installed example app)
 * directly in the workflow editor so the user can edit the graph with the
 * assistant acting as a tool builder. Falls back to the app designer in Edit
 * mode when the app has no bound workflow yet.
 */
import { useCallback, useState } from "react";
import { parseApplicationDocument } from "@nodetool-ai/app-runtime";
import { trpcClient } from "../trpc/client";
import { useNotificationStore } from "../stores/NotificationStore";
import {
  creationProjectId,
  useWorkspaceTabsStore
} from "../stores/WorkspaceTabsStore";

export const primaryWorkflowIdOf = (document: unknown): string | null => {
  const operations = parseApplicationDocument(document)?.operations ?? [];
  for (const operation of operations) {
    if (
      typeof operation.workflowId === "string" &&
      operation.workflowId.length > 0
    ) {
      return operation.workflowId;
    }
  }
  return null;
};

interface OwnAppEditTarget {
  id: string;
  name: string;
  projectId?: string;
}

export const useEditOwnAppWorkflow = (): {
  editAppWorkflow: (app: OwnAppEditTarget) => Promise<void>;
  editingAppId: string | null;
} => {
  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );
  const [editingAppId, setEditingAppId] = useState<string | null>(null);

  const editAppWorkflow = useCallback(
    async (app: OwnAppEditTarget) => {
      setEditingAppId(app.id);
      const projectId = app.projectId || creationProjectId();
      try {
        const loaded = await trpcClient.applications.get.query({ id: app.id });
        const workflowId = primaryWorkflowIdOf(loaded?.document);
        if (workflowId) {
          openTab({
            type: "workflow",
            ref: workflowId,
            mode: "edit",
            title: app.name,
            projectId
          });
          return;
        }
        openTab({
          type: "application",
          ref: app.id,
          mode: "edit",
          title: app.name,
          projectId
        });
      } catch (error) {
        addNotification({
          type: "error",
          alert: true,
          content: `Couldn't open workflow for ${app.name}: ${
            error instanceof Error ? error.message : "Unknown error"
          }`
        });
      } finally {
        setEditingAppId((current) => (current === app.id ? null : current));
      }
    },
    [addNotification, openTab]
  );

  return { editAppWorkflow, editingAppId };
};
