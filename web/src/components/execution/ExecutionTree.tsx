import { useTranslation } from "react-i18next";
/**
 * ExecutionTree — Agent plan/execution timeline.
 *
 * Renders the agent task/step hierarchy as a vertical status timeline:
 * a plan header with progress bar and per-status dot counts, then one
 * timeline node per task (check / spinner / waiting circle / failed) joined
 * by status-colored connector lines, with the task's steps nested inside.
 */

import React, { memo, useMemo, useState, useCallback } from "react";
import { CheckRoundedIcon, CloseOutlinedIcon, ExpandMoreIcon, AccessTimeRoundedIcon } from "@nodetool-ai/ui/icons";
import {
  Box,
  CodeBlock,
  FlexColumn,
  FlexRow,
  LoadingSpinner,
  ProgressBar,
  StatusDot
} from "../ui_primitives";
import type {
  ExecutionTreeState,
  TaskState,
  StepState,
  StepToolCallEntry,
  PlanningEntry
} from "../../hooks/useExecutionTreeState";
import { formatJavaScriptForDisplay } from "../../utils/formatJavaScript";
import { isString } from "../../utils/typePredicates";
import "./ExecutionTree.css";

type NodeStatus = "waiting" | "running" | "completed" | "failed";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatDuration(seconds: number | undefined, locale: string): string {
  if (seconds === undefined) return "";
  const decimal = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const integer = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const paddedInteger = new Intl.NumberFormat(locale, { minimumIntegerDigits: 2, maximumFractionDigits: 0, useGrouping: false });
  if (seconds < 0.1) return `<${decimal.format(0.1)}s`;
  if (seconds < 60) return `${decimal.format(seconds)}s`;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${integer.format(mins)}m${paddedInteger.format(secs)}s`;
}

function truncateOutput(output: string, maxLines: number = 2): string {
  if (!output) return "";
  const lines = output.trim().split("\n");
  const truncated = lines.slice(-maxLines);
  let result = truncated.join("\n").slice(0, 120);
  if (lines.length > maxLines) result = "..." + result;
  return result;
}

function stringifyResult(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (isString(v)) return v;
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

const StatusBadge: React.FC<{ status: NodeStatus }> = memo(({ status }) => (
  <div className={`tl-badge ${status}`} aria-hidden>
    {status === "completed" && <CheckRoundedIcon />}
    {status === "failed" && <CloseOutlinedIcon />}
    {status === "running" && <LoadingSpinner inline size={14} color="inherit" />}
  </div>
));

StatusBadge.displayName = "StatusBadge";

// ---------------------------------------------------------------------------
// Step inspector
// ---------------------------------------------------------------------------

// Split out so the args serialization survives a re-render: the inspector
// rebuilds on every execution event, and a step's args can be large.
const StepToolCallRow: React.FC<{ call: StepToolCallEntry }> = memo(({ call }) => {
  const { t } = useTranslation();
  const args = call.args;
  const codeArg = useMemo(
    () =>
      call.name === "execute_code" && isString(args?.["code"])
        ? formatJavaScriptForDisplay(args["code"])
        : null,
    [call.name, args]
  );
  const argsText = useMemo(
    () =>
      codeArg === null && Object.keys(args ?? {}).length > 0
        ? JSON.stringify(args, null, 2)
        : null,
    [args, codeArg]
  );

  return (
    <div className="tl-inspector-tool">
      <span className="tl-inspector-body">
        <strong>{call.name || t("screen_editor.tool")}</strong>
        {call.message ? `  ${call.message}` : ""}
      </span>
      {/* A CodeAct action's one argument is a JavaScript program — show the
          program, not its JSON-escaped string. */}
      {codeArg !== null ? (
        <CodeBlock>{codeArg}</CodeBlock>
      ) : argsText !== null ? (
        <CodeBlock>{argsText}</CodeBlock>
      ) : null}
    </div>
  );
});

StepToolCallRow.displayName = "StepToolCallRow";

const StepInspector: React.FC<{ step: StepState }> = memo(({ step }) => {
  const { t, i18n } = useTranslation();
  const resultText = useMemo(() => stringifyResult(step.rawResult), [step.rawResult]);

  return (
    <div className="tl-inspector">
      {step.instructions ? (
        <div className="tl-inspector-section">
          <span className="tl-inspector-label">{t("screen_editor.instructions")}</span>
          <span className="tl-inspector-body">{step.instructions}</span>
        </div>
      ) : null}

      {step.duration !== undefined ? (
        <div className="tl-inspector-section">
          <span className="tl-inspector-label">{t("screen_editor.duration")}</span>
          <span className="tl-inspector-body">
            {formatDuration(step.duration, i18n.language)}
          </span>
        </div>
      ) : null}

      {step.toolCalls.length > 0 ? (
        <div className="tl-inspector-section">
          <span className="tl-inspector-label">
            {t("screen_editor.toolCalls", { count: step.toolCalls.length })}
          </span>
          {step.toolCalls.map((call: StepToolCallEntry, i: number) => (
            <StepToolCallRow key={call.id ?? `${call.name}-${i}`} call={call} />
          ))}
        </div>
      ) : null}

      {resultText ? (
        <div className="tl-inspector-section">
          <span className="tl-inspector-label">{t("screen_editor.result")}</span>
          <CodeBlock>{resultText}</CodeBlock>
        </div>
      ) : null}

      {step.error ? (
        <div className="tl-inspector-section">
          <span className="tl-inspector-label tl-inspector-error">{t("screen_editor.error")}</span>
          <CodeBlock tone="error">{step.error}</CodeBlock>
        </div>
      ) : null}
    </div>
  );
});

StepInspector.displayName = "StepInspector";

// ---------------------------------------------------------------------------
// Step node
// ---------------------------------------------------------------------------

const StepNode: React.FC<{
  step: StepState;
  isLast: boolean;
}> = memo(({ step, isLast }) => {
  const { t, i18n } = useTranslation();
  const [expanded, setExpanded] = useState(false);

  const displayName = step.toolName
    ? step.toolArgs
      ? `${step.toolName}(${step.toolArgs.slice(0, 50)})`
      : step.toolName
    : step.name.slice(0, 80);

  const outputPreview = truncateOutput(step.output);
  const errorText = step.error != null ? step.error : "";
  const errorPreview = errorText.slice(0, 120);

  const hasInspector =
    !!step.instructions ||
    step.toolCalls.length > 0 ||
    !!step.rawResult ||
    !!step.error;

  const handleToggle = useCallback(() => {
    if (hasInspector) setExpanded((v) => !v);
  }, [hasInspector]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (hasInspector && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        setExpanded((v) => !v);
      }
    },
    [hasInspector]
  );

  return (
    <div className={`tl-item${isLast ? " last" : ""}`}>
      <div className="tl-rail">
        <StatusBadge status={step.status} />
        {!isLast && <div className={`tl-connector ${step.status}`} aria-hidden />}
      </div>
      <div className="tl-content">
        <div className="tl-row">
          <FlexRow
            className={`tl-row-main${hasInspector ? " clickable" : ""}`}
            align="center"
            gap={1}
            role={hasInspector ? "button" : undefined}
            tabIndex={hasInspector ? 0 : undefined}
            aria-expanded={hasInspector ? expanded : undefined}
            onClick={hasInspector ? handleToggle : undefined}
            onKeyDown={hasInspector ? handleKeyDown : undefined}
          >
            <span className={`tl-name ${step.status}`}>{displayName}</span>
          </FlexRow>
          {step.status === "running" ? (
            <span className="tl-meta running">
              <StatusDot tone="info" pulse />
              {t("screen_editor.inProgress")}
            </span>
          ) : step.duration !== undefined ? (
            <span className="tl-meta">
              <AccessTimeRoundedIcon aria-hidden />
              {formatDuration(step.duration, i18n.language)}
            </span>
          ) : null}
        </div>
        {outputPreview && !expanded ? (
          <div className="tl-detail">{outputPreview}</div>
        ) : null}
        {errorPreview && !expanded ? (
          <div className="tl-detail error">{errorPreview}</div>
        ) : null}
        {expanded && hasInspector ? <StepInspector step={step} /> : null}
      </div>
    </div>
  );
});

StepNode.displayName = "StepNode";

// ---------------------------------------------------------------------------
// Task node
// ---------------------------------------------------------------------------

const TaskNode: React.FC<{
  task: TaskState;
  isLast: boolean;
  onToggleTask: (taskId: string) => void;
}> = memo(({ task, isLast, onToggleTask }) => {
  const { t, i18n } = useTranslation();
  const stepCount = task.steps.length;
  const completedSteps = task.steps.filter(
    (s) => s.status === "completed"
  ).length;
  const duration =
    task.duration !== undefined ? formatDuration(task.duration, i18n.language) : "";
  const hasSteps = stepCount > 0;

  const onToggle = useCallback(() => {
    onToggleTask(task.id);
  }, [onToggleTask, task.id]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onToggle();
      }
    },
    [onToggle]
  );

  return (
    <div className={`tl-item${isLast ? " last" : ""}`}>
      <div className="tl-rail">
        <StatusBadge status={task.status} />
        {!isLast && <div className={`tl-connector ${task.status}`} aria-hidden />}
      </div>
      <div className="tl-content">
        <div className="tl-row">
          <FlexRow
            className={`tl-row-main${hasSteps ? " clickable" : ""}`}
            align="center"
            gap={1}
            role={hasSteps ? "button" : undefined}
            tabIndex={hasSteps ? 0 : undefined}
            aria-expanded={hasSteps ? task.expanded : undefined}
            onClick={hasSteps ? onToggle : undefined}
            onKeyDown={hasSteps ? handleKeyDown : undefined}
          >
            <span className={`tl-name ${task.status}`}>{task.name}</span>
            {hasSteps && (
              <ExpandMoreIcon
                className={`tl-chevron${task.expanded ? "" : " collapsed"}`}
                aria-hidden
              />
            )}
          </FlexRow>
          {task.status === "running" ? (
            <span className="tl-meta running">
              <StatusDot tone="info" pulse />
              {t("screen_editor.inProgress")}
            </span>
          ) : task.status === "waiting" ? (
            <span className="tl-meta waiting">{t("screen_editor.waiting")}</span>
          ) : (
            <span className="tl-meta">
              {duration && (
                <>
                  <AccessTimeRoundedIcon aria-hidden />
                  {duration}
                </>
              )}
              {hasSteps
                ? t("screen_editor.stepsProgress", {
                    completed: completedSteps,
                    count: stepCount
                  })
                : null}
            </span>
          )}
        </div>
        {task.expanded && hasSteps ? (
          <div className="tl-children">
            {task.steps.map((step, i) => (
              <StepNode
                key={step.id}
                step={step}
                isLast={i === task.steps.length - 1}
              />
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
});

TaskNode.displayName = "TaskNode";

// ---------------------------------------------------------------------------
// Planning log
// ---------------------------------------------------------------------------

const PlanningLog: React.FC<{
  entries: PlanningEntry[];
  isActive: boolean;
}> = memo(({ entries, isActive }) => {
  const { t } = useTranslation();
  if (entries.length === 0) {
    if (isActive) {
      return (
        <div className="planning-log">
          <div className="tl-item last">
            <div className="tl-rail">
              <StatusBadge status="running" />
            </div>
            <div className="tl-content">
              <div className="tl-row">
                <span className="planning-phase">{t("screen_editor.planning")}</span>
                <span className="tl-meta running">
              <StatusDot tone="info" pulse />
              {t("screen_editor.inProgress")}
            </span>
              </div>
            </div>
          </div>
        </div>
      );
    }
    return null;
  }

  return (
    <div className="planning-log">
      {entries.map((entry, i) => {
        const isLast = i === entries.length - 1;
        const isRunning = isLast && isActive;
        const status: NodeStatus =
          entry.status === "failed"
            ? "failed"
            : isRunning
              ? "running"
              : "completed";

        return (
          <div
            key={`${entry.phase}-${i}`}
            className={`tl-item${isLast ? " last" : ""}`}
          >
            <div className="tl-rail">
              <StatusBadge status={status} />
              {!isLast && <div className={`tl-connector ${status}`} aria-hidden />}
            </div>
            <div className="tl-content">
              <div className="tl-row">
                <span className="planning-phase">{entry.phase}</span>
                {isRunning && <span className="tl-meta running">
              <StatusDot tone="info" pulse />
              {t("screen_editor.inProgress")}
            </span>}
              </div>
              {entry.content ? (
                <div className="planning-content">{entry.content}</div>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
});

PlanningLog.displayName = "PlanningLog";

// ---------------------------------------------------------------------------
// Main tree
// ---------------------------------------------------------------------------

interface ExecutionTreeProps {
  state: ExecutionTreeState;
  onToggleTask: (taskId: string) => void;
}

const ExecutionTree: React.FC<ExecutionTreeProps> = ({ state, onToggleTask }) => {
  const { t } = useTranslation();

  const counts = useMemo(() => {
    const c = { completed: 0, running: 0, waiting: 0, failed: 0 };
    for (const t of state.tasks) c[t.status] += 1;
    return c;
  }, [state.tasks]);

  if (state.phase === "idle") return null;

  const hasTasks = state.tasks.length > 0;
  const total = state.tasks.length;
  const progressPct = total > 0 ? (counts.completed / total) * 100 : 0;

  return (
    <div className="nt-execution-tree">
      {/* Planning trace is a live indicator — only keep it on screen while
          planning is still running. Once planning is complete, the plan
          timeline below is the durable representation. */}
      {state.phase === "planning" && (
        <PlanningLog entries={state.planningLog} isActive={true} />
      )}
      {hasTasks && (
        <div className="plan-card">
          <FlexRow className="plan-header" align="center" gap={2}>
            <span className="plan-title">{t("screen_editor.executionPlan")}</span>
            <Box className="nt-web-execution-tree-f2a1d9-sx-1">
              <ProgressBar
                value={progressPct}
                showValue={false}
                aria-label={t("screen_editor.completedTasks")}
              />
            </Box>
            <span className="plan-count">
              {counts.completed}/{total}
            </span>
            <div className="plan-dots">
              {counts.completed > 0 && (
                <span className="plan-dot">
                  <StatusDot tone="success" />
                  {counts.completed}
                </span>
              )}
              {counts.running > 0 && (
                <span className="plan-dot">
                  <StatusDot tone="info" />
                  {counts.running}
                </span>
              )}
              {counts.failed > 0 && (
                <span className="plan-dot">
                  <StatusDot tone="error" />
                  {counts.failed}
                </span>
              )}
              {counts.waiting > 0 && (
                <span className="plan-dot">
                  <StatusDot className="nt-web-execution-tree-f2a1d9-sx-2" />
                  {counts.waiting}
                </span>
              )}
            </div>
          </FlexRow>
          <FlexColumn className="plan-body" gap={0}>
            {state.tasks.map((task, i) => (
              <TaskNode
                key={task.id}
                task={task}
                isLast={i === state.tasks.length - 1}
                onToggleTask={onToggleTask}
              />
            ))}
          </FlexColumn>
        </div>
      )}
    </div>
  );
};

export default memo(ExecutionTree);
