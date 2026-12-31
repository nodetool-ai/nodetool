import React from "react";
import { useTranslation } from "react-i18next";
import type { EntityKind } from "@nodetool-ai/protocol";

import { Tooltip } from "../../../ui_primitives";
import { useAssetById } from "../../../../serverState/useAssetById";
import { readEntityMarker } from "../../../../serverState/useEntities";
import { ENTITY_KIND_ICON } from "../../../entities/entityKind";
import { parseEntityUri } from "./promptTokens";
import "./EntityMentionChip.css";

// The entity pill: kind icon (or tiny reference-image thumb), then the entity
// name. Rendered in the secondary palette so an entity mention reads as a
// different thing than an asset mention at a glance.
// Hover card: full reference image plus the descriptor that will be injected
// into the prompt, so the user can see exactly what the mention contributes.
export const EntityMentionChip: React.FC<{
  uri: string;
  label: string;
  thumb?: string;
}> = ({ uri, label, thumb }) => {
  const { t } = useTranslation();
  const entityId = parseEntityUri(uri);
  // Resolve live so a renamed / re-described entity updates every mention.
  const { data: asset } = useAssetById(entityId || undefined);
  const marker = readEntityMarker(asset?.metadata);
  const kind: EntityKind = marker?.kind ?? "character";
  const displayLabel = marker?.name || label;
  const thumbUrl = thumb || asset?.thumb_url || asset?.get_url || undefined;
  const previewUrl = asset?.thumb_url || asset?.get_url || thumb || undefined;
  const Icon = ENTITY_KIND_ICON[kind];

  const chip = (
    <span
     
      className="entity-mention-chip nodrag nt-web-entity-mention-chip-54467d-chip-styles"
      contentEditable={false}
      title={marker ? undefined : displayLabel}
    >
      {thumbUrl ? (
        <img className="chip-thumb" src={thumbUrl} alt="" />
      ) : (
        <Icon className="chip-icon" />
      )}
      <span className="chip-label">{displayLabel}</span>
    </span>
  );

  if (!marker) {
    return chip;
  }

  return (
    <Tooltip
      placement="top"
      title={
        <div className="nt-web-entity-mention-chip-54467d-preview-card-styles">
          {previewUrl && <img src={previewUrl} alt={displayLabel} />}
          <span className="preview-name">
            {displayLabel} · {t(`i18n-next34.assetMention.entityKind.${kind}`)}
          </span>
          {marker.descriptor && (
            <span className="preview-descriptor">{marker.descriptor}</span>
          )}
        </div>
      }
      slotProps={{
        tooltip: {
          sx: {
            p: 0,
            m: 0,
            maxWidth: "none",
            backgroundColor: "transparent"
          }
        }
      }}
    >
      {chip}
    </Tooltip>
  );
};
