import { memo } from "react";
import { useSketchTranslation as useTranslation } from "../../i18n.js";

import {
  FlexRow,
  Box,
  Text,
  Tooltip,
  EditorButton,
  ToolbarIconButton,
  Checkbox,
  Slider
} from "@nodetool-ai/ui";
import { CheckIcon, CloseOutlinedIcon as CloseIcon, RestartAltIcon } from "@nodetool-ai/ui/icons";
import { SketchModeToggle, SketchModeOption } from "./SketchModeToggle.js";
import { TransformMode } from "../types/index.js";
import { getToolbarTransformModes } from "../transform/modes/index.js";

interface AdjustmentsSettingsPanelProps {
  brightness: number;
  contrast: number;
  saturation: number;
  onBrightnessChange: (value: number) => void;
  onContrastChange: (value: number) => void;
  onSaturationChange: (value: number) => void;
  onApply: () => void;
  onCancel: () => void;
}

export const AdjustmentsSettingsPanel = memo(function AdjustmentsSettingsPanel({
  brightness,
  contrast,
  saturation,
  onBrightnessChange,
  onContrastChange,
  onSaturationChange,
  onApply,
  onCancel
}: AdjustmentsSettingsPanelProps) {
  const { t } = useTranslation();
  const hasChanges = brightness !== 0 || contrast !== 0 || saturation !== 0;
  return (
    <>
      <Box className="setting-row">
        <Text className="setting-label">{t("i18n-next13.sketch.adjustments.brightness")}</Text>
        <Slider
          size="small"
          min={-100}
          max={100}
          value={brightness}
          onChange={(_, v) => onBrightnessChange(v as number)}
        />
        <Text className="setting-value">{brightness}</Text>
      </Box>
      <Box className="setting-row">
        <Text className="setting-label">{t("i18n-next13.sketch.adjustments.contrast")}</Text>
        <Slider
          size="small"
          min={-100}
          max={100}
          value={contrast}
          onChange={(_, v) => onContrastChange(v as number)}
        />
        <Text className="setting-value">{contrast}</Text>
      </Box>
      <Box className="setting-row">
        <Text className="setting-label">{t("i18n-next13.sketch.adjustments.saturation")}</Text>
        <Slider
          size="small"
          min={-100}
          max={100}
          value={saturation}
          onChange={(_, v) => onSaturationChange(v as number)}
        />
        <Text className="setting-value">{saturation}</Text>
      </Box>
      <FlexRow gap={0.5}>
        <EditorButton
          size="small"
          variant="outlined"
          color="primary"
          disabled={!hasChanges}
          onClick={onApply}
          className="nt-sketch-action-btn nt-sketch-action-btn--grow"
        >
          {t("i18n-next13.sketch.actions.apply")}
        </EditorButton>
        <EditorButton
          size="small"
          variant="text"
          color="inherit"
          disabled={!hasChanges}
          onClick={onCancel}
          className="nt-sketch-action-btn nt-sketch-action-btn--grow"
        >
          {t("i18n-next13.sketch.actions.cancel")}
        </EditorButton>
      </FlexRow>
    </>
  );
});

interface MoveSettingsPanelProps {
  autoSelect: boolean;
  onAutoSelectChange: (enabled: boolean) => void;
}

export const MoveSettingsPanel = memo(function MoveSettingsPanel({
  autoSelect,
  onAutoSelectChange
}: MoveSettingsPanelProps) {
  const { t } = useTranslation();
  return (
    <Checkbox
      checked={autoSelect}
      onChange={(e) => onAutoSelectChange(e.target.checked)}
      size="small"
      compact
      label={t("i18n-next13.sketch.transform.autoSelect")}
      labelProps={{ className: "nt-sketch-checkbox" }}
    />
  );
});

interface TransformSettingsPanelProps {
  scaleX: number;
  scaleY: number;
  rotation: number;
  autoSelect: boolean;
  mode: TransformMode;
  onAutoSelectChange: (enabled: boolean) => void;
  onModeChange: (mode: TransformMode) => void;
  onCommit: () => void;
  onCancel: () => void;
  onReset: () => void;
}

export const TransformSettingsPanel = memo(function TransformSettingsPanel({
  scaleX,
  scaleY,
  rotation,
  autoSelect,
  mode,
  onAutoSelectChange,
  onModeChange,
  onCommit,
  onCancel,
  onReset
}: TransformSettingsPanelProps) {
  const { t } = useTranslation();
  const rotDeg = Math.round(((rotation * 180) / Math.PI) * 10) / 10;
  return (
    <>
      <Checkbox
        checked={autoSelect}
        onChange={(e) => onAutoSelectChange(e.target.checked)}
        size="small"
        compact
        label={t("i18n-next13.sketch.transform.autoSelect")}
        labelProps={{ className: "nt-sketch-checkbox" }}
      />
      <Box className="setting-row">
        <Text className="setting-label">{t("i18n-next13.sketch.transform.mode")}</Text>
        <SketchModeToggle
          value={mode}
          onChange={(_, nextMode: TransformMode | null) => {
            if (nextMode) {
              onModeChange(nextMode);
            }
          }}
        >
          {getToolbarTransformModes().map((modeHandler) => {
            const modeLabel = t(`i18n-next13.sketch.transform.modes.${modeHandler.id}`);
            const modeTooltip = modeHandler.id === "distort"
              ? t("i18n-next13.sketch.transform.modeTooltips.distort")
              : modeHandler.id === "perspective"
                ? t("i18n-next13.sketch.transform.modeTooltips.perspective")
                : undefined;
            const button = (
              <SketchModeOption key={modeHandler.id} value={modeHandler.id}>
                {modeLabel}
              </SketchModeOption>
            );
            return modeTooltip ? (
              <Tooltip key={modeHandler.id} title={modeTooltip}>
                {button}
              </Tooltip>
            ) : (
              button
            );
          })}
        </SketchModeToggle>
      </Box>
      <Box className="setting-row">
        <Text className="setting-label">{t("i18n-next13.sketch.transform.scaleX")}</Text>
        <Text className="setting-value">
          {(scaleX * 100).toFixed(0)}%
        </Text>
      </Box>
      <Box className="setting-row">
        <Text className="setting-label">{t("i18n-next13.sketch.transform.scaleY")}</Text>
        <Text className="setting-value">
          {(scaleY * 100).toFixed(0)}%
        </Text>
      </Box>
      <Box className="setting-row">
        <Text className="setting-label">{t("i18n-next13.sketch.transform.rotation")}</Text>
        <Text className="setting-value">{rotDeg}°</Text>
      </Box>
      <FlexRow className="nt-sketch-transform-actions">
        <ToolbarIconButton
          icon={<CheckIcon size="md" />}
          tooltip={t("i18n-next13.sketch.actions.commit")}
          shortcut={["Enter"]}
          tooltipPlacement="bottom"
          onClick={onCommit}
          className="nt-sketch-transform-btn nt-sketch-transform-btn--commit"
        />
        <ToolbarIconButton
          icon={<CloseIcon size="md" />}
          tooltip={t("i18n-next13.sketch.actions.cancel")}
          shortcut={["Esc"]}
          tooltipPlacement="bottom"
          onClick={onCancel}
          className="nt-sketch-transform-btn nt-sketch-transform-btn--cancel"
        />
        <ToolbarIconButton
          icon={<RestartAltIcon size="md" />}
          tooltip={t("i18n-next13.sketch.actions.reset")}
          tooltipPlacement="bottom"
          onClick={onReset}
          className="nt-sketch-transform-btn nt-sketch-transform-btn--reset"
        />
      </FlexRow>
    </>
  );
});

export const NoSettingsMessage = memo(function NoSettingsMessage() {
  const { t } = useTranslation();
  return (
    <Text className="nt-sketch-hint-text">
      {t("i18n-next102.sketch.toolSettings.noSettings")}
    </Text>
  );
});

export const CropSettingsPanel = memo(function CropSettingsPanel({
  hasPendingCrop,
  onApply,
  onCancel
}: {
  hasPendingCrop: boolean;
  onApply: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <Text className="nt-sketch-hint-text">
        {t("i18n-next102.sketch.toolSettings.cropInstructions")}
      </Text>
      <FlexRow className="nt-sketch-transform-actions">
        <ToolbarIconButton
          icon={<CheckIcon size="md" />}
          tooltip={t("i18n-next102.sketch.toolSettings.applyCrop")}
          shortcut={["Enter"]}
          tooltipPlacement="bottom"
          disabled={!hasPendingCrop}
          onClick={onApply}
          className="nt-sketch-transform-btn nt-sketch-transform-btn--commit"
        />
        <ToolbarIconButton
          icon={<CloseIcon size="md" />}
          tooltip={t("i18n-next102.sketch.toolSettings.cancelCropPreview")}
          shortcut={["Esc"]}
          tooltipPlacement="bottom"
          disabled={!hasPendingCrop}
          onClick={onCancel}
          className="nt-sketch-transform-btn nt-sketch-transform-btn--cancel"
        />
      </FlexRow>
    </>
  );
});
