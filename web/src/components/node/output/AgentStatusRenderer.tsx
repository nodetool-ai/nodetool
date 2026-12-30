import React, { memo } from "react";
import { AutoAwesomeIcon as PlanIcon, AssignmentIcon as TaskIcon, BuildIcon as ToolIcon, InfoOutlinedIcon as LogIcon, WarningIcon, ErrorOutlineIcon as ErrorIcon } from "@nodetool-ai/ui/icons";
import { Chunk } from "../../../stores/ApiTypes";
import "./AgentStatusRenderer.css";

type Props = {
  chunk: Chunk;
};

type Kind = "planning" | "task" | "tool_call" | "log";
type Tone = "error" | "warning" | "info" | "success" | "primary" | "neutral";

const toneFor = (kind: Kind, severity: string): Tone => {
  if (severity === "error") return "error";
  if (severity === "warning") return "warning";
  switch (kind) {
    case "planning":
      return "info";
    case "task":
      return "success";
    case "tool_call":
      return "primary";
    case "log":
    default:
      return "neutral";
  }
};

const labelFor = (kind: Kind, meta: Record<string, unknown>): string => {
  switch (kind) {
    case "planning":
      return String(meta.phase ?? "planning");
    case "task":
      return String(meta.event ?? "task");
    case "tool_call":
      return String(meta.name ?? "tool");
    case "log":
    default:
      return "log";
  }
};

const IconFor: React.FC<{ kind: Kind; severity: string }> = ({
  kind,
  severity
}) => {
  if (severity === "error") return <ErrorIcon fontSize="inherit" />;
  if (severity === "warning") return <WarningIcon fontSize="inherit" />;
  switch (kind) {
    case "planning":
      return <PlanIcon fontSize="inherit" />;
    case "task":
      return <TaskIcon fontSize="inherit" />;
    case "tool_call":
      return <ToolIcon fontSize="inherit" />;
    case "log":
    default:
      return <LogIcon fontSize="inherit" />;
  }
};

export const AgentStatusRenderer: React.FC<Props> = memo(({ chunk }) => {
  const meta = chunk.content_metadata ?? {};
  const kind = (meta.kind as Kind) ?? "log";
  const severity = String(meta.severity ?? "info");
  const tone = toneFor(kind, severity);
  const label = labelFor(kind, meta);
  const text = (chunk.content as string) ?? "";

  return (
    <div className="nt-agent-status" data-tone={tone}>
      <span className="nt-agent-status-icon">
        <IconFor kind={kind} severity={severity} />
      </span>
      <span className="nt-agent-status-label">
        {label}
      </span>
      <span className="nt-agent-status-text">
        {text}
      </span>
    </div>
  );
});

AgentStatusRenderer.displayName = "AgentStatusRenderer";
