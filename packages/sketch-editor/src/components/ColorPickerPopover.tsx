/**
 * ColorPickerPopover
 *
 * Custom HSV gradient color picker in a Popover.
 * Dismiss (backdrop/Escape/OK) keeps the picked color; × cancels and restores the pre-open color.
 * - SV square: CSS gradient square, drag to pick saturation+value
 * - Hue slider: horizontal gradient bar
 * - HEX/RGB/HSL toggle + text inputs inside the popover
 * No external color picker library — built from scratch.
 */

import React, { memo, useState, useRef, useCallback, useEffect } from "react";
import { useSketchTranslation as useTranslation } from "../i18n.js";
import {
  FlexColumn,
  FlexRow,
  Box,
  Text,
  EditorButton,
  ToggleGroup,
  ToggleOption,
  TextInput,
  NumberField,
  Slider,
  Popover,
  CloseButton
} from "@nodetool-ai/ui";
import {
  ColorMode,
  parseColorToRgba,
  rgbaToCss,
  rgbToHsl,
  hslToRgb,
  colorToHex6,
  rgbToHsv,
  hsvToRgb
} from "./types/index.js";

const SV_SIZE = 160;
const HUE_GRADIENT =
  "linear-gradient(to right, #f00 0%, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00 100%)";

interface ColorPickerPopoverProps {
  anchorEl: HTMLElement | null;
  color: string;
  initialColor: string;
  onColorChange: (color: string) => void;
  onClose: () => void;
}

const ColorPickerPopover: React.FC<ColorPickerPopoverProps> = ({
  anchorEl,
  color,
  initialColor,
  onColorChange,
  onClose
}) => {
  const { t, i18n } = useTranslation();
  const open = Boolean(anchorEl);
  const [mode, setMode] = useState<ColorMode>("hex");

  const { r, g, b, a } = parseColorToRgba(color);
  const fgHex6 = colorToHex6(color);
  const hsl = rgbToHsl(r, g, b);
  const hsv = rgbToHsv(r, g, b);
  const rgbLabels = {
    r: t("screens4_24.sketch.colorPicker.red"),
    g: t("screens4_24.sketch.colorPicker.green"),
    b: t("screens4_24.sketch.colorPicker.blue")
  } as const;
  const hslLabels = {
    h: t("screens4_24.sketch.colorPicker.hueDegrees"),
    s: t("screens4_24.sketch.colorPicker.saturationPercent"),
    l: t("screens4_24.sketch.colorPicker.lightnessPercent")
  } as const;
  const formattedAlpha = new Intl.NumberFormat(i18n.resolvedLanguage ?? i18n.language, {
    style: "percent",
    maximumFractionDigits: 0
  }).format(a);

  // Local hue state — prevents hue jump when dragging in desaturated areas
  const [localHue, setLocalHue] = useState<number>(hsv.h);
  // What the hex field shows while it is being typed. Every partial value
  // ("#", "#f", ...) is invalid, so a field bound only to `color` threw each
  // keystroke away and a typed hex never arrived.
  const [hexDraft, setHexDraft] = useState<string | null>(null);
  const prevOpenRef = useRef(false);

  // Sync hue when picker opens (don't do it on every color change)
  useEffect(() => {
    if (open && !prevOpenRef.current) {
      setLocalHue(rgbToHsv(r, g, b).h);
      setHexDraft(null);
    }
    prevOpenRef.current = open;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  /** Revert to the color captured when the picker opened, then close. */
  const handleCancel = useCallback(() => {
    onColorChange(initialColor);
    onClose();
  }, [initialColor, onColorChange, onClose]);

  /** Backdrop / Escape: keep the live-picked color (already in parent via onColorChange) and close. */
  const handleDismiss = useCallback(() => {
    onClose();
  }, [onClose]);

  const svBoxRef = useRef<HTMLDivElement>(null);
  const draggingSv = useRef(false);

  const svToColor = useCallback((clientX: number, clientY: number) => {
    if (!svBoxRef.current) { return; }
    const rect = svBoxRef.current.getBoundingClientRect();
    const s = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const v = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / rect.height));
    const { r: nr, g: ng, b: nb } = hsvToRgb(localHue, s, v);
    setHexDraft(null);
    onColorChange(rgbaToCss({ r: nr, g: ng, b: nb, a }));
  }, [localHue, a, onColorChange]);

  const handleSvMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    draggingSv.current = true;
    svToColor(e.clientX, e.clientY);
  }, [svToColor]);

  useEffect(() => {
    if (!open) { return; }
    const onMove = (e: MouseEvent) => { if (draggingSv.current) { svToColor(e.clientX, e.clientY); } };
    const onUp = () => { draggingSv.current = false; };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [open, svToColor]);

  const handleHueChange = (_: Event, val: number | number[]) => {
    const h = val as number;
    setLocalHue(h);
    setHexDraft(null);
    const { r: nr, g: ng, b: nb } = hsvToRgb(h, hsv.s, hsv.v);
    onColorChange(rgbaToCss({ r: nr, g: ng, b: nb, a }));
  };

  const handleHex = (val: string) => {
    const cleaned = val.startsWith("#") ? val : `#${val}`;
    if (/^#[0-9a-fA-F]{6}$/.test(cleaned)) {
      const { r: nr, g: ng, b: nb } = parseColorToRgba(cleaned);
      onColorChange(rgbaToCss({ r: nr, g: ng, b: nb, a }));
    }
  };

  const handleRgb = (ch: "r" | "g" | "b", val: string) => {
    const n = Math.max(0, Math.min(255, Math.round(Number(val) || 0)));
    onColorChange(rgbaToCss({
      r: ch === "r" ? n : r,
      g: ch === "g" ? n : g,
      b: ch === "b" ? n : b,
      a
    }));
  };

  const handleHsl = (ch: "h" | "s" | "l", val: string) => {
    const max = ch === "h" ? 360 : 100;
    const n = Math.max(0, Math.min(max, Math.round(Number(val) || 0)));
    const { r: nr, g: ng, b: nb } = hslToRgb(
      ch === "h" ? n : hsl.h,
      ch === "s" ? n : hsl.s,
      ch === "l" ? n : hsl.l
    );
    onColorChange(rgbaToCss({ r: nr, g: ng, b: nb, a }));
  };

  const cursorX = hsv.s * SV_SIZE;
  const cursorY = (1 - hsv.v) * SV_SIZE;

  const huePureColor = hsvToRgb(localHue, 1, 1);
  const huePureCss = `rgb(${huePureColor.r},${huePureColor.g},${huePureColor.b})`;
  const opacityGradient = `linear-gradient(to right, rgba(${r},${g},${b},0) 0%, rgba(${r},${g},${b},1) 100%)`;
  const opacityThumbCss = `rgba(${r},${g},${b},${a})`;

  return (
    <Popover
      open={open}
      anchorEl={anchorEl}
      onClose={handleDismiss}
      placement="bottom-left"
    >
      <div className="nt-sketch-color-picker">
        <FlexRow
          className="color-picker__header nt-sketch-color-picker__header"
          align="center"
          justify="flex-end"
        >
          <CloseButton
            tooltip={t("screens4_24.sketch.colorPicker.cancelTooltip")}
            onClick={handleCancel}
            nodrag={false}
          />
        </FlexRow>

        <Box
          className="color-picker__sv-area nt-sketch-color-picker__sv"
          role="group"
          aria-label={t("screens4_24.sketch.colorPicker.saturationBrightness")}
          ref={svBoxRef}
          onMouseDown={handleSvMouseDown}
        >
          {/* Hue base layer */}
          <Box
            className="nt-sketch-color-field__layer nt-sketch-color-field__layer--base"
            style={{ "--nt-sketch-hue-pure": huePureCss } as React.CSSProperties}
          />
          {/* White → transparent (left → right = saturation) */}
          <Box className="nt-sketch-color-field__layer nt-sketch-color-field__layer--white" />
          {/* Black → transparent (bottom → top = value) */}
          <Box className="nt-sketch-color-field__layer nt-sketch-color-field__layer--black" />
          <Box
            className="nt-sketch-color-picker__sv-cursor"
            style={{
              left: `${cursorX}px`,
              top: `${cursorY}px`
            }}
          />
        </Box>

        <Box className="color-picker__hue nt-sketch-color-picker__slider-wrap">
          <Slider
            aria-label={t("screens4_24.sketch.colorPicker.hue")}
            density="micro"
            trackBackground={HUE_GRADIENT}
            thumbColor={huePureCss}
            hideFill
            value={localHue}
            min={0}
            max={360}
            step={1}
            onChange={handleHueChange}
            className="nt-sketch-color-picker__hue-slider"
          />
        </Box>

        <Box className="color-picker__opacity nt-sketch-color-picker__slider-wrap">
          <FlexRow align="center" className="nt-sketch-color-picker__opacity-row">
            <Text className="nt-sketch-color-picker__opacity-label" aria-hidden="true">
              A
            </Text>
            <Slider
              aria-label={t("screens4_24.sketch.colorPicker.opacity")}
              density="micro"
              trackBackground={opacityGradient}
              thumbColor={opacityThumbCss}
              hideFill
              value={Math.round(a * 100)}
              min={0}
              max={100}
              step={1}
              onChange={(_, val) => {
                const newA = (val as number) / 100;
                onColorChange(rgbaToCss({ r, g, b, a: newA }));
              }}
              className="nt-sketch-color-picker__opacity-slider"
            />
            <Text className="nt-sketch-color-picker__opacity-value">
              {formattedAlpha}
            </Text>
          </FlexRow>
        </Box>

        {/* Color preview: old → new */}
        <FlexRow className="color-picker__preview nt-sketch-color-picker__preview">
          <Box
            role="img"
            aria-label={t("screens4_24.sketch.colorPicker.previousColorPreview")}
            className="nt-sketch-color-picker__preview-swatch"
            style={{ "--nt-sketch-swatch-color": initialColor } as React.CSSProperties}
          />
          <Box
            role="img"
            aria-label={t("screens4_24.sketch.colorPicker.currentColorPreview")}
            className="nt-sketch-color-picker__preview-swatch"
            style={{ "--nt-sketch-swatch-color": color } as React.CSSProperties}
          />
        </FlexRow>

        <ToggleGroup
          aria-label={t("screens4_24.sketch.colorPicker.colorFormat")}
          value={mode}
          exclusive
          onChange={(_, v) => v && setMode(v as ColorMode)}
          density="micro"
          fullWidth
          className="nt-sketch-color-picker__mode-toggle"
        >
          <ToggleOption value="hex">HEX</ToggleOption>
          <ToggleOption value="rgb">RGB</ToggleOption>
          <ToggleOption value="hsl">HSL</ToggleOption>
        </ToggleGroup>

        {mode === "hex" && (
          <TextInput
            density="micro"
            align="center"
            value={hexDraft ?? fgHex6}
            onChange={(e) => {
              const next = e.target.value.slice(0, 7);
              setHexDraft(next);
              handleHex(next);
            }}
            onBlur={() => setHexDraft(null)}
            inputAriaLabel={t("screens4_24.sketch.colorPicker.hexColor")}
            className="nt-sketch-color-picker__hex-input"
          />
        )}

        {mode === "rgb" && (
          <FlexRow className="color-picker__rgb-inputs nt-sketch-color-picker__channel-row">
            {(["r", "g", "b"] as const).map((ch) => (
              <FlexColumn key={ch} align="center" className="nt-sketch-color-picker__channel-col">
                <Text className="nt-sketch-color-picker__channel-label">{ch.toUpperCase()}</Text>
                <NumberField
                  density="micro"
                  value={ch === "r" ? r : ch === "g" ? g : b}
                  onChange={(e) => handleRgb(ch, e.target.value)}
                  min={0}
                  max={255}
                  ariaLabel={rgbLabels[ch]}
                  align="center"
                  className="nt-sketch-color-picker__num-field"
                />
              </FlexColumn>
            ))}
          </FlexRow>
        )}

        {mode === "hsl" && (
          <FlexRow className="color-picker__hsl-inputs nt-sketch-color-picker__channel-row">
            {(["h", "s", "l"] as const).map((ch) => (
              <FlexColumn key={ch} align="center" className="nt-sketch-color-picker__channel-col">
                <Text className="nt-sketch-color-picker__channel-label">
                  {ch === "h" ? "H°" : ch === "s" ? "S%" : "L%"}
                </Text>
                <NumberField
                  density="micro"
                  value={ch === "h" ? hsl.h : ch === "s" ? hsl.s : hsl.l}
                  onChange={(e) => handleHsl(ch, e.target.value)}
                  min={0}
                  max={ch === "h" ? 360 : 100}
                  ariaLabel={hslLabels[ch]}
                  align="center"
                  className="nt-sketch-color-picker__num-field"
                />
              </FlexColumn>
            ))}
          </FlexRow>
        )}

        <EditorButton
          size="small"
          variant="contained"
          onClick={handleDismiss}
          fullWidth
          className="nt-sketch-color-picker__confirm-btn"
        >
          {t("screens4_24.sketch.colorPicker.confirm")}
        </EditorButton>
      </div>
    </Popover>
  );
};

export default memo(ColorPickerPopover);
