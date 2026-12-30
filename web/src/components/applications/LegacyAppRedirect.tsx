import { memo, useEffect } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { trpcClient } from "../../trpc/client";
import { useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import {
  EmptyState,
  FlexColumn,
  LoadingSpinner,
  SPACING
} from "../ui_primitives";
import "./LegacyAppRedirect.css";

/**
 * Resolves the app that binds a workflow, by scanning the user's apps for an
 * operation pointing at it. There is no index by workflow id — apps and
 * workflows are orthogonal — so this walks the list. It only runs for legacy
 * `/miniapp/:workflowId` links, which are rare and short-lived.
 */
const findApplicationForWorkflow = async (
  workflowId: string
): Promise<{ id: string; name: string; projectId: string } | null> => {
  const list = await trpcClient.applications.list.query({});
  for (const item of list) {
    const app = await trpcClient.applications.get.query({ id: item.id });
    if (app.document.operations.some((op) => op.workflowId === workflowId)) {
      return { id: app.id, name: app.name, projectId: app.projectId };
    }
  }
  return null;
};

/**
 * Landing point for old `/miniapp/:workflowId` links. An app is its own
 * resource now, so a workflow id no longer names one: when an app binds the
 * workflow we open that app's workspace tab, otherwise the link is dead.
 */
const LegacyAppRedirect = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { workflowId } = useParams<{ workflowId?: string }>();
  const openTab = useWorkspaceTabsStore((state) => state.openForegroundTab);

  const { data, isLoading } = useQuery({
    queryKey: ["application-for-workflow", workflowId],
    queryFn: () => findApplicationForWorkflow(workflowId ?? ""),
    enabled: !!workflowId,
    retry: false
  });

  useEffect(() => {
    if (data) {
      openTab({
        type: "application",
        ref: data.id,
        mode: "view",
        title: data.name || t("screen_apps.common.untitledApp"),
        projectId: data.projectId
      });
    }
  }, [data, openTab]);

  if (!workflowId) return <Navigate to="/workspace" replace />;

  if (isLoading) {
    return (
      <FlexColumn align="center" justify="center" className="nt-web-legacy-app-redirect-446729-sx-1">
        <LoadingSpinner size="large" text={t("screen_apps.legacy.loading")} />
      </FlexColumn>
    );
  }

  if (!data) {
    return (
      <FlexColumn
        align="center"
        justify="center"
        gap={SPACING.md}
        className="nt-web-legacy-app-redirect-446729-sx-2"
      >
        <EmptyState
          variant="error"
          title={t("screen_apps.legacy.notFoundTitle")}
          description={t("screen_apps.legacy.notFoundDescription")}
          actionText={t("screen_apps.legacy.backToWorkspace")}
          onAction={() => navigate("/workspace", { replace: true })}
        />
      </FlexColumn>
    );
  }

  return <Navigate to="/workspace" replace />;
};

export default memo(LegacyAppRedirect);
