/**
 * The Scenes page tab. Lists the project's storyboards and timelines, with
 * distinct New timeline and New storyboard actions matching the `+ New` menu.
 */
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import DashboardOutlinedIcon from "@mui/icons-material/DashboardOutlined";
import MovieCreationOutlinedIcon from "@mui/icons-material/MovieCreationOutlined";
import MovieOutlinedIcon from "@mui/icons-material/MovieOutlined";

import { LOOSE_PROJECT_ID, useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import { trpc } from "../../trpc/client";
import {
  Box,
  EditorButton,
  EmptyState,
  FlexColumn,
  FlexRow,
  GAP,
  LoadingSpinner,
  ScrollArea,
  SPACING
} from "../ui_primitives";
import ProjectDocumentCard from "../projects/ProjectDocumentCard";
import StartSection, { START_CARD_GRID_SX } from "../projects/StartSection";
import ErrorBanner from "../support/ErrorBanner";
import { useNewDocumentCatalog } from "../workspace/newDocumentCatalog";
import { useGuidedFlowStarters } from "../workspace/useGuidedFlowStarters";
import type { ProjectDocument } from "../projects/projectStatus";

/** Widest the page's column grows, in px, as on Home. */
const PAGE_WIDTH = 1200;
/** The documentPage endpoint's largest page. */
const DOCUMENT_PAGE_LIMIT = 50;

const ScenesPage = () => {
  const { t } = useTranslation();
  const activeProjectId = useWorkspaceTabsStore((s) => s.activeProjectId);
  const personalProjectId = useWorkspaceTabsStore((s) => s.personalProjectId);
  const openTab = useWorkspaceTabsStore((s) => s.openTab);
  const projectId =
    activeProjectId && activeProjectId !== LOOSE_PROJECT_ID
      ? activeProjectId
      : personalProjectId;
  const documents = trpc.projects.documentPage.useQuery(
    { id: projectId ?? "", offset: 0, limit: DOCUMENT_PAGE_LIMIT },
    { enabled: Boolean(projectId) }
  );
  const scenes = useMemo(
    () =>
      (documents.data?.documents ?? []).filter(
        (d) => d.type === "storyboard" || d.type === "timeline"
      ),
    [documents.data]
  );
  const openUse = useCallback(
    (d: ProjectDocument) => {
      if (projectId) {
        openTab({
          type: d.type,
          ref: d.ref,
          mode: "view",
          title: d.name,
          projectId
        });
      }
    },
    [openTab, projectId]
  );
  const openEdit = useCallback(
    (d: ProjectDocument) => {
      if (projectId) {
        openTab({
          type: d.type,
          ref: d.ref,
          mode: "edit",
          title: d.name,
          projectId
        });
      }
    },
    [openTab, projectId]
  );
  const { starters, starting } = useGuidedFlowStarters();
  const storyboardStarter = starters.find((s) => s.id === "storyboard");
  const { entries, creating } = useNewDocumentCatalog({
    projectId: projectId ?? undefined
  });
  const timelineEntry = entries.find((entry) => entry.key === "video");
  const busy = starting !== null || creating !== null;

  const newTimeline = useCallback(() => {
    void timelineEntry?.create?.();
  }, [timelineEntry]);

  const newStoryboard = useCallback(() => {
    void storyboardStarter?.start(projectId ?? undefined);
  }, [storyboardStarter, projectId]);

  const renderCreateActions = (density: "compact" | "normal") => (
    <FlexRow gap={GAP.normal} align="center" justify="center" wrap>
      <EditorButton
        variant="outlined"
        color="inherit"
        density={density}
        startIcon={<MovieOutlinedIcon />}
        onClick={newTimeline}
        loading={creating === "timeline"}
        disabled={busy || !timelineEntry?.create}
      >
        {t("simple_entry.scenes.newTimeline")}
      </EditorButton>
      <EditorButton
        variant="contained"
        density={density}
        startIcon={<DashboardOutlinedIcon />}
        onClick={newStoryboard}
        loading={starting === "storyboard"}
        disabled={busy || !storyboardStarter}
      >
        {t("simple_entry.scenes.newStoryboard")}
      </EditorButton>
    </FlexRow>
  );

  return (
    <ScrollArea fullHeight>
      <FlexColumn
        sx={{ maxWidth: PAGE_WIDTH, mx: "auto", width: "100%", px: SPACING.xl, py: SPACING.xl }}
      >
        <StartSection
          id="simple-scenes"
          title={t("simple_entry.scenes.title")}
          ariaLabel={t("simple_entry.scenes.title")}
          subtitle={t("simple_entry.scenes.subtitle")}
          action={renderCreateActions("compact")}
        >
          {documents.isLoading ? (
            <LoadingSpinner />
          ) : documents.isError ? (
            <ErrorBanner
              onRetry={() => void documents.refetch()}
              report={{
                source: "operation-failure",
                summary: t("simple_entry.scenes.title"),
                errorText: documents.error?.message
              }}
            >
              {documents.error?.message ?? t("common.error")}
            </ErrorBanner>
          ) : scenes.length === 0 ? (
            <FlexColumn align="center">
              <EmptyState
                icon={<MovieCreationOutlinedIcon />}
                title={t("simple_entry.scenes.emptyTitle")}
                description={t("simple_entry.scenes.emptyDescription")}
              />
              {renderCreateActions("normal")}
            </FlexColumn>
          ) : (
            <Box sx={START_CARD_GRID_SX}>
              {scenes.map((d) => (
                <ProjectDocumentCard
                  key={`${d.type}:${d.ref}`}
                  document={d}
                  sourceProjectId={projectId ?? ""}
                  onOpen={openUse}
                  actions={
                    <>
                      <EditorButton
                        variant="contained"
                        color="primary"
                        density="compact"
                        onClick={() => openUse(d)}
                        sx={{ flex: 1 }}
                      >
                        {t("simple_entry.modes.use")}
                      </EditorButton>
                      <EditorButton
                        variant="outlined"
                        color="inherit"
                        density="compact"
                        onClick={() => openEdit(d)}
                        sx={{ flex: 1 }}
                      >
                        {t("simple_entry.modes.edit")}
                      </EditorButton>
                    </>
                  }
                />
              ))}
            </Box>
          )}
        </StartSection>
      </FlexColumn>
    </ScrollArea>
  );
};

export default ScenesPage;
