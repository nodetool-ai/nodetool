/**
 * An entity named in a beat: a kind dot and the entity's name on a faint tint
 * of the kind colour. Inline in the beat's line it is a span that reads with
 * the sentence. With `onInsert` it is a button that adds the mention to the
 * beat being edited, drawn the same so the choice looks like its result.
 */

import React, { memo } from "react";
import type { Entity } from "@nodetool-ai/protocol";

import { ENTITY_KIND_COLOR, getEntityKindDotSx } from "../../components/entities/entityKind";
import {
  Box,
  BORDER_RADIUS,
  MOTION,
  SPACING,
  TYPOGRAPHY,
  Z_INDEX,
  focusRing,
  reducedMotion
} from "../../components/ui_primitives";

export interface BeatMentionProps {
  entity: Entity;
  /** This entity is under the pointer or pinned somewhere on the sheet. */
  highlighted?: boolean;
  onHoverEntity?: (entityId: string | null) => void;
  onInsert?: (entity: Entity) => void;
  /** Accessible name of the insert button. */
  insertLabel?: string;
}

/** Keeps the caret in the beat's line when an insert control is pressed. */
export const keepFieldFocus = (event: React.MouseEvent): void => {
  event.preventDefault();
};

const BeatMentionInner: React.FC<BeatMentionProps> = ({
  entity,
  highlighted = false,
  onHoverEntity,
  onInsert,
  insertLabel
}) => {
  const tone = ENTITY_KIND_COLOR[entity.kind];
  const tint = (alpha: number): string =>
    `rgba(var(--palette-${tone}-mainChannel) / ${alpha})`;

  return (
    <Box
      component={onInsert ? "button" : "span"}
      type={onInsert ? "button" : undefined}
      aria-label={onInsert ? insertLabel : undefined}
      data-testid={
        onInsert ? `beat-insert-${entity.id}` : `beat-mention-${entity.id}`
      }
      data-highlighted={highlighted || undefined}
      onMouseEnter={onHoverEntity && (() => onHoverEntity(entity.id))}
      onMouseLeave={onHoverEntity && (() => onHoverEntity(null))}
      onMouseDown={onInsert && keepFieldFocus}
      onClick={onInsert && (() => onInsert(entity))}
      sx={[
        {
          // Above the row's edit target, so the pointer reaches the mention.
          position: "relative",
          zIndex: Z_INDEX.raised,
          whiteSpace: "nowrap",
          px: SPACING.sm,
          py: SPACING.micro,
          borderRadius: BORDER_RADIUS.sm,
          border: `1px solid ${tint(highlighted ? 0.7 : 0.28)}`,
          backgroundColor: tint(highlighted ? 0.28 : 0.12),
          // The pure kind colour is too dark for text on a dark surface.
          color: `color-mix(in srgb, var(--palette-${tone}-main) 55%, var(--palette-text-primary))`,
          transition: `${MOTION.background}, ${MOTION.border}`,
          ...reducedMotion({ transition: MOTION.none })
        },
        onInsert !== undefined &&
          ((theme) => ({
            ...TYPOGRAPHY.sans.label,
            cursor: "pointer",
            "&:hover": {
              backgroundColor: tint(0.28),
              borderColor: tint(0.7)
            },
            "&:focus-visible": focusRing(theme, 2)
          }))
      ]}
    >
      <Box
        component="span"
        aria-hidden
        sx={{
          ...getEntityKindDotSx(entity.kind, true),
          display: "inline-block",
          verticalAlign: "middle",
          mr: SPACING.sm
        }}
      />
      {entity.name || `{${entity.id}}`}
    </Box>
  );
};

export const BeatMention = memo(BeatMentionInner);
BeatMention.displayName = "BeatMention";

export default BeatMention;
