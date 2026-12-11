/**
 * Prototype (`proto-simple`): one reference on the References page, picture
 * first as on Flow's Characters page. The portrait fills the tile; its name
 * and kind sit below. Clicking the picture edits the reference, and Edit and
 * Remove are also on the picture, revealed on hover or focus.
 */
import { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import EditIcon from "@mui/icons-material/EditOutlined";
import PersonOutlineIcon from "@mui/icons-material/PersonOutline";
import type { Entity } from "@nodetool-ai/protocol";

import {
  BORDER_RADIUS,
  Box,
  Caption,
  FlexColumn,
  FlexRow,
  MediaThumbnail,
  SPACING,
  Text,
  ToolbarIconButton
} from "../components/ui_primitives";

interface ReferenceTileProps {
  entity: Entity;
  onEdit: (entity: Entity) => void;
  onRemove: (entity: Entity) => void;
}

const ReferenceTile = ({ entity, onEdit, onRemove }: ReferenceTileProps) => {
  const { t } = useTranslation();
  const name = entity.name || t("screens4_22.entities.untitled");
  const image = entity.reference_images?.[0];
  const edit = useCallback(() => onEdit(entity), [onEdit, entity]);
  const remove = useCallback(() => onRemove(entity), [onRemove, entity]);
  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        edit();
      }
    },
    [edit]
  );

  return (
    <FlexColumn
      gap={SPACING.xs}
      sx={{
        minWidth: 0,
        "@media (hover: none)": { "& .media-thumbnail-actions": { opacity: 1 } }
      }}
    >
      <Box
        role="button"
        tabIndex={0}
        aria-label={t("screens4_22.entities.editEntityFor", { name })}
        onClick={edit}
        onKeyDown={handleKeyDown}
        sx={{ cursor: "pointer" }}
      >
        <MediaThumbnail
          {...(image ? { locator: image } : {})}
          kind={image ? "image" : undefined}
          alt={name}
          aspectRatio="3/4"
          borderRadius={BORDER_RADIUS.lg}
          icon={<PersonOutlineIcon />}
          actions={
            <FlexRow
              gap={SPACING.micro}
              sx={(theme) => ({
                // A pill, so the buttons read on a light picture too.
                bgcolor: `rgb(${theme.vars.palette.background.defaultChannel} / 0.8)`,
                color: theme.vars.palette.text.primary,
                borderRadius: BORDER_RADIUS.pill,
                px: SPACING.xs,
                "& .MuiIconButton-root": { color: theme.vars.palette.text.primary }
              })}
            >
              <ToolbarIconButton
                icon={<EditIcon fontSize="inherit" />}
                tooltip={t("screens4_22.entities.editEntity")}
                ariaLabel={t("screens4_22.entities.editEntityFor", { name })}
                onClick={(event) => {
                  event.stopPropagation();
                  edit();
                }}
              />
              <ToolbarIconButton
                icon={<DeleteOutlineIcon fontSize="inherit" />}
                tooltip={t("screens4_22.entities.removeEntity")}
                ariaLabel={t("screens4_22.entities.removeEntityFor", { name })}
                onClick={(event) => {
                  event.stopPropagation();
                  remove();
                }}
              />
            </FlexRow>
          }
        />
      </Box>
      <FlexColumn sx={{ minWidth: 0, px: SPACING.micro }}>
        <Text weight={500} truncate>
          {name}
        </Text>
        <Caption color="secondary">
          {t(`screens4_22.entities.kinds.${entity.kind}`)}
        </Caption>
      </FlexColumn>
    </FlexColumn>
  );
};

export default memo(ReferenceTile);
