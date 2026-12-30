import React, { memo } from "react";
import { useTranslation } from "react-i18next";
import { Text, Card, ListGroup } from "../ui_primitives";
import { Task } from "../../stores/ApiTypes";
import StepView from "./StepView";
import "./TaskView.css";

interface TaskViewProps {
  task: Task;
}

const TaskView: React.FC<TaskViewProps> = memo(({ task }) => {
  const { t } = useTranslation();
  return (
    <div className="noscroll nt-web-task-view-19a67e-styles">
      <Card className="task-container" variant="elevated" elevation={1}>
        <Text size="normal" weight={600} className="task-title">
          {t("i18n-next61.taskView.taskTitle", { title: task.title })}
        </Text>
        {task.description && (
          <Text size="small" className="task-description">
            {task.description}
          </Text>
        )}
        {task.steps && task.steps.length > 0 && (
          <>
            <ListGroup flush>
              {task.steps?.map((step) => (
                <StepView key={step.id} step={step} />
              ))}
            </ListGroup>
          </>
        )}
      </Card>
    </div>
  );
});

TaskView.displayName = "TaskView";

export default TaskView;
