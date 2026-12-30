/** @jsxImportSource @emotion/react */
import { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ReactNode } from "react";
import { useTheme } from "@mui/material/styles";
import { useShallow } from "zustand/react/shallow";
import { useMediaQuery } from "@mui/material";
import AddIcon from "@mui/icons-material/AddOutlined";
import GraphicEqIcon from "@mui/icons-material/GraphicEq";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import StopIcon from "@mui/icons-material/Stop";
import MovieIcon from "@mui/icons-material/Movie";
import SubtitlesIcon from "@mui/icons-material/Subtitles";
import AudioFileIcon from "@mui/icons-material/AudioFile";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import DescriptionOutlinedIcon from "@mui/icons-material/DescriptionOutlined";
import MicNoneIcon from "@mui/icons-material/MicNone";
import AccountTreeOutlinedIcon from "@mui/icons-material/AccountTreeOutlined";
import ErrorBanner from "../../components/support/ErrorBanner";
import {
  FlexColumn,
  FlexRow,
  Box,
  Text,
  EditorButton,
  Toolbar,
  ToolbarIconButton,
  UndoRedoButtons,
  EmptyState,
  AlertBanner,
  Caption,
  LoadingSpinner,
  Tooltip,
  EditorMenu,
  MenuItemPrimitive,
  SPACING,
  BORDER_RADIUS,
  TYPOGRAPHY,
  CONTROL,
  TruncatedText,
  Z_INDEX
} from "../../components/ui_primitives";
import type { DocumentBarRender } from "../../components/ui_primitives";
import { formatDuration } from "../../utils/formatUtils";
import { getErrorMessage } from "../../utils/errorHandling";
import { useInStudio } from "../../studio/StudioContext";
import {
  useScript,
  useScriptCast,
  useScriptTitle,
  useScriptSetup,
  useScriptStore,
  useScriptStoryboardLink,
  useScriptCanUndo,
  useScriptCanRedo
} from "./ScriptStore";
import {
  dismissVoicingRun,
  readVoicingRun,
  retryVoicing,
  useVoicingLive,
  voiceAll,
  type VoicingRun
} from "./scriptVoicing";
import { formatUsd } from "@nodetool-ai/model-pricing";
import {
  useVoiceCostEstimate,
  type VoiceCostEstimate
} from "./useVoiceCostEstimate";
import { exportScriptSubtitles } from "@nodetool-ai/script-editor/scriptSubtitles";
import { redoScript, undoScript } from "../scriptTimelineSync";
import { useScriptPlaythrough } from "./useScriptPlaythrough";
import { useScriptWriting } from "./scriptWrites";
import { useAssembleScriptTimeline } from "./useAssembleScriptTimeline";
import {
  scriptFileBase,
  useScriptAudioExport
} from "./useScriptAudioExport";
import { ScriptSections, type ScriptLineRowProps } from "@nodetool-ai/script-editor";
import { WebScriptTools } from "../scriptTools";
import ScriptLineRow, { TEXT_INSET } from "./ScriptLineRow";
import { useScriptCrossEditorSlots } from "./scriptCrossEditorContext";
import { useScriptLineFocus } from "./useScriptLineFocus";
import StoryboardLinkControl from "./StoryboardLinkControl";
import ScriptSaveIndicator from "./ScriptSaveIndicator";
import { scriptWorkflowMedia } from "./scriptWorkflowMedia";
import {
  SendToWorkflowButton,
  SendToWorkflowMenu
} from "../../components/workflows/SendToWorkflowMenu";
import { useContextCommands } from "../../hooks/useContextCommands";
import type { ContextCommand } from "../../stores/CommandMenuStore";

interface ScriptDocumentPaneProps {
  scriptId: string;
  readOnly: boolean;
  /** Whether the pane's tab is on screen; lists its commands in the Cmd+K menu. */
  active?: boolean;
  /**
   * Draws the document bar (a workspace tab). The header leaves the pane:
   * the save status, history and actions go to the bar, and the line, word
   * and voice counts to a status line under the lines.
   */
  documentBar?: DocumentBarRender;
}

const LinkedLine = memo(function LinkedLine(props: ScriptLineRowProps) {
  const { useScriptLineShotLink } = useScriptCrossEditorSlots();
  const link = useScriptLineShotLink(props.scriptId, props.line.id);
  return <ScriptLineRow {...props} {...link} />;
});

/** A quiet pill of document facts in the header ("4 lines", "2 voices"). */
const MetaChip = ({
  icon,
  children
}: {
  icon?: ReactNode;
  children: ReactNode;
}) => (
  <FlexRow
    component="span"
    align="center"
    gap={SPACING.xs}
    sx={{
      flexShrink: 0,
      height: CONTROL.height.sm,
      paddingX: SPACING.lg,
      borderRadius: BORDER_RADIUS.pill,
      border: "1px solid",
      borderColor: "divider",
      backgroundColor: "action.hover",
      color: "text.secondary",
      whiteSpace: "nowrap",
      ...TYPOGRAPHY.sans.label
    }}
  >
    {icon}
    {children}
  </FlexRow>
);

/**
 * *Voice all* with what the click costs on it.
 *
 * The price sits in the label rather than beside it, so it reads as this
 * button's price and not as some figure the toolbar happens to carry. A script
 * whose speech models publish only per-token rates shows the plain label and
 * says why in the tooltip — a synthesized "$0" would be a lie about a billed
 * call.
 */
const VoiceAllButton = ({
  estimate,
  onClick
}: {
  estimate: VoiceCostEstimate;
  onClick: () => void;
}) => {
  const { t } = useTranslation();
  const { lineCount, characters, cost, pricedLineCount, breakdowns, reasons, notes } =
    estimate;
  const priced = pricedLineCount > 0 && cost > 0;
  const partial = priced && pricedLineCount < lineCount;

  return (
    <Tooltip
      placement="bottom"
      title={
        <FlexColumn gap={SPACING.micro}>
          <Text size="small">
            {lineCount === 0
              ? t("i18n-next25.script.document.everyLineVoiced")
              : t("i18n-next25.script.document.voiceEstimate", {
                  count: lineCount,
                  characters,
                  price: priced ? t("i18n-next25.script.document.aboutPrice", { price: formatUsd(cost) }) : "",
                  partial: partial ? t("i18n-next25.script.document.partialPricing", { pricedLineCount, lineCount }) : ""
                })}
          </Text>
          {breakdowns.map((breakdown) => (
            <Caption key={breakdown} color="secondary">
              {breakdown}
            </Caption>
          ))}
          {reasons.map((reason) => (
            <Caption key={reason} color="secondary">
              {reason}
            </Caption>
          ))}
          {priced &&
            notes.map((note) => (
              <Caption key={note} color="secondary">
                {note}
              </Caption>
            ))}
          {priced && (
            <Caption color="secondary">
              {t("i18n-next25.script.document.providerListPriceNote")}
            </Caption>
          )}
        </FlexColumn>
      }
    >
      <EditorButton
        size="small"
        variant="contained"
        startIcon={<GraphicEqIcon />}
        onClick={onClick}
      >
        {priced ? t("i18n-next25.script.document.voiceAllPrice", { price: formatUsd(cost) }) : t("i18n-next25.script.document.voiceAll")}
      </EditorButton>
    </Tooltip>
  );
};

/** The first words of a line, for naming it in the failure list. */
const lineLabel = (text: string): string => {
  const trimmed = text.trim();
  if (trimmed === "") {
    return "";
  }
  return trimmed.length > 60 ? `${trimmed.slice(0, 60)}…` : trimmed;
};

/**
 * What the last *Voice all* did (F8).
 *
 * The guided flow writes stage `done` and opens this editor before the takes
 * arrive (PRD § 9.3), so the creator lands here with speech still being made
 * and, until now, learned nothing when a line produced no audio: the batch
 * caught each failure and logged it to a console nobody has open. The run is on
 * the document, so this strip says which state it is in — queued, running with
 * a count, or completed — names every line that failed with the reason it gave,
 * and retries them through the same path that voiced the rest.
 *
 * A queued or running record with no run going in this page was left by a page
 * that closed mid-run. No take is still coming, so it reads as stopped rather
 * than as a spinner that never ends.
 *
 * A script nobody has voiced carries no record, and this renders nothing.
 */
const VoicingStrip = ({
  scriptId,
  readOnly
}: {
  scriptId: string;
  readOnly?: boolean;
}) => {
  const { t } = useTranslation();
  const setup = useScriptSetup(scriptId);
  const lineText = useScriptStore(
    useShallow((state) => {
      const map: Record<string, string> = {};
      for (const section of state.scripts[scriptId]?.sections ?? []) {
        for (const line of section.lines) {
          map[line.id] = line.text;
        }
      }
      return map;
    })
  );
  const [retrying, setRetrying] = useState<readonly string[]>([]);
  const [retryError, setRetryError] = useState<string | null>(null);
  const live = useVoicingLive(scriptId);
  // Voicing refuses while a write replaces the lines.
  const writing = useScriptWriting(scriptId);

  const run: VoicingRun | null = readVoicingRun(setup);

  const retry = useCallback(
    (lineIds: readonly string[]) => {
      setRetrying(lineIds);
      setRetryError(null);
      // A refused retry (another tab voicing, a write in progress) has to say
      // so; left to `.finally` it became an unhandled rejection.
      void retryVoicing(scriptId, lineIds)
        .catch((error: unknown) =>
          setRetryError(
            getErrorMessage(error, t("i18n-next25.script.line.voicingFailed"))
          )
        )
        .finally(() => setRetrying([]));
    },
    [scriptId, t]
  );

  if (!run || (run.total === 0 && run.failed.length === 0)) {
    return null;
  }

  const stopped = run.status !== "completed" && !live;

  if (run.status === "queued" && !stopped) {
    return (
      <AlertBanner severity="info" compact sx={{ marginX: SPACING.md }}>
        {t("i18n-next25.script.document.voicingQueued", { count: run.total })}
      </AlertBanner>
    );
  }

  if (run.status === "running" && !stopped) {
    return (
      <AlertBanner severity="info" compact sx={{ marginX: SPACING.md }}>
        <FlexRow align="center" gap={SPACING.xs}>
          <LoadingSpinner inline size={16} />
          <Text size="smaller">
            {t("i18n-next25.script.document.voicingProgress", { count: run.total, completed: run.voiced + run.failed.length, total: run.total, failed: run.failed.length })}
          </Text>
        </FlexRow>
      </AlertBanner>
    );
  }

  const busy = retrying.length > 0 || live || writing;

  if (run.failed.length === 0 && !stopped) {
    return (
      <AlertBanner
        severity="success"
        compact
        onClose={readOnly ? undefined : () => dismissVoicingRun(scriptId)}
        sx={{ marginX: SPACING.md }}
      >
        {t("i18n-next25.script.document.voicedComplete", { count: run.voiced })}
      </AlertBanner>
    );
  }

  return (
    <AlertBanner
      severity="warning"
      compact
      onClose={readOnly ? undefined : () => dismissVoicingRun(scriptId)}
      sx={{ marginX: SPACING.md }}
    >
      <FlexColumn gap={SPACING.xs}>
        <Text size="smaller">
          {t("i18n-next25.script.document.voicingSummary", {
            count: run.total,
            stoppedPrefix: stopped ? t("i18n-next25.script.document.stoppedPrefix") : "",
            voiced: run.voiced,
            total: run.total,
            failureSummary: run.failed.length > 0 ? t("i18n-next25.script.document.failureSummary", { count: run.failed.length }) : "",
            continuePrompt: stopped && !readOnly ? t("i18n-next25.script.document.continuePrompt") : ""
          })}
        </Text>
        {run.failed.length === 0 ? null : (
          <FlexColumn
            gap={SPACING.xs}
            component="ul"
            sx={{ margin: 0, paddingLeft: 0, listStyle: "none" }}
          >
            {run.failed.map((failure) => (
              <FlexRow
                key={failure.lineId}
                component="li"
                gap={SPACING.sm}
                align="center"
                wrap
              >
                <Caption>
                  {`${lineLabel(lineText[failure.lineId] ?? "") ? t("i18n-next25.script.document.lineLabel", { text: lineLabel(lineText[failure.lineId] ?? "") }) : t("i18n-next25.script.document.emptyLine")} — ${failure.error}`}
                </Caption>
                {readOnly ? null : (
                  <EditorButton
                    size="small"
                    variant="text"
                    disabled={busy}
                    onClick={() => retry([failure.lineId])}
                  >
                    {t("i18n-next25.script.document.retry")}
                  </EditorButton>
                )}
              </FlexRow>
            ))}
          </FlexColumn>
        )}
        {retryError && <Caption color="error">{retryError}</Caption>}
        {readOnly || run.failed.length < 2 ? null : (
          <FlexRow>
            <EditorButton
              size="small"
              variant="outlined"
              disabled={busy}
              onClick={() => retry(run.failed.map((failure) => failure.lineId))}
            >
              {retrying.length > 0
                ? t("i18n-next25.script.document.retrying")
                : t("i18n-next25.script.document.retryAll", { count: run.failed.length })}
            </EditorButton>
          </FlexRow>
        )}
      </FlexColumn>
    </AlertBanner>
  );
};

const ScriptDocumentPane = ({
  scriptId,
  readOnly,
  active = false,
  documentBar
}: ScriptDocumentPaneProps) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const inStudio = useInStudio();
  const { sections, timelineId } = useScript(scriptId);
  // A linked board means the cut carries picture as well as voice, so the
  // button stops promising a voiceover track and offers the whole video.
  const storyboardId = useScriptStoryboardLink(scriptId);
  const title = useScriptTitle(scriptId);
  const castCount = useScriptCast(scriptId).length;
  const addLine = useScriptStore((s) => s.addLine);
  const addSection = useScriptStore((s) => s.addSection);
  const canUndo = useScriptCanUndo(scriptId);
  const canRedo = useScriptCanRedo(scriptId);
  // Undo and redo bring the assembled timeline along when a take changes.
  const onUndo = useCallback(() => undoScript(scriptId), [scriptId]);
  const onRedo = useCallback(() => redoScript(scriptId), [scriptId]);
  const { playing, currentLineId, play, stop } =
    useScriptPlaythrough(scriptId);
  // A shot's "Appears in" chip opens the script at one line; playback's own
  // highlight wins while it runs.
  const focusedLineId = useScriptLineFocus(scriptId, sections.length > 0);
  const highlightedLineId = currentLineId ?? focusedLineId;
  const [voicingAll, setVoicingAll] = useState(false);
  const [voiceAllError, setVoiceAllError] = useState<string | null>(null);
  // A run started elsewhere in this page, such as the guided flow's last step,
  // is voicing these lines already: a second Voice all would pay for them twice.
  const voicingLive = useVoicingLive(scriptId);
  // A write the agent started replaces these lines, so voicing them now would
  // pay for takes the write throws away. Voicing refuses it.
  const writing = useScriptWriting(scriptId);
  // The write replaces every line with what the writer returns, so an edit
  // typed meanwhile would be thrown away. The lines lock until it lands.
  const linesReadOnly = readOnly || writing;
  const [moreAnchor, setMoreAnchor] = useState<HTMLElement | null>(null);
  const [sendAnchor, setSendAnchor] = useState<HTMLElement | null>(null);
  const { assemble, assembling, error: assembleError } =
    useAssembleScriptTimeline();
  const [dismissedAssembleError, setDismissedAssembleError] = useState<
    string | null
  >(null);
  const { exportAudio, exporting: exportingAudio } =
    useScriptAudioExport(scriptId);

  const onVoiceAll = useCallback(async () => {
    setVoicingAll(true);
    setVoiceAllError(null);
    try {
      await voiceAll(scriptId);
    } catch (error) {
      // voiceAll refuses while a write or another tab holds the script.
      setVoiceAllError(
        getErrorMessage(error, t("i18n-next25.script.line.voicingFailed"))
      );
    } finally {
      setVoicingAll(false);
    }
  }, [scriptId, t]);

  // What the click above is about to spend, over the same lines it will voice.
  const voiceCost = useVoiceCostEstimate(scriptId);

  const onSendToTimeline = useCallback(() => {
    void assemble(scriptId).catch(() => {
      // Errors surface via the hook's `error`; swallow to keep the click quiet.
    });
  }, [assemble, scriptId]);

  const onExportSubtitles = useCallback(() => {
    const script = useScriptStore.getState().getScript(scriptId);
    if (!script) return;
    const result = exportScriptSubtitles(script, { format: "srt" });
    if (!result) return;
    const base = scriptFileBase(script.title);
    const blob = new Blob([result.text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${base}.${result.format}`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [scriptId]);

  // Every header stat from one walk; `hasVoicedLine` used to rescan the whole
  // document on each render.
  const { lineCount, wordCount, hasVoicedLine, allVoiced, voicedDurationMs } = useMemo(() => {
    let lines = 0;
    let words = 0;
    let voiced = false;
    let voicedLines = 0;
    let durationMs = 0;
    for (const section of sections)
      for (const line of section.lines) {
        lines += 1;
        const trimmed = line.text.trim();
        if (trimmed) words += trimmed.split(/\s+/).length;
        const take = line.takes.find((t) => t.id === line.currentTakeId);
        if (take) {
          voiced = true;
          voicedLines += 1;
          durationMs += take.durationMs + (line.pauseAfterMs ?? 0);
        }
      }
    return {
      lineCount: lines,
      wordCount: words,
      hasVoicedLine: voiced,
      allVoiced: lines > 0 && voicedLines === lines,
      voicedDurationMs: durationMs
    };
  }, [sections]);
  const isEmpty = lineCount === 0;
  const durationLabel = voicedDurationMs > 0 ? formatDuration(voicedDurationMs) : null;
  const showAssemble = !readOnly && !inStudio;
  const workflowMedia = useMemo(() => scriptWorkflowMedia(sections), [sections]);

  const menuCommands = useMemo<ContextCommand[]>(() => {
    if (!hasVoicedLine) {
      return [];
    }
    const commands: ContextCommand[] = [];
    if (showAssemble && !assembling) {
      commands.push({
        id: "send-to-timeline",
        label: storyboardId
          ? t("i18n-next25.script.document.assembleVideo")
          : timelineId
            ? t("i18n-next25.script.document.updateTimeline")
            : t("i18n-next25.script.document.sendToTimeline"),
        run: onSendToTimeline
      });
    }
    commands.push({
      id: "export-subtitles",
      label: t("i18n-next25.script.document.exportSubtitlesSrt"),
      run: onExportSubtitles
    });
    if (!exportingAudio) {
      commands.push(
        {
          id: "export-audio-wav",
          label: t("i18n-next25.script.document.exportAudioWav"),
          run: () => void exportAudio("wav")
        },
        {
          id: "export-audio-mp3",
          label: t("i18n-next25.script.document.exportAudioMp3"),
          run: () => void exportAudio("mp3")
        }
      );
    }
    return commands;
  }, [
    hasVoicedLine,
    showAssemble,
    assembling,
    storyboardId,
    timelineId,
    onSendToTimeline,
    onExportSubtitles,
    exportingAudio,
    exportAudio,
    t
  ]);
  useContextCommands(t("i18n-next25.script.document.scriptContext"), menuCommands, active);

  const assembleLabel = storyboardId
    ? t("i18n-next25.script.document.assembleVideo")
    : timelineId
      ? t("i18n-next25.script.document.updateTimeline")
      : t("i18n-next25.script.document.sendToTimeline");

  const chips = (
    <>
      {!isEmpty && (
        <MetaChip>
          {t("i18n-next25.script.document.lineWordCount", {
            lines: t("i18n-next25.script.document.lineCount", { count: lineCount }),
            words: t("i18n-next25.script.document.wordCount", { count: wordCount })
          })}
          {durationLabel ? ` · ${durationLabel}` : ""}
        </MetaChip>
      )}
      {castCount > 0 && (
        <MetaChip icon={<MicNoneIcon fontSize="inherit" />}>
          {t("i18n-next25.script.document.voiceCount", { count: castCount })}
        </MetaChip>
      )}
    </>
  );

  const voiceAllControl =
    voicingAll || voicingLive || writing ? (
      <FlexRow align="center" gap={SPACING.xs}>
        <LoadingSpinner inline size={16} />
        <Text size="smaller">
          {voicingAll || voicingLive ? t("i18n-next25.script.document.voicing") : t("i18n-next25.script.document.writing")}
        </Text>
      </FlexRow>
    ) : (
      <VoiceAllButton
        estimate={voiceCost}
        onClick={() => void onVoiceAll()}
      />
    );

  const playControl = playing ? (
    <EditorButton
      size="small"
      variant="text"
      startIcon={<StopIcon />}
      onClick={stop}
    >
      {t("i18n-next25.script.document.stop")}
    </EditorButton>
  ) : (
    <Tooltip
      title={
        hasVoicedLine
          ? t("i18n-next25.script.document.playCurrentTakesTooltip")
          : t("i18n-next25.script.document.voiceToPlayTooltip")
      }
    >
      <span>
        <EditorButton
          size="small"
          variant="text"
          startIcon={<PlayArrowIcon />}
          onClick={play}
          disabled={!hasVoicedLine}
        >
          {t("i18n-next25.script.document.playThrough")}
        </EditorButton>
      </span>
    </Tooltip>
  );

  const exportingProgress = exportingAudio && (
    <FlexRow align="center" gap={SPACING.xs}>
      <LoadingSpinner inline size={16} />
      <Text size="smaller">
        {t("i18n-next25.script.document.exportingAudio", { format: exportingAudio.toUpperCase() })}
      </Text>
    </FlexRow>
  );

  const exportItems = [
    <MenuItemPrimitive
      key="srt"
      icon={<SubtitlesIcon fontSize="small" />}
      label={t("i18n-next25.script.document.exportSrt")}
      disabled={!hasVoicedLine}
      tooltip={
        hasVoicedLine
          ? undefined
          : t("i18n-next25.script.document.voiceToExportSubtitles")
      }
      onClick={() => {
        setMoreAnchor(null);
        onExportSubtitles();
      }}
    />,
    ...(["wav", "mp3"] as const).map((format) => (
      <MenuItemPrimitive
        key={format}
        icon={<AudioFileIcon fontSize="small" />}
        label={t("i18n-next25.script.document.exportFormat", { format: format.toUpperCase() })}
        disabled={!hasVoicedLine || exportingAudio !== null}
        tooltip={
          hasVoicedLine
            ? undefined
            : t("i18n-next25.script.document.voiceToExportAudio")
        }
        onClick={() => {
          setMoreAnchor(null);
          void exportAudio(format);
        }}
      />
    ))
  ];

  const content = (
    <>
      <VoicingStrip scriptId={scriptId} readOnly={readOnly} />

      {!readOnly && voiceAllError && (
        <ErrorBanner
          compact
          onDismiss={() => setVoiceAllError(null)}
          sx={{ marginX: SPACING.md }}
          report={{
            source: "operation-failure",
            summary: "Voice all failed",
            errorText: voiceAllError
          }}
        >
          {voiceAllError}
        </ErrorBanner>
      )}

      {!readOnly && assembleError && assembleError !== dismissedAssembleError && (
        <ErrorBanner
          compact
          onDismiss={() => setDismissedAssembleError(assembleError)}
          sx={{ marginX: SPACING.md }}
          report={{
            source: "operation-failure",
            summary: "Assemble failed",
            errorText: assembleError
          }}
        >
          {assembleError}
        </ErrorBanner>
      )}

      <FlexColumn
        gap={SPACING.xxl}
        style={{ maxWidth: 1180, width: "100%", margin: "0 auto" }}
        sx={{
          paddingX: isMobile ? SPACING.sm : SPACING.xl,
          paddingY: isMobile ? SPACING.md : SPACING.xl,
          // Rows reflow on the column's own width, not the viewport's:
          // the cast rail and the assistant dock both take from it.
          containerType: "inline-size",
          containerName: "script-lines"
        }}
      >
        {isEmpty && (
          <EmptyState
            title={t("i18n-next25.script.document.emptyScript")}
            description={t("i18n-next25.script.document.emptyScriptDescription")}
            actionText={linesReadOnly ? undefined : t("i18n-next25.script.document.addFirstLine")}
            onAction={linesReadOnly ? undefined : () => addLine(scriptId)}
          />
        )}
        <FlexColumn data-focus-id="script-lines" gap={SPACING.xxl}>
          <WebScriptTools linkedLine={LinkedLine}>
            <ScriptSections
              scriptId={scriptId}
              highlightedLineId={highlightedLineId}
              readOnly={linesReadOnly}
              mobile={isMobile}
            />
          </WebScriptTools>
        </FlexColumn>
        {!linesReadOnly && !isEmpty && (
          <FlexRow
            gap={SPACING.sm}
            sx={{ marginLeft: isMobile ? 0 : `${TEXT_INSET}px` }}
          >
            <EditorButton
              size="small"
              variant="text"
              startIcon={<AddIcon />}
              onClick={() => addSection(scriptId)}
            >
              {t("i18n-next25.script.document.addSection")}
            </EditorButton>
          </FlexRow>
        )}
      </FlexColumn>
    </>
  );

  if (documentBar) {
    // The primary action follows the document: Voice all while any line lacks
    // a take or holds a stale one, and while voicing or a write runs; then
    // Send to timeline (or Update timeline, Assemble video). A stale take
    // still counts as a take in `allVoiced`, so the voice targets decide.
    const assembleIsPrimary =
      showAssemble &&
      allVoiced &&
      voiceCost.lineCount === 0 &&
      !voicingAll &&
      !voicingLive &&
      !writing;
    const assemblePrimary = (
      <EditorButton
        variant="contained"
        density="normal"
        startIcon={<MovieIcon />}
        onClick={onSendToTimeline}
        disabled={assembling || !hasVoicedLine}
        tooltip={
          storyboardId
            ? t("i18n-next25.script.document.assembleStoryboardTooltip")
            : undefined
        }
      >
        {assembling ? t("i18n-next25.script.document.assembling") : assembleLabel}
      </EditorButton>
    );
    const closeMore = () => setMoreAnchor(null);
    return (
      <FlexColumn sx={{ flex: 1, minWidth: 0, height: "100%" }}>
        {documentBar({
          status: readOnly ? undefined : <ScriptSaveIndicator scriptId={scriptId} />,
          history: readOnly ? undefined : (
            <UndoRedoButtons
              canUndo={canUndo && !writing}
              canRedo={canRedo && !writing}
              onUndo={onUndo}
              onRedo={onRedo}
              undoTooltip={t("i18n-next25.script.document.undo")}
              redoTooltip={t("i18n-next25.script.document.redo")}
            />
          ),
          actions: (
            <>
              {exportingProgress}
              {!readOnly && (assembleIsPrimary ? assemblePrimary : voiceAllControl)}
              {playControl}
              {!readOnly && <StoryboardLinkControl scriptId={scriptId} />}
              <ToolbarIconButton
                tooltip={t("i18n-next25.script.document.moreActions")}
                ariaLabel={t("i18n-next25.script.document.moreActions")}
                onClick={(e) => setMoreAnchor(e.currentTarget)}
                icon={<MoreVertIcon fontSize="small" />}
              />
              <EditorMenu anchorEl={moreAnchor} open={!!moreAnchor} onClose={closeMore}>
                {showAssemble && !assembleIsPrimary && (
                  <MenuItemPrimitive
                    icon={<MovieIcon fontSize="small" />}
                    label={assembleLabel}
                    disabled={assembling || !hasVoicedLine}
                    tooltip={
                      hasVoicedLine
                        ? undefined
                        : t("i18n-next25.script.document.voiceToTimelineTooltip")
                    }
                    onClick={() => {
                      closeMore();
                      onSendToTimeline();
                    }}
                  />
                )}
                {!inStudio && (
                  <MenuItemPrimitive
                    icon={<AccountTreeOutlinedIcon fontSize="small" />}
                    label={t("i18n-next25.script.document.sendTakesToWorkflow")}
                    disabled={workflowMedia.length === 0}
                    dividerAfter
                    onClick={() => {
                      setSendAnchor(moreAnchor);
                      closeMore();
                    }}
                  />
                )}
                {exportItems}
              </EditorMenu>
              {sendAnchor && (
                <SendToWorkflowMenu
                  items={workflowMedia}
                  anchorEl={sendAnchor}
                  onClose={() => setSendAnchor(null)}
                />
              )}
            </>
          )
        })}
        <FlexColumn
          data-focus-id="script-document"
          gap={SPACING.md}
          sx={{ flex: 1, minHeight: 0, overflowY: "auto", pt: SPACING.md }}
        >
          {content}
        </FlexColumn>
        {(!isEmpty || castCount > 0) && (
          <FlexRow
            className="script-status-line"
            align="center"
            gap={SPACING.sm}
            sx={{
              flexShrink: 0,
              paddingX: SPACING.lg,
              paddingY: SPACING.xs,
              borderTop: "1px solid",
              borderColor: "divider"
            }}
          >
            {chips}
          </FlexRow>
        )}
      </FlexColumn>
    );
  }

  return (
    <FlexColumn
      data-focus-id="script-document"
      gap={SPACING.md}
      sx={{ flex: 1, minWidth: 0, height: "100%", overflowY: "auto" }}
    >
      {/* A stacked two-row header: Toolbar's surface and rule, column layout. */}
      <Toolbar
        sx={{
          position: "sticky",
          top: 0,
          zIndex: Z_INDEX.sticky,
          flexDirection: "column",
          alignItems: "stretch",
          gap: SPACING.none,
          px: SPACING.none
        }}
      >
      <FlexRow
        align="center"
        gap={SPACING.md}
        wrap
        sx={{
          paddingTop: SPACING.lg,
          paddingBottom: SPACING.sm,
          paddingX: isMobile ? SPACING.md : SPACING.xl
        }}
      >
        <DescriptionOutlinedIcon
          fontSize="small"
          sx={{ color: "warning.main", flexShrink: 0 }}
        />
        <TruncatedText
          component="h2"
          sx={{
            ...TYPOGRAPHY.sans.title,
            margin: SPACING.none,
            minWidth: 0,
            flex: "1 1 auto",
            color: "text.primary"
          }}
        >
          {title ? t("i18n-next25.script.document.titledScript", { title }) : t("i18n-next25.script.document.untitledScript")}
        </TruncatedText>
        {chips}
        {!readOnly && <ScriptSaveIndicator scriptId={scriptId} />}
      </FlexRow>
      <FlexRow
        align="center"
        gap={SPACING.sm}
        wrap
        sx={{
          paddingBottom: SPACING.sm,
          paddingX: isMobile ? SPACING.sm : SPACING.lg,
          "& .MuiButton-root": { whiteSpace: "nowrap", flexShrink: 0 }
        }}
      >
        {!readOnly && (
          <UndoRedoButtons
            canUndo={canUndo && !writing}
            canRedo={canRedo && !writing}
            onUndo={onUndo}
            onRedo={onRedo}
            undoTooltip={t("i18n-next25.script.document.undo")}
            redoTooltip={t("i18n-next25.script.document.redo")}
          />
        )}
        {!readOnly && voiceAllControl}
        {playControl}
        <Box sx={{ flex: 1 }} />
        {exportingProgress}
        {showAssemble && (
          <EditorButton
            size="small"
            variant="text"
            startIcon={<MovieIcon />}
            onClick={onSendToTimeline}
            disabled={assembling || !hasVoicedLine}
            tooltip={
              storyboardId
                ? t("i18n-next25.script.document.assembleStoryboardTooltip")
                : undefined
            }
            disabledReason={
              hasVoicedLine
                ? undefined
                : t("i18n-next25.script.document.voiceToTimelineTooltip")
            }
          >
            {assembling
              ? t("i18n-next25.script.document.assembling")
              : assembleLabel}
          </EditorButton>
        )}
        {hasVoicedLine && (
          <SendToWorkflowButton
            items={workflowMedia}
            tooltip={t("i18n-next25.script.document.sendTakesToWorkflow")}
          />
        )}
        {!readOnly && <StoryboardLinkControl scriptId={scriptId} />}
        {!readOnly && (
          <>
            <ToolbarIconButton
              tooltip={t("i18n-next25.script.document.moreActions")}
              ariaLabel={t("i18n-next25.script.document.moreActions")}
              onClick={(e) => setMoreAnchor(e.currentTarget)}
              icon={<MoreVertIcon fontSize="small" />}
            />
            <EditorMenu
              anchorEl={moreAnchor}
              open={!!moreAnchor}
              onClose={() => setMoreAnchor(null)}
            >
              {exportItems}
            </EditorMenu>
          </>
        )}
      </FlexRow>
      </Toolbar>

      {content}
    </FlexColumn>
  );
};

export default ScriptDocumentPane;
