/** Prototype: Scenes page (storyboards + timelines). Never commit. */
import { useCallback, useMemo } from "react";
import AddOutlinedIcon from "@mui/icons-material/AddOutlined";
import { Box, EditorButton, FlexColumn, ScrollArea, SPACING } from "../components/ui_primitives";
import { LOOSE_PROJECT_ID, useWorkspaceTabsStore } from "../stores/WorkspaceTabsStore";
import { trpc } from "../trpc/client";
import ProjectDocumentCard from "../components/projects/ProjectDocumentCard";
import type { ProjectDocument } from "../components/projects/projectStatus";
import StartSection, { START_CARD_GRID_SX } from "../components/projects/StartSection";

const ScenesPage = () => {
  const activeProjectId = useWorkspaceTabsStore((s) => s.activeProjectId);
  const personalProjectId = useWorkspaceTabsStore((s) => s.personalProjectId);
  const openTab = useWorkspaceTabsStore((s) => s.openTab);
  const projectId = activeProjectId && activeProjectId !== LOOSE_PROJECT_ID ? activeProjectId : personalProjectId;
  const q = trpc.projects.documentPage.useQuery({ id: projectId ?? "", offset: 0, limit: 50 }, { enabled: Boolean(projectId) });
  const scenes = useMemo(() => (q.data?.documents ?? []).filter((d) => d.type === "storyboard" || d.type === "timeline"), [q.data]);
  const open = useCallback((d: ProjectDocument) => projectId && openTab({ type: d.type, ref: d.ref, title: d.name, projectId }), [openTab, projectId]);
  return (
    <ScrollArea fullHeight>
      <FlexColumn sx={{ maxWidth: 1200, mx: "auto", width: "100%", px: SPACING.xl, py: SPACING.xl }}>
        <StartSection id="proto-scenes" title="Scenes" ariaLabel="Scenes" subtitle="Shots on a board, cut on a timeline. One scene, two views."
          action={<EditorButton variant="contained" density="compact" startIcon={<AddOutlinedIcon />}>New scene</EditorButton>}>
          <Box sx={START_CARD_GRID_SX}>
            {scenes.map((d) => (
              <ProjectDocumentCard key={`${d.type}:${d.ref}`} document={d} sourceProjectId={projectId ?? ""} onOpen={open} onRename={() => undefined} />
            ))}
          </Box>
        </StartSection>
      </FlexColumn>
    </ScrollArea>
  );
};
export default ScenesPage;
