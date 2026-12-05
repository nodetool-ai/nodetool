import React, { useMemo, useState, useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  Message,
  MessageContent,
  MessageTextContent,
  MessageImageContent,
  ToolCall
} from "../../../stores/ApiTypes";

import ChatMarkdown from "./ChatMarkdown";
import { useEditorInsertion } from "../../../contexts/EditorInsertionContext";
import { ThoughtSection } from "./thought/ThoughtSection";
import { MessageContentRenderer } from "./MessageContentRenderer";
import {
  parseThoughtContent,
  getMessageClass,
  stripContextContent,
  formatMessageTimestamp,
  hasVisibleContent,
  messageText
} from "../utils/messageUtils";
import {
  parseHarmonyContent,
  hasHarmonyTokens,
  getDisplayContent
} from "../utils/harmonyUtils";
import useGlobalChatStore from "../../../stores/GlobalChatStore";
import useChatDraftStore from "../../../stores/ChatDraftStore";
import {
  DEFAULT_THREAD_RUNTIME,
  getThreadRuntime
} from "../../../core/chat/threadRuntime";
import { MediaPredictionInline } from "../feedback/MediaPredictionStatus";
import {
  CopyButton,
  Caption,
  Text,
  FlexRow,
  FlexColumn,
  ShimmerText,
  Collapse,
  ToolbarIconButton,
  TextInput,
  Tooltip,
  EditorButton,
  SPACING
} from "../../ui_primitives";
import type { SvgIconComponent } from "@mui/icons-material";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import DragIndicatorIcon from "@mui/icons-material/DragIndicator";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import RefreshIcon from "@mui/icons-material/Refresh";
import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import { getToolIcon } from "./toolCallIcon";

import AgentExecutionView from "./AgentExecutionView";
import CompactionCard, { isCompactionMessage } from "./CompactionCard";
import MediaOutputGroup from "./MediaOutputGroup";
import { isMediaOnlyContent } from "./MediaOutputGroup.helpers";
import { ToolResult } from "./toolResults/ToolResult";
import { inlineToolWidgetFor, userTurnRendererFor } from "./messageExtensions";
import { GenerationBatchProgress } from "./GenerationBatchProgress";
import PlanDocument from "./PlanDocument";
import { parsePlanDocument } from "./parsePlanDocument";
import { formatDuration, formatToolName } from "../../../utils/formatUtils";
import { formatJavaScriptForDisplay } from "../../../utils/formatJavaScript";
import { visibleToolArgs as visibleArgs } from "../../../core/chat/toolCallFields";
import { subAgentTranscript } from "../../../core/chat/subAgentMessages";
import { CodeBlock } from "./markdown_elements/CodeBlock";
import { isObjectLike, isString } from "../../../utils/typePredicates";
import {
  groupConsecutiveToolCalls,
  toolCallGroupHeadline,
  toolCallGroupPreview,
  type ToolCallRun
} from "./groupToolCalls";
import { toolCallPhrase, toolCallRunDisplay } from "./toolCallPhrase";
import type { MessageVersionNav } from "../../../serverState/useThreadVersions";

/**
 * PrettyJson - Memoized component for displaying formatted JSON.
 * Extracted outside MessageView to prevent recreation on every render.
 */
const PrettyJson: React.FC<{ value: unknown }> = React.memo(({ value }) => {
  const text = useMemo(() => {
    try {
      if (isString(value)) {
        const parsed: unknown = JSON.parse(value);
        return JSON.stringify(parsed, null, 2);
      }
      return JSON.stringify(value, null, 2);
    } catch {
      // JSON.stringify failed, return value as-is or convert to string
      return isString(value) ? value : String(value);
    }
  }, [value]);
  return <pre className="pretty-json">{text}</pre>;
});
PrettyJson.displayName = "PrettyJson";

/**
 * `run_subtask` is the recursive-decomposition primitive: its LLM-provided
 * `description` becomes the row label and `prompt` goes into the expanded
 * section, so the row reads as the work rather than as a tool name.
 */
const RUN_SUBTASK_TOOL_NAME = "run_subtask";

/** `run_search` is the read-only sibling of `run_subtask` — same child loop. */
const RUN_SEARCH_TOOL_NAME = "run_search";

/** Stable empty transcript so the store selector keeps its reference. */
const EMPTY_TRANSCRIPT: Message[] = [];

/** Both delegation calls render as an unfoldable sub-agent card. */
const SUB_AGENT_TOOL_NAMES = new Set([
  RUN_SUBTASK_TOOL_NAME,
  RUN_SEARCH_TOOL_NAME
]);

/**
 * `execute_code` is the CodeAct action primitive (docs/codeact-design.md):
 * its one argument is a JavaScript program, so the row renders it as a
 * highlighted code block instead of a JSON-escaped string.
 */
const EXECUTE_CODE_TOOL_NAME = "execute_code";

/**
 * `create_plan` is plan mode's deliverable: the plan is the result, so the
 * row shows it open rather than hiding it behind a JSON dump.
 */
const CREATE_PLAN_TOOL_NAME = "create_plan";

/**
 * SubAgentTranscript — a delegated child's own conversation, rendered with the
 * same MessageView the main thread uses so a sub-agent's tool rows, code
 * actions and prose read identically one level down.
 */
const SubAgentTranscript: React.FC<{
  messages: Message[];
  threadId?: string | null;
}> = React.memo(({ messages, threadId }) => {
  const [expandedThoughts, setExpandedThoughts] = useState<
    Record<string, boolean>
  >({});
  const isThoughtExpanded = useCallback(
    (key: string) => expandedThoughts[key],
    [expandedThoughts]
  );
  const handleToggleThought = useCallback(
    (key: string, _anchorElement: HTMLElement | undefined, nextOpen: boolean) => {
      setExpandedThoughts((current) => ({ ...current, [key]: nextOpen }));
    },
    []
  );

  const toolResultsByCallId = useMemo(() => {
    const results: ToolResultLookup = {};
    for (const message of messages) {
      if (message.role === "tool" && message.tool_call_id) {
        results[String(message.tool_call_id)] = {
          name: message.name ?? undefined,
          content: message.content,
          createdAt: message.created_at ?? null
        };
      }
    }
    return results;
  }, [messages]);

  const visible = useMemo(
    () => messages.filter((message) => message.role !== "tool"),
    [messages]
  );

  if (visible.length === 0) {
    return null;
  }

  return (
    <FlexColumn className="subagent-transcript" gap={SPACING.xs}>
      {visible.map((message, index) => (
        <MessageView
          key={message.id ?? `subagent-message-${index}`}
          message={message}
          threadId={threadId}
          isThoughtExpanded={isThoughtExpanded}
          onToggleThought={handleToggleThought}
          toolResultsByCallId={toolResultsByCallId}
        />
      ))}
    </FlexColumn>
  );
});
SubAgentTranscript.displayName = "SubAgentTranscript";

/**
 * ToolRowRail — the glyph column and the hairline that ties one row to the
 * next. The rail is what makes a sequence of calls read as a timeline rather
 * than a stack of cards.
 */
const ToolRowRail: React.FC<{
  Icon: SvgIconComponent;
  connected: boolean;
}> = React.memo(({ Icon, connected }) => (
  <div className="tool-row-rail" aria-hidden>
    <span className="tool-row-glyph">
      <Icon />
    </span>
    {connected && <span className="tool-row-connector" />}
  </div>
));
ToolRowRail.displayName = "ToolRowRail";

/**
 * ToolCallRow - one call in the timeline: a glyph, what it did, and the thing
 * it did it to. Arguments and the result live behind the row.
 */
const ToolCallRow: React.FC<{
  tc: ToolCall;
  result?: { name?: string | null; content: unknown };
  durationMs?: number | null;
  connected?: boolean;
  tight?: boolean;
  /** Thread the call belongs to — the key its sub-agent transcript is under. */
  threadId?: string | null;
}> = React.memo(({
  tc,
  result,
  durationMs,
  connected = false,
  tight = false,
  threadId
}) => {
  const { t } = useTranslation();
  const isSubtask = SUB_AGENT_TOOL_NAMES.has(tc.name);
  const isCodeAction = tc.name === EXECUTE_CODE_TOOL_NAME;
  const isPlan = tc.name === CREATE_PLAN_TOOL_NAME;
  const [open, setOpen] = useState(false);
  const runningToolCallId = useGlobalChatStore(
    (s) => s.currentRunningToolCallId
  );
  const runningToolMessage = useGlobalChatStore((s) => s.currentToolMessage);
  // The child's own messages, streamed under this call's id.
  const transcript = useGlobalChatStore((s) =>
    isSubtask ? subAgentTranscript(s.subAgentMessages, threadId, tc.id) : EMPTY_TRANSCRIPT
  );
  // Tool results ride in the transcript but render inside their call's row,
  // so the folded count reports what the user would actually see.
  const transcriptCount = useMemo(
    () => transcript.filter((message) => message.role !== "tool").length,
    [transcript]
  );
  const activePredictions = useGlobalChatStore(
    (s) =>
      getThreadRuntime(s, s.currentThreadId).activePredictions ??
      DEFAULT_THREAD_RUNTIME.activePredictions
  );

  // For run_subtask we lift `description` / `prompt` (Claude-Code Task naming)
  // out of args into label + expanded body. Tolerate the older
  // `title`/`instructions` keys for messages already in the DB.
  const rawArgs =
    (tc.args as Record<string, unknown> | null | undefined) ?? null;
  const pickString = (key: string) =>
    isString(rawArgs?.[key])
      ? rawArgs[key].trim() || null
      : null;
  // `run_subtask` names the job in `description`; `run_search` in `query`.
  // Older rows in the DB used `title`.
  const subtaskTitle = isSubtask
    ? (pickString("description") ?? pickString("title") ?? pickString("query"))
    : null;
  const subtaskInstructions = isSubtask
    ? (pickString("prompt") ?? pickString("instructions"))
    : null;
  const actionCode = isCodeAction ? pickString("code") : null;
  const formattedActionCode = useMemo(
    () => (actionCode ? formatJavaScriptForDisplay(actionCode) : null),
    [actionCode]
  );
  const actionTitle = isCodeAction ? pickString("title") : null;
  const displayArgs = useMemo(() => {
    const base = visibleArgs(rawArgs);
    if (!base) return base;
    if (isCodeAction) {
      const stripped = { ...base } satisfies Record<string, unknown>;
      delete stripped["code"];
      delete stripped["title"];
      return Object.keys(stripped).length > 0 ? stripped : null;
    }
    if (isPlan) {
      const stripped = { ...base } satisfies Record<string, unknown>;
      delete stripped["objective"];
      return Object.keys(stripped).length > 0 ? stripped : null;
    }
    if (!isSubtask) return base;
    const stripped = { ...base } satisfies Record<string, unknown>;
    for (const k of [
      "description",
      "prompt",
      "title",
      "instructions",
      "query"
    ]) {
      delete stripped[k];
    }
    return Object.keys(stripped).length > 0 ? stripped : null;
  }, [rawArgs, isSubtask, isCodeAction, isPlan]);

  const hasArgs = !!displayArgs && Object.keys(displayArgs).length > 0;
  const resultContent = result?.content;
  // Expandable details only show when the result actually has content.
  const hasResult =
    resultContent != null &&
    !(isString(resultContent) && resultContent.trim().length === 0);
  const planDocument = isPlan ? parsePlanDocument(resultContent) : null;
  const hasDetails =
    !planDocument &&
    (!!hasArgs ||
      (isSubtask && !!subtaskInstructions) ||
      transcript.length > 0 ||
      !!actionCode ||
      hasResult);
  const isRunning = runningToolCallId && tc.id && runningToolCallId === tc.id;
  const durationLabel =
    !isRunning && durationMs != null
      ? formatDuration(durationMs)
      : null;

  const handleToggleOpen = useCallback(() => {
    setOpen((v) => !v);
  }, []);
  const handleHeaderKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setOpen((v) => !v);
    }
  }, []);

  // The LLM-authored `message` is the best label when there is one; otherwise
  // the tool's category supplies a verb phrase. Either way the distinctive
  // argument rides alongside in mono, unless the label already names it.
  const liveMessage = isRunning ? runningToolMessage || tc.message : tc.message;
  const phrase = toolCallPhrase(tc);
  const label = isSubtask
    ? subtaskTitle || liveMessage || phrase.label
    : isCodeAction
      ? actionTitle || liveMessage || formatToolName(tc.name)
      : isPlan
        ? phrase.label
        : liveMessage || phrase.label;
  const detail =
    !isSubtask &&
    !isCodeAction &&
    phrase.detail &&
    !label.includes(phrase.detail)
      ? phrase.detail
      : null;
  const ToolIcon = getToolIcon(tc.name);

  return (
    <div
      data-focus-id={tc.id ? `tool-call-${tc.id}` : undefined}
      className={`tool-row${isRunning ? " running" : ""}${
        isSubtask ? " subtask" : ""
      }${isPlan ? " plan" : ""}${tight ? " tight" : ""}`}
    >
      <ToolRowRail Icon={ToolIcon} connected={connected} />
      <div className="tool-row-main">
        <FlexRow
          className={`tool-row-header${hasDetails ? " expandable" : ""}`}
          align="center"
          fullWidth
          gap={SPACING.xs}
          role={hasDetails ? "button" : undefined}
          tabIndex={hasDetails ? 0 : undefined}
          aria-expanded={hasDetails ? open : undefined}
          onClick={hasDetails ? handleToggleOpen : undefined}
          onKeyDown={hasDetails ? handleHeaderKeyDown : undefined}
        >
          <Text
            component="span"
            size="small"
            className="tool-row-label"
            truncate={!isSubtask}
          >
            {isRunning ? <ShimmerText>{label}</ShimmerText> : label}
          </Text>
          {detail && <span className="tool-row-detail">{detail}</span>}
          <span className="tool-row-gap" />
          {isSubtask && transcriptCount > 0 && !open && (
            <span className="tool-row-detail">
              {transcriptCount === 1
                ? "1 message"
                : `${transcriptCount} messages`}
            </span>
          )}
          {durationLabel && (
            <span className="tool-row-duration">{durationLabel}</span>
          )}
          {hasDetails && (
            <ExpandMoreIcon
              className={`tool-row-chevron${open ? " expanded" : ""}`}
              aria-hidden
            />
          )}
        </FlexRow>
        {tc.name === "generate_batch" && tc.id && (
          <GenerationBatchProgress toolCallId={tc.id} resultContent={resultContent} />
        )}
        {isRunning &&
          isCodeAction &&
          activePredictions.map((prediction) => (
            <MediaPredictionInline key={prediction.id} prediction={prediction} />
          ))}
        {planDocument && (
          <div className="tool-row-plan">
            <PlanDocument plan={planDocument} />
          </div>
        )}
        <Collapse in={open} timeout="auto" unmountOnExit>
          <FlexColumn className="tool-row-details" gap={SPACING.xs}>
            {isSubtask && subtaskInstructions && (
              <FlexColumn gap={SPACING.xs}>
                <Caption className="tool-section-title">{t("i18n-next54.message.objective")}</Caption>
                <Text size="small" className="subtask-instructions">
                  {subtaskInstructions}
                </Text>
              </FlexColumn>
            )}
            {transcript.length > 0 && (
              <SubAgentTranscript messages={transcript} threadId={threadId} />
            )}
            {formattedActionCode && (
              <FlexColumn gap={SPACING.xs}>
                <Caption className="tool-section-title">{t("i18n-next54.message.code")}</Caption>
                <CodeBlock inline={false} className="language-javascript">
                  {formattedActionCode}
                </CodeBlock>
              </FlexColumn>
            )}
            {hasArgs && (
              <FlexColumn gap={SPACING.xs}>
                <Caption className="tool-section-title">
                  {isSubtask ? t("i18n-next54.message.otherArguments") : t("i18n-next54.message.arguments")}
                </Caption>
                <PrettyJson value={displayArgs} />
              </FlexColumn>
            )}
            {hasResult && (
              <FlexColumn gap={SPACING.xs}>
                <FlexRow
                  className="tool-section-header"
                  align="center"
                  justify="space-between"
                  fullWidth
                >
                  <Caption className="tool-section-title">{t("i18n-next54.message.result")}</Caption>
                  <CopyButton
                    value={resultContent}
                    tooltip={t("i18n-next54.message.copyResult")}
                    buttonSize="small"
                  />
                </FlexRow>
                <ToolResult toolName={tc.name} content={resultContent} />
              </FlexColumn>
            )}
          </FlexColumn>
        </Collapse>
      </div>
    </div>
  );
});
ToolCallRow.displayName = "ToolCallRow";

type ToolResultLookup = Record<
  string,
  { name?: string | null; content: unknown; createdAt?: string | null }
>;

type CallTiming = {
  toolResult?: { name?: string | null; content: unknown; createdAt?: string | null };
  durationMs: number | null;
};

/**
 * ToolCallCountRow - a run of same-tool calls the timeline shows as one
 * counted row ("Ran 3 searches"). Expands to a row per call.
 */
const ToolCallCountRow: React.FC<{
  name: string;
  calls: ToolCall[];
  durationFor: (tc: ToolCall) => CallTiming;
  messageCreatedAt?: string | null;
  connected?: boolean;
  threadId?: string | null;
}> = React.memo(({
  name,
  calls,
  durationFor,
  messageCreatedAt,
  connected = false,
  threadId
}) => {
  const [open, setOpen] = useState(false);
  const runningToolCallId = useGlobalChatStore(
    (s) => s.currentRunningToolCallId
  );
  const isRunning = calls.some(
    (tc) => tc.id && runningToolCallId === tc.id
  );
  const ToolIcon = getToolIcon(name);
  const label = toolCallGroupHeadline(name, calls);
  const preview = toolCallGroupPreview(name, calls);

  const handleToggleOpen = useCallback(() => {
    setOpen((v) => !v);
  }, []);
  const handleHeaderKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setOpen((v) => !v);
    }
  }, []);

  const { completedCount, durationMs } = useMemo(() => {
    let completed = 0;
    const ends: number[] = [];
    for (const tc of calls) {
      const { toolResult } = durationFor(tc);
      if (toolResult !== undefined) {
        completed += 1;
      }
      if (toolResult?.createdAt) {
        const t = new Date(toolResult.createdAt).getTime();
        if (Number.isFinite(t)) {
          ends.push(t);
        }
      }
    }
    const start = messageCreatedAt
      ? new Date(messageCreatedAt).getTime()
      : NaN;
    const duration =
      ends.length > 0 && Number.isFinite(start)
        ? Math.max(...ends) - start
        : null;
    return { completedCount: completed, durationMs: duration };
  }, [calls, durationFor, messageCreatedAt]);

  const durationLabel =
    !isRunning && durationMs != null ? formatDuration(durationMs) : null;
  const progressLabel =
    isRunning || completedCount < calls.length
      ? `${completedCount}/${calls.length}`
      : null;

  return (
    <div className={`tool-row tool-row-count${isRunning ? " running" : ""}`}>
      <ToolRowRail Icon={ToolIcon} connected={connected} />
      <div className="tool-row-main">
        <FlexRow
          className="tool-row-header expandable"
          align="center"
          fullWidth
          gap={SPACING.xs}
          role="button"
          tabIndex={0}
          aria-expanded={open}
          aria-label={`${label}, ${calls.length} ${name}`}
          onClick={handleToggleOpen}
          onKeyDown={handleHeaderKeyDown}
        >
          <Text
            component="span"
            size="small"
            className="tool-row-label"
            truncate
          >
            {isRunning ? <ShimmerText>{label}</ShimmerText> : label}
          </Text>
          {preview && !open && (
            <span className="tool-row-detail">{preview}</span>
          )}
          <span className="tool-row-gap" />
          {progressLabel && (
            <span className="tool-row-duration">{progressLabel}</span>
          )}
          {durationLabel && (
            <span className="tool-row-duration">{durationLabel}</span>
          )}
          <ExpandMoreIcon
            className={`tool-row-chevron${open ? " expanded" : ""}`}
            aria-hidden
          />
        </FlexRow>
        <Collapse in={open} timeout="auto" unmountOnExit>
          <FlexColumn className="tool-row-children" gap={SPACING.none}>
            {calls.map((tc, i) => {
              const { toolResult, durationMs: callDuration } = durationFor(tc);
              return (
                <ToolCallRow
                  key={tc.id || i}
                  tc={tc}
                  result={toolResult}
                  durationMs={callDuration}
                  tight={i > 0}
                  threadId={threadId}
                />
              );
            })}
          </FlexColumn>
        </Collapse>
      </div>
    </div>
  );
});
ToolCallCountRow.displayName = "ToolCallCountRow";

/**
 * One entry in the rendered timeline. A run of same-tool calls becomes either
 * a row per call (`tight` on all but the first) or one counted row —
 * `toolCallRunDisplay` decides, on whether each call names a place worth
 * reading.
 */
type TimelineRow =
  | { key: string; kind: "call"; call: ToolCall; tight: boolean }
  | { key: string; kind: "count"; name: string; calls: ToolCall[] };

function timelineRows(runs: readonly ToolCallRun[]): TimelineRow[] {
  const rows: TimelineRow[] = [];
  runs.forEach((run, i) => {
    if (run.kind === "single") {
      rows.push({
        key: run.call.id || `call-${i}`,
        kind: "call",
        call: run.call,
        tight: false
      });
      return;
    }
    if (toolCallRunDisplay(run.name, run.calls) === "list") {
      run.calls.forEach((call, j) => {
        rows.push({
          key: call.id || `call-${i}-${j}`,
          kind: "call",
          call,
          tight: j > 0
        });
      });
      return;
    }
    rows.push({
      key: run.calls[0]?.id || `run-${run.name}-${i}`,
      kind: "count",
      name: run.name,
      calls: run.calls
    });
  });
  return rows;
}

/**
 * ToolCallTimeline - a message's tool calls as a connected sequence of rows.
 * Two or more rows carry a footer that reports how long the whole sequence
 * took and folds the rows away.
 */
const ToolCallTimeline: React.FC<{
  toolCalls: ToolCall[];
  toolResultsByCallId?: ToolResultLookup;
  messageCreatedAt?: string | null;
  threadId?: string | null;
}> = React.memo(({
  toolCalls,
  toolResultsByCallId,
  messageCreatedAt,
  threadId
}) => {
  const [open, setOpen] = useState(true);
  const runningToolCallId = useGlobalChatStore(
    (s) => s.currentRunningToolCallId
  );
  const handleToggleOpen = useCallback(() => setOpen((v) => !v), []);
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setOpen((v) => !v);
    }
  }, []);

  const durationFor = useCallback(
    (tc: ToolCall) => {
      const toolResult =
        tc.id && toolResultsByCallId
          ? toolResultsByCallId[String(tc.id)]
          : undefined;
      const durationMs =
        toolResult?.createdAt && messageCreatedAt
          ? new Date(toolResult.createdAt).getTime() -
            new Date(messageCreatedAt).getTime()
          : null;
      return { toolResult, durationMs };
    },
    [toolResultsByCallId, messageCreatedAt]
  );

  const rows = useMemo(
    () => timelineRows(groupConsecutiveToolCalls(toolCalls)),
    [toolCalls]
  );

  const renderRow = useCallback(
    (row: TimelineRow, i: number) => {
      // The hairline runs to the next row unless that row sits tight against
      // this one — a cluster of same-tool calls reads as one step.
      const next = rows[i + 1];
      const connected = next !== undefined && !(next.kind === "call" && next.tight);
      if (row.kind === "call") {
        const { toolResult, durationMs } = durationFor(row.call);
        return (
          <ToolCallRow
            key={row.key}
            tc={row.call}
            result={toolResult}
            durationMs={durationMs}
            connected={connected}
            tight={row.tight}
            threadId={threadId}
          />
        );
      }
      return (
        <ToolCallCountRow
          key={row.key}
          name={row.name}
          calls={row.calls}
          durationFor={durationFor}
          messageCreatedAt={messageCreatedAt}
          connected={connected}
          threadId={threadId}
        />
      );
    },
    [rows, durationFor, messageCreatedAt, threadId]
  );

  const isRunning = toolCalls.some(
    (tc) => tc.id && runningToolCallId === tc.id
  );

  const { completedCount, totalDurationMs } = useMemo(() => {
    let completed = 0;
    let maxMs: number | null = null;
    for (const tc of toolCalls) {
      const { toolResult, durationMs } = durationFor(tc);
      if (toolResult !== undefined) {
        completed++;
      }
      if (durationMs != null && Number.isFinite(durationMs)) {
        maxMs = maxMs === null ? durationMs : Math.max(maxMs, durationMs);
      }
    }
    return { completedCount: completed, totalDurationMs: maxMs };
  }, [toolCalls, durationFor]);

  // A lone row is its own summary — no footer, nothing to fold.
  if (rows.length <= 1) {
    return <div className="tool-timeline">{rows.map(renderRow)}</div>;
  }

  const totalDurationLabel =
    totalDurationMs !== null ? formatDuration(totalDurationMs) : null;
  const stepsLabel = `${toolCalls.length} steps`;
  const footerLabel = isRunning
    ? `Working · ${completedCount}/${toolCalls.length}`
    : totalDurationLabel
      ? `Worked for ${totalDurationLabel}`
      : stepsLabel;

  return (
    <div className="tool-timeline">
      <Collapse in={open} timeout="auto" unmountOnExit>
        <div className="tool-timeline-rows">{rows.map(renderRow)}</div>
      </Collapse>
      <FlexRow
        className="tool-timeline-footer"
        align="center"
        // Matches the row grid's column gap so the footer text lines up with
        // the labels above it.
        gap={SPACING.md}
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={handleToggleOpen}
        onKeyDown={handleKeyDown}
      >
        <span className="tool-row-glyph" aria-hidden>
          <DragIndicatorIcon />
        </span>
        <Text component="span" size="small" className="tool-timeline-summary">
          {isRunning ? <ShimmerText>{footerLabel}</ShimmerText> : footerLabel}
        </Text>
        {!open && <span className="tool-row-detail">{stepsLabel}</span>}
      </FlexRow>
    </div>
  );
});
ToolCallTimeline.displayName = "ToolCallTimeline";

interface MessageViewProps {
  message: Message;
  /** The reader's choice for a reasoning row; undefined follows the stream. */
  isThoughtExpanded: (key: string) => boolean | undefined;
  onToggleThought: (
    key: string,
    anchorElement: HTMLElement | undefined,
    nextOpen: boolean
  ) => void;
  onInsertCode?: (text: string, language?: string) => void;
  toolResultsByCallId?: Record<
    string,
    { name?: string | null; content: unknown; createdAt?: string | null }
  >;
  executionMessagesById?: Map<string, Message[]>;
  /** Thread the message belongs to; keys sub-agent transcripts. */
  threadId?: string | null;
  /** The finished reply that ends the thread keeps its action row visible. */
  isLatestReply?: boolean;
  /** Offered on the latest reply: answer the last user message again. */
  onRegenerate?: () => void;
  /**
   * Offered on user messages: rewind the thread to this message and send it
   * again with `text` in place of its text. Without it, Edit only copies the
   * text into the composer.
   */
  onResend?: (message: Message, text: string) => void;
  /** Sending an edit here also removes later turns, so the editor says so. */
  editRemovesLaterTurns?: boolean;
  /**
   * An assistant message inside a longer reply: the action row belongs to the
   * reply's last message, so this one renders none.
   */
  hideActions?: boolean;
  /** What Copy copies when it is not the message's own text: the whole reply. */
  replyCopyText?: string;
  /** Present where Edit or Retry left versions: the "‹ 1/2 ›" switcher. */
  versionNav?: MessageVersionNav;
}

/** "‹ 2/3 ›" — steps through the versions Edit and Retry kept. */
const VersionSwitcher: React.FC<{ nav: MessageVersionNav }> = ({ nav }) => {
  const { t } = useTranslation();
  const { index, count, select, disabled } = nav;
  const handlePrevious = useCallback(() => select(index - 1), [select, index]);
  const handleNext = useCallback(() => select(index + 1), [select, index]);
  return (
    <span
      className="message-version-switcher"
      role="group"
      aria-label={t("i18n-next54.message.versionOf", { index, count })}
    >
      <ToolbarIconButton
        icon={<ChevronLeftIcon fontSize="small" />}
        tooltip={t("i18n-next54.message.previousVersion")}
        ariaLabel={t("i18n-next54.message.previousVersion")}
        onClick={handlePrevious}
        disabled={disabled || index <= 1}
      />
      <span className="message-version-label" aria-hidden>
        {index}/{count}
      </span>
      <ToolbarIconButton
        icon={<ChevronRightIcon fontSize="small" />}
        tooltip={t("i18n-next54.message.nextVersion")}
        ariaLabel={t("i18n-next54.message.nextVersion")}
        onClick={handleNext}
        disabled={disabled || index >= count}
      />
    </span>
  );
};

export const MessageView: React.FC<MessageViewProps> = React.memo(
  ({
    message,
    isThoughtExpanded,
    onToggleThought,
    onInsertCode,
    toolResultsByCallId,
    executionMessagesById,
    threadId,
    isLatestReply = false,
    onRegenerate,
    onResend,
    editRemovesLaterTurns = false,
    hideActions = false,
    replyCopyText,
    versionNav
  }) => {
    const { t } = useTranslation();
    const insertIntoEditor = useEditorInsertion();
    const currentThreadId = useGlobalChatStore((state) => state.currentThreadId);

    const copyText = useMemo(() => messageText(message), [message]);

    // Seeding the draft store is the whole action: the thread's composer
    // reads the seed and puts the text back in the box, so the user edits and
    // sends it again rather than retyping it.
    const draftThreadId = threadId ?? message.thread_id ?? currentThreadId;
    const canEditInPlace = Boolean(onResend && message.id);
    const [editText, setEditText] = useState<string | null>(null);
    const handleEditAndResend = useCallback(() => {
      if (canEditInPlace) {
        setEditText(copyText);
        return;
      }
      if (!draftThreadId) {
        return;
      }
      useChatDraftStore.getState().setDraft(draftThreadId, copyText);
    }, [canEditInPlace, draftThreadId, copyText]);
    const handleEditChange = useCallback(
      (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        setEditText(event.target.value);
      },
      []
    );
    // The caret starts at the end of the text, where an edit usually goes.
    const handleEditFocus = useCallback(
      (event: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        const end = event.target.value.length;
        event.target.setSelectionRange(end, end);
      },
      []
    );
    const handleEditCancel = useCallback(() => setEditText(null), []);
    const handleEditSubmit = useCallback(() => {
      const text = editText?.trim();
      if (!text || !onResend) {
        return;
      }
      setEditText(null);
      onResend(message, text);
    }, [editText, onResend, message]);
    const handleEditKeyDown = useCallback(
      (event: React.KeyboardEvent) => {
        // Safari reports isComposing=false on the Enter that confirms an IME
        // candidate, so keyCode 229 is checked too, as in the composer.
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          setEditText(null);
        } else if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          handleEditSubmit();
        }
      },
      [handleEditSubmit]
    );

    // Thought expand state is keyed per message; a block index alone is shared
    // by every message in the thread.
    const thoughtKeyPrefix = message.id ?? "";
    const toggleCallbackRef = useRef(onToggleThought);
    toggleCallbackRef.current = onToggleThought;
    const [, setThoughtRenderVersion] = useState(0);
    const toggleHandlerCache = useRef(
      new Map<
        string,
        (nextOpen: boolean, event?: React.MouseEvent | React.KeyboardEvent) => void
      >()
    );
    const createToggleHandler = useCallback((key: string) => {
      let handler = toggleHandlerCache.current.get(key);
      if (!handler) {
        handler = (
          nextOpen: boolean,
          event?: React.MouseEvent | React.KeyboardEvent
        ) => {
          const anchorElement =
            event?.currentTarget instanceof Element
              ? event.currentTarget.closest<HTMLElement>("[data-index]")
              : null;
          toggleCallbackRef.current(key, anchorElement ?? undefined, nextOpen);
          setThoughtRenderVersion((version) => version + 1);
        };
        toggleHandlerCache.current.set(key, handler);
      }
      return handler;
    }, []);

    // Memoized so its reference is stable across renders. It is passed to every
    // React.memo'd MessageContentRenderer; a fresh closure each render would
    // defeat that memo and force all media children (e.g. <video>) to re-render.
    // Deps are exactly the non-stable values it closes over — createToggleHandler
    // is already stable via useCallback.
    const thoughtThreadId = threadId ?? message.thread_id;
    const renderTextContent = useCallback(
      (content: string, index: string | number) => {
        if (hasHarmonyTokens(content)) {
          const { messages, rawText } = parseHarmonyContent(content);

          if (messages.length > 0) {
            return (
              <>
                {messages.map((message, i) => {
                  const displayContent = getDisplayContent(message);
                  const parsedContent = stripContextContent(displayContent);
                  const parsedThought = parseThoughtContent(parsedContent);

                  if (parsedThought) {
                    const key = `thought-${thoughtKeyPrefix}-${index}-${i}`;
                    const isExpanded = isThoughtExpanded(key);

                    return (
                      <ThoughtSection
                        key={key}
                        thoughtContent={parsedThought.thoughtContent}
                        hasClosingTag={parsedThought.hasClosingTag}
                        isExpanded={isExpanded}
                        onToggle={createToggleHandler(key)}
                        textBefore={parsedThought.textBeforeThought}
                        textAfter={parsedThought.textAfterThought}
                        threadId={thoughtThreadId}
                      />
                    );
                  }

                  const handler =
                    onInsertCode ||
                    (insertIntoEditor
                      ? (t: string) => insertIntoEditor(t)
                      : undefined);
                  return (
                    <ChatMarkdown
                      key={`markdown-${index}-${i}`}
                      content={parsedContent}
                      onInsertCode={handler}
                    />
                  );
                })}
                {rawText && (
                  <ChatMarkdown
                    content={stripContextContent(rawText)}
                    onInsertCode={
                      onInsertCode ||
                      (insertIntoEditor
                        ? (t: string) => insertIntoEditor(t)
                        : undefined)
                    }
                  />
                )}
              </>
            );
          }
        }

        const parsedContent = stripContextContent(content);
        const parsedThought = parseThoughtContent(parsedContent);

        if (parsedThought) {
          const key = `thought-${thoughtKeyPrefix}-${index}`;
          const isExpanded = isThoughtExpanded(key);

          return (
            <ThoughtSection
              thoughtContent={parsedThought.thoughtContent}
              hasClosingTag={parsedThought.hasClosingTag}
              isExpanded={isExpanded}
              onToggle={createToggleHandler(key)}
              textBefore={parsedThought.textBeforeThought}
              textAfter={parsedThought.textAfterThought}
              threadId={thoughtThreadId}
            />
          );
        }

        const handler =
          onInsertCode ||
          (insertIntoEditor ? (t: string) => insertIntoEditor(t) : undefined);
        return <ChatMarkdown content={parsedContent} onInsertCode={handler} />;
      },
      [
        thoughtKeyPrefix,
        isThoughtExpanded,
        createToggleHandler,
        onInsertCode,
        insertIntoEditor,
        thoughtThreadId
      ]
    );

    // A compaction record is stored as a user message so the model reads it as
    // ordinary history. Intercepted before the role paths below, which would
    // otherwise render the summary as something the user typed.
    if (isCompactionMessage(message)) {
      return <CompactionCard content={message.content} />;
    }

    // A turn a surface wrote for the user (an app event) renders as its chip.
    const UserTurn =
      message.role === "user" ? userTurnRendererFor(copyText) : null;
    if (UserTurn) {
      return <UserTurn message={message} text={copyText} />;
    }

    if (message.role === "agent_execution") {
      const key = message.agent_execution_id || "__ungrouped__";
      const executionMessages = executionMessagesById?.get(key) ?? [];
      if (executionMessages.length > 0) {
        return <AgentExecutionView messages={executionMessages} />;
      }
      return null;
    }

    // Calls a surface renders as widgets (a chat app's step card) leave the
    // timeline and render after the message text.
    const allToolCalls: ToolCall[] =
      message.role === "assistant" && Array.isArray(message.tool_calls)
        ? message.tool_calls
        : [];
    const widgetToolCalls = allToolCalls.filter((tc) =>
      Boolean(inlineToolWidgetFor(tc.name))
    );
    const timelineToolCalls =
      widgetToolCalls.length === 0
        ? allToolCalls
        : allToolCalls.filter((tc) => !inlineToolWidgetFor(tc.name));

    const baseClass = getMessageClass(message.role);
    const hasToolCalls =
      message.role === "assistant" &&
      Array.isArray(message.tool_calls) &&
      message.tool_calls.length > 0;
    const hasNonEmptyContent = hasVisibleContent(message);

    const canEditAndResend =
      message.role === "user" &&
      copyText.trim().length > 0 &&
      (canEditInPlace || Boolean(draftThreadId));
    const messageClass = [
      baseClass,
      hasToolCalls ? "has-tool-calls" : null,
      hasToolCalls && !hasNonEmptyContent ? "tool-calls-only" : null,
      isLatestReply ? "latest-reply" : null
    ]
      .filter(Boolean)
      .join(" ");

    const content = message.content as
      | Array<MessageTextContent | MessageImageContent>
      | string;

    const formattedTime = formatMessageTimestamp(message.created_at);
    if (editText !== null) {
      return (
        <div
          className={`${messageClass} editing`}
          data-focus-id={message.id ? `message-${message.id}` : undefined}
        >
          <FlexColumn className="message-edit" gap={SPACING.sm} fullWidth>
            <TextInput
              multiline
              minRows={1}
              maxRows={12}
              autoFocus
              fullWidth
              value={editText}
              onChange={handleEditChange}
              onFocus={handleEditFocus}
              onKeyDown={handleEditKeyDown}
              inputProps={{ "aria-label": t("i18n-next54.message.editMessage") }}
            />
            <FlexRow align="center" justify="flex-end" gap={SPACING.sm}>
              {editRemovesLaterTurns && (
                <Caption color="muted" sx={{ mr: "auto" }}>
                  {t("i18n-next54.message.editWarning")}
                </Caption>
              )}
              <EditorButton variant="text" onClick={handleEditCancel}>
                {t("common.cancel")}
              </EditorButton>
              <EditorButton
                variant="contained"
                onClick={handleEditSubmit}
                disabled={editText.trim().length === 0}
              >
                {t("i18n-next54.composer.send")}
              </EditorButton>
            </FlexRow>
          </FlexColumn>
        </div>
      );
    }
    return (
      <div
        className={messageClass}
        data-focus-id={message.id ? `message-${message.id}` : undefined}
      >
        <div className="message-body">
          <div className="message-content">
            {message.role === "assistant" &&
              timelineToolCalls.length > 0 &&
              !message.agent_execution_id && ( // Don't render tool cards for agent tasks here (they are in AgentExecutionView)
                <ToolCallTimeline
                  toolCalls={timelineToolCalls}
                  toolResultsByCallId={toolResultsByCallId}
                  messageCreatedAt={message.created_at}
                  threadId={threadId ?? message.thread_id}
                />
              )}
            {(message.role === "assistant" || message.role === "user") && (
              <>
                {isString(message.content) &&
                  renderTextContent(message.content, message.id || 0)}
                {Array.isArray(content) &&
                  (isMediaOnlyContent(content) &&
                  ((message.media_generation?.mode ?? "chat") !== "chat" ||
                    content.length > 1) ? (
                    <MediaOutputGroup message={message} mediaContents={content} />
                  ) : (
                    content.map((c: MessageContent, i: number) => {
                      // Guard against null / non-object blocks so the renderer's
                      // switch on `c.type` can't crash on a malformed block.
                      if (!c || !isObjectLike(c)) {
                        return null;
                      }
                      return (
                        <MessageContentRenderer
                          key={`${message.id}-content-${c.type}-${i}`}
                          content={c}
                          renderTextContent={renderTextContent}
                          index={i}
                        />
                      );
                    })
                  ))}
              </>
            )}
            {!message.agent_execution_id &&
              widgetToolCalls.map((tc, index) => {
                const Widget = inlineToolWidgetFor(tc.name);
                if (!Widget) return null;
                return (
                  <Widget
                    key={tc.id ?? `${tc.name}-${index}`}
                    toolCall={tc}
                    result={
                      tc.id ? toolResultsByCallId?.[String(tc.id)]?.content : undefined
                    }
                    threadId={threadId ?? message.thread_id}
                  />
                );
              })}
          </div>
          {hasNonEmptyContent && !hideActions && (
            // Claude's order: a reply leads with Copy and Retry, and its model
            // trails as a muted label that names the time on hover. A prompt
            // shows when it was sent, then Edit and Copy.
            <div
              className={`message-actions${versionNav ? " has-versions" : ""}`}
            >
              {versionNav && <VersionSwitcher nav={versionNav} />}
              {message.role === "user" && formattedTime && (
                <span className="message-timestamp">{formattedTime}</span>
              )}
              {canEditAndResend && (
                <ToolbarIconButton
                  icon={<EditOutlinedIcon fontSize="small" />}
                  tooltip={t("i18n-next54.message.editAndResend")}
                  ariaLabel={t("i18n-next54.message.editAndResend")}
                  onClick={handleEditAndResend}
                />
              )}
              <CopyButton
                value={replyCopyText ?? copyText}
                buttonSize="small"
                tooltip={t("i18n-next54.message.copyMessage")}
              />
              {message.role === "assistant" && onRegenerate && (
                <ToolbarIconButton
                  icon={<RefreshIcon fontSize="small" />}
                  tooltip={t("i18n-next54.message.regenerate")}
                  ariaLabel={t("i18n-next54.message.regenerate")}
                  onClick={onRegenerate}
                />
              )}
              {message.role === "assistant" && message.model && (
                <Tooltip
                  title={
                    formattedTime
                      ? `${message.model} · ${formattedTime}`
                      : message.model
                  }
                >
                  <span className="message-model">{message.model}</span>
                </Tooltip>
              )}
              {message.role === "assistant" && !message.model && formattedTime && (
                <span className="message-timestamp">{formattedTime}</span>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }
);

MessageView.displayName = "MessageView";
