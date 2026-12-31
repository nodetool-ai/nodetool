import React, { useCallback, useState, useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  Box,
  EditorButton,
  Tooltip,
  Popover
} from "../ui_primitives";
import { colorPickerColors } from "../../constants/colors";
import ColorPickerModal from "../color_picker/ColorPickerModal";
import "./ColorPicker.css";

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
    <div className="color-picker nt-color-picker">
      <Tooltip
        title={t("i18n-next49-color-inputs.colorPicker.setColor")}
        placement="bottom"
      >
        <button
          type="button"
          className="open-colors-button"
          aria-label={t("i18n-next49-color-inputs.colorPicker.chooseColor")}
          aria-haspopup="dialog"
          onClick={handleClick}
          style={{
            width: buttonSize,
            height: buttonSize,
            backgroundColor: color || "#ffffffaa"
          }}
        >
          {label}
        </button>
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
        <div className="nt-color-picker-matrix">
          {colorPickerColors.map((cellColor) => (
            <Box
              key={String(cellColor)}
              component="button"
              type="button"
              className={`pick-color-button nt-web-color-picker-8037d1-sx-1 ${
                cellColor === null ? "pick-color-button--empty" : "pick-color-button--swatch"
              }`}
              {...(cellColor === null
                ? { 'data-color-null': 'true' }
                : { 'data-color': cellColor })}
              style={cellColor !== null ? { backgroundColor: cellColor } : undefined}
              aria-label={
                cellColor === null
                  ? t("i18n-next49-color-inputs.colorPicker.noColor")
                  : t("i18n-next49-color-inputs.colorPicker.color", { color: cellColor })
              }
              onClick={handleColorCellButtonClick}
            />
          ))}
          {showCustom && (
            <EditorButton
              className="custom-button"
              variant="outlined"
              size="small"
              onClick={handleOpenModal}
            >
              {t("i18n-next49-color-inputs.colorPicker.customColor")}
            </EditorButton>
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
