/**
 * The open project's recent work on the start page: its newest documents and
 * chats in one list, most recent first. The top bar's project menu switches
 * projects and the Files panel lists everything, so this list neither picks
 * a project nor pages (UX review, Home F4).
 */

import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";

import ErrorBanner from "../support/ErrorBanner";
import { Box, EditorButton, EmptyState } from "../ui_primitives";
import {
  LOOSE_PROJECT_ID,
  useWorkspaceTabsStore
} from "../../stores/WorkspaceTabsStore";
import { usePanelStore } from "../../stores/PanelStore";
import { trpc } from "../../trpc/client";
import { useRenameDocument } from "../../hooks/useRenameDocument";
import { useProjectSummaries } from "../../hooks/useProjects";
import { noteHomeStartUsed } from "../../lib/funnelAnalytics";
import type { Thread } from "../../stores/ApiTypes";
import ProjectDocumentCard from "./ProjectDocumentCard";
import { PROJECT_DOCUMENTS_ID } from "./projectDocumentsAnchor";
import type { ProjectDocument } from "./projectStatus";
import { RecentChatCard, chatTitle } from "./RecentChatCard";
import StartSection, {
  START_CARD_COLUMNS,
  START_CARD_GRID_SX,
  StartCardSkeletons
} from "./StartSection";

const RECENT_COUNT = START_CARD_COLUMNS;
/** A compact document card's height, for the loading placeholders. */
const SKELETON_HEIGHT = 136;

type RecentItem =
  | { kind: "document"; at: number; document: ProjectDocument }
  | { kind: "chat"; at: number; thread: Thread };

const timeOf = (value: string | null | undefined): number => {
  const parsed = Date.parse(value ?? "");
  return Number.isNaN(parsed) ? 0 : parsed;
};

const CurrentProjectDocuments = () => {
  const { t } = useTranslation();
  const activeProjectId = useWorkspaceTabsStore(
    (state) => state.activeProjectId
  );
  const personalProjectId = useWorkspaceTabsStore(
    (state) => state.personalProjectId
  );
  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  const handleViewChange = usePanelStore((state) => state.handleViewChange);
  const projectId =
    activeProjectId && activeProjectId !== LOOSE_PROJECT_ID
      ? activeProjectId
      : personalProjectId;
  const summaries = useProjectSummaries();
  const projectName = summaries.data?.find(
    (detail) => detail.project.id === projectId
  )?.project.name;
  // The newest documents and chats, one card row's worth of each. The server
  // reads whole only the documents on the page. Unbatched, so the cards do
  // not wait on the start page's slower queries.
  const documentsQuery = trpc.projects.documentPage.useQuery(
    { id: projectId ?? "", offset: 0, limit: RECENT_COUNT },
    {
      enabled: Boolean(projectId),
      staleTime: 15_000,
      trpc: { context: { skipBatch: true } }
    }
  );
  const chatsQuery = trpc.threads.list.useQuery(
    { project_id: projectId ?? "", limit: RECENT_COUNT },
    {
      enabled: Boolean(projectId),
      staleTime: 15_000,
      trpc: { context: { skipBatch: true } }
    }
  );

  const items = useMemo<RecentItem[]>(() => {
    const documents: RecentItem[] = (documentsQuery.data?.documents ?? []).map(
      (document) => ({ kind: "document", at: timeOf(document.updatedAt), document })
    );
    const chats: RecentItem[] = (chatsQuery.data?.threads ?? []).map((thread) => ({
      kind: "chat",
      at: timeOf(thread.updated_at),
      thread
    }));
    return [...documents, ...chats]
      .sort((a, b) => b.at - a.at)
      .slice(0, RECENT_COUNT);
  }, [documentsQuery.data, chatsQuery.data]);

  const openDocument = useCallback(
    (document: ProjectDocument) => {
      if (!projectId) return;
      noteHomeStartUsed("recent_document", "returning");
      openTab({
        type: document.type,
        ref: document.ref,
        title: document.name,
        projectId
      });
    },
    [openTab, projectId]
  );
  const openChat = useCallback(
    (thread: Thread) => {
      noteHomeStartUsed("recent_chat", "returning");
      openTab({
        type: thread.kind === "create" ? "create" : "chat",
        ref: thread.id,
        mode: "view",
        title: chatTitle(thread, t("pass3_35.recentChats.newChat")),
        projectId: thread.project_id ?? projectId ?? undefined
      });
    },
    [openTab, projectId, t]
  );
  const showFiles = useCallback(() => {
    noteHomeStartUsed("project_files", "returning");
    handleViewChange("files");
  }, [handleViewChange]);
  const renameDocument = useRenameDocument();
  const handleRename = useCallback(
    (document: ProjectDocument, name: string) =>
      void renameDocument(
        { type: document.type, ref: document.ref, currentName: document.name },
        name
      ),
    [renameDocument]
  );

  if (!projectId) return null;

  const error = documentsQuery.error;
  return (
    <StartSection
      id={PROJECT_DOCUMENTS_ID}
      title={
        projectName
          ? t("pass3_32.projects.documents.recentTitle", { project: projectName })
          : t("pass3_32.projects.documents.title")
      }
      ariaLabel={t("pass3_32.projects.documents.regionLabel")}
      subtitle={items.length > 0 ? t("pass3_32.projects.documents.recentSubtitle") : undefined}
      action={
        <EditorButton
          variant="text"
          density="compact"
          endIcon={<ArrowForwardIcon />}
          onClick={showFiles}
        >
          {t("pass3_32.projects.documents.allInFiles")}
        </EditorButton>
      }
    >
      {documentsQuery.isPending ? (
        <StartCardSkeletons height={SKELETON_HEIGHT} />
      ) : error ? (
        <ErrorBanner
          report={{
            source: "operation-failure",
            summary: t("pass3_32.projects.documents.loadFailureSummary"),
            errorText: error.message
          }}
        >
          {error.message}
        </ErrorBanner>
      ) : items.length === 0 ? (
        <EmptyState size="small" title={t("pass3_32.projects.documents.emptyTitle")} />
      ) : (
        <Box sx={START_CARD_GRID_SX}>
          {items.map((item) =>
            item.kind === "document" ? (
              <ProjectDocumentCard
                key={`${item.document.type}:${item.document.ref}`}
                document={item.document}
                sourceProjectId={projectId}
                onOpen={openDocument}
                onRename={handleRename}
                compact
              />
            ) : (
              <RecentChatCard key={`chat:${item.thread.id}`} thread={item.thread} onOpen={openChat} />
            )
          )}
        </Box>
      )}
    </StartSection>
  );
};

export default CurrentProjectDocuments;
