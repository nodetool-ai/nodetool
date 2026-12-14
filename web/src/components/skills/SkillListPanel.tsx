import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import LockOutlinedIcon from "@mui/icons-material/LockOutlined";
import { useCallback, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";

import {
  useCreateSkill,
  useDeleteSkill,
  useSkills,
  useUpdateSkill
} from "../../hooks/skills/useSkills";
import { usePanelStore } from "../../stores/PanelStore";
import { useWorkspaceTabsStore } from "../../stores/WorkspaceTabsStore";
import type { SidebarDocumentItem } from "../../stores/SidebarDocumentActionsStore";
import { useSidebarDocumentMenu } from "../../hooks/useSidebarDocumentMenu";
import { trpc } from "../../trpc/client";
import { newDocumentId } from "../../lib/newDocumentId";
import { notifyMutationError } from "../../utils/notifyMutationError";
import type { SkillListItem } from "@nodetool-ai/protocol/api-schemas/skills.js";
import ReportBugButton from "../support/ReportBugButton";
import { DocumentListPanel, ListPanelItem } from "../ui_primitives";

/**
 * A shipped skill has no row, so its id carries this prefix (see the skills
 * router). The panel reads it to decide what a row may do, rather than
 * threading the list item's `system` flag through every callback.
 */
const SYSTEM_SKILL_ID_PREFIX = "system:";

const isSystemSkill = (id: string): boolean =>
  id.startsWith(SYSTEM_SKILL_ID_PREFIX);

const SkillListPanel = () => {
  const { t } = useTranslation();
  // Shipped skills are listed beside the user's own. They read the same in the
  // agent's catalog, so hiding them here made the panel disagree with what the
  // agent could actually load.
  const { data, isLoading, isError, error } = useSkills({
    includeSystem: true
  });
  const openTab = useWorkspaceTabsStore((state) => state.openTab);
  const activeTabId = useWorkspaceTabsStore((state) => state.activeTabId);
  const setVisibility = usePanelStore((state) => state.setVisibility);
  const navigate = useNavigate();
  const location = useLocation();

  const activeSkillId = activeTabId?.startsWith("skill:")
    ? activeTabId.slice("skill:".length)
    : null;

  const handleOpen = useCallback(
    (id: string, name: string) => {
      openTab({
        type: "skill",
        ref: id,
        // A shipped skill opens as a read: the editor's save and autosave would
        // fail against a document with no row behind it.
        mode: isSystemSkill(id) ? "view" : "edit",
        title: name || t("screen_remaining.skills.untitled")
      });
      if (!location.pathname.startsWith("/workspace")) {
        navigate("/workspace");
      }
      setVisibility(false);
    },
    [location.pathname, navigate, openTab, setVisibility, t]
  );

  const [editingId, setEditingId] = useState<string | null>(null);
  const [itemToDelete, setItemToDelete] = useState<SidebarDocumentItem | null>(
    null
  );
  const utils = trpc.useUtils();
  const createSkill = useCreateSkill();
  const updateSkill = useUpdateSkill();
  const deleteSkill = useDeleteSkill();

  const handleCommitRename = useCallback(
    (id: string, newName: string) => {
      const trimmed = newName.trim();
      const current = (data ?? []).find((s) => s.id === id);
      setEditingId(null);
      if (trimmed && current && trimmed !== current.name) {
        updateSkill.mutate({
          id,
          name: trimmed,
          baseUpdatedAt: current.updatedAt
        });
      }
    },
    [data, updateSkill]
  );

  const handleDuplicate = useCallback(
    async (item: SidebarDocumentItem) => {
      try {
        const source = await utils.skills.get.fetch({ id: item.id });
        const copy = await createSkill.mutateAsync({
          id: newDocumentId(),
          name: `${source.name}-copy`
            .substring(0, 64)
            .toLowerCase()
            .replace(/[^a-z0-9-]/g, "-"),
          description: source.description,
          content: source.content
        });
        // already created with correct content, no second update needed
        void copy;
      } catch (error) {
        notifyMutationError(t("screen_remaining.skills.duplicateAction"), error);
      }
    },
    [utils, createSkill, t]
  );

  const handleRequestRename = useCallback((item: SidebarDocumentItem) => {
    if (isSystemSkill(item.id)) return;
    setEditingId(item.id);
  }, []);

  const handleRequestDelete = useCallback((item: SidebarDocumentItem) => {
    if (isSystemSkill(item.id)) return;
    setItemToDelete(item);
  }, []);

  const handleContextMenu = useSidebarDocumentMenu({
    onRename: handleRequestRename,
    onDuplicate: handleDuplicate,
    onDelete: handleRequestDelete,
    isReadOnly: isSystemSkill
  });

  const handleConfirmDelete = useCallback(() => {
    if (!itemToDelete) return;
    const id = itemToDelete.id;
    deleteSkill.mutate(
      { id },
      {
        onSuccess: () => {
          useWorkspaceTabsStore.getState().closeTab(`skill:${id}`);
          setItemToDelete(null);
        }
      }
    );
  }, [itemToDelete, deleteSkill]);
  const handleCancelDelete = useCallback(() => setItemToDelete(null), []);
  const handleCancelRename = useCallback(() => setEditingId(null), []);
  const renderSkill = useCallback(
    (skill: SkillListItem) => (
      <ListPanelItem
        id={skill.id}
        name={skill.name}
        fallbackName={t("screen_remaining.skills.untitled")}
        renameLabel={t("screen_remaining.skills.name")}
        // A lock, and the "Built in" heading the panel puts over shipped
        // skills (they have no date to group by), tell the two apart.
        icon={skill.system ? LockOutlinedIcon : AutoAwesomeIcon}
        active={skill.id === activeSkillId}
        editing={!skill.system && skill.id === editingId}
        onOpen={handleOpen}
        onContextMenu={handleContextMenu}
        onCommitRename={handleCommitRename}
        onCancelRename={handleCancelRename}
      />
    ),
    [
      activeSkillId,
      editingId,
      handleCancelRename,
      handleCommitRename,
      handleContextMenu,
      handleOpen,
      t
    ]
  );

  return (
    <DocumentListPanel
      singular={t("screen_remaining.skills.singular")}
      plural={t("screen_remaining.skills.plural")}
      documents={data}
      isLoading={isLoading}
      isError={isError}
      errorMessage={error?.message}
      errorAction={
        <ReportBugButton
          context={{
            source: "panel-crash",
            summary: t("screen_remaining.skills.panelError"),
            errorText: error?.message,
            stackTrace: error instanceof Error ? error.stack : undefined
          }}
        />
      }
      emptyDescription={t("screen_remaining.skills.emptyDescription")}
      deleteTarget={itemToDelete}
      onCancelDelete={handleCancelDelete}
      onConfirmDelete={handleConfirmDelete}
      renderItem={renderSkill}
      datedGroupLabel={t("screen_remaining.skills.yourSkills", "Your skills")}
      undatedGroupLabel={t("screen_remaining.skills.builtIn")}
    />
  );
};

export default SkillListPanel;
