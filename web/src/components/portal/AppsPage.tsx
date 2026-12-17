import AppsOutlinedIcon from "@mui/icons-material/AppsOutlined";
import { memo, useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import type { RouterOutputs } from "../../trpc/client";
import { useApplications, useCreateApplication } from "../../hooks/useApplications";
import { UNTITLED_APP, useOpenApplication } from "../../hooks/useOpenApplication";
import { useOpenExampleApp } from "../../hooks/useOpenExampleApp";
import { useInstallExampleApp } from "../../hooks/useInstallExampleApp";
import { useEditOwnAppWorkflow } from "../../hooks/useEditToolWorkflow";
import { useGlobalCombo } from "../../stores/KeyPressedStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import {
  LOOSE_PROJECT_ID,
  creationProjectId,
  useWorkspaceTabsStore
} from "../../stores/WorkspaceTabsStore";
import {
  listExampleApps,
  type ExampleAppSummary
} from "../../utils/exampleApps";
import { fewestNeedsFirst } from "../../utils/exampleNeeds";
import { matchesSearch } from "../../utils/matchesSearch";
import {
  AutoGrid,
  Chip,
  EditorButton,
  EmptyState,
  FlexColumn,
  FlexRow,
  ICON_SIZE,
  LoadingSpinner,
  SPACING,
  SectionHeader,
  Tooltip
} from "../ui_primitives";
import { EXAMPLE_APPS_QUERY_KEY } from "./DashboardExampleApps";
import ExampleNeedsPill from "./ExampleNeedsPill";
import {
  PortalCardThumbnail,
  PortalCardTitle,
  PortalGalleryShell,
  formatRelativeUpdated,
  type PortalScope
} from "./portalGallery";

type ApplicationListItem = RouterOutputs["applications"]["list"][number];

interface OwnAppCardProps {
  app: ApplicationListItem;
  onUse: (app: ApplicationListItem) => void;
  onEdit: (app: ApplicationListItem) => void;
  editing?: boolean;
}

const OwnAppCard = memo(function OwnAppCard({
  app,
  onUse,
  onEdit,
  editing = false
}: OwnAppCardProps) {
  const { t, i18n } = useTranslation();
  const title = app.name || UNTITLED_APP;
  const updated = formatRelativeUpdated(app.updatedAt, i18n.language);
  const actionsLabel = t("portal.appsPage.operationCount", {
    count: app.operationCount,
    defaultValue:
      app.operationCount === 1 ? "{{count}} action" : "{{count}} actions"
  });

  return (
    <div className="portal-card" role="group" aria-label={title}>
      <Tooltip title={app.description || title} describeChild>
        <button
          type="button"
          onClick={() => onUse(app)}
          style={{
            display: "flex",
            flexDirection: "column",
            flex: 1,
            width: "100%",
            padding: 0,
            border: "none",
            background: "transparent",
            color: "inherit",
            textAlign: "left",
            cursor: "pointer"
          }}
        >
          <PortalCardThumbnail
            locator={null}
            fallback={<AppsOutlinedIcon sx={{ fontSize: ICON_SIZE.lg }} />}
          />
          <span className="portal-card-body">
            <PortalCardTitle>{title}</PortalCardTitle>
            {app.description && (
              <span className="portal-card-desc">{app.description}</span>
            )}
            <span className="portal-card-meta">
              <span>{actionsLabel}</span>
              {updated && <span>{updated}</span>}
            </span>
          </span>
        </button>
      </Tooltip>
      <FlexRow
        gap={SPACING.xs}
        sx={{
          px: SPACING.md,
          pb: SPACING.md,
          pt: SPACING.xs,
          borderTop: "1px solid",
          borderColor: "divider"
        }}
      >
        <EditorButton
          variant="contained"
          color="primary"
          density="compact"
          onClick={() => onUse(app)}
          sx={{ flex: 1 }}
        >
          {t("simple_entry.modes.use")}
        </EditorButton>
        <EditorButton
          variant="outlined"
          color="inherit"
          density="compact"
          loading={editing}
          onClick={() => onEdit(app)}
          sx={{ flex: 1 }}
        >
          {t("simple_entry.modes.edit")}
        </EditorButton>
      </FlexRow>
    </div>
  );
});

interface ExampleAppGridCardProps {
  app: ExampleAppSummary;
  onUse: (app: ExampleAppSummary) => void;
  onEdit: (app: ExampleAppSummary) => void;
  editing?: boolean;
}

const ExampleAppGridCard = memo(function ExampleAppGridCard({
  app,
  onUse,
  onEdit,
  editing = false
}: ExampleAppGridCardProps) {
  const { t } = useTranslation();

  return (
    <div className="portal-card" role="group" aria-label={app.name}>
      <Tooltip
        title={t("pass3_16.portal.apps.useApp", { name: app.name })}
        describeChild
      >
        <button
          type="button"
          onClick={() => onUse(app)}
          style={{
            display: "flex",
            flexDirection: "column",
            flex: 1,
            width: "100%",
            padding: 0,
            border: "none",
            background: "transparent",
            color: "inherit",
            textAlign: "left",
            cursor: "pointer"
          }}
        >
          <PortalCardThumbnail
            locator={app.thumbnailUrl}
            fallback={<AppsOutlinedIcon sx={{ fontSize: ICON_SIZE.lg }} />}
          />
          <span className="portal-card-body">
            <PortalCardTitle>{app.name}</PortalCardTitle>
            {app.description && (
              <span className="portal-card-desc">{app.description}</span>
            )}
            <ExampleNeedsPill needs={app.needs} />
            <span className="portal-card-meta">
              <span>
                {t("pass3_16.portal.apps.workflowCount", {
                  count: app.workflows.length
                })}
              </span>
              <Chip
                compact
                variant="outlined"
                label={t("portal.appsPage.exampleBadge", "Example")}
              />
            </span>
          </span>
        </button>
      </Tooltip>
      <FlexRow
        gap={SPACING.xs}
        sx={{
          px: SPACING.md,
          pb: SPACING.md,
          pt: SPACING.xs,
          borderTop: "1px solid",
          borderColor: "divider"
        }}
      >
        <EditorButton
          variant="contained"
          color="primary"
          density="compact"
          onClick={() => onUse(app)}
          sx={{ flex: 1 }}
        >
          {t("simple_entry.modes.use")}
        </EditorButton>
        <EditorButton
          variant="outlined"
          color="inherit"
          density="compact"
          loading={editing}
          onClick={() => onEdit(app)}
          sx={{ flex: 1 }}
        >
          {t("simple_entry.modes.edit")}
        </EditorButton>
      </FlexRow>
    </div>
  );
});

/**
 * Full-screen Apps gallery opened from the sidebar Apps entry.
 * Shows only apps: the user's own apps in the active project and shipped example apps.
 */
const AppsPage = () => {
  const { t } = useTranslation();
  const projectId = useWorkspaceTabsStore(
    (state) =>
      state.activeProjectId ?? state.personalProjectId ?? LOOSE_PROJECT_ID
  );
  const openApplication = useOpenApplication();
  const openExampleApp = useOpenExampleApp();
  const installExampleApp = useInstallExampleApp();
  const { editAppWorkflow, editingAppId } = useEditOwnAppWorkflow();
  const createApplication = useCreateApplication();
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );

  const [scope, setScope] = useState<PortalScope>("all");
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  useGlobalCombo("/", () => searchRef.current?.focus(), {
    target: () => searchRef.current
  });

  const ownAppsQuery = useApplications(projectId);
  const exampleAppsQuery = useQuery({
    queryKey: EXAMPLE_APPS_QUERY_KEY,
    queryFn: listExampleApps,
    staleTime: Infinity
  });

  const ownApps = useMemo(() => {
    const items = [...(ownAppsQuery.data ?? [])].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt)
    );
    const trimmed = query.trim();
    return trimmed
      ? items.filter((app) =>
          matchesSearch(`${app.name} ${app.description}`, trimmed)
        )
      : items;
  }, [ownAppsQuery.data, query]);

  const exampleApps = useMemo(() => {
    const sorted = fewestNeedsFirst(
      [...(exampleAppsQuery.data ?? [])].sort(
        (a, b) => a.workflows.length - b.workflows.length
      ),
      (app) => app.needs
    );
    const trimmed = query.trim();
    return trimmed
      ? sorted.filter((app) =>
          matchesSearch(`${app.name} ${app.description}`, trimmed)
        )
      : sorted;
  }, [exampleAppsQuery.data, query]);

  const handleOpenOwnApp = useCallback(
    (app: ApplicationListItem) => {
      openApplication(app.id, app.name, app.projectId || projectId);
    },
    [openApplication, projectId]
  );

  const handleEditOwnApp = useCallback(
    (app: ApplicationListItem) => {
      void editAppWorkflow({
        id: app.id,
        name: app.name || UNTITLED_APP,
        projectId: app.projectId || projectId
      });
    },
    [editAppWorkflow, projectId]
  );

  const handleEditExampleApp = useCallback(
    (app: ExampleAppSummary) => {
      installExampleApp.mutate({ slug: app.slug, name: app.name });
    },
    [installExampleApp]
  );

  const handleCreateApp = useCallback(async () => {
    try {
      const created = await createApplication.mutateAsync({
        name: UNTITLED_APP,
        description: "",
        projectId: creationProjectId()
      });
      openApplication(created.id, created.name, created.projectId);
    } catch (error) {
      console.error("Failed to create app", error);
      addNotification({
        type: "error",
        alert: true,
        content: t("portal.appsPage.createFailed", "Couldn't create app.")
      });
    }
  }, [addNotification, createApplication, openApplication, t]);

  const hasSearch = query.trim().length > 0;
  const showMine = scope !== "examples";
  const showExamples = scope !== "mine";
  const showMineSection =
    showMine &&
    (scope === "mine" ||
      ownApps.length > 0 ||
      ownAppsQuery.isLoading ||
      ownAppsQuery.isError);
  const allSearchEmpty =
    scope === "all" &&
    hasSearch &&
    !ownAppsQuery.isLoading &&
    !exampleAppsQuery.isLoading &&
    !ownAppsQuery.isError &&
    !exampleAppsQuery.isError &&
    ownApps.length === 0 &&
    exampleApps.length === 0;

  return (
    <PortalGalleryShell
      title={t("portal.appsPage.title", "Apps")}
      subtitle={t(
        "portal.appsPage.subtitle",
        "Open your own apps or start from a ready-made example app."
      )}
      searchValue={query}
      onSearchChange={setQuery}
      searchPlaceholder={t("pass3_16.portal.apps.searchPlaceholder")}
      searchAriaLabel={t("pass3_16.portal.apps.searchLabel")}
      searchRef={searchRef}
      createLabel={t("i18n-next30.applications.newApp")}
      creating={createApplication.isPending}
      onCreate={() => void handleCreateApp()}
      scope={scope}
      onScopeChange={setScope}
      scopeAriaLabel={t("portal.appsPage.scopeLabel", "Filter apps")}
      allLabel={t("portal.appsPage.scopeAll", "All")}
      mineLabel={t("portal.appsPage.scopeMine", "My apps")}
      examplesLabel={t("portal.appsPage.scopeExamples", "Examples")}
    >
      {allSearchEmpty ? (
        <div className="portal-empty">
          <EmptyState
            variant="no-results"
            title={t("pass3_16.portal.apps.noSearchResultsTitle")}
            actionText={t("pass3_16.portal.apps.clearSearch")}
            onAction={() => setQuery("")}
          />
        </div>
      ) : (
        <FlexColumn gap={SPACING.xxl}>
          {showMineSection && (
            <FlexColumn
              component="section"
              aria-label={t("portal.appsPage.myAppsTitle", "My apps")}
              gap={SPACING.lg}
            >
              <SectionHeader
                title={t("portal.appsPage.myAppsTitle", "My apps")}
                titleComponent="h2"
                size="medium"
                count={t("pass3_16.portal.apps.count", {
                  count: ownApps.length
                })}
              />
              {ownAppsQuery.isLoading ? (
                <div className="portal-loading">
                  <LoadingSpinner
                    size="medium"
                    text={t("pass3_16.portal.apps.loading")}
                  />
                </div>
              ) : ownAppsQuery.isError ? (
                <div className="portal-empty">
                  <EmptyState
                    variant="error"
                    title={t("pass3_16.portal.apps.loadErrorTitle")}
                    description={t("pass3_16.portal.apps.loadErrorDescription")}
                    actionText={t("pass3_16.portal.apps.retry")}
                    onAction={() => void ownAppsQuery.refetch()}
                  />
                </div>
              ) : ownApps.length === 0 ? (
                <div className="portal-empty">
                  {hasSearch ? (
                    <EmptyState
                      variant="no-results"
                      title={t("pass3_16.portal.apps.noSearchResultsTitle")}
                      actionText={t("pass3_16.portal.apps.clearSearch")}
                      onAction={() => setQuery("")}
                    />
                  ) : (
                    <EmptyState
                      variant="empty"
                      title={t("portal.appsPage.emptyMineTitle", "No apps yet")}
                      description={t(
                        "portal.appsPage.emptyMineDescription",
                        "Create an app to turn workflows into a focused tool for your team."
                      )}
                      actionText={t("i18n-next30.applications.newApp")}
                      onAction={() => void handleCreateApp()}
                    />
                  )}
                </div>
              ) : (
                <AutoGrid minItemWidth={260} gap={SPACING.xl}>
                  {ownApps.map((app) => (
                    <OwnAppCard
                      key={app.id}
                      app={app}
                      onUse={handleOpenOwnApp}
                      onEdit={handleEditOwnApp}
                      editing={editingAppId === app.id}
                    />
                  ))}
                </AutoGrid>
              )}
            </FlexColumn>
          )}

          {showExamples && (
            <FlexColumn
              component="section"
              aria-label={t("portal.appsPage.examplesTitle", "Example apps")}
              gap={SPACING.lg}
            >
              <SectionHeader
                title={t("portal.appsPage.examplesTitle", "Example apps")}
                titleComponent="h2"
                size="medium"
                count={t("pass3_16.portal.apps.count", {
                  count: exampleApps.length
                })}
              />
              {exampleAppsQuery.isLoading ? (
                <div className="portal-loading">
                  <LoadingSpinner
                    size="medium"
                    text={t("pass3_16.portal.apps.loading")}
                  />
                </div>
              ) : exampleAppsQuery.isError ? (
                <div className="portal-empty">
                  <EmptyState
                    variant="error"
                    title={t("pass3_16.portal.apps.loadErrorTitle")}
                    description={t("pass3_16.portal.apps.loadErrorDescription")}
                    actionText={t("pass3_16.portal.apps.retry")}
                    onAction={() => void exampleAppsQuery.refetch()}
                  />
                </div>
              ) : exampleApps.length === 0 ? (
                <div className="portal-empty">
                  {hasSearch ? (
                    <EmptyState
                      variant="no-results"
                      title={t("pass3_16.portal.apps.noSearchResultsTitle")}
                      actionText={t("pass3_16.portal.apps.clearSearch")}
                      onAction={() => setQuery("")}
                    />
                  ) : (
                    <EmptyState
                      variant="no-data"
                      title={t("pass3_16.portal.apps.emptyTitle")}
                      description={t("pass3_16.portal.apps.emptyDescription")}
                    />
                  )}
                </div>
              ) : (
                <AutoGrid minItemWidth={260} gap={SPACING.xl}>
                  {exampleApps.map((app) => (
                    <ExampleAppGridCard
                      key={app.slug}
                      app={app}
                      onUse={openExampleApp}
                      onEdit={handleEditExampleApp}
                      editing={
                        installExampleApp.isPending &&
                        installExampleApp.variables?.slug === app.slug
                      }
                    />
                  ))}
                </AutoGrid>
              )}
            </FlexColumn>
          )}
        </FlexColumn>
      )}
    </PortalGalleryShell>
  );
};

AppsPage.displayName = "AppsPage";

export default memo(AppsPage);
