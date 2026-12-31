import React, { useCallback } from "react";
import { useTranslation } from "react-i18next";

import { ContextMenu, Divider } from "../ui_primitives";
import ContextMenuItem from "./ContextMenuItem";
import useContextMenuStore from "../../stores/ContextMenuStore";
import { Workflow } from "../../stores/ApiTypes";
import {
  useFavoriteWorkflowActions,
  useIsWorkflowFavorite
} from "../../stores/FavoriteWorkflowsStore";
import { useWorkflowActions } from "../../stores/WorkflowActionsStore";
import { ContentCopyIcon, DeleteOutlineIcon as DeleteIcon, EditOutlinedIcon as EditIcon, StarIcon, StarBorderIcon } from "@nodetool-ai/ui/icons";

const WorkflowContextMenu: React.FC = () => {
  const { t } = useTranslation();
  const menuPosition = useContextMenuStore((state) => state.menuPosition);
  const closeContextMenu = useContextMenuStore((state) => state.closeContextMenu);
  const nodeId = useContextMenuStore((state) => state.nodeId);
  const payload = useContextMenuStore((state) => state.payload) as Workflow | null;

  const workflowId = nodeId || payload?.id;
  const isFavorite = useIsWorkflowFavorite(workflowId || "");
  const { toggleFavorite } = useFavoriteWorkflowActions();
  const { onEdit, onDuplicate, onDelete, onOpenAsApp } = useWorkflowActions();

  const handleEdit = useCallback(() => {
    if (payload && onEdit) {
      onEdit(payload);
    }
    closeContextMenu();
  }, [payload, onEdit, closeContextMenu]);

  const handleDuplicate = useCallback(
    (event?: React.MouseEvent) => {
      if (payload && onDuplicate) {
        onDuplicate(event as React.MouseEvent, payload);
      }
      closeContextMenu();
    },
    [payload, onDuplicate, closeContextMenu]
  );

  const handleDelete = useCallback(() => {
    if (payload && onDelete) {
      onDelete(payload);
    }
    closeContextMenu();
  }, [payload, onDelete, closeContextMenu]);

  const handleToggleFavorite = useCallback(() => {
    if (workflowId) {
      toggleFavorite(workflowId);
    }
    closeContextMenu();
  }, [workflowId, toggleFavorite, closeContextMenu]);

  const handleOpenAsApp = useCallback(() => {
    if (payload && onOpenAsApp) {
      onOpenAsApp(payload);
    }
    closeContextMenu();
  }, [payload, onOpenAsApp, closeContextMenu]);

  if (!menuPosition || !payload) {
    return null;
  }

  return (
    <ContextMenu
      className="context-menu workflow-context-menu"
      open={menuPosition !== null}
      onClose={closeContextMenu}
      onContextMenu={(event) => event.preventDefault()}
      position={menuPosition}
    >
      <li className="nt-menu-group-header" role="presentation">{payload.name}</li>
      <ContextMenuItem
        onClick={handleToggleFavorite}
        label={isFavorite ? t("screen_editor.removeFromFavorites") : t("screen_editor.addToFavorites")}
        IconComponent={isFavorite ? <StarIcon /> : <StarBorderIcon />}
      />
      <ContextMenuItem onClick={handleEdit} label={t("screen_editor.edit")} IconComponent={<EditIcon />} />
      <ContextMenuItem
        onClick={handleDuplicate}
        label={t("screen_editor.duplicate")}
        IconComponent={<ContentCopyIcon />}
      />
      {onOpenAsApp && (
        <ContextMenuItem
          onClick={handleOpenAsApp}
          label={t("screen_editor.openAsApp")}
          IconComponent={<StarIcon />}
        />
      )}
      <Divider />
      <ContextMenuItem
        onClick={handleDelete}
        label={t("screen_editor.delete")}
        destructive
        IconComponent={<DeleteIcon />}
      />
    </ContextMenu>
  );
};

export default WorkflowContextMenu;
