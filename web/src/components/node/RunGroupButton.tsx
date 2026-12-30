import { ToolbarIconButton } from "../ui_primitives";
import { PlayArrowIcon as PlayArrow } from "@nodetool-ai/ui/icons";
import { memo, useCallback } from "react";
import { useTranslation } from "react-i18next";
import "./RunGroupButton.css";

interface RunGroupButtonProps {
  isWorkflowRunning: boolean;
  state: string; // "connecting", "connected", "running", or other
  onClick: () => void;
}

const RunGroupButton: React.FC<RunGroupButtonProps> = ({
  isWorkflowRunning,
  state,
  onClick
}) => {
  const { t } = useTranslation();
  const isRunning = state === "running";
  const handleClick = useCallback(() => {
    if (!isWorkflowRunning) {
      onClick();
    }
  }, [isWorkflowRunning, onClick]);

  const label = isWorkflowRunning
    ? t("i18n-next36.nodeEditor.runGroup.groupRunning")
    : t("i18n-next36.nodeEditor.runGroup.runGroup");

  // ToolbarIconButton renders its own tooltip; wrapping it in another one
  // makes MUI warn about a `title` on the child of a Tooltip.
  return (
    <ToolbarIconButton
      tooltip={label}
      aria-label={label}
      size="small"
      tabIndex={-1}
     
      className={`run-button ${isWorkflowRunning ? "disabled" : ""} nt-web-run-group-button-90ab20-styles`}
      onClick={handleClick}
      loading={isRunning}
    >
      <PlayArrow />
    </ToolbarIconButton>
  );
};

export default memo(RunGroupButton);
