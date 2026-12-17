/**
 * One reference on the References page, picture first. Uses a 3:2 frame with
 * upper-center subject positioning so cinematic landscape stills (like 16:9
 * scenes) and portraits stay well-framed without edge-clipping faces; tall
 * vertical portraits switch to `contain` on load so their composition stays
 * intact. Clicking anywhere on the tile edits the reference, and Edit and
 * Remove appear on hover or focus.
 */
import { memo, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import EditIcon from "@mui/icons-material/EditOutlined";
import PersonOutlineIcon from "@mui/icons-material/PersonOutline";
import type { Entity } from "@nodetool-ai/protocol";

import {
  BORDER_RADIUS,
  Caption,
  FlexColumn,
  FlexRow,
  MediaThumbnail,
  SPACING,
  Text,
  ToolbarIconButton
} from "../ui_primitives";

const TALL_PORTRAIT_RATIO_THRESHOLD = 0.85;

interface ReferenceTileProps {
  entity: Entity;
  onEdit: (entity: Entity) => void;
  onRemove: (entity: Entity) => void;
}

const ReferenceTile = ({ entity, onEdit, onRemove }: ReferenceTileProps) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const name = entity.name || t("screens4_22.entities.untitled");
  const image = entity.reference_images?.[0];
  const imageKey = image?.asset_id ?? image?.uri ?? "";
  const [isTallPortrait, setIsTallPortrait] = useState(false);

  useEffect(() => {
    setIsTallPortrait(false);
  }, [imageKey]);

  const handleImageLoadCapture = useCallback(
    (event: React.SyntheticEvent<HTMLDivElement>) => {
      const target = event.target;
      if (
        !(target instanceof HTMLImageElement) ||
        target.naturalWidth <= 0 ||
        target.naturalHeight <= 0
      ) {
        return;
      }
      const ratio = target.naturalWidth / target.naturalHeight;
      setIsTallPortrait(ratio < TALL_PORTRAIT_RATIO_THRESHOLD);
    },
    []
  );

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
      role="button"
      tabIndex={0}
      aria-label={t("screens4_22.entities.editEntityFor", { name })}
      onClick={edit}
      onKeyDown={handleKeyDown}
      gap={SPACING.xs}
      sx={{
        minWidth: 0,
        cursor: "pointer",
        // Touch screens have no hover: Remove stays in view. A tap on the tile
        // already edits, so the Edit button would only crowd a phone tile.
        "@media (hover: none)": {
          "& .media-thumbnail-actions": { opacity: 1 },
          "& .reference-tile-edit": { display: "none" }
        }
      }}
    >
      <MediaThumbnail
        {...(image ? { locator: image } : {})}
        kind={image ? "image" : undefined}
        alt={name}
        aspectRatio="3/2"
        fit={isTallPortrait ? "contain" : "cover"}
        borderRadius={BORDER_RADIUS.lg}
        icon={<PersonOutlineIcon />}
        onLoadCapture={handleImageLoadCapture}
        sx={{
          backgroundColor: theme.vars.palette.background.paper,
          "& img": {
            objectPosition: isTallPortrait ? "center" : "50% 20%"
          }
        }}
        actions={
          <FlexRow
            gap={SPACING.micro}
            sx={(theme) => ({
              // A pill, so the buttons read on a light picture too.
              bgcolor: `rgb(${theme.vars.palette.background.defaultChannel} / 0.8)`,
              color: theme.vars.palette.text.primary,
              borderRadius: BORDER_RADIUS.pill,
              px: SPACING.xs,
              "& .MuiIconButton-root": { color: theme.vars.palette.text.primary },
              // A touch screen shows the button on every tile at the 44px
              // touch size: it draws its own 32px disc, not a wide pill.
              "@media (hover: none)": {
                bgcolor: "transparent",
                px: 0,
                "& .MuiIconButton-root": {
                  p: SPACING.sm,
                  backgroundClip: "content-box",
                  bgcolor: `rgb(${theme.vars.palette.background.defaultChannel} / 0.8)`,
                  borderRadius: BORDER_RADIUS.circle
                }
              }
            })}
          >
            <ToolbarIconButton
              className="reference-tile-edit"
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
