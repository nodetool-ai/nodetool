import React from "react";
import { PlanningUpdate } from "../../stores/ApiTypes";
import { CheckCircleOutlineIcon, AutorenewIcon } from "@nodetool-ai/ui/icons";
import { LoadingSpinner, SPACING } from "../ui_primitives";
import "./PlanningUpdateDisplay.css";

interface PlanningUpdateDisplayProps {
  planningUpdate: PlanningUpdate;
}

const PlanningUpdateDisplay: React.FC<PlanningUpdateDisplayProps> = ({
  planningUpdate
}) => {
  const trimmedContent = planningUpdate?.content?.trim() || "";

  const isComplete =
    planningUpdate.status === "Success" ||
    planningUpdate.phase === "complete";
  const isActive = !isComplete && planningUpdate.status !== "Failed";

  return (
    <div className="planning-item nt-web-planning-update-display-bac8eb-styles">
      <span className="planning-icon">
        {isComplete ? (
          <CheckCircleOutlineIcon />
        ) : isActive ? (
          <LoadingSpinner inline size={14} />
        ) : (
          <AutorenewIcon />
        )}
      </span>
      <span className="planning-name">{planningUpdate.phase}</span>
      {trimmedContent && (
        <span className="planning-message">{trimmedContent}</span>
      )}
    </div>
  );
};

export default React.memo(PlanningUpdateDisplay);
