/**
 * ConnectedToolbar — subscribes to activeTool, select mode, and colors only.
 * Does NOT re-render on document, toolSettings, selection, or viewport changes.
 */
import { memo } from "react";
import SketchToolbar from "../SketchToolbar.js";
import { useSketchStore } from "../state/index.js";
import { useColorIntentRouter } from "../hooks/index.js";
import { SIMPLE_TOOLBAR_TOOL_GROUPS } from "../toolDefinitions.js";

interface ConnectedToolbarProps {
  /** Show only Simple mode's short tool list. */
  simple?: boolean;
}

export const ConnectedToolbar = memo(function ConnectedToolbar({
  simple = false
}: ConnectedToolbarProps) {
  const activeTool = useSketchStore((s) => s.activeTool);
  const selectMode = useSketchStore((s) => s.toolSettings.select.mode);
  const foregroundColor = useSketchStore((s) => s.foregroundColor) || "#ffffff";
  const backgroundColor = useSketchStore((s) => s.backgroundColor) || "#000000";
  const setActiveTool = useSketchStore((s) => s.setActiveTool);
  const setBackgroundColor = useSketchStore((s) => s.setBackgroundColor);
  const swapColors = useSketchStore((s) => s.swapColors);
  const resetColors = useSketchStore((s) => s.resetColors);
  const panelsHidden = useSketchStore((s) => s.panelsHidden);
  const handleFgColorChange = useColorIntentRouter();

  // Tab hides ALL chrome — the left tools column too, not just the right
  // layers panel. Without this gate the toolbar's column would still
  // occupy its width and the canvas wouldn't grow into the freed space.
  if (panelsHidden) {
    return null;
  }

  return (
    <SketchToolbar
      activeTool={activeTool}
      selectMode={selectMode}
      onToolChange={setActiveTool}
      foregroundColor={foregroundColor}
      backgroundColor={backgroundColor}
      onForegroundColorChange={handleFgColorChange}
      onBackgroundColorChange={setBackgroundColor}
      onSwapColors={swapColors}
      onResetColors={resetColors}
      toolGroups={simple ? SIMPLE_TOOLBAR_TOOL_GROUPS : undefined}
    />
  );
});
