/**
 * EntityListPanel — the entity library as a left-panel view, next to
 * storyboards. Clicking edit opens the reference in its own workspace tab.
 */

import { AddOutlinedIcon as AddIcon } from "@nodetool-ai/ui/icons";
import React, { memo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Entity } from "@nodetool-ai/protocol";

import { useDeleteEntity, useEntities } from "../../serverState/useEntities";
import { AutoGrid, EditorButton, EmptyState, FlexColumn, LoadingSpinner, ScrollArea, SPACING, ToolbarIconButton, Tooltip } from "../ui_primitives";
import EntityAssetPickerDialog from "./EntityAssetPickerDialog";
import EntityCard from "./EntityCard";
import EntityEditorDialog from "./EntityEditorDialog";
import { openEntityTab } from "./openEntityTab";
import { creationProjectId } from "../../stores/WorkspaceTabsStore";
import "./EntityListPanel.css";

/** Picks an image asset, then opens the editor to describe it. */
interface CreateEntityButtonProps {
  readonly projectId?: string;
  /** Shows a text button with this label instead of the icon button. */
  readonly label?: string;
  /** Receives the entity once it is saved. */
  readonly onCreated?: (entity: Entity) => void;
}

export const CreateEntityButton = memo(function CreateEntityButton({
  projectId,
  label,
  onCreated
}: CreateEntityButtonProps) {
  const { t } = useTranslation();
  const scopedProjectId = projectId ?? creationProjectId();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [assetId, setAssetId] = useState<string | null>(null);

  const handlePick = useCallback((picked: string) => {
    setPickerOpen(false);
    setAssetId(picked);
  }, []);

  const handleSaved = useCallback(
    (entity: Entity | null) => {
      if (entity) {
        onCreated?.(entity);
      }
    },
    [onCreated]
  );

  return (
    <>
      {label ? (
        <EditorButton
          variant="outlined"
          startIcon={<AddIcon />}
          onClick={() => setPickerOpen(true)}
          className="nt-web-entity-list-panel-feea07-sx-1"
        >
          {label}
        </EditorButton>
      ) : (
        <Tooltip title={t("screens4_23.entities.newEntity")} placement="right-start">
          <ToolbarIconButton
            ariaLabel={t("screens4_23.entities.newEntity")}
            onClick={() => setPickerOpen(true)}
            tabIndex={-1}
            icon={<AddIcon />}
          />
        </Tooltip>
      )}
      {/* Mounted only while open: it queries the project's images. */}
      {pickerOpen && (
        <EntityAssetPickerDialog
          open
          onClose={() => setPickerOpen(false)}
          onPick={handlePick}
          projectId={scopedProjectId}
        />
      )}
      {assetId && (
        <EntityEditorDialog
          open
          onClose={() => setAssetId(null)}
          assetId={assetId}
          projectId={scopedProjectId}
          onSaved={handleSaved}
        />
      )}
    </>
  );
});

interface EntityListPanelProps {
  readonly projectId: string;
}

const EntityListPanelInternal: React.FC<EntityListPanelProps> = ({
  projectId
}) => {
  const { t } = useTranslation();
  const { data: entities, isLoading } = useEntities(projectId);
  const deleteEntity = useDeleteEntity();

  const handleEdit = useCallback(
    (entity: Entity) => {
      openEntityTab(entity, projectId);
    },
    [projectId]
  );

  const handleRemove = useCallback(
    (entity: Entity) => {
      deleteEntity.mutate(entity.id);
    },
    [deleteEntity]
  );

  if (isLoading) {
    return (
      <FlexColumn gap={2} justify="center" align="center" className="nt-web-entity-list-panel-feea07-sx-2">
        <LoadingSpinner size="large" text={t("screens4_23.entities.loading")} />
      </FlexColumn>
    );
  }

  if (!entities || entities.length === 0) {
    return (
      <EmptyState
        variant="empty"
        title={t("screens4_23.entities.emptyTitle")}
        description={t("screens4_23.entities.panelEmptyDescription")}
        size="small"
      />
    );
  }

  return (
    <ScrollArea fullHeight>
      <AutoGrid
        minItemWidth={140}
        gap={SPACING.md}
        className="nt-web-entity-list-panel-feea07-sx-3"
      >
        {entities.map((entity) => (
          <EntityCard
            key={entity.id}
            entity={entity}
            onEdit={handleEdit}
            onRemove={handleRemove}
          />
        ))}
      </AutoGrid>
    </ScrollArea>
  );
};

export const EntityListPanel = memo(EntityListPanelInternal);
export default EntityListPanel;
