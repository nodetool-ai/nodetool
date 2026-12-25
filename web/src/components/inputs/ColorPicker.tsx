/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import React, { useCallback, useState, useRef, useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  Tooltip,
  MOTION,
  BORDER_RADIUS,
  SPACING,
  getSpacingPx,
  Button,
  Popover
} from "../ui_primitives";
import { colorPickerColors } from "../../constants/colors";
import ColorPickerModal from "../color_picker/ColorPickerModal";

const PALETTE_BUTTON_SIZE = 28;

const styles = (theme: Theme) =>
  css({
    "&": {
      position: "relative",
      display: "flex",
      alignItems: "center",
      justifyContent: "center"
    },
    ".open-colors-button": {
      borderRadius: BORDER_RADIUS.circle,
      backgroundColor: "transparent",
      border: `1px solid ${theme.vars.palette.grey[600] || "rgba(100, 100, 100, 0.75)"}`,
      padding: 0,
      minWidth: "unset !important",
      minHeight: "unset !important",
      boxShadow: `0 0 0 1px ${theme.vars.palette.grey[900] || "rgba(0, 0, 0, 0.5)"}`,
      transition: `all ${MOTION.fast}`,
      "&:hover": {
        transform: "scale(1.1)",
        boxShadow: `0 0 0 2px ${theme.vars.palette.grey[800] || "rgba(0, 0, 0, 0.7)"}`
      }
    }
  });

const colorMatrixStyle = (theme: Theme) =>
  css({
    display: "flex",
    flexWrap: "wrap",
    gap: getSpacingPx(SPACING.xs),
    padding: getSpacingPx(SPACING.md),
    marginBottom: 4,
    width: "100%",
    maxWidth: "300px",
    ".pick-color-button": {
      borderRadius: BORDER_RADIUS.circle,
      border: `1px solid ${theme.vars.palette.divider}`,
      minWidth: "unset",
      minHeight: "unset",
      width: PALETTE_BUTTON_SIZE,
      height: PALETTE_BUTTON_SIZE
    },
    ".custom-button": {
      width: "100%",
      marginTop: getSpacingPx(SPACING.md),
      fontSize: "var(--fontSizeSmaller)",
      textTransform: "none"
    }
  });

interface ColorPickerProps {
  color: string | null;
  onColorChange: (newColor: string | null) => void;
  label?: string;
  showCustom?: boolean;
  isNodeProperty?: boolean;
  buttonSize?: number;
}

const ColorPicker: React.FC<ColorPickerProps> = ({
  color,
  onColorChange,
  label,
  showCustom = false,
  buttonSize = 20
}) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const cssStyles = useMemo(() => styles(theme), [theme]);
  const cssColorMatrix = useMemo(() => colorMatrixStyle(theme), [theme]);
  const [anchorEl, setAnchorEl] = useState<HTMLButtonElement | null>(null);
  const [showModal, setShowModal] = useState(false);
  const currentColorRef = useRef(color || "#ffffff");

  const handleClick = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    setAnchorEl(event.currentTarget);
  }, []);

  const handleClose = useCallback(() => {
    setAnchorEl(null);
  }, []);

  const open = Boolean(anchorEl);
  const id = open ? "color-picker-popover" : undefined;

  const handleColorCellClick = useCallback(
    (newColor: string | null) => {
      onColorChange(newColor);
      handleClose();
    },
    [onColorChange, handleClose]
  );

  const handleOpenModal = useCallback(() => {
    currentColorRef.current = color || "#ffffff";
    setShowModal(true);
    handleClose();
  }, [color, handleClose]);

  const handleModalChange = useCallback(
    (newColor: string, alpha: number) => {
      // Convert to hex with alpha if needed
      if (alpha < 1) {
        const alphaHex = Math.round(alpha * 255)
          .toString(16)
          .padStart(2, "0");
        onColorChange(newColor + alphaHex);
      } else {
        onColorChange(newColor);
      }
    },
    [onColorChange]
  );

  const handleModalClose = useCallback(() => {
    setShowModal(false);
  }, []);

  // Use a data attribute so we don't create a new function per cell in the map.
  const handleColorCellButtonClick = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      const button = event.currentTarget;
      const isNullColor = button.getAttribute('data-color-null') === 'true';
      const cellColor: string | null = isNullColor ? null : button.getAttribute('data-color');
      handleColorCellClick(cellColor);
    },
    [handleColorCellClick]
  );

  return (
    <div className="color-picker" css={cssStyles}>
      <Tooltip
        title={t("i18n-next49-color-inputs.colorPicker.setColor")}
        placement="bottom"
      >
        <Button
          className="open-colors-button"
          aria-label={t("i18n-next49-color-inputs.colorPicker.chooseColor")}
          aria-haspopup="dialog"
          onClick={handleClick}
          style={{
            color: "white",
            width: buttonSize,
            height: buttonSize,
            backgroundColor: color || "#ffffffaa"
          }}
        >
          {label}
        </Button>
      </Tooltip>
      <Popover
        id={id}
        open={open}
        anchorEl={anchorEl}
        onClose={handleClose}
        anchorOrigin={{
          vertical: "bottom",
          horizontal: "left"
        }}
        transformOrigin={{
          vertical: "top",
          horizontal: "center"
        }}
      >
        <div css={cssColorMatrix}>
          {colorPickerColors.map((cellColor) => (
            <Button
              key={String(cellColor)}
              className="pick-color-button"
              {...(cellColor === null
                ? { 'data-color-null': 'true' }
                : { 'data-color': cellColor })}
              sx={{
                borderRadius: BORDER_RADIUS.circle,
                cursor: "pointer",
                "&:hover": {
                  transform: "scale(1.1)"
                },
                width: PALETTE_BUTTON_SIZE,
                height: PALETTE_BUTTON_SIZE,
                border: cellColor === null ? "2px dashed gray" : "none",
                backgroundColor: cellColor || "transparent"
              }}
              aria-label={
                cellColor === null
                  ? t("i18n-next49-color-inputs.colorPicker.noColor")
                  : t("i18n-next49-color-inputs.colorPicker.color", { color: cellColor })
              }
              onClick={handleColorCellButtonClick}
            />
          ))}
          {showCustom && (
            <Button
              className="custom-button"
              variant="outlined"
              size="small"
              onClick={handleOpenModal}
            >
              {t("i18n-next49-color-inputs.colorPicker.customColor")}
            </Button>
          )}
        </div>
      </Popover>

      {showModal && (() => {
        const raw = currentColorRef.current.trim();
        let modalColor = raw;
        let modalAlpha = 1;
        if (/^#[0-9a-fA-F]{8}$/.test(raw)) {
          modalColor = raw.slice(0, 7);
          modalAlpha = parseInt(raw.slice(7, 9), 16) / 255;
        } else if (/^#[0-9a-fA-F]{4}$/.test(raw)) {
          modalColor = `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`;
          modalAlpha = parseInt(`${raw[4]}${raw[4]}`, 16) / 255;
        } else {
          const rgbaMatch = raw.match(
            /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([0-9.]+))?\s*\)$/i
          );
          if (rgbaMatch) {
            const toHex = (n: string) =>
              Math.max(0, Math.min(255, Number(n)))
                .toString(16)
                .padStart(2, "0");
            modalColor = `#${toHex(rgbaMatch[1])}${toHex(rgbaMatch[2])}${toHex(rgbaMatch[3])}`;
            if (rgbaMatch[4] !== undefined) {
              const parsed = parseFloat(rgbaMatch[4]);
              if (Number.isFinite(parsed)) {
                modalAlpha = Math.max(0, Math.min(1, parsed));
              }
            }
          }
        }
        return (
          <ColorPickerModal
            color={modalColor}
            alpha={modalAlpha}
            onChange={handleModalChange}
            onClose={handleModalClose}
            showGradient={true}
            showContrast={true}
          />
        );
      })()}
    </div>
  );
};

export default ColorPicker;
