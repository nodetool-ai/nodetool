import React, { useMemo, memo } from "react";
import { useTranslation } from "react-i18next";
import { Text, Caption, Box } from "../ui_primitives";
import { CheckCircleIcon, CancelIcon } from "@nodetool-ai/ui/icons";
import {
  hexToRgb,
  getWcagCompliance,
  rgbToHex,
  simulateColorBlindness
} from "../../utils/colorConversion";
import "./ContrastChecker.css";

interface ContrastCheckerProps {
  foregroundColor: string; // hex
  backgroundColor: string; // hex
}

const ContrastChecker: React.FC<ContrastCheckerProps> = React.memo(({
  foregroundColor,
  backgroundColor
}) => {
  const { t } = useTranslation();

  const foregroundRgb = useMemo(() => hexToRgb(foregroundColor), [foregroundColor]);
  const backgroundRgb = useMemo(() => hexToRgb(backgroundColor), [backgroundColor]);

  const compliance = useMemo(
    () => getWcagCompliance(foregroundRgb, backgroundRgb),
    [foregroundRgb, backgroundRgb]
  );

  const colorBlindnessTypes = useMemo(
    () => [
      {
        type: "protanopia" as const,
        label: t("i18n-cont-color-07.contrast.protanopia"),
        description: t("i18n-cont-color-07.contrast.redBlind")
      },
      {
        type: "deuteranopia" as const,
        label: t("i18n-cont-color-07.contrast.deuteranopia"),
        description: t("i18n-cont-color-07.contrast.greenBlind")
      },
      {
        type: "tritanopia" as const,
        label: t("i18n-cont-color-07.contrast.tritanopia"),
        description: t("i18n-cont-color-07.contrast.blueBlind")
      }
    ],
    [t]
  );

  const colorBlindnessSimulations = useMemo(() => {
    return colorBlindnessTypes.map((cb) => ({
      ...cb,
      foreground: rgbToHex(simulateColorBlindness(foregroundRgb, cb.type)),
      background: rgbToHex(simulateColorBlindness(backgroundRgb, cb.type))
    }));
  }, [foregroundRgb, backgroundRgb, colorBlindnessTypes]);

  const ComplianceIcon = ({ passed }: { passed: boolean }) =>
    passed ? (
      <CheckCircleIcon className="nt-web-contrast-checker-6e291e-sx-1" />
    ) : (
      <CancelIcon className="nt-web-contrast-checker-6e291e-sx-2" />
    );

  return (
    <Box className="nt-web-contrast-checker-6e291e-styles">
      <div className="preview-section">
        <div
          className="preview-box"
          style={{ backgroundColor: backgroundColor, color: foregroundColor }}
        >
          <span className="preview-label">{t("i18n-cont-color-07.contrast.previewOnBackground")}</span>
          <span className="preview-text">{t("i18n-cont-color-07.contrast.normalTextSample")}</span>
          <span className="preview-text-large">{t("i18n-cont-color-07.contrast.largeTextSample")}</span>
        </div>

        <div
          className="preview-box"
          style={{ backgroundColor: foregroundColor, color: backgroundColor }}
        >
          <span className="preview-label">{t("i18n-cont-color-07.contrast.inversePreview")}</span>
          <span className="preview-text">{t("i18n-cont-color-07.contrast.normalTextSample")}</span>
          <span className="preview-text-large">{t("i18n-cont-color-07.contrast.largeTextSample")}</span>
        </div>
      </div>

      <div>
        <Text
          className="contrast-ratio"
          sx={{
            color:
              compliance.ratio >= 4.5
                ? "success.main"
                : compliance.ratio >= 3
                  ? "warning.main"
                  : "error.main"
          }}
        >
          {compliance.ratio}:1
        </Text>
        <Caption
          className="nt-web-contrast-checker-6e291e-sx-3"
        >
          {t("i18n-cont-color-07.contrast.contrastRatio")}
        </Caption>
      </div>

      <div className="compliance-grid">
        <div className="compliance-item">
          <ComplianceIcon passed={compliance.aa} />
          <span className="compliance-label">{t("i18n-cont-color-07.contrast.aaNormal")}</span>
        </div>
        <div className="compliance-item">
          <ComplianceIcon passed={compliance.aaLarge} />
          <span className="compliance-label">{t("i18n-cont-color-07.contrast.aaLarge")}</span>
        </div>
        <div className="compliance-item">
          <ComplianceIcon passed={compliance.aaa} />
          <span className="compliance-label">{t("i18n-cont-color-07.contrast.aaaNormal")}</span>
        </div>
        <div className="compliance-item">
          <ComplianceIcon passed={compliance.aaaLarge} />
          <span className="compliance-label">{t("i18n-cont-color-07.contrast.aaaLarge")}</span>
        </div>
      </div>

      <div className="color-blindness-section">
        <Text className="color-blindness-title">
          {t("i18n-cont-color-07.contrast.colorBlindnessPreview")}
        </Text>
        <div className="color-blindness-grid">
          {colorBlindnessSimulations.map((sim) => (
            <div key={sim.type} className="color-blindness-preview">
              <span className="cb-label">{sim.label}</span>
              <div className="cb-colors">
                <div
                  className="cb-swatch"
                  style={{ backgroundColor: sim.foreground }}
                  title={t("i18n-cont-color-07.contrast.foregroundTitle", { color: sim.foreground })}
                />
                <div
                  className="cb-swatch"
                  style={{ backgroundColor: sim.background }}
                  title={t("i18n-cont-color-07.contrast.backgroundTitle", { color: sim.background })}
                />
              </div>
              <span className="cb-label">{sim.description}</span>
            </div>
          ))}
        </div>
      </div>
    </Box>
  );
});

ContrastChecker.displayName = 'ContrastChecker';

export default memo(ContrastChecker);
