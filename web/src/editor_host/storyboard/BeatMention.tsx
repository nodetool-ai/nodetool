/**
 * An entity named in a beat: a kind dot and the entity's name on a faint tint
 * of the kind colour. Inline in the beat's line it is a span that reads with
 * the sentence. With `onInsert` it is a button that adds the mention to the
 * beat being edited, drawn the same so the choice looks like its result.
 */

import React, { memo } from "react";
import type { Entity } from "@nodetool-ai/protocol";

import { ENTITY_KIND_COLOR } from "../../components/entities/entityKind";
import { Box } from "../../components/ui_primitives";
import "./BeatMention.css";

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

  return (
    <Box
      component={onInsert ? "button" : "span"}
      type={onInsert ? "button" : undefined}
      aria-label={onInsert ? insertLabel : undefined}
      data-testid={
        onInsert ? `beat-insert-${entity.id}` : `beat-mention-${entity.id}`
      }
      data-tone={tone}
      data-highlighted={highlighted || undefined}
      data-insert={onInsert !== undefined ? "true" : undefined}
      className="nt-beat-mention"
      onMouseEnter={onHoverEntity && (() => onHoverEntity(entity.id))}
      onMouseLeave={onHoverEntity && (() => onHoverEntity(null))}
      onMouseDown={onInsert && keepFieldFocus}
      onClick={onInsert && (() => onInsert(entity))}
    >
      <Box
        component="span"
        aria-hidden
        className="nt-beat-mention-dot"
      />
      {entity.name || `{${entity.id}}`}
    </Box>
  );
};

export const BeatMention = memo(BeatMentionInner);
BeatMention.displayName = "BeatMention";

export default BeatMention;
