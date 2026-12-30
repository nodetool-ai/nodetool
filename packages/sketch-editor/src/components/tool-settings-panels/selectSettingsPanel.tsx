import { memo, useRef, useState } from "react";
import { useSketchTranslation as useTranslation } from "../../i18n.js";

import { SketchModeToggle, SketchModeOption } from "./SketchModeToggle.js";
import { AutoAwesomeOutlinedIcon, CropIcon, GestureOutlinedIcon, PentagonOutlinedIcon, RadioButtonUncheckedIcon, RectangleOutlinedIcon, TuneIcon, OpacityIcon, BorderStyleIcon } from "@nodetool-ai/ui/icons";
import { SelectSettings, SelectToolMode } from "../types/index.js";
import {
  EditorButton,
  FlexRow,
  Text,
  ToolbarDivider,
  ToolbarIconButton,
  Tooltip,
  Box,
  Slider
} from "@nodetool-ai/ui";
import { RefineSelectionPopover } from "./refine-selection/index.js";
import { useSketchStore } from "../state/index.js";

interface SelectSettingsPanelProps {
  settings: SelectSettings;
  onChange: (settings: Partial<SelectSettings>) => void;
  hasActiveSelection: boolean;
  onInvertSelection: () => void;
  onCropCanvasToSelection?: () => void;
  onFeatherSelection: () => void;
  onSmoothSelectionBorders: () => void;
  onConvertSelectionToBorder: () => void;
}

export const SelectSettingsPanel = memo(function SelectSettingsPanel({
  settings,
  onChange,
  hasActiveSelection,
  onInvertSelection,
  onCropCanvasToSelection,
  onFeatherSelection,
  onSmoothSelectionBorders,
  onConvertSelectionToBorder
}: SelectSettingsPanelProps) {
  const { t } = useTranslation();
  const refineAnchorRef = useRef<HTMLButtonElement | null>(null);
  const [refineOpen, setRefineOpen] = useState(false);
  const selectionPreviewMode = useSketchStore((s) => s.selectionPreviewMode);
  const setSelectionPreviewMode = useSketchStore(
    (s) => s.setSelectionPreviewMode
  );
  const showAsMask = selectionPreviewMode === "mask";

  return (
    <>
      <SketchModeToggle
        value={settings.mode}
        onChange={(_e, v: SelectToolMode | null) => {
          if (v != null) {
            onChange({ mode: v });
          }
        }}
      >
        <SketchModeOption
          value="rectangle"
          variant="icon"
          aria-label={t("i18n-cont-sketch-tools-08.selection.rectangularMarquee")}
          title={t("i18n-cont-sketch-tools-08.selection.rectangularMarquee")}
        >
          <RectangleOutlinedIcon fontSize="inherit" />
        </SketchModeOption>
        <SketchModeOption
          value="ellipse"
          variant="icon"
          aria-label={t("i18n-cont-sketch-tools-08.selection.ellipticalMarquee")}
          title={t("i18n-cont-sketch-tools-08.selection.ellipticalMarquee")}
        >
          <RadioButtonUncheckedIcon fontSize="inherit" />
        </SketchModeOption>
        <SketchModeOption
          value="lasso"
          variant="icon"
          aria-label={t("i18n-cont-sketch-tools-08.selection.freehandLasso")}
          title={t("i18n-cont-sketch-tools-08.selection.freehandLassoTooltip")}
        >
          <GestureOutlinedIcon fontSize="inherit" />
        </SketchModeOption>
        <SketchModeOption
          value="lasso_polygon"
          variant="icon"
          aria-label={t("i18n-cont-sketch-tools-08.selection.polygonSelection")}
          title={t("i18n-cont-sketch-tools-08.selection.polygon")}
        >
          <PentagonOutlinedIcon fontSize="inherit" />
        </SketchModeOption>
        <SketchModeOption
          value="magic_wand"
          variant="icon"
          aria-label={t("i18n-cont-sketch-tools-08.selection.magicWand")}
          title={t("i18n-cont-sketch-tools-08.selection.magicWandTooltip")}
        >
          <AutoAwesomeOutlinedIcon fontSize="inherit" />
        </SketchModeOption>
      </SketchModeToggle>

      {settings.mode === "magic_wand" ? (
        <>
          <Box className="setting-row">
            <Text className="setting-label">{t("i18n-cont-sketch-tools-08.selection.toleranceAbbreviation")}</Text>
            <Slider
              size="small"
              min={0}
              max={255}
              value={settings.magicWandTolerance}
              onChange={(_, v) => onChange({ magicWandTolerance: v as number })}
            />
            <Text className="setting-value">{settings.magicWandTolerance}</Text>
          </Box>
          <SketchModeToggle
            exclusive={false}
            value={[
              ...(settings.contiguous ? ["contiguous"] : []),
              ...(settings.sampleAllLayers ? ["allLayers"] : [])
            ]}
            onChange={(_, vals: string[]) => {
              onChange({
                contiguous: vals.includes("contiguous"),
                sampleAllLayers: vals.includes("allLayers")
              });
            }}
            className="nt-sketch-mode-toggle--wrap"
          >
            <SketchModeOption value="contiguous">{t("i18n-cont-sketch-tools-08.selection.contiguous")}</SketchModeOption>
            <SketchModeOption value="allLayers">{t("i18n-cont-sketch-tools-08.selection.allLayers")}</SketchModeOption>
          </SketchModeToggle>
        </>
      ) : null}

      <FlexRow
        align="center"
        wrap
        gap={0.5}
        fullWidth
        className="nt-sketch-select-actions-row"
      >
        <FlexRow
          align="center"
          wrap
          gap={1}
          className="nt-sketch-select-actions-main"
        >
          <EditorButton
            variant="text"
            color="inherit"
            onClick={onInvertSelection}
            className="nt-sketch-action-btn nt-sketch-select-invert-btn"
          >
            {t("i18n-cont-sketch-tools-08.selection.invert")}
          </EditorButton>
          <Tooltip title={t("i18n-cont-sketch-tools-08.selection.refineSelectionTooltip")}>
            <span>
              <EditorButton
                ref={refineAnchorRef}
                variant="text"
                color="inherit"
                disabled={!hasActiveSelection}
                onClick={() => setRefineOpen(true)}
                startIcon={<TuneIcon />}
                className="nt-sketch-action-btn nt-sketch-select-refine-btn"
              >
                {t("i18n-cont-sketch-tools-08.selection.refine")}
              </EditorButton>
            </span>
          </Tooltip>
          <Tooltip
            title={
              showAsMask
                ? t("i18n-cont-sketch-tools-08.selection.redOverlayTooltip")
                : t("i18n-cont-sketch-tools-08.selection.marchingAntsTooltip")
            }
          >
            <span>
              <ToolbarIconButton
                onClick={() =>
                  setSelectionPreviewMode(showAsMask ? "ants" : "mask")
                }
                aria-label={
                  showAsMask
                    ? t("i18n-cont-sketch-tools-08.selection.switchToMarchingAnts")
                    : t("i18n-cont-sketch-tools-08.selection.switchToMaskOverlay")
                }
                className={
                  showAsMask
                    ? "nt-sketch-select-preview-btn nt-sketch-select-preview-btn--mask"
                    : "nt-sketch-select-preview-btn"
                }
              >
                {showAsMask ? (
                  <OpacityIcon size="sm" />
                ) : (
                  <BorderStyleIcon size="sm" />
                )}
              </ToolbarIconButton>
            </span>
          </Tooltip>
        </FlexRow>
        {onCropCanvasToSelection ? (
          <FlexRow
            align="center"
            gap={1}
            className="nt-sketch-select-crop-group"
          >
            <ToolbarDivider />
            <Tooltip title={t("i18n-cont-sketch-tools-08.selection.cropCanvasToSelection")}>
              <span>
                <ToolbarIconButton
                  disabled={!hasActiveSelection}
                  onClick={onCropCanvasToSelection}
                  aria-label={t("i18n-cont-sketch-tools-08.selection.cropCanvasToSelection")}
                  className="nt-sketch-select-crop-btn"
                >
                  <CropIcon size="md" />
                </ToolbarIconButton>
              </span>
            </Tooltip>
          </FlexRow>
        ) : null}
      </FlexRow>

      <RefineSelectionPopover
        open={refineOpen}
        anchorEl={refineAnchorRef.current}
        onClose={() => setRefineOpen(false)}
        settings={settings}
        onChange={onChange}
        onFeatherSelection={onFeatherSelection}
        onSmoothSelectionBorders={onSmoothSelectionBorders}
        onConvertSelectionToBorder={onConvertSelectionToBorder}
      />
    </>
  );
});
