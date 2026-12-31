import React, { memo, useEffect } from "react";
import { useSketchTranslation as useTranslation } from "../i18n.js";
import {
  FlexColumn,
  FlexRow,
  Box,
  Text,
  Divider,
  ToolbarIconButton,
  Popover
} from "@nodetool-ai/ui";
import { SwapHorizIcon, DeselectIcon, RestoreIcon, FormatColorFillIcon, ContentCopyIcon, ContentCutIcon, HighlightAltIcon, CropIcon } from "@nodetool-ai/ui/icons";
import {
  BrushSettings,
  BlurSettings,
  CloneStampSettings,
  EraserSettings,
  FillSettings,
  GradientSettings,
  PencilSettings,
  SelectSettings,
  SegmentSettings,
  SegmentationStatus,
  ShapeSettings,
  SketchTool,
  isShapeTool
} from "./types/index.js";
import type { SamModelInfo } from "./sam/index.js";
import {
  CONTEXT_MENU_TOOL_GROUPS,
  getToolShortcutActionId,
  getToolDefinition,
  type ToolDefinition
} from "./toolDefinitions.js";
import { displayCombo } from "./shortcuts/normalize.js";
import SketchToolIconLabel from "./SketchToolIconLabel.js";
import { ToolSettingsPanel } from "./ToolSettingsPanels.js";

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <Text className="nt-sketch-context-menu__section-label">
      {children}
    </Text>
  );
}

function ColorPreview({ label, color }: { label: string; color: string }) {
  return (
    <FlexColumn align="center" gap={0.4}>
      <Box
        className="nt-sketch-context-menu__color-chip"
        style={{ "--nt-sketch-swatch-color": color } as React.CSSProperties}
      />
      <Text className="nt-sketch-context-menu__color-label">
        {label}
      </Text>
    </FlexColumn>
  );
}

interface SelectionMenuItemProps {
  icon: React.ReactNode;
  label: string;
  shortcut?: string;
  disabled?: boolean;
  onClick: React.MouseEventHandler<HTMLButtonElement>;
  endAdornment?: React.ReactNode;
}

function SelectionMenuItem({
  icon,
  label,
  shortcut,
  disabled,
  onClick,
  endAdornment
}: SelectionMenuItemProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className="nt-sketch-context-menu__item"
    >
      <FlexRow className="nt-sketch-context-menu__item-icon">
        {icon}
      </FlexRow>
      <Text className="nt-sketch-context-menu__item-label">
        {label}
      </Text>
      {shortcut && (
        <Text className="nt-sketch-context-menu__item-shortcut">
          {shortcut}
        </Text>
      )}
      {!shortcut && endAdornment}
    </button>
  );
}

interface ToolGridButtonProps {
  definition: ToolDefinition;
  selected: boolean;
  shortcut: string;
  onClick: () => void;
  onDoubleClick: () => void;
  /** Narrow tiles (slim tools column); keeps labels readable at smaller cell width. */
  compact?: boolean;
}

const ToolGridButton = memo(function ToolGridButton({
  definition,
  selected,
  shortcut,
  onClick,
  onDoubleClick,
  compact = false
}: ToolGridButtonProps) {
  const { Icon } = definition;
  const tileClass = [
    "nt-sketch-tool-tile",
    compact ? "nt-sketch-tool-tile--compact" : "",
    selected ? "nt-sketch-tool-tile--selected" : ""
  ]
    .filter(Boolean)
    .join(" ");
  const iconClass = [
    "nt-sketch-tool-tile__icon",
    compact ? "nt-sketch-tool-tile__icon--compact" : "",
    selected ? "nt-sketch-tool-tile__icon--selected" : ""
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <button
      type="button"
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      aria-label={definition.label}
      className={tileClass}
    >
      <SketchToolIconLabel
        direction="column"
        compact={compact}
        selected={selected}
        shortcut={shortcut || undefined}
        label={definition.label}
        icon={<Icon className={iconClass} />}
      />
    </button>
  );
});

interface SketchCanvasContextMenuProps {
  /** Applied to the menu container (e.g. `sketch-editor__context-menu`). */
  className?: string;
  open: boolean;
  position: { x: number; y: number } | null;
  activeTool: SketchTool;
  brushSettings: BrushSettings;
  pencilSettings: PencilSettings;
  eraserSettings: EraserSettings;
  shapeSettings: ShapeSettings;
  fillSettings: FillSettings;
  blurSettings: BlurSettings;
  gradientSettings: GradientSettings;
  cloneStampSettings: CloneStampSettings;
  foregroundColor: string;
  backgroundColor: string;
  onClose: () => void;
  onToolChange: (tool: SketchTool) => void;
  onBrushSettingsChange: (settings: Partial<BrushSettings>) => void;
  onPencilSettingsChange: (settings: Partial<PencilSettings>) => void;
  onEraserSettingsChange: (settings: Partial<EraserSettings>) => void;
  onShapeSettingsChange: (settings: Partial<ShapeSettings>) => void;
  onFillSettingsChange: (settings: Partial<FillSettings>) => void;
  onBlurSettingsChange: (settings: Partial<BlurSettings>) => void;
  onGradientSettingsChange: (settings: Partial<GradientSettings>) => void;
  onCloneStampSettingsChange: (settings: Partial<CloneStampSettings>) => void;
  selectSettings: SelectSettings;
  hasActiveSelection: boolean;
  adjustBrightness?: number;
  adjustContrast?: number;
  adjustSaturation?: number;
  onSelectSettingsChange: (settings: Partial<SelectSettings>) => void;
  onInvertSelection: () => void;
  onCropCanvasToSelection: () => void;
  onFeatherSelection: () => void;
  onSmoothSelectionBorders: () => void;
  onConvertSelectionToBorder: () => void;
  onDeselectSelection: () => void;
  onReselectSelection: () => void;
  onFillSelectionWithForeground: () => void;
  /**
   * Paint a colored ring of pixels OUTSIDE the selection with the
   * foreground color. Width comes from `selectSettings.borderWidth`.
   * Pairs with Fill for a filled shape with an outer outline.
   */
  onStrokeSelectionWithForeground: () => void;
  onLayerViaCopy: () => void;
  onLayerViaCut: () => void;
  onAdjustBrightnessChange?: (value: number) => void;
  onAdjustContrastChange?: (value: number) => void;
  onAdjustSaturationChange?: (value: number) => void;
  onAdjustApply?: () => void;
  onAdjustCancel?: () => void;
  transformScaleX?: number;
  transformScaleY?: number;
  transformRotation?: number;
  onTransformCommit?: () => void;
  onTransformCancel?: () => void;
  onTransformReset?: () => void;
  segmentSettings?: SegmentSettings;
  onSegmentSettingsChange?: (settings: Partial<SegmentSettings>) => void;
  segmentationStatus?: SegmentationStatus;
  segmentModelInfo?: SamModelInfo | null;
  onRunSegmentation?: () => void;
  onApplySegmentResult?: () => void;
  onDiscardSegmentResult?: () => void;
  onCancelSegmentation?: () => void;
  onClearSegmentPrompts?: () => void;
  onCheckSegmentModel?: () => void;
  onSwapColors: () => void;
}

const TOOL_LABEL_KEYS: Record<SketchTool, string> = {
  move: "i18n-next4.sketch.tool.move",
  transform: "i18n-next4.sketch.tool.transform",
  select: "i18n-next4.sketch.tool.select",
  brush: "i18n-next4.sketch.tool.brush",
  pencil: "i18n-next4.sketch.tool.pencil",
  eraser: "i18n-next4.sketch.tool.eraser",
  fill: "i18n-next4.sketch.tool.fill",
  eyedropper: "i18n-next4.sketch.tool.colorPicker",
  blur: "i18n-next4.sketch.tool.blur",
  clone_stamp: "i18n-next4.sketch.tool.cloneStamp",
  shape: "i18n-next4.sketch.tool.shape",
  gradient: "i18n-next4.sketch.tool.gradient",
  crop: "i18n-next4.sketch.tool.crop",
  adjust: "i18n-next4.sketch.tool.adjust",
  segment: "i18n-next4.sketch.tool.segment"
};

const SketchCanvasContextMenu: React.FC<SketchCanvasContextMenuProps> = ({
  className: paperClassName,
  open,
  position,
  activeTool,
  brushSettings,
  pencilSettings,
  eraserSettings,
  shapeSettings,
  fillSettings,
  blurSettings,
  gradientSettings,
  cloneStampSettings,
  foregroundColor,
  backgroundColor,
  onClose,
  onToolChange,
  onBrushSettingsChange,
  onPencilSettingsChange,
  onEraserSettingsChange,
  onShapeSettingsChange,
  onFillSettingsChange,
  onBlurSettingsChange,
  onGradientSettingsChange,
  onCloneStampSettingsChange,
  selectSettings,
  hasActiveSelection,
  adjustBrightness,
  adjustContrast,
  adjustSaturation,
  onSelectSettingsChange,
  onInvertSelection,
  onCropCanvasToSelection,
  onFeatherSelection,
  onSmoothSelectionBorders,
  onConvertSelectionToBorder,
  onDeselectSelection,
  onReselectSelection,
  onFillSelectionWithForeground,
  onStrokeSelectionWithForeground,
  onLayerViaCopy,
  onLayerViaCut,
  onAdjustBrightnessChange,
  onAdjustContrastChange,
  onAdjustSaturationChange,
  onAdjustApply,
  onAdjustCancel,
  transformScaleX,
  transformScaleY,
  transformRotation,
  onTransformCommit,
  onTransformCancel,
  onTransformReset,
  segmentSettings,
  onSegmentSettingsChange,
  segmentationStatus,
  segmentModelInfo,
  onRunSegmentation,
  onApplySegmentResult,
  onDiscardSegmentResult,
  onCancelSegmentation,
  onClearSegmentPrompts,
  onCheckSegmentModel,
  onSwapColors
}) => {
  const { t } = useTranslation();
  const activeDefinition = getToolDefinition(activeTool);
  const activeShortcutActionId = getToolShortcutActionId(
    activeDefinition.tool,
    selectSettings.mode
  );
  const activeShortcut = activeShortcutActionId
    ? displayCombo(activeShortcutActionId)
    : "";
  const ActiveIcon = activeDefinition.Icon;
  const getToolLabel = (definition: ToolDefinition): string =>
    t(TOOL_LABEL_KEYS[definition.tool]);
  const getToolShortcut = (tool: SketchTool): string => {
    const actionId = getToolShortcutActionId(tool, selectSettings.mode);
    return actionId ? displayCombo(actionId) : "";
  };
  useEffect(() => {
    if (!open) {
      return undefined;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };

    // Not on the dispatcher: capture phase + stopPropagation is load-bearing —
    // this menu must swallow Escape before the editor beneath it (which still
    // listens in capture phase) sees it.
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [open, onClose]);

  const renderColorContext = () => {
    if (isShapeTool(activeTool)) {
      return (
        <FlexRow gap={1}>
          <ColorPreview label={t("i18n-next4.sketch.color.stroke")} color={shapeSettings.strokeColor} />
          <ColorPreview label={t("i18n-next4.sketch.color.fill")} color={shapeSettings.fillColor} />
        </FlexRow>
      );
    }

    if (activeTool === "gradient") {
      return (
        <FlexRow gap={1}>
          <ColorPreview label={t("i18n-next4.sketch.color.start")} color={gradientSettings.startColor} />
          <ColorPreview label={t("i18n-next4.sketch.color.end")} color={gradientSettings.endColor} />
        </FlexRow>
      );
    }

    return (
      <FlexRow gap={1} align="center">
        <ColorPreview label={t("i18n-next4.sketch.color.foregroundShort")} color={foregroundColor} />
        <ColorPreview label={t("i18n-next4.sketch.color.backgroundShort")} color={backgroundColor} />
        <ToolbarIconButton
          icon={<SwapHorizIcon size="md" />}
          onClick={onSwapColors}
          aria-label={t("i18n-next4.sketch.color.swapForegroundBackground")}
          className="nt-sketch-context-menu__swap-btn"
        />
      </FlexRow>
    );
  };

  return (
    <Popover
      open={open}
      onClose={onClose}
      transitionDuration={{ enter: 90, exit: 60 }}
      anchorReference="anchorPosition"
      placement="bottom-left"
      anchorPosition={
        open && position ? { top: position.y, left: position.x } : undefined
      }
      disableRestoreFocus
      className={["sketch-context-menu", "nt-sketch-context-menu", paperClassName]
        .filter(Boolean)
        .join(" ")}
    >
      <FlexColumn
        className="sketch-context-menu__root nt-sketch-context-menu__root"
        gap={1.25}
      >
        <FlexRow
          className="sketch-context-menu__header nt-sketch-context-menu__header"
          align="center"
          gap={1}
        >
          <SketchToolIconLabel
            className="sketch-context-menu__header-tool nt-sketch-context-menu__header-tool"
            direction="row"
            label={getToolLabel(activeDefinition)}
            icon={<ActiveIcon size="lg" />}
          />
          {activeShortcut ? (
            <Box className="sketch-context-menu__header-shortcut nt-sketch-context-menu__header-shortcut">
              {activeShortcut}
            </Box>
          ) : null}
          <Box className="nt-sketch-context-menu__header-spacer" />
          <Divider
            orientation="vertical"
            flexItem
            className="nt-sketch-context-menu__header-divider"
          />
          <FlexRow
            className="sketch-context-menu__header-colors nt-sketch-context-menu__header-colors"
            align="center"
          >
            {renderColorContext()}
          </FlexRow>
        </FlexRow>

        <Box className="sketch-context-menu__body nt-sketch-context-menu__body">
          <FlexColumn
            className="sketch-context-menu__quick nt-sketch-context-menu__quick"
            gap={1.1}
          >
            <Box className="nt-sketch-context-menu__settings-wrap">
              <Box className="nt-sketch-tool-settings-stack">
                <ToolSettingsPanel
                  activeTool={activeTool}
                  brushSettings={brushSettings}
                  pencilSettings={pencilSettings}
                  eraserSettings={eraserSettings}
                  shapeSettings={shapeSettings}
                  fillSettings={fillSettings}
                  blurSettings={blurSettings}
                  gradientSettings={gradientSettings}
                  cloneStampSettings={cloneStampSettings}
                  selectSettings={selectSettings}
                  hasActiveSelection={hasActiveSelection}
                  adjustBrightness={adjustBrightness}
                  adjustContrast={adjustContrast}
                  adjustSaturation={adjustSaturation}
                  onBrushSettingsChange={onBrushSettingsChange}
                  onPencilSettingsChange={onPencilSettingsChange}
                  onEraserSettingsChange={onEraserSettingsChange}
                  onShapeSettingsChange={onShapeSettingsChange}
                  onFillSettingsChange={onFillSettingsChange}
                  onBlurSettingsChange={onBlurSettingsChange}
                  onGradientSettingsChange={onGradientSettingsChange}
                  onCloneStampSettingsChange={onCloneStampSettingsChange}
                  onSelectSettingsChange={onSelectSettingsChange}
                  onInvertSelection={onInvertSelection}
                  onFeatherSelection={onFeatherSelection}
                  onSmoothSelectionBorders={onSmoothSelectionBorders}
                  onConvertSelectionToBorder={onConvertSelectionToBorder}
                  onAdjustBrightnessChange={onAdjustBrightnessChange}
                  onAdjustContrastChange={onAdjustContrastChange}
                  onAdjustSaturationChange={onAdjustSaturationChange}
                  onAdjustApply={onAdjustApply}
                  onAdjustCancel={onAdjustCancel}
                  transformScaleX={transformScaleX}
                  transformScaleY={transformScaleY}
                  transformRotation={transformRotation}
                  onTransformCommit={onTransformCommit}
                  onTransformCancel={onTransformCancel}
                  onTransformReset={onTransformReset}
                  segmentSettings={segmentSettings}
                  onSegmentSettingsChange={onSegmentSettingsChange}
                  segmentationStatus={segmentationStatus}
                  segmentModelInfo={segmentModelInfo}
                  onRunSegmentation={onRunSegmentation}
                  onApplySegmentResult={onApplySegmentResult}
                  onDiscardSegmentResult={onDiscardSegmentResult}
                  onCancelSegmentation={onCancelSegmentation}
                  onClearSegmentPrompts={onClearSegmentPrompts}
                  onCheckSegmentModel={onCheckSegmentModel}
                />
              </Box>
            </Box>

            {activeTool === "select" && (
              <Box className="sketch-context-menu__selection-actions nt-sketch-context-menu__selection-actions">
                <SectionLabel>{t("i18n-next4.sketch.selection")}</SectionLabel>
                <FlexColumn gap={0.3}>
                  <SelectionMenuItem
                    icon={<DeselectIcon size="sm" />}
                    label={t("i18n-next4.sketch.deselect")}
                    shortcut={displayCombo("deselect")}
                    disabled={!hasActiveSelection}
                    onClick={() => { onDeselectSelection(); onClose(); }}
                  />
                  <SelectionMenuItem
                    icon={<RestoreIcon size="sm" />}
                    label={t("i18n-next4.sketch.reselect")}
                    shortcut={displayCombo("reselect")}
                    onClick={() => { onReselectSelection(); onClose(); }}
                  />
                  <SelectionMenuItem
                    icon={<CropIcon size="sm" />}
                    label={t("i18n-next4.sketch.cropToSelection")}
                    disabled={!hasActiveSelection}
                    onClick={() => { onCropCanvasToSelection(); onClose(); }}
                  />
                  <Divider className="nt-sketch-context-menu__divider" />
                  <SelectionMenuItem
                    icon={<ContentCopyIcon size="sm" />}
                    label={t("i18n-next4.sketch.layerViaCopy")}
                    shortcut={displayCombo("layer-via-copy")}
                    disabled={!hasActiveSelection}
                    onClick={() => { onLayerViaCopy(); onClose(); }}
                  />
                  <SelectionMenuItem
                    icon={<ContentCutIcon size="sm" />}
                    label={t("i18n-next4.sketch.layerViaCut")}
                    shortcut={displayCombo("layer-via-cut")}
                    disabled={!hasActiveSelection}
                    onClick={() => { onLayerViaCut(); onClose(); }}
                  />
                  <Divider className="nt-sketch-context-menu__divider" />
                  <SelectionMenuItem
                    icon={<FormatColorFillIcon size="sm" />}
                    label={t("i18n-next4.sketch.color.fill")}
                    disabled={!hasActiveSelection}
                    onClick={() => { onFillSelectionWithForeground(); onClose(); }}
                  />
                  <SelectionMenuItem
                    icon={<HighlightAltIcon size="sm" />}
                    label={t("i18n-next4.sketch.color.stroke")}
                    disabled={!hasActiveSelection}
                    onClick={() => { onStrokeSelectionWithForeground(); onClose(); }}
                  />
                </FlexColumn>
              </Box>
            )}
          </FlexColumn>

          <FlexColumn className="sketch-context-menu__tools-column nt-sketch-context-menu__tools-column">
            <SectionLabel>{t("i18n-next4.sketch.tools")}</SectionLabel>
            <FlexColumn
              gap={0.75}
              className="sketch-context-menu__tools-groups nt-sketch-context-menu__tools-groups"
            >
              {CONTEXT_MENU_TOOL_GROUPS.map((group, groupIndex) => (
                <React.Fragment key={group.map((d) => d.tool).join("-")}>
                  <Box className="sketch-context-menu__tools-grid nt-sketch-context-menu__tools-grid">
                    {group.map((definition) => (
                      <ToolGridButton
                        key={definition.tool}
                        definition={{ ...definition, label: getToolLabel(definition) }}
                        compact
                        selected={definition.tool === activeTool}
                        shortcut={getToolShortcut(definition.tool)}
                        onClick={() => onToolChange(definition.tool)}
                        onDoubleClick={() => {
                          onToolChange(definition.tool);
                          onClose();
                        }}
                      />
                    ))}
                  </Box>
                  {groupIndex < CONTEXT_MENU_TOOL_GROUPS.length - 1 ? (
                    <Divider className="nt-sketch-context-menu__divider" />
                  ) : null}
                </React.Fragment>
              ))}
            </FlexColumn>
          </FlexColumn>
        </Box>
      </FlexColumn>
    </Popover>
  );
};

export default memo(SketchCanvasContextMenu);
