import AccountTreeOutlinedIcon from "@mui/icons-material/AccountTreeOutlined";
import { memo, useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useWorkflowManager } from "../../contexts/WorkflowManagerContext";
import { useWorkflowActions } from "../../hooks/useWorkflowActions";
import { workflowListQueryKey } from "../../serverState/workflowQueryKeys";
import type {
  Workflow,
  WorkflowList as WorkflowListType
} from "../../stores/ApiTypes";
import { useGlobalCombo } from "../../stores/KeyPressedStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import useOnboardingStore from "../../stores/OnboardingStore";
import { usePanelStore } from "../../stores/PanelStore";
import {
  LOOSE_PROJECT_ID,
  creationProjectId,
  useWorkspaceTabsStore
} from "../../stores/WorkspaceTabsStore";
import { trpcClient } from "../../trpc/client";
import { runsAsIs } from "../../utils/exampleNeeds";
import { matchesSearch } from "../../utils/matchesSearch";
import {
  TOP_CATEGORIES,
  getCategoryForWorkflow,
  isGettingStarted,
  workflowsForCategory
} from "../../utils/templateCategories";
import {
  AutoGrid,
  Chip,
  EmptyState,
  FlexColumn,
  ICON_SIZE,
  LoadingSpinner,
  SPACING,
  SectionHeader,
  Tooltip
} from "../ui_primitives";
import { WorkflowMiniPreview } from "../version/WorkflowMiniPreview";
import ExampleNeedsPill from "./ExampleNeedsPill";
import {
  PortalCardThumbnail,
  PortalCardTitle,
  PortalGalleryShell,
  formatRelativeUpdated,
  type PortalScope
} from "./portalGallery";

const WORKFLOW_LIST_PAGE_SIZE = 1000;

const isStandaloneWorkflow = (workflow: Workflow): boolean =>
  workflow.run_mode !== "app";

const matchesWorkflowQuery = (workflow: Workflow, query: string): boolean =>
  matchesSearch(
    [workflow.name, workflow.description, ...(workflow.tags ?? [])]
      .filter(Boolean)
      .join(" "),
    query
  );

interface OwnWorkflowCardProps {
  workflow: Workflow;
  onOpen: (workflow: Workflow) => void;
}

const OwnWorkflowCard = memo(function OwnWorkflowCard({
  workflow,
  onOpen
}: OwnWorkflowCardProps) {
  const { t, i18n } = useTranslation();
  const title =
    workflow.name || t("portal.workflowsPage.untitled", "Untitled workflow");
  const nodeCount = workflow.graph?.nodes?.length ?? 0;
  const updated = formatRelativeUpdated(workflow.updated_at, i18n.language);

  const fallbackPreview =
    nodeCount > 0 ? (
      <WorkflowMiniPreview workflow={workflow} width="100%" height="100%" />
    ) : (
      <AccountTreeOutlinedIcon sx={{ fontSize: ICON_SIZE.lg }} />
    );

  return (
    <Tooltip title={workflow.description || title} describeChild>
      <button
        type="button"
        className="portal-card"
        onClick={() => onOpen(workflow)}
      >
        <PortalCardThumbnail
          locator={workflow.thumbnail_url}
          fallback={fallbackPreview}
        />
        <span className="portal-card-body">
          <PortalCardTitle>{title}</PortalCardTitle>
          {workflow.description && (
            <span className="portal-card-desc">{workflow.description}</span>
          )}
          <span className="portal-card-meta">
            <span>
              {t("portal.workflowsPage.nodeCount", {
                count: nodeCount,
                defaultValue:
                  nodeCount === 1 ? "{{count}} node" : "{{count}} nodes"
              })}
            </span>
            {updated && <span>{updated}</span>}
          </span>
        </span>
      </button>
    </Tooltip>
  );
});

interface ExampleWorkflowCardProps {
  workflow: Workflow;
  isLoading: boolean;
  onOpen: (workflow: Workflow) => void;
}

const ExampleWorkflowCard = memo(function ExampleWorkflowCard({
  workflow,
  isLoading,
  onOpen
}: ExampleWorkflowCardProps) {
  const { t } = useTranslation();
  const category = getCategoryForWorkflow(workflow);
  const accentStyle = category
    ? { background: `${category.color}24`, color: category.color }
    : undefined;

  return (
    <Tooltip title={workflow.description || workflow.name} describeChild>
      <button
        type="button"
        className={isLoading ? "portal-card loading" : "portal-card"}
        onClick={() => onOpen(workflow)}
      >
        <PortalCardThumbnail
          locator={isLoading ? null : workflow.thumbnail_url}
          accentStyle={accentStyle}
          fallback={
            isLoading ? (
              <LoadingSpinner size="small" />
            ) : (
              <AccountTreeOutlinedIcon sx={{ fontSize: ICON_SIZE.lg }} />
            )
          }
        />
        <span className="portal-card-body">
          <PortalCardTitle>{workflow.name}</PortalCardTitle>
          {workflow.description && (
            <span className="portal-card-desc">{workflow.description}</span>
          )}
          <ExampleNeedsPill needs={workflow.needs} />
          <span className="portal-card-meta">
            {category ? (
              <span className="portal-card-cat">
                <span
                  className="portal-cat-dot"
                  style={{ background: category.color }}
                />
                {t(`pass3_17.templates.categories.${category.id}`, {
                  defaultValue: category.label
                })}
              </span>
            ) : (
              <span />
            )}
            <Chip
              compact
              variant="outlined"
              label={t("portal.workflowsPage.exampleBadge", "Example")}
            />
          </span>
        </span>
      </button>
    </Tooltip>
  );
});

/**
 * Full-screen Workflows gallery opened from the sidebar Workflows entry.
 * Shows only workflows: the user's own workflows in the active project and shipped example workflows.
 */
const WorkflowsPage = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const projectId = useWorkspaceTabsStore(
    (state) =>
      state.activeProjectId ?? state.personalProjectId ?? LOOSE_PROJECT_ID
  );
  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  const loadTemplates = useWorkflowManager((state) => state.loadTemplates);
  const createNewWorkflow = useWorkflowManager((state) => state.createNew);
  const { handleExampleClick, loadingExampleId } = useWorkflowActions();
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );

  const [scope, setScope] = useState<PortalScope>("all");
  const [category, setCategory] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useGlobalCombo("/", () => searchRef.current?.focus(), {
    target: () => searchRef.current
  });

  const ownWorkflowsQuery = useQuery<WorkflowListType, Error>({
    queryKey: workflowListQueryKey(WORKFLOW_LIST_PAGE_SIZE, "", projectId),
    queryFn: () =>
      trpcClient.workflows.list.query({
        cursor: "",
        limit: WORKFLOW_LIST_PAGE_SIZE,
        project_id: projectId
      }) as Promise<WorkflowListType>,
    staleTime: 30_000,
    retry: false
  });

  const examplesQuery = useQuery<WorkflowListType>({
    queryKey: ["templates"],
    queryFn: loadTemplates
  });

  const ownWorkflows = useMemo(() => {
    const items = (ownWorkflowsQuery.data?.workflows ?? [])
      .filter(isStandaloneWorkflow)
      .sort((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? ""));
    const trimmed = query.trim();
    return trimmed
      ? items.filter((workflow) => matchesWorkflowQuery(workflow, trimmed))
      : items;
  }, [ownWorkflowsQuery.data?.workflows, query]);

  const exampleWorkflows = useMemo(() => {
    const all = (examplesQuery.data?.workflows ?? []).filter(
      isStandaloneWorkflow
    );
    const byCategory =
      category === "all" ? all : workflowsForCategory(all, category);
    const trimmed = query.trim();
    const searched = trimmed
      ? byCategory.filter((workflow) => matchesWorkflowQuery(workflow, trimmed))
      : byCategory;

    return [...searched].sort((a, b) => {
      const ra = runsAsIs(a.needs) ? 0 : 1;
      const rb = runsAsIs(b.needs) ? 0 : 1;
      if (ra !== rb) {
        return ra - rb;
      }
      if (category === "all" && !trimmed) {
        const ga = isGettingStarted(a) ? 0 : 1;
        const gb = isGettingStarted(b) ? 0 : 1;
        if (ga !== gb) {
          return ga - gb;
        }
      }
      return a.name.localeCompare(b.name);
    });
  }, [examplesQuery.data?.workflows, category, query]);

  const handleOpenOwnWorkflow = useCallback(
    (workflow: Workflow) => {
      openTab({
        type: "workflow",
        ref: workflow.id,
        mode: "edit",
        title:
          workflow.name ||
          t("portal.workflowsPage.untitled", "Untitled workflow"),
        projectId: workflow.project_id || projectId
      });
      if (!location.pathname.startsWith("/workspace")) {
        navigate("/workspace");
      }
      usePanelStore.getState().setVisibility(false);
    },
    [location.pathname, navigate, openTab, projectId, t]
  );

  const handleCreateWorkflow = useCallback(async () => {
    if (creating) {
      return;
    }
    setCreating(true);
    try {
      const scopedProjectId = creationProjectId();
      const workflow = await createNewWorkflow(scopedProjectId);
      void queryClient.invalidateQueries({ queryKey: ["workflows"] });
      openTab({
        type: "workflow",
        ref: workflow.id,
        mode: "edit",
        title: workflow.name,
        projectId: scopedProjectId
      });
      if (!location.pathname.startsWith("/workspace")) {
        navigate("/workspace");
      }
      useOnboardingStore.getState().markStep("keep-creating");
    } catch (error) {
      console.error("Failed to create workflow", error);
      addNotification({
        type: "error",
        alert: true,
        content: t(
          "portal.workflowsPage.createFailed",
          "Couldn't create workflow."
        )
      });
    } finally {
      setCreating(false);
    }
  }, [
    addNotification,
    createNewWorkflow,
    creating,
    location.pathname,
    navigate,
    openTab,
    queryClient,
    t
  ]);

  const hasSearch = query.trim().length > 0;
  const showMine = scope !== "examples";
  const showExamples = scope !== "mine";
  const showMineSection =
    showMine &&
    (scope === "mine" ||
      ownWorkflows.length > 0 ||
      ownWorkflowsQuery.isLoading ||
      ownWorkflowsQuery.isError);
  const allSearchEmpty =
    scope === "all" &&
    hasSearch &&
    category === "all" &&
    !ownWorkflowsQuery.isLoading &&
    !examplesQuery.isLoading &&
    !ownWorkflowsQuery.isError &&
    !examplesQuery.isError &&
    ownWorkflows.length === 0 &&
    exampleWorkflows.length === 0;

  return (
    <PortalGalleryShell
      title={t("portal.workflowsPage.title", "Workflows")}
      subtitle={t(
        "portal.workflowsPage.subtitle",
        "Open your own workflows or start from a ready-made example."
      )}
      searchValue={query}
      onSearchChange={setQuery}
      searchPlaceholder={t(
        "portal.workflowsPage.searchPlaceholder",
        "Search workflows by name or tag"
      )}
      searchAriaLabel={t(
        "portal.workflowsPage.searchLabel",
        "Search workflows"
      )}
      searchRef={searchRef}
      createLabel={t("pass3_36.workflows.createWorkflow.newWorkflow")}
      creating={creating}
      onCreate={() => void handleCreateWorkflow()}
      scope={scope}
      onScopeChange={setScope}
      scopeAriaLabel={t("portal.workflowsPage.scopeLabel", "Filter workflows")}
      allLabel={t("portal.workflowsPage.scopeAll", "All")}
      mineLabel={t("portal.workflowsPage.scopeMine", "My workflows")}
      examplesLabel={t("portal.workflowsPage.scopeExamples", "Examples")}
    >
      {allSearchEmpty ? (
        <div className="portal-empty">
          <EmptyState
            variant="no-results"
            title={t(
              "portal.workflowsPage.noSearchResultsTitle",
              "No workflows match your search"
            )}
            description={t("pass3_17.templates.noSearchResultsDescription")}
            actionText={t("pass3_17.templates.clearSearch")}
            onAction={() => setQuery("")}
          />
        </div>
      ) : (
        <FlexColumn gap={SPACING.xxl}>
          {showMineSection && (
            <FlexColumn
              component="section"
              aria-label={t(
                "portal.workflowsPage.myWorkflowsTitle",
                "My workflows"
              )}
              gap={SPACING.lg}
            >
              <SectionHeader
                title={t(
                  "portal.workflowsPage.myWorkflowsTitle",
                  "My workflows"
                )}
                titleComponent="h2"
                size="medium"
                count={t("portal.workflowsPage.count", {
                  count: ownWorkflows.length,
                  defaultValue:
                    ownWorkflows.length === 1
                      ? "{{count}} workflow"
                      : "{{count}} workflows"
                })}
              />
              {ownWorkflowsQuery.isLoading ? (
                <div className="portal-loading">
                  <LoadingSpinner
                    size="medium"
                    text={t(
                      "portal.workflowsPage.loading",
                      "Loading workflows"
                    )}
                  />
                </div>
              ) : ownWorkflowsQuery.isError ? (
                <div className="portal-empty">
                  <EmptyState
                    variant="error"
                    title={t(
                      "portal.workflowsPage.loadErrorTitle",
                      "Couldn't load workflows"
                    )}
                    description={t("pass3_17.common.tryAgain")}
                    actionText={t("pass3_17.common.retry")}
                    onAction={() => void ownWorkflowsQuery.refetch()}
                  />
                </div>
              ) : ownWorkflows.length === 0 ? (
                <div className="portal-empty">
                  {hasSearch ? (
                    <EmptyState
                      variant="no-results"
                      title={t(
                        "portal.workflowsPage.noSearchResultsTitle",
                        "No workflows match your search"
                      )}
                      description={t(
                        "pass3_17.templates.noSearchResultsDescription"
                      )}
                      actionText={t("pass3_17.templates.clearSearch")}
                      onAction={() => setQuery("")}
                    />
                  ) : (
                    <EmptyState
                      variant="empty"
                      title={t(
                        "portal.workflowsPage.emptyMineTitle",
                        "No workflows yet"
                      )}
                      description={t(
                        "portal.workflowsPage.emptyMineDescription",
                        "Create a workflow to connect models, prompts, and tools on a canvas."
                      )}
                      actionText={t(
                        "pass3_36.workflows.createWorkflow.newWorkflow"
                      )}
                      onAction={() => void handleCreateWorkflow()}
                    />
                  )}
                </div>
              ) : (
                <AutoGrid minItemWidth={260} gap={SPACING.xl}>
                  {ownWorkflows.map((workflow) => (
                    <OwnWorkflowCard
                      key={workflow.id}
                      workflow={workflow}
                      onOpen={handleOpenOwnWorkflow}
                    />
                  ))}
                </AutoGrid>
              )}
            </FlexColumn>
          )}

          {showExamples && (
            <FlexColumn
              component="section"
              aria-label={t(
                "portal.workflowsPage.examplesTitle",
                "Example workflows"
              )}
              gap={SPACING.lg}
            >
              <SectionHeader
                title={t(
                  "portal.workflowsPage.examplesTitle",
                  "Example workflows"
                )}
                titleComponent="h2"
                size="medium"
                count={t("pass3_17.templates.exampleCount", {
                  count: exampleWorkflows.length
                })}
              />

              <div
                className="portal-cats"
                role="group"
                aria-label={t("pass3_17.templates.filterLabel")}
              >
                <Chip
                  compact
                  label={t("pass3_17.templates.allCategories")}
                  active={category === "all"}
                  onClick={() => setCategory("all")}
                />
                {TOP_CATEGORIES.map((cat) => {
                  const active = category === cat.id;
                  return (
                    <Chip
                      key={cat.id}
                      compact
                      label={t(`pass3_17.templates.categories.${cat.id}`, {
                        defaultValue: cat.label
                      })}
                      icon={
                        <span
                          className="portal-cat-dot"
                          style={{ background: cat.color }}
                        />
                      }
                      active={active}
                      accent={active ? cat.color : undefined}
                      onClick={() => setCategory(cat.id)}
                    />
                  );
                })}
              </div>

              {examplesQuery.isLoading ? (
                <div className="portal-loading">
                  <LoadingSpinner
                    size="medium"
                    text={t("pass3_17.templates.loading")}
                  />
                </div>
              ) : examplesQuery.isError ? (
                <div className="portal-empty">
                  <EmptyState
                    variant="error"
                    title={t("pass3_17.templates.loadErrorTitle")}
                    description={t("pass3_17.common.tryAgain")}
                    actionText={t("pass3_17.common.retry")}
                    onAction={() => void examplesQuery.refetch()}
                  />
                </div>
              ) : exampleWorkflows.length === 0 ? (
                <div className="portal-empty">
                  {hasSearch ? (
                    <EmptyState
                      variant="no-results"
                      title={t(
                        "portal.workflowsPage.noSearchResultsTitle",
                        "No workflows match your search"
                      )}
                      description={t(
                        "pass3_17.templates.noSearchResultsDescription"
                      )}
                      actionText={t("pass3_17.templates.clearSearch")}
                      onAction={() => setQuery("")}
                    />
                  ) : category !== "all" ? (
                    <EmptyState
                      variant="no-results"
                      title={t("pass3_17.templates.noCategoryResultsTitle")}
                      actionText={t("pass3_17.templates.showAll")}
                      onAction={() => setCategory("all")}
                    />
                  ) : (
                    <EmptyState
                      variant="no-data"
                      title={t("pass3_17.templates.emptyTitle")}
                      description={t("pass3_17.templates.emptyDescription")}
                    />
                  )}
                </div>
              ) : (
                <AutoGrid minItemWidth={260} gap={SPACING.xl}>
                  {exampleWorkflows.map((workflow) => (
                    <ExampleWorkflowCard
                      key={workflow.id}
                      workflow={workflow}
                      isLoading={loadingExampleId === workflow.id}
                      onOpen={(w) => void handleExampleClick(w)}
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

WorkflowsPage.displayName = "WorkflowsPage";

export default memo(WorkflowsPage);
