/**
 * One project reference on the beat sheet: a 16:9 picture over a footer with
 * the entity's name, kind and descriptor. A press shows the beats that use the
 * entity, or adds it to the beat being edited. The picture's label says which.
 */

import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { CloseOutlinedIcon as CloseIcon } from "@nodetool-ai/ui/icons";
import type { Entity } from "@nodetool-ai/protocol";

import {
  ENTITY_KIND_COLOR,
  ENTITY_KIND_ICON,
  getEntityKindDotSx
} from "../../components/entities/entityKind";
import {
  Box,
  FlexColumn,
  FlexRow,
  HoverActionGroup,
  MediaLabel,
  ResponsiveImage,
  ToolbarIconButton,
  TruncatedText,
  BORDER_RADIUS,
  MOTION,
  SPACING,
  TYPOGRAPHY,
  reducedMotion,
  selectableTileStyles
} from "../../components/ui_primitives";
import { keepFieldFocus } from "./BeatMention";

export interface BeatReferenceCardProps {
  entity: Entity;
  /** How many beats use this entity. */
  beatCount: number;
  /** The beat or mention under the pointer uses this entity. */
  highlighted: boolean;
  /** The sheet is focused on the beats that use this entity. */
  pinned: boolean;
  /** A beat is being edited, so a press adds this entity to it. */
  inserting: boolean;
  readOnly: boolean;
  onPress: (entity: Entity) => void;
  onHoverEntity: (entityId: string | null) => void;
  onRemove: (entity: Entity) => void;
}

const REVEAL_ON = ".beat-ref-card:is(:hover, :focus-within)";

const BeatReferenceCardInner: React.FC<BeatReferenceCardProps> = ({
  entity,
  beatCount,
  highlighted,
  pinned,
  inserting,
  readOnly,
  onPress,
  onHoverEntity,
  onRemove
}) => {
  const { t } = useTranslation();
  const tone = ENTITY_KIND_COLOR[entity.kind];
  const Icon = ENTITY_KIND_ICON[entity.kind];
  const reference = entity.reference_images?.[0];
  const name = entity.name || t("screens4_13.storyboard.entityTiles.untitled");
  const removeLabel = t("screens4_20.storyboardEntitiesField.removeLabel", {
    name
  });
  const pressLabel = inserting
    ? t("storyboardBeatSheet.insertNamed", {
        name,
        defaultValue: "Insert {{name}} in this beat"
      })
    : t("storyboardBeatSheet.showBeatsWith", {
        name,
        defaultValue: "Show beats with {{name}}"
      });

  return (
    <Box
      className="beat-ref-card"
      data-testid={`beat-ref-card-${entity.id}`}
      data-highlighted={highlighted || undefined}
      onMouseEnter={() => onHoverEntity(entity.id)}
      onMouseLeave={() => onHoverEntity(null)}
      sx={{ position: "relative", minWidth: 0 }}
    >
      <Box
        component="button"
        type="button"
        aria-label={pressLabel}
        aria-pressed={inserting ? undefined : pinned}
        onMouseDown={inserting ? keepFieldFocus : undefined}
        onClick={() => onPress(entity)}
        onFocus={() => onHoverEntity(entity.id)}
        onBlur={() => onHoverEntity(null)}
        sx={[
          (theme) => selectableTileStyles(theme, { selected: pinned }),
          {
            display: "block",
            width: "100%",
            p: SPACING.none,
            overflow: "hidden",
            textAlign: "left",
            color: "text.primary",
            backgroundColor: "background.default",
            borderRadius: BORDER_RADIUS.lg,
            cursor: "pointer"
          },
          (highlighted || pinned) && {
            borderColor: `var(--palette-${tone}-main)`,
            boxShadow: `0 0 0 1px var(--palette-${tone}-main)`
          }
        ]}
      >
        <Box
          sx={{
            position: "relative",
            borderBottom: "1px solid",
            borderColor: "divider"
          }}
        >
          {reference ? (
            <ResponsiveImage
              locator={reference}
              preferThumbnail
              alt=""
              aspectRatio="16 / 9"
              fit="cover"
              // Portrait references keep the head in frame.
              sx={{ "& img": { objectPosition: "center 25%" } }}
            />
          ) : (
            <FlexRow
              align="center"
              justify="center"
              data-testid={`beat-ref-placeholder-${entity.id}`}
              sx={{
                aspectRatio: "16 / 9",
                color: `rgba(var(--palette-${tone}-mainChannel) / 0.6)`,
                backgroundColor: `rgba(var(--palette-${tone}-mainChannel) / 0.06)`
              }}
            >
              <Icon fontSize="large" aria-hidden />
            </FlexRow>
          )}
          <MediaLabel
            aria-hidden
            corner="bottom-left"
            sx={{
              m: SPACING.xs,
              opacity: 0,
              transition: MOTION.opacity,
              ...reducedMotion({ transition: MOTION.none }),
              [`${REVEAL_ON} &`]: { opacity: 1 }
            }}
          >
            {inserting
              ? t("storyboardBeatSheet.insert", { defaultValue: "Insert" })
              : t("storyboardBeatSheet.beatCount", {
                  count: beatCount,
                  defaultValue:
                    beatCount === 1 ? "{{count}} beat" : "{{count}} beats"
                })}
          </MediaLabel>
        </Box>
        <FlexColumn
          gap={SPACING.micro}
          sx={{ px: SPACING.lg, py: SPACING.md, minWidth: 0 }}
        >
          <TruncatedText sx={TYPOGRAPHY.sans.label}>{name}</TruncatedText>
          <FlexRow align="center" gap={SPACING.sm} sx={{ minWidth: 0 }}>
            <Box aria-hidden sx={getEntityKindDotSx(entity.kind, true)} />
            <TruncatedText
              sx={{ ...TYPOGRAPHY.sans.caption, color: "text.secondary" }}
            >
              {[
                t(`screens4_23.entities.kinds.${entity.kind}`),
                entity.descriptor
              ]
                .filter(Boolean)
                .join(" · ")}
            </TruncatedText>
          </FlexRow>
        </FlexColumn>
      </Box>
      {!readOnly && (
        <HoverActionGroup
          triggerSelector={REVEAL_ON}
          sx={{
            position: "absolute",
            top: SPACING.sm,
            right: SPACING.sm,
            borderRadius: BORDER_RADIUS.md,
            backgroundColor: "c_scrim",
            ...reducedMotion({ transition: MOTION.none })
          }}
        >
          <ToolbarIconButton
            icon={<CloseIcon />}
            tooltip={removeLabel}
            ariaLabel={removeLabel}
            onClick={() => onRemove(entity)}
            sx={{ color: "common.white" }}
          />
        </HoverActionGroup>
      )}
    </Box>
  );
};

export const BeatReferenceCard = memo(BeatReferenceCardInner);
BeatReferenceCard.displayName = "BeatReferenceCard";

export default BeatReferenceCard;
