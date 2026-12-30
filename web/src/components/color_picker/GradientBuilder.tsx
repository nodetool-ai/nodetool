/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import React, { useState, useCallback, useMemo, memo, useRef, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import { AddOutlinedIcon as AddIcon, ContentCopyIcon, CheckIcon } from "@nodetool-ai/ui/icons";
import {
  Caption,
  DeleteButton,
  EditorButton,
  FlexColumn,
  FlexRow,
  NodeSlider,
  NumberField,
  TextInput,
  ToggleGroup,
  ToggleOption,
  Tooltip, BORDER_RADIUS, SPACING, Z_INDEX, getSpacingPx } from "../ui_primitives";
import {
  GradientValue,
  GradientStop,
  gradientToCss
} from "../../stores/ColorPickerStore";
import "./GradientBuilder.css";

const styles = (theme: Theme) =>
  css({
    ".gradient-preview": {
      width: "100%",
      height: "60px",
      borderRadius: BORDER_RADIUS.lg,
      border: `1px solid ${theme.vars.palette.divider}`,
      position: "relative",
      overflow: "hidden"
    },
    ".stops-container": {
      position: "relative",
      width: "100%",
      height: "24px",
      backgroundColor: theme.vars.palette.background.paper,
      borderRadius: BORDER_RADIUS.sm,
      marginTop: getSpacingPx(SPACING.md)
    },
    ".stop-marker": {
      position: "absolute",
      width: "16px",
      height: "24px",
      transform: "translateX(-50%)",
      cursor: "pointer",
      borderRadius: BORDER_RADIUS.xs,
      border: `2px solid white`,
      boxShadow: "0 0 0 1px rgba(0,0,0,0.3)",
      "&:hover": {
        zIndex: Z_INDEX.dropdown
      },
      "&.selected": {
        borderColor: theme.vars.palette.primary.main,
        zIndex: Z_INDEX.dropdown
      }
    },
    ".css-output": {
      marginTop: getSpacingPx(SPACING.lg),
      padding: getSpacingPx(SPACING.md),
      backgroundColor: theme.vars.palette.background.default,
      borderRadius: BORDER_RADIUS.sm,
      fontSize: "var(--fontSizeSmaller)",
      fontFamily: "var(--fontFamily2)",
      wordBreak: "break-all",
      color: theme.vars.palette.grey[300]
    }
  });

interface GradientBuilderProps {
  gradient: GradientValue;
  onChange: (gradient: GradientValue) => void;
  currentColor: string; // current selected color to add as stop
}

const DEFAULT_GRADIENT: GradientValue = {
  type: "linear",
  angle: 90,
  stops: [
    { color: "#ff0000", position: 0 },
    { color: "#0000ff", position: 100 }
  ]
};

const GradientBuilder: React.FC<GradientBuilderProps> = React.memo(({
  gradient = DEFAULT_GRADIENT,
  onChange,
  currentColor
}) => {
  const { t, i18n } = useTranslation();
  const theme = useTheme();
  const builderStyles = useMemo(() => styles(theme), [theme]);
  const [selectedStopIndex, setSelectedStopIndex] = useState<number | null>(0);
  const [copied, setCopied] = useState(false);
  const copiedTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  );

  useEffect(() => {
    return () => {
      if (copiedTimeoutRef.current) {
        clearTimeout(copiedTimeoutRef.current);
      }
    };
  }, []);

  const cssOutput = useMemo(() => gradientToCss(gradient), [gradient]);

  const handleTypeChange = useCallback(
    (_: React.MouseEvent<HTMLElement>, newType: "linear" | "radial" | null) => {
      if (newType) {
        onChange({ ...gradient, type: newType });
      }
    },
    [gradient, onChange]
  );

  const handleAngleChange = useCallback(
    (_: Event, newValue: number | number[]) => {
      onChange({ ...gradient, angle: newValue as number });
    },
    [gradient, onChange]
  );

  const handleStopColorChange = useCallback(
    (index: number, color: string) => {
      const newStops = [...gradient.stops];
      newStops[index] = { ...newStops[index], color };
      onChange({ ...gradient, stops: newStops });
    },
    [gradient, onChange]
  );

  const handleStopPositionChange = useCallback(
    (index: number, position: number) => {
      const newStops = [...gradient.stops];
      newStops[index] = { ...newStops[index], position };
      onChange({ ...gradient, stops: newStops });
    },
    [gradient, onChange]
  );

  const addStop = useCallback(() => {
    const positions = gradient.stops.map((s) => s.position).sort((a, b) => a - b);
    let newPosition = 50;

    let maxGap = 0;
    let gapPosition = 50;
    for (let i = 0; i < positions.length - 1; i++) {
      const gap = positions[i + 1] - positions[i];
      if (gap > maxGap) {
        maxGap = gap;
        gapPosition = positions[i] + gap / 2;
      }
    }

    if (maxGap > 0) {
      newPosition = gapPosition;
    }

    const newStop: GradientStop = {
      color: currentColor,
      position: Math.round(newPosition)
    };

    const newStops = [...gradient.stops, newStop].sort(
      (a, b) => a.position - b.position
    );
    onChange({ ...gradient, stops: newStops });
    setSelectedStopIndex(newStops.findIndex((s) => s === newStop));
  }, [gradient, onChange, currentColor]);

  const removeStop = useCallback(
    (index: number) => {
      if (gradient.stops.length <= 2) { return; } // Minimum 2 stops

      const newStops = gradient.stops.filter((_, i) => i !== index);
      onChange({ ...gradient, stops: newStops });

      if (selectedStopIndex === index) {
        setSelectedStopIndex(0);
      } else if (selectedStopIndex !== null && selectedStopIndex > index) {
        setSelectedStopIndex(selectedStopIndex - 1);
      }
    },
    [gradient, onChange, selectedStopIndex]
  );

  // Handle stop marker click using data attribute to avoid creating new functions in map
  const handleStopMarkerClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      const indexStr = event.currentTarget.dataset.stopIndex;
      if (indexStr !== undefined) {
        setSelectedStopIndex(parseInt(indexStr, 10));
      }
    },
    []
  );

  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  // Handle stop marker drag using data attribute to avoid creating new functions in map
  const handleStopMarkerMouseDown = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      const container = event.currentTarget.parentElement;
      const indexStr = event.currentTarget.dataset.stopIndex;
      if (!container || indexStr === undefined) { return; }

      dragCleanupRef.current?.();

      const index = parseInt(indexStr, 10);
      setSelectedStopIndex(index);

      const handleMouseMove = (moveEvent: MouseEvent) => {
        const rect = container.getBoundingClientRect();
        const x = moveEvent.clientX - rect.left;
        const position = Math.round(Math.max(0, Math.min(100, (x / rect.width) * 100)));
        handleStopPositionChange(index, position);
      };

      const cleanup = () => {
        document.removeEventListener("mousemove", handleMouseMove);
        document.removeEventListener("mouseup", handleMouseUp);
        if (dragCleanupRef.current === cleanup) {
          dragCleanupRef.current = null;
        }
      };

      const handleMouseUp = () => {
        cleanup();
      };

      dragCleanupRef.current = cleanup;
      document.addEventListener("mousemove", handleMouseMove);
      document.addEventListener("mouseup", handleMouseUp);
    },
    [handleStopPositionChange]
  );

  const handleStopColorInputChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      if (selectedStopIndex !== null) {
        handleStopColorChange(selectedStopIndex, event.target.value);
      }
    },
    [selectedStopIndex, handleStopColorChange]
  );

  const handleStopPositionInputChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      if (selectedStopIndex !== null) {
        const value = Math.max(0, Math.min(100, parseInt(event.target.value) || 0));
        handleStopPositionChange(selectedStopIndex, value);
      }
    },
    [selectedStopIndex, handleStopPositionChange]
  );

  // Handle apply current color button click using data attribute
  const handleApplyColorButtonClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      const indexStr = event.currentTarget.dataset.stopIndex;
      if (indexStr !== undefined) {
        handleStopColorChange(parseInt(indexStr, 10), currentColor);
      }
    },
    [handleStopColorChange, currentColor]
  );

  // Handle remove stop button click using data attribute
  const handleRemoveStopButtonClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      const indexStr = event.currentTarget.dataset.stopIndex;
      if (indexStr !== undefined) {
        removeStop(parseInt(indexStr, 10));
      }
    },
    [removeStop]
  );

  const copyToClipboard = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(cssOutput);
      setCopied(true);
      if (copiedTimeoutRef.current) {
        clearTimeout(copiedTimeoutRef.current);
      }
      copiedTimeoutRef.current = setTimeout(() => setCopied(false), 2000);
    } catch (error) {
      console.error("Failed to copy to clipboard:", error);
    }
  }, [cssOutput]);

  const selectedStop =
    selectedStopIndex !== null ? gradient.stops[selectedStopIndex] : null;

  return (
    <FlexColumn css={builderStyles} gap={1.5}>
      <div className="gradient-preview" style={{ background: cssOutput }} />

      <ToggleGroup
        value={gradient.type}
        exclusive
        onChange={handleTypeChange}
        size="small"
        sx={{
          "& .MuiToggleButton-root": {
            fontSize: "var(--fontSizeSmaller)",
            padding: `${getSpacingPx(SPACING.xs)} ${getSpacingPx(SPACING.lg)}`,
            textTransform: "none"
          }
        }}
      >
        <ToggleOption value="linear">{t("i18n-cont-color-07.gradient.linear")}</ToggleOption>
        <ToggleOption value="radial">{t("i18n-cont-color-07.gradient.radial")}</ToggleOption>
      </ToggleGroup>

      {gradient.type === "linear" && (
        <FlexRow align="center" gap={1}>
          <Caption className="nt-web-gradient-builder-30b33e-sx-1">
            {t("i18n-cont-color-07.gradient.angle", {
              angle: new Intl.NumberFormat(i18n.language).format(gradient.angle ?? 90)
            })}
          </Caption>
          <NodeSlider
            value={gradient.angle ?? 90}
            onChange={handleAngleChange}
            min={0}
            max={360}
            density="compact"
            className="nt-web-gradient-builder-30b33e-sx-2"
          />
        </FlexRow>
      )}

      <div>
        <Caption color="secondary">
          {t("i18n-cont-color-07.gradient.colorStops")}
        </Caption>
        <div className="stops-container" style={{ background: cssOutput }}>
          {gradient.stops.map((stop, index) => (
            <div
              key={`${stop.position}-${stop.color}`}
              role="button"
              tabIndex={0}
              data-stop-index={index}
              className={`stop-marker ${selectedStopIndex === index ? "selected" : ""}`}
              style={{
                left: `${stop.position}%`,
                backgroundColor: stop.color
              }}
              onMouseDown={handleStopMarkerMouseDown}
              onClick={handleStopMarkerClick}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setSelectedStopIndex(index); } }}
            />
          ))}
        </div>
      </div>

      {selectedStop && selectedStopIndex !== null && (
        <FlexRow align="center" gap={1} wrap>
          <TextInput
            size="small"
            label={t("i18n-cont-color-07.gradient.color")}
            value={selectedStop.color}
            onChange={handleStopColorInputChange}
            className="nt-web-gradient-builder-30b33e-sx-3"
          />
          <NumberField
            size="small"
            label={t("i18n-cont-color-07.gradient.position")}
            value={selectedStop.position}
            onChange={handleStopPositionInputChange}
            min={0}
            max={100}
            unit="%"
            className="nt-web-gradient-builder-30b33e-sx-4"
          />
          <Tooltip title={t("i18n-cont-color-07.gradient.useCurrentColor")}>
            <EditorButton
              variant="outlined"
              data-stop-index={selectedStopIndex}
              onClick={handleApplyColorButtonClick}
              className="nt-web-gradient-builder-30b33e-sx-5"
            >
              {t("i18n-cont-color-07.gradient.apply")}
            </EditorButton>
          </Tooltip>
          <DeleteButton
            onClick={handleRemoveStopButtonClick}
            tooltip={t("i18n-cont-color-07.gradient.deleteStop")}
            disabled={gradient.stops.length <= 2}
            nodrag={false}
          />
        </FlexRow>
      )}

      <FlexRow gap={1} wrap>
        <EditorButton
          startIcon={<AddIcon />}
          onClick={addStop}
          variant="outlined"
        >
          {t("i18n-cont-color-07.gradient.addStop")}
        </EditorButton>
        <EditorButton
          startIcon={copied ? <CheckIcon /> : <ContentCopyIcon />}
          onClick={copyToClipboard}
          variant="outlined"
        >
          {copied ? t("i18n-cont-color-07.gradient.copied") : t("i18n-cont-color-07.gradient.copyCss")}
        </EditorButton>
      </FlexRow>

      <div className="css-output">{cssOutput}</div>
    </FlexColumn>
  );
});

GradientBuilder.displayName = 'GradientBuilder';

export default memo(GradientBuilder);
