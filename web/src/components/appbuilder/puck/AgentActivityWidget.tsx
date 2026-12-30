/** @jsxImportSource @emotion/react */
/**
 * Shows live agent work and replays the owned run's stored activity after reload.
 *
 * Bound to `op:<id>/exec#transcript`. A run that drives a model through a tool
 * loop takes minutes. Without this widget the app shows a progress bar for all
 * of that time and then the result.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { useTheme } from "@mui/material/styles";
import { ExpandMoreIcon } from "@nodetool-ai/ui/icons";
import {
  isOperationRunning,
  operationTranscript,
  parseBinding,
  type ActivityEntry
} from "@nodetool-ai/app-runtime";

import { Box, AlertBanner, Caption, Collapse, FlexColumn, FlexRow, Label, ScrollArea, ShimmerText, StatusPill, EditorButton, LoadingSpinner, Text, TruncatedText, SPACING } from "../../ui_primitives";
import { getToolIcon } from "../../chat/message/toolCallIcon";
import { MessageView } from "../../chat/message/MessageView";
import { createStyles as createChatStyles } from "../../chat/thread/ChatThreadView.styles";
import { transcriptToMessages } from "./agentTranscriptMessages";
import {
  useAppRuntimeContext,
  useRuntimeSelector
} from "../runtime/AppRuntimeContext";
import { MarkdownBlock } from "./widgets";
import { useAppOperationRun } from "../../../hooks/useAppOperationRun";
import { useRunLogs, useRunLiveUpdates } from "../../../serverState/useRuns";
import { replayAppRunActivity } from "../../../serverState/appRunActivity";
import { useRunInspection } from "../../../hooks/useRunInspection";
import { AskRunAgentButton } from "../../runs/AskRunAgentButton";
import ReportBugButton from "../../support/ReportBugButton";
import "./AgentActivityWidget.css";

interface AgentActivityWidgetProps {
  id: string;
  binding?: string;
  label?: string;
  height?: number;
  placeholder?: string;
}

const NO_ENTRIES: ReadonlyArray<ActivityEntry> = [];
const noThoughtState = (): undefined => undefined;
const ignoreThoughtToggle = (): void => undefined;

/** What the editor shows before any run, so the widget can be laid out. */
const sampleActivity = (t: TFunction): ReadonlyArray<ActivityEntry> => [
  { kind: "text", text: t("i18n-next69.appBuilder.agentActivity.sample.readingStoryboard") },
  {
    kind: "tool",
    id: "sample",
    name: "edit_timeline",
    label: t("i18n-next69.appBuilder.agentActivity.sample.editingTimeline"),
    status: "done",
    result: t("i18n-next69.appBuilder.agentActivity.sample.appliedEdits")
  }
];

const RAIL_WIDTH = 20;
const ROW_HEIGHT = 22;

/** The op names a batch call carries, from its arguments or its result text. */
const opNames = (entry: ToolEntry): string[] => {
  const args = entry.args;
  const fromArgs = Array.isArray(args?.ops)
    ? (args.ops as unknown[]).flatMap((op) =>
        typeof op === "object" && op !== null && typeof (op as { op?: unknown }).op === "string"
          ? [(op as { op: string }).op]
          : []
      )
    : [];
  // A result can be cut short, so read the names out of the text, not by parsing it.
  const names = fromArgs.length
    ? fromArgs
    : Array.from((entry.result ?? "").matchAll(/"op":"([a-z0-9_]+)"/g), (m) => m[1]);
  return names.map((name) => name.replace(/^ui_(timeline_)?/, ""));
};

/** "move_track ×3, add_clip" — the distinct ops of a batch, with repeat counts. */
const opSummary = (names: readonly string[]): string | null => {
  if (names.length === 0) return null;
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return Array.from(counts, ([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join(", ");
};

const prettyResult = (text: string): string => {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
};

type ToolEntry = Extract<ActivityEntry, { kind: "tool" }>;

/**
 * One tool call, phrased and laid out like the chat's tool-call timeline: a
 * glyph and hairline rail, a one-line sentence, the ops it carried in mono,
 * and the raw result one click away.
 */
const ToolRow: React.FC<{ entry: ToolEntry; connected: boolean; runId?: string; spanId?: string }> = ({
  entry,
  connected,
  runId,
  spanId
}) => {
  const { t } = useTranslation();
  const { openRunInspection } = useRunInspection();
  const [open, setOpen] = useState(false);
  const Icon = getToolIcon(entry.name);
  const running = entry.status === "running";
  const failed = entry.status === "error";
  const detail = opSummary(opNames(entry));
  const result = entry.result?.trim() ? prettyResult(entry.result) : null;
  const toggle = useCallback(() => setOpen((value) => !value), []);
  const onKeyDown = useCallback((event: React.KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      setOpen((value) => !value);
    }
  }, []);

  return (
    <Box
      sx={{ gridTemplateColumns: `${RAIL_WIDTH}px 1fr` }} className="nt-web-agent-activity-widget-bd83ba-sx-1"
    >
      <FlexColumn align="center" sx={{ minHeight: ROW_HEIGHT }} aria-hidden>
        <FlexRow
          align="center"
          justify="center"
          sx={{ width: RAIL_WIDTH, height: ROW_HEIGHT, color: failed
              ? "error.main"
              : running
                ? "primary.main"
                : "text.disabled" }} className="nt-web-agent-activity-widget-bd83ba-sx-2"
        >
          <Icon />
        </FlexRow>
        {connected ? (
          <Box className="nt-web-agent-activity-widget-bd83ba-sx-3" />
        ) : null}
      </FlexColumn>
      <Box className="nt-web-agent-activity-widget-bd83ba-sx-4">
        <FlexRow
          align="center"
          fullWidth
          gap={SPACING.xs}
          role={result ? "button" : undefined}
          tabIndex={result ? 0 : undefined}
          aria-expanded={result ? open : undefined}
          onClick={result ? toggle : undefined}
          onKeyDown={result ? onKeyDown : undefined}
          sx={{ minHeight: ROW_HEIGHT, ml: -SPACING.sm, cursor: result ? "pointer" : "default", "&:hover": result ? { bgcolor: "action.hover" } : undefined }} className="nt-web-agent-activity-widget-bd83ba-sx-5"
        >
          <Text
            component="span"
            size="small"
            truncate
            sx={{ color: running ? "text.primary" : "text.secondary" }} className="nt-web-agent-activity-widget-bd83ba-sx-6"
          >
            {running ? <ShimmerText>{entry.label}</ShimmerText> : entry.label}
          </Text>
          {detail ? (
            <TruncatedText
              component="span"
              color="secondary"
              className="nt-web-agent-activity-widget-bd83ba-sx-7"
            >
              {detail}
            </TruncatedText>
          ) : null}
          <Box className="nt-web-agent-activity-widget-bd83ba-sx-8" />
          {failed ? (
            <Caption component="span" className="nt-web-agent-activity-widget-bd83ba-sx-9">
              {t("i18n-next69.appBuilder.agentActivity.failed")}
            </Caption>
          ) : null}
          {result ? (
            <ExpandMoreIcon
              className="chevron nt-web-agent-activity-widget-bd83ba-sx-10"
              aria-hidden
              sx={{ opacity: open ? 1 : 0, transform: open ? "rotate(180deg)" : "none" }}
            />
          ) : null}
        </FlexRow>
        {result ? (
          <Collapse in={open} timeout="auto" unmountOnExit>
            <ScrollArea
              component="pre"
              maxHeight={240}
              className="nt-web-agent-activity-widget-bd83ba-sx-11"
            >
              {result}
            </ScrollArea>
          </Collapse>
        ) : null}
        {runId && spanId ? <FlexRow gap={SPACING.xs}>
          <EditorButton onClick={() => openRunInspection({ runId, spanId })}>{t("i18n-next69.appBuilder.agentActivity.viewTrace")}</EditorButton>
          <AskRunAgentButton runId={runId} spanId={spanId} />
        </FlexRow> : null}
      </Box>
    </Box>
  );
};

/** Historical inspection always reads the explicitly selected run. */
export function StoredRunActivity({ runId }: { runId: string }): React.ReactElement {
  const { t } = useTranslation();
  const logs = useRunLogs(runId, { source: "agent", include_content: true, limit: 100 });
  const pages = logs.data?.pages ?? [];
  const unavailable = pages.some((page) => page.content_state !== "available");
  const activity = logs.error || unavailable ? [] : replayAppRunActivity(pages.flatMap((page) => page.logs));
  return <FlexColumn gap={SPACING.sm}>
    <Text weight={600}>{t("i18n-next69.appBuilder.agentActivity.recordedActivity")}</Text>
    {logs.isLoading ? <LoadingSpinner text={t("i18n-next69.appBuilder.agentActivity.loadingActivity")} /> : null}
    {logs.error ? <AlertBanner severity="error" action={<ReportBugButton context={{ source: "operation-failure", summary: t("i18n-next69.appBuilder.agentActivity.historicalLoadFailed"), errorText: logs.error.message }} />}>{logs.error.message}</AlertBanner> : null}
    {unavailable ? <Caption>{t("i18n-next69.appBuilder.agentActivity.contentState", { state: pages[0]?.content_state })}</Caption> : null}
    {activity.map(({ key, entry, spanId }, index) => entry.kind === "tool"
      ? <ToolRow key={key} entry={entry} runId={runId} spanId={spanId} connected={activity[index + 1]?.entry.kind === "tool"} />
      : <MarkdownBlock key={key} text={entry.text} />)}
    {pages.some((page) => page.limited || page.truncated) ? <Caption>{t("i18n-next69.appBuilder.agentActivity.recordingLimited")}</Caption> : null}
    {logs.hasNextPage && !unavailable ? <EditorButton loading={logs.isFetchingNextPage} onClick={() => void logs.fetchNextPage()}>{t("i18n-next69.appBuilder.agentActivity.loadMore")}</EditorButton> : null}
  </FlexColumn>;
}

export const AgentActivityWidget: React.FC<AgentActivityWidgetProps> = (
  props
) => {
  const { t } = useTranslation();
  const theme = useTheme();
  // MessageView has no styles of its own: the chat list scopes them to its descendants.
  const chatStyles = useMemo(() => createChatStyles(theme).chatMessagesList, [theme]);
  const { designMode, instanceId } = useAppRuntimeContext();
  const ref = parseBinding(props.binding);
  const operationId = ref?.kind === "execution" ? ref.operationId : null;
  const entries = useRuntimeSelector((state) =>
    operationId ? operationTranscript(state, operationId) : NO_ENTRIES
  );
  const running = useRuntimeSelector((state) =>
    operationId ? isOperationRunning(state, operationId) : false
  );
  const { runId, liveRunMatches, historyLoading, historyError, historyLimited, traceIncomplete } = useAppOperationRun(operationId);
  const logs = useRunLogs(runId, { source: "agent", include_content: true, limit: 500 });
  const pages = logs.data?.pages ?? [];
  useRunLiveUpdates(pages[0]?.run?.id ?? runId);
  const readError = historyError ?? logs.error;
  const expired = pages.some((page) => page.content_expired);
  const excluded = pages.some((page) => page.content_state === "public" || page.content_state === "suppressed");
  const stored = expired || excluded || readError ? [] : replayAppRunActivity(pages.flatMap((page) => page.logs));
  const useLive = !expired && !excluded && !readError && running && (liveRunMatches || !instanceId);
  const shown = designMode ? entries.length ? entries : sampleActivity(t) : useLive ? entries : stored.map((item) => item.entry);
  const { openRunInspection } = useRunInspection();
  const { messages, toolResultsByCallId } = useMemo(
    () => transcriptToMessages(shown),
    [shown]
  );

  // Follow the newest entry while the agent works, the way a log does.
  const scroller = useRef<HTMLDivElement>(null);
  const last = shown[shown.length - 1];
  const lastSize = last?.kind === "text" ? last.text.length : last?.status;
  useEffect(() => {
    const element = scroller.current;
    if (running && element) {
      element.scrollTop = element.scrollHeight;
    }
  }, [running, shown.length, lastSize]);

  if (!designMode && !running && shown.length === 0 && !runId && !historyLoading && !readError && !historyLimited) {
    return props.placeholder ? (
      <Caption color="secondary">{props.placeholder}</Caption>
    ) : null;
  }
  return (
    <FlexColumn gap={SPACING.sm} fullWidth>
      <FlexRow gap={SPACING.sm} align="center" fullWidth>
        {props.label ? <Label>{props.label}</Label> : null}
        {running ? <StatusPill tone="rendering">{t("i18n-next69.appBuilder.agentActivity.working")}</StatusPill> : null}
        {runId ? <EditorButton onClick={() => openRunInspection({ runId })}>{t("i18n-next69.appBuilder.agentActivity.viewTrace")}</EditorButton> : null}
        {runId ? <AskRunAgentButton runId={runId} /> : null}
      </FlexRow>
      {historyLoading || logs.isLoading ? <LoadingSpinner text={t("i18n-next69.appBuilder.agentActivity.loadingActivity")} /> : null}
      {historyLimited ? <Caption>{t("i18n-next69.appBuilder.agentActivity.historyLimited")}</Caption> : null}
      {expired ? <Caption>{t("i18n-next69.appBuilder.agentActivity.contentExpired")}</Caption> : excluded ? <Caption>{t("i18n-next69.appBuilder.agentActivity.contentUnavailable")}</Caption> : null}
      {readError ? <AlertBanner severity="error" action={<ReportBugButton context={{ source: "operation-failure", summary: t("i18n-next69.appBuilder.agentActivity.runLoadFailed"), errorText: readError.message }} />}>{readError.message}</AlertBanner> : null}
      {runId && !logs.isLoading && !useLive && !expired && !excluded && !readError && shown.length === 0
        ? <Caption>{props.placeholder ?? t("i18n-next69.appBuilder.agentActivity.noActivity")}</Caption> : null}
      <ScrollArea ref={scroller} thin maxHeight={props.height ?? 360}>
        <FlexColumn gap={SPACING.xs} fullWidth>
          {useLive || designMode
            ? <div css={[chatStyles, { maxWidth: "100%" }]} className="chat-messages-list">
                {messages.map((message) => (
                  <MessageView
                    key={message.id}
                    message={message}
                    isThoughtExpanded={noThoughtState}
                    onToggleThought={ignoreThoughtToggle}
                    toolResultsByCallId={toolResultsByCallId}
                    hideActions
                  />
                ))}
              </div>
            : shown.map((entry, index) =>
            entry.kind === "tool" ? (
              <ToolRow
                key={entry.id}
                entry={entry}
                runId={!useLive && runId ? runId : undefined}
                spanId={!useLive ? stored[index]?.spanId : undefined}
                connected={shown[index + 1]?.kind === "tool"}
              />
            ) : (
              <Box key={`text-${index}`} className="nt-web-agent-activity-widget-bd83ba-sx-12">
                <MarkdownBlock text={entry.text} />
              </Box>
            )
          )}
        </FlexColumn>
      </ScrollArea>
      {pages.some((page) => page.truncated || page.limited) ? <Caption>{t("i18n-next69.appBuilder.agentActivity.recordingLimited")}</Caption> : null}
      {traceIncomplete ? <Caption>{t("i18n-next69.appBuilder.agentActivity.browserActivityMissing")}</Caption> : null}
      {!traceIncomplete && pages.some((page) => page.incomplete) ? <Caption>{t("i18n-next69.appBuilder.agentActivity.recordingIncomplete")}</Caption> : null}
      {logs.hasNextPage && !expired && !excluded ? <EditorButton loading={logs.isFetchingNextPage} onClick={() => void logs.fetchNextPage()}>{t("i18n-next69.appBuilder.agentActivity.loadMore")}</EditorButton> : null}
    </FlexColumn>
  );
};
