/**
 * What the agent is doing, while the chat panel stays hidden. `CanvasAgentStatus`
 * is one line inside the bottom composer's surface that unfolds into the plan
 * and the steps. `CanvasAgentAlerts` floats above it, for failures and for
 * prompts the agent is waiting on.
 */

import { useEffect, useState } from "react";
import { useTheme } from "@mui/material/styles";
import { useReactFlow } from "@xyflow/react";
import CheckCircleOutlineIcon from "@mui/icons-material/CheckCircleOutline";
import CloseIcon from "@mui/icons-material/CloseOutlined";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutline";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import RadioButtonUncheckedIcon from "@mui/icons-material/RadioButtonUnchecked";

import { latestThought, type AgentStep } from "./agentActivity";
import { useCreativeCanvas, useCreativeCanvasStoreApi } from "./CreativeCanvasStore";
import { useAgentActivity } from "./useAgentActivity";
import { formatPredictionElapsed } from "../../core/chat/mediaPrediction";
import useGlobalChatStore from "../../stores/GlobalChatStore";
import type { TodoItem } from "../../stores/ApiTypes";
import { buildTaskDockList, currentTaskIndex } from "../chat/composer/TaskDock";
import PlanApprovalCard from "../chat/message/PlanApprovalCard";
import SecretRequestCard from "../chat/message/SecretRequestCard";
import ToolApprovalCard from "../chat/message/ToolApprovalCard";
import ErrorBanner from "../support/ErrorBanner";
import {
  BORDER_RADIUS,
  Box,
  FlexColumn,
  FlexRow,
  Collapse,
  Divider,
  LoadingSpinner,
  MOTION,
  SPACING,
  ScrollArea,
  ShimmerText,
  Text,
  ToolbarIconButton,
  reducedMotion
} from "../ui_primitives";

const NO_TODOS: TodoItem[] = [];
const STATUS_ICON_SIZE = 16;
const ACTIVE_DOT_SIZE = 8;
/** Short waits need no clock; past this a counter shows the work is alive. */
const ELAPSED_AFTER_S = 3;

const Elapsed = ({ since }: { since: number }): React.ReactElement | null => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  if (seconds < ELAPSED_AFTER_S) {
    return null;
  }
  return (
    <Text size="smaller" color="secondary" sx={{ flexShrink: 0, fontVariantNumeric: "tabular-nums" }}>
      {formatPredictionElapsed(seconds)}
    </Text>
  );
};

const StatusIcon = ({ status }: { status: AgentStep["status"] | "pending" }): React.ReactElement => {
  const theme = useTheme();
  if (status === "running") {
    return <LoadingSpinner inline size={STATUS_ICON_SIZE} />;
  }
  if (status === "pending") {
    return (
      <RadioButtonUncheckedIcon
        sx={{ fontSize: STATUS_ICON_SIZE, flexShrink: 0, color: theme.vars.palette.text.disabled }}
      />
    );
  }
  const Icon = status === "error" ? ErrorOutlineIcon : CheckCircleOutlineIcon;
  return (
    <Icon
      sx={{
        fontSize: STATUS_ICON_SIZE,
        flexShrink: 0,
        color: theme.vars.palette[status === "error" ? "error" : "success"].main
      }}
    />
  );
};

const StepRow = ({ step }: { step: AgentStep }): React.ReactElement => {
  const theme = useTheme();
  const { fitView } = useReactFlow();
  const store = useCreativeCanvasStoreApi();
  const locatable = step.itemIds.length > 0;
  return (
    <Box
      component="button"
      type="button"
      disabled={!locatable}
      title={locatable ? "Show on the board" : undefined}
      onClick={() => {
        store.getState().setFollowAgent(false);
        void fitView({ nodes: step.itemIds.map((id) => ({ id })), duration: 400, padding: 0.4, maxZoom: 1 });
      }}
      sx={{
        display: "grid",
        gridTemplateColumns: "auto 1fr",
        alignItems: "center",
        columnGap: SPACING.md,
        width: "100%",
        px: SPACING.sm,
        py: SPACING.xs,
        border: "none",
        borderRadius: BORDER_RADIUS.sm,
        background: "transparent",
        color: "inherit",
        font: "inherit",
        textAlign: "left",
        cursor: locatable ? "pointer" : "default",
        "&:hover:not(:disabled)": { bgcolor: theme.vars.palette.action.hover },
        "&:focus-visible": { outline: `2px solid ${theme.vars.palette.primary.main}` }
      }}
    >
      <RowIcon status={step.status} />
      <Text
        size="small"
        color={step.status === "error" ? "error" : step.status === "running" ? undefined : "secondary"}
        lineClamp={1}
      >
        {step.label}
      </Text>
    </Box>
  );
};

/** Prompts that block the agent. In the hidden chat panel they would stall it. */
const PendingInput = ({ threadId }: { threadId: string }): React.ReactElement | null => {
  const approvals = useGlobalChatStore((state) => state.pendingApprovals);
  const plans = useGlobalChatStore((state) => state.pendingPlanApprovals);
  const secrets = useGlobalChatStore((state) => state.pendingSecretRequests);
  const resolveApproval = useGlobalChatStore((state) => state.resolveApproval);
  const resolvePlan = useGlobalChatStore((state) => state.resolvePlanApproval);
  const resolveSecret = useGlobalChatStore((state) => state.resolveSecretRequest);
  return (
    <>
      {Object.entries(approvals)
        .filter(([, request]) => request.thread_id === threadId)
        .map(([id, request]) => (
          <ToolApprovalCard
            key={id}
            approvalId={id}
            toolName={request.tool_name}
            category={request.category}
            message={request.message}
            description={request.description}
            args={request.args}
            alwaysAsk={request.alwaysAsk}
            accountSpendNotice={request.accountSpendNotice}
            onResolve={resolveApproval}
          />
        ))}
      {Object.entries(plans)
        .filter(([, request]) => request.thread_id === threadId)
        .map(([id, request]) => (
          <PlanApprovalCard key={id} approvalId={id} approval={request} onResolve={resolvePlan} />
        ))}
      {Object.entries(secrets)
        .filter(([, request]) => request.thread_id === threadId)
        .map(([id, request]) => (
          <SecretRequestCard key={id} approvalId={id} request={request} onResolve={resolveSecret} />
        ))}
    </>
  );
};

/** List rows mark the active entry with a dot; the status line has the spinner. */
const RowIcon = ({ status }: { status: AgentStep["status"] | "pending" }): React.ReactElement => {
  const theme = useTheme();
  if (status !== "running") {
    return <StatusIcon status={status} />;
  }
  return (
    <FlexRow
      sx={{ width: STATUS_ICON_SIZE, height: STATUS_ICON_SIZE, flexShrink: 0, alignItems: "center", justifyContent: "center" }}
    >
      <Box
        sx={{
          width: ACTIVE_DOT_SIZE,
          height: ACTIVE_DOT_SIZE,
          borderRadius: BORDER_RADIUS.circle,
          bgcolor: theme.vars.palette.primary.main
        }}
      />
    </FlexRow>
  );
};

const SectionLabel = ({ children }: { children: string }): React.ReactElement => (
  <Text size="smaller" weight={500} color="secondary" sx={{ px: SPACING.sm, pb: SPACING.xs }}>
    {children}
  </Text>
);

const TODO_ICON = { completed: "done", in_progress: "running", pending: "pending" } as const;

const PlanList = ({ items }: { items: readonly TodoItem[] }): React.ReactElement => (
  <FlexColumn>
    <SectionLabel>Plan</SectionLabel>
    {items.map((item, index) => (
      <FlexRow
        key={`${index}-${item.content}`}
        sx={{ alignItems: "center", gap: SPACING.md, px: SPACING.sm, py: SPACING.xs }}
      >
        <RowIcon status={TODO_ICON[item.status]} />
        <Text size="small" color={item.status === "in_progress" ? undefined : "secondary"}>
          {item.content}
        </Text>
      </FlexRow>
    ))}
  </FlexColumn>
);

const QueuedRequests = (): React.ReactElement | null => {
  const store = useCreativeCanvasStoreApi();
  const queue = useCreativeCanvas((state) => state.agentQueue);
  if (queue.length === 0) {
    return null;
  }
  return (
    <FlexColumn sx={{ px: SPACING.lg, pb: SPACING.xs }}>
      {queue.map((turn) => (
        <FlexRow key={turn.id} sx={{ alignItems: "center", gap: SPACING.md }}>
          <Text size="small" color="secondary" lineClamp={1} sx={{ flex: 1, minWidth: 0 }}>
            {`Next: ${turn.display}`}
          </Text>
          <ToolbarIconButton
            icon={<CloseIcon />}
            tooltip="Remove from queue"
            size="small"
            onClick={() => store.getState().unqueueAgentTurn(turn.id)}
          />
        </FlexRow>
      ))}
    </FlexColumn>
  );
};

const PROGRESS_HEIGHT = 2;

/** The status line of the composer surface, and the detail it unfolds. */
export const CanvasAgentStatus = (): React.ReactElement | null => {
  const theme = useTheme();
  const store = useCreativeCanvasStoreApi();
  const { threadId, turn, runtime, activity, isWorking, headline } = useAgentActivity();
  const agentOpen = useCreativeCanvas((state) => state.agentOpen);
  const sendError = useCreativeCanvas((state) => state.agentSendError);
  const summaryDismissed = useCreativeCanvas((state) => state.agentSummaryDismissed);
  const todos = useGlobalChatStore(
    (state) => (threadId && state.todosByThread[threadId]) || NO_TODOS
  );
  const [expanded, setExpanded] = useState(false);

  const { steps, thinkingText, isThinkingOpen, replyText } = activity;
  const failed = sendError !== null || runtime.error !== null;
  const hasSummary = !failed && !summaryDismissed && (replyText.length > 0 || steps.length > 0);
  // The open chat panel shows all of this already.
  if (agentOpen || (!isWorking && !hasSummary)) {
    return null;
  }

  // A finished plan belongs to the turn that made it.
  const plan = buildTaskDockList(todos, isWorking ? runtime.taskUpdate : null).items;
  const completed = plan.filter((item) => item.status === "completed").length;
  const showPlan = plan.length > 0 && (isWorking || completed < plan.length);
  const currentTask = showPlan ? plan[currentTaskIndex(plan)]?.content : undefined;
  const thought = isThinkingOpen ? latestThought(thinkingText) : "";
  const context = thought || currentTask || turn?.display || "";
  const hasDetails = showPlan || steps.length > 0 || thinkingText.length > 0;

  return (
    <FlexColumn>
      <Collapse in={expanded && hasDetails} timeout="auto" unmountOnExit>
        <ScrollArea maxHeight="min(40vh, 320px)" thin>
          <FlexColumn sx={{ gap: SPACING.lg, px: SPACING.md, py: SPACING.lg }}>
            {showPlan && <PlanList items={plan} />}
            {thinkingText && (
              <FlexColumn>
                <SectionLabel>Thinking</SectionLabel>
                <Text
                  size="small"
                  color="secondary"
                  sx={{ px: SPACING.sm, whiteSpace: "pre-wrap", wordBreak: "break-word" }}
                >
                  {thinkingText}
                </Text>
              </FlexColumn>
            )}
            {steps.length > 0 && (
              <FlexColumn>
                <SectionLabel>Steps</SectionLabel>
                {steps.map((step) => (
                  <StepRow key={step.id} step={step} />
                ))}
              </FlexColumn>
            )}
          </FlexColumn>
        </ScrollArea>
        <Divider />
      </Collapse>
      <FlexRow
        sx={{ alignItems: "center", gap: SPACING.md, pl: SPACING.lg, pr: SPACING.md, py: SPACING.sm }}
      >
        <StatusIcon status={isWorking ? "running" : "done"} />
        {isWorking ? (
          <Text size="small" color="secondary" lineClamp={1} sx={{ flex: 1, minWidth: 0 }}>
            <Box component="span" role="status" sx={{ color: theme.vars.palette.text.primary }}>
              <ShimmerText>{headline}</ShimmerText>
            </Box>
            {context && !expanded && <Box component="span" sx={{ ml: SPACING.md }}>{context}</Box>}
          </Text>
        ) : (
          <ScrollArea maxHeight={120} thin sx={{ flex: 1, minWidth: 0 }}>
            <Text size="small" sx={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
              {replyText || "Done"}
            </Text>
          </ScrollArea>
        )}
        {showPlan && (
          <Text size="smaller" color="secondary" sx={{ flexShrink: 0, fontVariantNumeric: "tabular-nums" }}>
            {`${completed}/${plan.length}`}
          </Text>
        )}
        {isWorking && turn && <Elapsed key={turn.id} since={turn.startedAt} />}
        {hasDetails && (
          <ToolbarIconButton
            icon={
              <ExpandLessIcon
                sx={{
                  transform: expanded ? "rotate(180deg)" : "none",
                  transition: MOTION.transform,
                  ...reducedMotion({ transition: MOTION.none })
                }}
              />
            }
            tooltip={expanded ? "Hide details" : "Show details"}
            size="small"
            onClick={() => setExpanded((open) => !open)}
          />
        )}
        {!isWorking && (
          <ToolbarIconButton
            icon={<CloseIcon />}
            tooltip="Dismiss"
            size="small"
            onClick={() => store.getState().dismissAgentSummary()}
          />
        )}
      </FlexRow>
      <QueuedRequests />
      {/* The rule between status and input doubles as the plan's progress. */}
      <Box aria-hidden sx={{ height: PROGRESS_HEIGHT, bgcolor: theme.vars.palette.divider }}>
        {showPlan && (
          <Box
            sx={{
              height: "100%",
              width: `${Math.round((completed / plan.length) * 100)}%`,
              bgcolor: theme.vars.palette.primary.main,
              transition: `width ${MOTION.slow}`,
              ...reducedMotion({ transition: MOTION.none })
            }}
          />
        )}
      </Box>
    </FlexColumn>
  );
};

/** Failures and blocking prompts, above the composer surface. */
export const CanvasAgentAlerts = (): React.ReactElement | null => {
  const store = useCreativeCanvasStoreApi();
  const { threadId, runtime, isWorking, needsInput } = useAgentActivity();
  const agentOpen = useCreativeCanvas((state) => state.agentOpen);
  const sendError = useCreativeCanvas((state) => state.agentSendError);
  const clearError = useGlobalChatStore((state) => state.clearError);
  const error = sendError ?? (isWorking ? null : runtime.error);
  if (agentOpen || (!needsInput && !error)) {
    return null;
  }
  return (
    <FlexColumn sx={{ gap: SPACING.sm }}>
      {needsInput && threadId && (
        <ScrollArea maxHeight="50vh" thin>
          <PendingInput threadId={threadId} />
        </ScrollArea>
      )}
      {error && (
        <ErrorBanner
          report={{ source: "operation-failure", summary: "The canvas agent failed", errorText: error }}
          onDismiss={() => {
            store.getState().dismissAgentSummary();
            clearError(threadId ?? undefined);
          }}
        >
          {error}
        </ErrorBanner>
      )}
    </FlexColumn>
  );
};
