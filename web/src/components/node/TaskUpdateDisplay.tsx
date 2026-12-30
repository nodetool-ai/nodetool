import React from "react";
import { useTranslation } from "react-i18next";
import { Text, Box } from "../ui_primitives";
import { TaskUpdate } from "../../stores/ApiTypes";
import StepView from "./StepView";
import "./TaskUpdateDisplay.css";

interface TaskUpdateDisplayProps {
  taskUpdate: TaskUpdate;
}

const getEventDisplayText = (
  t: (key: "i18n-next61.taskUpdate.events.taskCreated" | "i18n-next61.taskUpdate.events.stepStarted" | "i18n-next61.taskUpdate.events.enteredConclusion" | "i18n-next61.taskUpdate.events.maxIterationsReached" | "i18n-next61.taskUpdate.events.maxToolCallsReached" | "i18n-next61.taskUpdate.events.stepCompleted" | "i18n-next61.taskUpdate.events.stepFailed" | "i18n-next61.taskUpdate.events.taskCompleted" | "i18n-next61.taskUpdate.events.taskFailed") => string,
  event: string
): string => {
  switch (event) {
    case "task_created":
      return t("i18n-next61.taskUpdate.events.taskCreated");
    case "step_started":
      return t("i18n-next61.taskUpdate.events.stepStarted");
    case "entered_conclusion_stage":
      return t("i18n-next61.taskUpdate.events.enteredConclusion");
    case "max_iterations_reached":
      return t("i18n-next61.taskUpdate.events.maxIterationsReached");
    case "max_tool_calls_reached":
      return t("i18n-next61.taskUpdate.events.maxToolCallsReached");
    case "step_completed":
      return t("i18n-next61.taskUpdate.events.stepCompleted");
    case "step_failed":
      return t("i18n-next61.taskUpdate.events.stepFailed");
    case "task_completed":
      return t("i18n-next61.taskUpdate.events.taskCompleted");
    case "task_failed":
      return t("i18n-next61.taskUpdate.events.taskFailed");
    default:
      return event.replace(/_/g, " ");
  }
};

const TaskUpdateDisplay: React.FC<TaskUpdateDisplayProps> = ({
  taskUpdate
}) => {
  const { t } = useTranslation();
  const task = taskUpdate.task;
  const currentStep = taskUpdate.step;
  const currentStepInPlan =
    !!currentStep &&
    !!task?.steps &&
    task.steps.some((step) =>
      currentStep.id
        ? step.id === currentStep.id
        : step.instructions === currentStep.instructions
    );
  return (
    <div className="task-update-container noscroll nt-web-task-update-display-9d1a14-styles">
      <div className="task-header">
        <Text className="task-animated-heading">
          {t("i18n-next61.taskUpdate.agentTask")}
        </Text>
        <span className="task-event-badge">
          {getEventDisplayText(t, taskUpdate.event)}
        </span>
      </div>

      {task && (
        <Box className="task-content">
          <Text className="task-title">
            {task.title}
          </Text>
          {task.description && (
            <Text className="task-description">
              {task.description}
            </Text>
          )}
        </Box>
      )}

      {task?.steps && task.steps.length > 0 && (
        <Box className="steps-section">
          <Text className="steps-header">
            {t("i18n-next61.taskUpdate.executionPlan")}
          </Text>
          {task.steps.map((step, idx) => {
            const isCurrent =
              currentStep &&
              (currentStep.id
                ? currentStep.id === step.id
                : currentStep.instructions === step.instructions);
            return (
              <StepView
                key={step.id ?? step.instructions ?? idx}
                step={{
                  ...step,
                  start_time:
                    step.start_time || (isCurrent && !step.completed ? 1 : 0)
                }}
              />
            );
          })}
        </Box>
      )}

      {currentStep && (!task?.steps || !currentStepInPlan) && (
        <Box className="step-wrapper">
          <StepView step={currentStep} />
        </Box>
      )}
    </div>
  );
};

export default React.memo(TaskUpdateDisplay);
