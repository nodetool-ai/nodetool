/**
 * Prototype (`proto-simple`): the Scenes page tab. Lists the project's
 * storyboards and timelines as one kind, and "New scene" starts the
 * storyboard flow, as + New > Scene does.
 */
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import AddOutlinedIcon from "@mui/icons-material/AddOutlined";
import MovieCreationOutlinedIcon from "@mui/icons-material/MovieCreationOutlined";

import { LOOSE_PROJECT_ID, useWorkspaceTabsStore } from "../stores/WorkspaceTabsStore";
import { trpc } from "../trpc/client";
import {
  Box,
  EditorButton,
  EmptyState,
  FlexColumn,
  LoadingSpinner,
  ScrollArea,
  SPACING
} from "../components/ui_primitives";
import ProjectDocumentCard from "../components/projects/ProjectDocumentCard";
import StartSection, { START_CARD_GRID_SX } from "../components/projects/StartSection";
import { useGuidedFlowStarters } from "../components/workspace/useGuidedFlowStarters";
import type { ProjectDocument } from "../components/projects/projectStatus";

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
  const open = useCallback(
    (d: ProjectDocument) => {
      if (projectId) {
        openTab({ type: d.type, ref: d.ref, title: d.name, projectId });
      }
    },
    [openTab, projectId]
  );
  const { starters, starting } = useGuidedFlowStarters();
  const storyboardStarter = starters.find((s) => s.id === "storyboard");
  const newScene = useCallback(() => {
    void storyboardStarter?.start(projectId ?? undefined);
  }, [storyboardStarter, projectId]);

  const newSceneButton = (
    <EditorButton
      variant="contained"
      density="compact"
      startIcon={<AddOutlinedIcon />}
      onClick={newScene}
      loading={starting === "storyboard"}
      disabled={!storyboardStarter}
    >
      {t("simple_entry.scenes.new")}
    </EditorButton>
  );

  return (
    <ScrollArea fullHeight>
      <FlexColumn
        sx={{ maxWidth: PAGE_WIDTH, mx: "auto", width: "100%", px: SPACING.xl, py: SPACING.xl }}
      >
        <StartSection
          id="proto-scenes"
          title={t("simple_entry.scenes.title")}
          ariaLabel={t("simple_entry.scenes.title")}
          subtitle={t("simple_entry.scenes.subtitle")}
          action={newSceneButton}
        >
          {documents.isLoading ? (
            <LoadingSpinner />
          ) : scenes.length === 0 ? (
            <EmptyState
              icon={<MovieCreationOutlinedIcon />}
              title={t("simple_entry.scenes.emptyTitle")}
              description={t("simple_entry.scenes.emptyDescription")}
              actionText={t("simple_entry.scenes.new")}
              onAction={newScene}
            />
          ) : (
            <Box sx={START_CARD_GRID_SX}>
              {scenes.map((d) => (
                <ProjectDocumentCard
                  key={`${d.type}:${d.ref}`}
                  document={d}
                  sourceProjectId={projectId ?? ""}
                  onOpen={open}
                  onRename={() => undefined}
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
