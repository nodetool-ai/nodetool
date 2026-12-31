/**
 * SceneClipReferenceTile — one image a scene clip can send to the video model.
 * Pressing the tile turns the image on or off. An image that is on shows its
 * `[Image N]` number, so the tile states what the request will hold.
 */

import React from "react";
import { CheckCircleIcon } from "@nodetool-ai/ui/icons";

import {
  Box,
  Caption,
  FlexRow,
  ResponsiveImage
} from "../../components/ui_primitives";
import "./SceneClipReferenceTile.css";

export interface SceneClipReferenceTileProps {
  assetId?: string;
  alt: string;
  selected: boolean;
  /** Set when the tile has no image to send. */
  unavailableText?: string;
  /** `[Image 1]` while selected. */
  imageLabel?: string;
  /** The window or the entity name. */
  detail: string;
  onToggle: () => void;
  testId?: string;
}

const SceneClipReferenceTile: React.FC<SceneClipReferenceTileProps> = ({
  assetId,
  alt,
  selected,
  unavailableText,
  imageLabel,
  detail,
  onToggle,
  testId
}) => (
  <Box
    component="button"
    type="button"
    aria-pressed={selected}
    aria-label={[alt, detail, unavailableText].filter(Boolean).join(", ")}
    disabled={Boolean(unavailableText)}
    onClick={onToggle}
    data-testid={testId}
    data-selected={selected || undefined}
    className="nt-scene-clip-ref-tile"
  >
    <Box
      data-selected={selected || undefined}
      className="nt-web-scene-clip-reference-tile-24ab1a-sx-1"
    >
      {assetId ? (
        <ResponsiveImage
          locator={{ asset_id: assetId }}
          preferThumbnail
          loading="lazy"
          alt=""
          aspectRatio="1 / 1"
          fit="cover"
        />
      ) : (
        <FlexRow
          align="center"
          justify="center"
          className="nt-web-scene-clip-reference-tile-24ab1a-sx-2"
        >
          <Caption color="secondary">{unavailableText}</Caption>
        </FlexRow>
      )}
    </Box>
    {selected && (
      <Box component="span" className="nt-scene-clip-ref-check">
        <CheckCircleIcon fontSize="small" />
      </Box>
    )}
    <Box className="nt-web-scene-clip-reference-tile-24ab1a-sx-3">
      <Caption className="nt-web-scene-clip-reference-tile-24ab1a-sx-4">{imageLabel ?? " "}</Caption>
      <Caption
        color="secondary"
        className="nt-web-scene-clip-reference-tile-24ab1a-sx-5"
      >
        {detail}
      </Caption>
    </Box>
  </Box>
);

export default SceneClipReferenceTile;
