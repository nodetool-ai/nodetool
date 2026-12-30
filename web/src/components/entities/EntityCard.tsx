/**
 * EntityCard — one reusable production entity (character, location, style, prop)
 * in the ingredients library: its reference image, name, kind badge, and the
 * descriptor injected into prompts. Edit / remove actions surface on the card.
 */

import React, { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import { EditOutlinedIcon as EditIcon, DeleteOutlineIcon } from "@nodetool-ai/ui/icons";
import type { Entity } from "@nodetool-ai/protocol";
import { Card, Caption, TruncatedText, Chip, FlexRow, FlexColumn, ToolbarIconButton, SPACING } from "../ui_primitives";
import ImageRefPreview from "../node/ImageRefPreview";
import { ENTITY_KIND_COLOR } from "./entityKind";
import "./EntityCard.css";

interface EntityCardProps {
  entity: Entity;
  onEdit?: (entity: Entity) => void;
  onRemove?: (entity: Entity) => void;
}

const EntityCardInternal: React.FC<EntityCardProps> = ({
  entity,
  onEdit,
  onRemove
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const referenceImage = entity.reference_images?.[0];

  const handleEdit = useCallback(() => onEdit?.(entity), [onEdit, entity]);
  const handleRemove = useCallback(
    () => onRemove?.(entity),
    [onRemove, entity]
  );

  return (
    <Card
      variant="outlined"
      padding="none"
      className="entity-card nt-web-entity-card-2ceca6-sx-1"
     
    >
      <div
        style={{
          width: "100%",
          aspectRatio: "1 / 1",
          background: theme.vars.palette.background.default,
          overflow: "hidden"
        }}
      >
        <ImageRefPreview
          value={referenceImage}
          preferThumbnail
          placeholder={
            <FlexRow
              align="center"
              justify="center"
              fullWidth fullHeight
            >
              <Caption sx={{ color: theme.vars.palette.text.disabled }}>
                {t("screens4_22.entities.noImage")}
              </Caption>
            </FlexRow>
          }
        />
      </div>

      <FlexColumn gap={SPACING.xs} padding={SPACING.xs}>
        <FlexRow align="center" justify="space-between" gap={SPACING.micro}>
          <TruncatedText className="nt-web-entity-card-2ceca6-sx-2">
            {entity.name || t("screens4_22.entities.untitled")}
          </TruncatedText>
          <Chip
            label={t(`screens4_22.entities.kinds.${entity.kind}`)}
            compact
            variant="outlined"
            color={ENTITY_KIND_COLOR[entity.kind]}
            className="nt-web-entity-card-2ceca6-sx-3"
          />
        </FlexRow>

        <Caption
          sx={{ color: theme.vars.palette.text.secondary }} className="nt-web-entity-card-2ceca6-sx-4"
        >
          {entity.descriptor}
        </Caption>

        <FlexRow gap={SPACING.micro} justify="flex-end">
          {onEdit && (
            <ToolbarIconButton
              size="small"
              title={t("screens4_22.entities.editEntity")}
              ariaLabel={t("screens4_22.entities.editEntityFor", {
                name: entity.name || t("screens4_22.entities.untitled")
              })}
              onClick={handleEdit}
            >
              <EditIcon fontSize="small" />
            </ToolbarIconButton>
          )}
          {onRemove && (
            <ToolbarIconButton
              size="small"
              title={t("screens4_22.entities.removeEntity")}
              ariaLabel={t("screens4_22.entities.removeEntityFor", {
                name: entity.name || t("screens4_22.entities.untitled")
              })}
              onClick={handleRemove}
            >
              <DeleteOutlineIcon fontSize="small" />
            </ToolbarIconButton>
          )}
        </FlexRow>
      </FlexColumn>
    </Card>
  );
};

export const EntityCard = memo(EntityCardInternal);
export default EntityCard;
