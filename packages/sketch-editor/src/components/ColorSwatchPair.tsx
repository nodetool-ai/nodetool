/**
 * ColorSwatchPair
 *
 * FG/BG color swatches for the left toolbar.
 * Clicking a swatch opens ColorPickerPopover (custom HSV picker).
 * Swap and Reset buttons below the swatches.
 */

import React, { memo, useState, useCallback } from "react";
import { useSketchTranslation as useTranslation } from "../i18n.js";
import { SwapHorizIcon } from "@nodetool-ai/ui/icons";
import {
  activateOnKey,
  Box,
  Container,
  EditorButton,
  FlexColumn,
  FlexRow,
  Text,
  Tooltip
} from "@nodetool-ai/ui";
import { colorToHex6 } from "./types/index.js";
import ColorPickerPopover from "./ColorPickerPopover.js";

interface ColorSwatchPairProps {
  foregroundColor: string;
  backgroundColor: string;
  onForegroundColorChange: (color: string) => void;
  onBackgroundColorChange: (color: string) => void;
  onSwapColors: () => void;
  onResetColors: () => void;
}

const ColorSwatchPair: React.FC<ColorSwatchPairProps> = ({
  foregroundColor,
  backgroundColor,
  onForegroundColorChange,
  onBackgroundColorChange,
  onSwapColors,
  onResetColors
}) => {
  const { t } = useTranslation();
  const [fgAnchor, setFgAnchor] = useState<HTMLElement | null>(null);
  const [bgAnchor, setBgAnchor] = useState<HTMLElement | null>(null);
  const [fgInitialColor, setFgInitialColor] = useState(foregroundColor);
  const [bgInitialColor, setBgInitialColor] = useState(backgroundColor);

  const fgHex6 = colorToHex6(foregroundColor);
  const bgHex6 = colorToHex6(backgroundColor);

  const handleFgClick = useCallback(
    (e: React.SyntheticEvent<HTMLElement>) => {
      setFgInitialColor(foregroundColor);
      setFgAnchor(e.currentTarget);
    },
    [foregroundColor]
  );
  const handleBgClick = useCallback(
    (e: React.SyntheticEvent<HTMLElement>) => {
      setBgInitialColor(backgroundColor);
      setBgAnchor(e.currentTarget);
    },
    [backgroundColor]
  );

  return (
    <FlexColumn className="color-swatch-pair nt-sketch-color-swatch-pair">
      {/* ── Overlapping FG (front) / BG (behind) squares, Photoshop-style ── */}
      <Box className="color-swatch-pair__swatches nt-sketch-color-swatch-pair__swatches">
        <Tooltip
          title={t("screens4_24.sketch.colorSwatches.backgroundColor", { value: bgHex6 })}
          placement="right"
        >
          <Container
            className="color-swatch-pair__bg nt-sketch-color-swatch nt-sketch-color-swatch-pair__bg"
            padding="none"
            onClick={handleBgClick}
            onKeyDown={activateOnKey(handleBgClick)}
            role="button"
            tabIndex={0}
            aria-haspopup="dialog"
            aria-label={t("screens4_24.sketch.colorSwatches.backgroundColor", { value: bgHex6 })}
          >
            <Container
              padding="none"
              className="nt-sketch-color-swatch__fill"
              style={{ "--nt-sketch-swatch-color": bgHex6 } as React.CSSProperties}
            />
          </Container>
        </Tooltip>

        <Tooltip
          title={t("screens4_24.sketch.colorSwatches.foregroundColor", { value: fgHex6 })}
          placement="right"
        >
          <Container
            className="color-swatch-pair__fg nt-sketch-color-swatch nt-sketch-color-swatch-pair__fg"
            padding="none"
            onClick={handleFgClick}
            onKeyDown={activateOnKey(handleFgClick)}
            role="button"
            tabIndex={0}
            aria-haspopup="dialog"
            aria-label={t("screens4_24.sketch.colorSwatches.foregroundColor", { value: fgHex6 })}
          >
            <Container
              padding="none"
              className="nt-sketch-color-swatch__fill"
              style={{ "--nt-sketch-swatch-color": fgHex6 } as React.CSSProperties}
            />
          </Container>
        </Tooltip>
      </Box>

      {/* ── Swap / Reset ── */}
      <FlexRow
        className="color-swatch-pair__actions nt-sketch-color-swatch-pair__actions"
        align="center"
        justify="center"
        gap={0.5}
      >
        <Tooltip
          title={t("screens4_24.sketch.colorSwatches.swapColors")}
          shortcut={["X"]}
          placement="right"
        >
          <EditorButton
            density="compact"
            onClick={onSwapColors}
            aria-label={t("screens4_24.sketch.colorSwatches.swapColors")}
            className="nt-sketch-color-swatch-pair__btn"
          >
            <SwapHorizIcon size="xs" />
          </EditorButton>
        </Tooltip>
        <Tooltip
          title={t("screens4_24.sketch.colorSwatches.resetColors")}
          shortcut={["D"]}
          placement="right"
        >
          <EditorButton
            density="compact"
            onClick={onResetColors}
            aria-label={t("screens4_24.sketch.colorSwatches.resetColors")}
            className="nt-sketch-color-swatch-pair__btn"
          >
            <Text className="nt-sketch-color-swatch-pair__reset-label">
              D
            </Text>
          </EditorButton>
        </Tooltip>
      </FlexRow>

      {/* ── Pickers ── */}
      <ColorPickerPopover
        anchorEl={fgAnchor}
        color={foregroundColor}
        initialColor={fgInitialColor}
        onColorChange={onForegroundColorChange}
        onClose={() => setFgAnchor(null)}
      />
      <ColorPickerPopover
        anchorEl={bgAnchor}
        color={backgroundColor}
        initialColor={bgInitialColor}
        onColorChange={onBackgroundColorChange}
        onClose={() => setBgAnchor(null)}
      />
    </FlexColumn>
  );
};

export default memo(ColorSwatchPair);
