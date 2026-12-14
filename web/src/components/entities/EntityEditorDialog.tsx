/**
 * EntityEditorDialog — modal wrapper around `EntityEditorFields` for tagging
 * a new image asset as a reusable entity from inline creation triggers.
 * Existing references open in their own workspace tab (`EntitySurface`).
 */

import React, { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import type { Entity } from "@nodetool-ai/protocol";
import { CloseButton, Dialog } from "../ui_primitives";
import { EntityEditorFields, useEntityEditorState } from "./EntityEditorForm";

interface EntityEditorDialogProps {
  open: boolean;
  onClose: () => void;
  /** The asset carrying the entity marker — the entity's id once saved. */
  assetId: string;
  /** When editing, prefill from this entity. */
  entity?: Entity;
  /**
   * File the entity under this project on save. Omitted leaves its membership
   * alone, which is what the library page and the left panel want — only a
   * project surface files what it creates.
   */
  projectId?: string;
  onSaved?: (entity: Entity | null) => void;
}

const EntityEditorDialogInternal: React.FC<EntityEditorDialogProps> = ({
  open,
  onClose,
  assetId,
  entity,
  projectId,
  onSaved
}) => {
  const { t } = useTranslation();
  const handleSaved = useCallback(
    (saved: Entity | null) => {
      onSaved?.(saved);
      onClose();
    },
    [onSaved, onClose]
  );

  const editor = useEntityEditorState({
    assetId,
    entity,
    projectId,
    active: open,
    onSaved: handleSaved
  });

  const handleConfirm = useCallback(() => {
    void editor.save();
  }, [editor]);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      showCloseButton={false}
      titleActions={
        <CloseButton
          onClick={onClose}
          tooltip={t("screens4_22.entities.closeDialog")}
        />
      }
      title={
        entity
          ? t("screens4_22.entities.editEntity")
          : t("screens4_22.entities.newEntity")
      }
      maxWidth="xs"
      fullWidth
      onConfirm={handleConfirm}
      confirmText={
        entity
          ? t("screens4_22.entities.save")
          : t("screens4_22.entities.create")
      }
      cancelText={t("screens4_22.entities.cancel")}
      confirmDisabled={!editor.canSave}
      isLoading={editor.isSaving}
    >
      <EntityEditorFields
        values={editor.values}
        onChange={editor.setField}
        isError={editor.isError}
        projectId={projectId}
      />
    </Dialog>
  );
};

export const EntityEditorDialog = memo(EntityEditorDialogInternal);
export default EntityEditorDialog;
