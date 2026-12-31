import { memo, useCallback, useState } from "react";
import { AddOutlinedIcon as AddIcon, RemoveIcon, PlayArrowIcon } from "@nodetool-ai/ui/icons";
import {
  Caption,
  FlexColumn,
  FlexRow,
  ShortcutHint,
  Text,
  Tooltip
} from "../ui_primitives";
import { EditorButton } from "../editor_ui";
import {
  MAX_RUNS,
  MIN_RUNS,
  useRunSelectedNodes
} from "../../hooks/nodes/useRunSelectedNodes";
import { useSettingsStore } from "../../stores/SettingsStore";
import { useTranslation } from "react-i18next";
import "./RunSelectedNodesSection.css";

const RunSelectedNodesSectionInternal: React.FC = () => {
  const { t } = useTranslation();
  const { runSelectedNodes, isWorkflowRunning, runProgress } =
    useRunSelectedNodes();
  // Instant-update mode runs continuously; don't perpetually disable the run
  // button (you can re-trigger / queue), it would just strobe enabled/disabled.
  const instantUpdate = useSettingsStore(
    (state) => state.settings.instantUpdate
  );
  const [runs, setRuns] = useState(1);

  const clamp = (n: number) => Math.max(MIN_RUNS, Math.min(MAX_RUNS, n));

  const decrement = useCallback(() => setRuns((r) => clamp(r - 1)), []);
  const increment = useCallback(() => setRuns((r) => clamp(r + 1)), []);

  const handleRun = useCallback(() => {
    void runSelectedNodes(runs);
  }, [runSelectedNodes, runs]);

  const inSequence = runProgress !== null && runProgress.total > 1;
  const buttonDisabled = isWorkflowRunning && !instantUpdate;

  return (
    <div className="run-selected-section">
      <FlexRow
        gap={2}
        align="center"
        justify="space-between"
        fullWidth
        className="runs-row"
      >
        <span className="runs-label">{t("screen_properties.inspector.runs")}</span>
        <FlexRow gap={0} align="center" className="stepper-control">
          <EditorButton
            onClick={decrement}
            disabled={runs <= MIN_RUNS || isWorkflowRunning}
            aria-label={t("screen_properties.inspector.decreaseRuns")}
          >
            <RemoveIcon fontSize="small" />
          </EditorButton>
          <Text size="small" className="stepper-value">
            {runs}
          </Text>
          <EditorButton
            onClick={increment}
            disabled={runs >= MAX_RUNS || isWorkflowRunning}
            aria-label={t("screen_properties.inspector.increaseRuns")}
          >
            <AddIcon fontSize="small" />
          </EditorButton>
        </FlexRow>
      </FlexRow>
      <FlexColumn gap={0.5}>
        <Tooltip
          placement="top"
          title={
            <FlexRow gap={1} align="center">
              <span>{t("screen_properties.inspector.runSelectedNodes")}</span>
              <ShortcutHint shortcut={["⌘", "Enter"]} />
            </FlexRow>
          }
        >
          <EditorButton
            className="run-button"
            density="normal"
            onClick={handleRun}
            disabled={buttonDisabled}
            aria-label={t("screen_properties.inspector.runSelectedNodes")}
          >
            <PlayArrowIcon className="play-icon" />
            <span className="run-label">{t("screen_properties.inspector.runSelected")}</span>
          </EditorButton>
        </Tooltip>
        {inSequence && runProgress !== null ? (
          <Caption size="smaller" color="muted">
            {`Run ${runProgress.current}/${runProgress.total}`}
          </Caption>
        ) : null}
      </FlexColumn>
    </div>
  );
};

export const RunSelectedNodesSection = memo(RunSelectedNodesSectionInternal);
RunSelectedNodesSection.displayName = "RunSelectedNodesSection";

export default RunSelectedNodesSection;
