import React, { useMemo, useCallback, memo } from "react";
import { useTranslation } from "react-i18next";
import { Text, Tooltip, Box } from "../ui_primitives";
import { CopyButton } from "../ui_primitives";
import {
  HarmonyType,
  generateHarmony,
  getHarmonyInfo
} from "../../utils/colorHarmonies";
import { getContrastingTextColor, hexToRgb, rgbToHex } from "../../utils/colorConversion";
import "./HarmonyPicker.css";

interface HarmonyPickerProps {
  color: string; // hex color
  onColorSelect: (color: string) => void;
  selectedHarmony?: HarmonyType;
  onHarmonyChange?: (type: HarmonyType) => void;
}

const HarmonyPicker: React.FC<HarmonyPickerProps> = ({
  color,
  onColorSelect,
  selectedHarmony,
  onHarmonyChange
}) => {
  const { t } = useTranslation();
  const harmonyInfo = useMemo(() => getHarmonyInfo(), []);

  const harmonies = useMemo(() => {
    return harmonyInfo.map((info) => ({
      ...info,
      ...generateHarmony(color, info.type),
      name: t(`i18n-next49-color-inputs.harmonyPicker.${info.type}.name`),
      description: t(`i18n-next49-color-inputs.harmonyPicker.${info.type}.description`)
    }));
  }, [color, harmonyInfo, t]);

  const handleColorSelectWithHarmony = useCallback(
    (harmonyColor: string, harmonyType: HarmonyType) => {
      onColorSelect(harmonyColor);
      if (onHarmonyChange) {
        onHarmonyChange(harmonyType);
      }
    },
    [onColorSelect, onHarmonyChange]
  );

  const handleSelectColorWithHarmony = useCallback(
    (harmonyColor: string, harmonyType: HarmonyType) => () => {
      handleColorSelectWithHarmony(harmonyColor, harmonyType);
    },
    [handleColorSelectWithHarmony]
  );

  return (
    <Box className="nt-web-harmony-picker-faaf43-styles">
      {harmonies.map((harmony) => (
        <div
          key={harmony.type}
          className="harmony-section"
          style={{
            opacity: selectedHarmony && selectedHarmony !== harmony.type ? 0.5 : 1
          }}
        >
          <div className="harmony-header">
            <div>
              <Text className="harmony-title">{harmony.name}</Text>
              <Text className="harmony-description">
                {harmony.description}
              </Text>
            </div>
            <CopyButton
              tooltip={t("i18n-next49-color-inputs.harmonyPicker.copyAllColors")}
              value={harmony.colors.join(", ")}
              buttonSize="small"
            />
          </div>
          <div className="harmony-colors">
            {harmony.colors.map((harmonyColor) => {
              const rgb = hexToRgb(harmonyColor);
              const textColor = getContrastingTextColor(rgb);
              const textHex = rgbToHex(textColor);

              return (
                <Tooltip
                  key={harmonyColor}
                  title={t("i18n-next49-color-inputs.harmonyPicker.clickToUse", { color: harmonyColor })}
                >
                  <div
                    role="button"
                    tabIndex={0}
                    aria-label={t("i18n-next49-color-inputs.harmonyPicker.useColor", { color: harmonyColor })}
                    className="harmony-color"
                    style={{ backgroundColor: harmonyColor }}
                    onClick={handleSelectColorWithHarmony(harmonyColor, harmony.type)}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); handleSelectColorWithHarmony(harmonyColor, harmony.type)(); } }}
                  >
                    <span className="color-hex" style={{ color: textHex }}>
                      {harmonyColor.replace("#", "")}
                    </span>
                  </div>
                </Tooltip>
              );
            })}
          </div>
        </div>
      ))}
    </Box>
  );
};

export default memo(HarmonyPicker);
