/**
 * MentionEntityTile — one entity (character, location, style, prop) in the
 * `@`-mention picker's Entities row. A compact pill: round reference-image
 * avatar (kind icon when there is none), the entity name, and a kind label,
 * with the descriptor as the hover title so pick decisions don't need a
 * round-trip to the library.
 */
import React from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import type { Entity } from "@nodetool-ai/protocol";

import { BORDER_RADIUS, ResponsiveImage, SPACING, Tooltip } from "../../../ui_primitives";
import { ENTITY_KIND_COLOR, ENTITY_KIND_ICON } from "../../../entities/entityKind";
import "./MentionEntityTile.css";

interface MentionEntityTileProps {
  entity: Entity;
  selected: boolean;
  onSelect: () => void;
  onMouseEnter: () => void;
}

export const MentionEntityTile: React.FC<MentionEntityTileProps> = React.memo(({
  entity,
  selected,
  onSelect,
  onMouseEnter
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  // An `asset://` reference, not a URL: ResponsiveImage resolves it.
  const thumb = entity.reference_images?.[0];
  const Icon = ENTITY_KIND_ICON[entity.kind];
  const kindPaletteKey = ENTITY_KIND_COLOR[entity.kind];

  return (
    <Tooltip title={entity.descriptor || entity.name} describeChild>
      <button
        type="button"
        role="option"
        aria-selected={selected}
       
        className={`mention-entity-tile${selected ? " selected" : ""} nt-web-mention-entity-tile-b499e3-styles`}
        // preventDefault keeps focus in the composer so selection inserts at the
        // caret instead of blurring the editor.
        onMouseDown={(e) => e.preventDefault()}
        onClick={onSelect}
        onMouseEnter={onMouseEnter}
      >
        {thumb?.uri ? (
          <ResponsiveImage
            className="entity-avatar"
            locator={thumb}
            preferThumbnail
            alt=""
            fit="cover"
            borderRadius={BORDER_RADIUS.circle}
          />
        ) : (
          <span className="entity-avatar-icon">
            <Icon />
          </span>
        )}
        <span className="entity-name">{entity.name || entity.id}</span>
        <span
          className="entity-kind"
          style={{ color: theme.vars.palette[kindPaletteKey].main }}
        >
          {t(`i18n-next34.assetMention.entityKind.${entity.kind}`)}
        </span>
      </button>
    </Tooltip>
  );
});

MentionEntityTile.displayName = "MentionEntityTile";

export default MentionEntityTile;
