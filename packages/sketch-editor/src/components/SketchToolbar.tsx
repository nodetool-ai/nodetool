/**
 * SketchToolbar
 *
 * Narrow vertical icon toolbar for tool selection only.
 * Tools are arranged in a single vertical column, with a hairline between groups.
 * Color controls (compact overlapping FG/BG swatch) live below the tools.
 */

import React, { memo, useCallback } from "react";
import { useSketchTranslation as useTranslation } from "../i18n.js";
import type { TFunction } from "i18next";

import {
  Divider,
  FlexColumn,
  Tooltip,
  ToggleButtonGroup,
  ToggleButton,
  SPACING,
  getSpacingPx,
  ICON_SIZE
} from "@nodetool-ai/ui";
import "../styles.css";
import type { SelectToolMode, SketchTool } from "./types/index.js";
import {
  getToolShortcutActionId,
  TOOLBAR_TOOL_GROUPS,
  type ToolDefinition
} from "./toolDefinitions.js";
import { displayCombo } from "./shortcuts/normalize.js";
import ColorSwatchPair from "./ColorSwatchPair.js";

function renderToolButton(
  def: ToolDefinition,
  selectMode: SelectToolMode,
  translate: TFunction<"sketch-editor">
) {
  const { tool, label, Icon } = def;
  const translatedLabel = translate(`i18n-next52.sketch.tools.${tool}`, { label });
  const actionId = getToolShortcutActionId(tool, selectMode);
  const shortcut = actionId ? displayCombo(actionId) : "";
  const tooltipText = shortcut ? `${translatedLabel} (${shortcut})` : translatedLabel;
  const tooltip =
    tool === "clone_stamp"
      ? translate("i18n-next52.sketch.toolBar.cloneSource", { label: tooltipText })
      : tooltipText;

  return (
    <ToggleButton key={tool} value={tool} aria-label={translatedLabel}>
      <Tooltip
        title={tooltip}
        placement="right"
      >
        <Icon sx={{ fontSize: ICON_SIZE.md }} />
      </Tooltip>
    </ToggleButton>
  );
}

interface SketchToolbarProps {
  activeTool: SketchTool;
  selectMode: SelectToolMode;
  onToolChange: (tool: SketchTool) => void;
  foregroundColor: string;
  backgroundColor: string;
  onForegroundColorChange: (color: string) => void;
  onBackgroundColorChange: (color: string) => void;
  onSwapColors: () => void;
  onResetColors: () => void;
  /** The tool groups to show. Default: every tool. */
  toolGroups?: readonly ToolDefinition[][];
}

const SketchToolbar: React.FC<SketchToolbarProps> = ({
  activeTool,
  selectMode,
  onToolChange,
  foregroundColor,
  backgroundColor,
  onForegroundColorChange,
  onBackgroundColorChange,
  onSwapColors,
  onResetColors,
  toolGroups = TOOLBAR_TOOL_GROUPS
}) => {
  const { t } = useTranslation();

  const handleToolChange = useCallback(
    (_: React.MouseEvent<HTMLElement>, value: string | null) => {
      if (value) {
        onToolChange(value as SketchTool);
      }
    },
    [onToolChange]
  );

  return (
    <FlexColumn className="sketch-toolbar nt-sketch-toolbar">
      <FlexColumn className="tool-sections">
        {toolGroups.map((group) => (
          <FlexColumn
            key={group.map((def) => def.tool).join("-")}
            className="tool-section"
          >
            <ToggleButtonGroup
              value={activeTool}
              exclusive
              onChange={handleToolChange}
              size="small"
              className="tool-group"
            >
              {group.map((definition) =>
                renderToolButton(definition, selectMode, t)
              )}
            </ToggleButtonGroup>
          </FlexColumn>
        ))}
      </FlexColumn>

      <Divider flexItem />

      {/* ── Colors ── */}
      <FlexColumn sx={{ px: getSpacingPx(SPACING.micro) }}>
        <ColorSwatchPair
          foregroundColor={foregroundColor}
          backgroundColor={backgroundColor}
          onForegroundColorChange={onForegroundColorChange}
          onBackgroundColorChange={onBackgroundColorChange}
          onSwapColors={onSwapColors}
          onResetColors={onResetColors}
        />
      </FlexColumn>
    </FlexColumn>
  );
};

export default memo(SketchToolbar);
