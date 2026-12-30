import React, { memo } from "react";
import { Text, LoadingSpinner, Surface, FlexRow } from "../ui_primitives";
import { CheckCircleRoundedIcon, RadioButtonUncheckedRoundedIcon } from "@nodetool-ai/ui/icons";
import { Step } from "../../stores/ApiTypes";
import "./StepView.css";

interface StepViewProps {
  step: Step;
}

const StepView: React.FC<StepViewProps> = memo(({ step }) => {
  // Simple heuristic for running state: has start time but not completed
  const isRunning = (step.start_time ?? 0) > 0 && !step.completed;

  return (
    <div className="nt-web-step-view-821217-styles">
      <Surface
        className={`step-item ${isRunning ? "running" : ""} ${step.completed ? "completed" : ""}`}
      >
        <div className="step-content">
          <FlexRow
            align="center"
            justify="center"
            className="nt-web-step-view-821217-sx-1"
          >
            {isRunning ? (
              <LoadingSpinner size="small" className="step-running-spinner" />
            ) : step.completed ? (
              <CheckCircleRoundedIcon className="step-status-icon step-completed-icon" />
            ) : (
              <RadioButtonUncheckedRoundedIcon className="step-status-icon" />
            )}
          </FlexRow>
          <Text
            className={`step-text ${
              step.completed
                ? "completed"
                : isRunning
                ? "shine-effect"
                : ""
            }`}
          >
            {step.instructions}
          </Text>
        </div>
      </Surface>
    </div>
  );
});

StepView.displayName = "StepView";

export default StepView;
