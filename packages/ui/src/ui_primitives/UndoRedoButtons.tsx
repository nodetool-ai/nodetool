import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { RedoIcon, UndoIcon } from "../icons.js";
import { cn } from "../editor_ui/editorUtils.js";
import { ToolbarIconButton } from "./ToolbarIconButton.js";
import { ToolbarDivider } from "./Toolbar.js";

export interface UndoRedoButtonsProps {
  /** Whether undo is available */
  canUndo: boolean;
  /** Whether redo is available */
  canRedo: boolean;
  /** Undo callback */
  onUndo: () => void;
  /** Redo callback */
  onRedo: () => void;
  /** Size variant */
  size?: "small" | "medium" | "large";
  /** Whether to show divider between buttons */
  showDivider?: boolean;
  /** Undo tooltip */
  undoTooltip?: string;
  /** Redo tooltip */
  redoTooltip?: string;
  /** Layout direction */
  direction?: "horizontal" | "vertical";
  /** Additional className */
  className?: string;
}

/** The history pair every editor toolbar starts with: two `ToolbarIconButton`s. */
const UndoRedoButtonsInternal: React.FC<UndoRedoButtonsProps> = ({
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  size = "small",
  showDivider = false,
  undoTooltip,
  redoTooltip,
  direction = "horizontal",
  className
}) => {
  const { t } = useTranslation();
  const resolvedUndoTooltip =
    undoTooltip ?? t("i18n-next95.undoRedoButtons.undoTooltip");
  const resolvedRedoTooltip =
    redoTooltip ?? t("i18n-next95.undoRedoButtons.redoTooltip");

  return (
    <div
      className={cn(
        "nt-undo-redo-buttons",
        `nt-undo-redo-buttons--${direction}`,
        "undo-redo-buttons nodrag",
        direction,
        className
      )}
    >
      <ToolbarIconButton
        className="undo-redo-button"
        icon={<UndoIcon />}
        tooltip={resolvedUndoTooltip}
        size={size}
        onClick={onUndo}
        disabled={!canUndo}
      />
      {showDivider && direction === "horizontal" && <ToolbarDivider />}
      <ToolbarIconButton
        className="undo-redo-button"
        icon={<RedoIcon />}
        tooltip={resolvedRedoTooltip}
        size={size}
        onClick={onRedo}
        disabled={!canRedo}
      />
    </div>
  );
};

export const UndoRedoButtons = memo(UndoRedoButtonsInternal);
export default UndoRedoButtons;
