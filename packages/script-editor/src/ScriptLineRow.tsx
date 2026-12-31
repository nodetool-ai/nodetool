import { memo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  CSSProperties,
  ChangeEvent,
  DragEvent,
  KeyboardEvent,
  MouseEvent
} from "react";
import { MicNoneIcon, CheckIcon, RefreshIcon, HistoryIcon, ContentCopyIcon, DeleteOutlineIcon, PlayArrowIcon, TheaterComedyIcon, DragIndicatorIcon, MoreVertIcon } from "@nodetool-ai/ui/icons";
import {
  FlexColumn,
  FlexRow,
  Box,
  Text,
  Caption,
  TextArea,
  TextInput,
  Tooltip,
  ToolbarIconButton,
  LoadingSpinner,
  Popover,
  EditorMenu,
  MenuItemPrimitive,
  StatusPill,
  EditorButton,
  SPACING,
  SPACING_PX,
  cn
} from "@nodetool-ai/ui";
import {
  useScriptStore,
  useLineVoicing,
  useScriptSpeed,
  lineStatus,
  effectiveVoice,
  type ScriptLine,
  type ScriptSpeaker
} from "./ScriptStore.js";
import type { Shot } from "@nodetool-ai/protocol";
import { getErrorMessage } from "@nodetool-ai/editor-kit/saveErrors";
import { useTakePlayer, useScriptTools } from "./ScriptTools.js";
import ScriptTakeGallery from "./ScriptTakeGallery.js";
import ScriptShotChip from "./ScriptShotChip.js";
import { ScriptSpeakerPicker, SPEAKER_GUTTER } from "./ScriptSpeakerPicker.js";
import DefaultWaveform from "./ScriptTakeWaveform.js";

/**
 * A keyboard intent bubbled up from a line's text field. The pane owns the
 * section/ordering, so it turns these into store mutations and cross-line
 * focus moves:
 * - `split`  — Enter: keep `before` on this line, carry `after` to a new line
 *   below (inheriting the speaker) and focus it.
 * - `delete-empty` — Backspace on an empty, unvoiced line: remove it and focus
 *   the previous line's end.
 * - `focus` — Arrow up/down at the text boundary: move focus to the sibling.
 */
export type LineKeyNav =
  | { type: "split"; before: string; after: string }
  | { type: "delete-empty" }
  | { type: "focus"; dir: -1 | 1 };

export interface ScriptLineShotLink {
  readonly boardId: string;
  readonly shot: Shot;
  open(): void;
}

export interface ScriptLineRowProps {
  scriptId: string;
  line: ScriptLine;
  cast: ScriptSpeaker[];
  highlighted: boolean;
  readOnly: boolean;
  /** True while this row is the one being dragged (dimmed as it lifts out). */
  isDragging?: boolean;
  /**
   * Narrow layout: the wide screenplay gutter and hover-revealed actions/drag
   * rail don't work on touch, so the row stacks vertically with the speaker tag
   * above the text and the action bar always visible.
   */
  mobile?: boolean;
  /**
   * The storyboard shot covering this line, when the script links a board.
   * Its keyframe rides in the gutter as a click-through to the board.
   */
  shotLink?: ScriptLineShotLink | null;
  /** True when the linked board carries no shot for this line (design section 4). */
  orphaned?: boolean;
  onKeyNav?: (lineId: string, nav: LineKeyNav) => void;
  onDragStart?: (e: DragEvent<HTMLElement>) => void;
  onDragEnd?: (e: DragEvent<HTMLElement>) => void;
  onDragOver?: (e: DragEvent<HTMLElement>) => void;
  onDrop?: (e: DragEvent<HTMLElement>) => void;
}

/** Width of the screenplay speaker gutter: avatar plus the speaker's name. */
const GUTTER = SPEAKER_GUTTER;

/** Width of the hover-revealed drag handle rail left of the gutter. */
const DRAG_RAIL = 20;

/** Column gap of the row grid, in px. */
const COLUMN_GAP = SPACING_PX.xl;

/**
 * Left offset (px) of the line's text column: drag rail + gutter and the
 * column gaps around them. Add-line buttons and insert affordances align to
 * this so they sit under the dialogue, not the speaker names.
 */
export const TEXT_INSET = DRAG_RAIL + COLUMN_GAP + GUTTER + COLUMN_GAP;

const PAUSE_AFTER_MS = [0, 500, 1000, 2000] as const;

const ScriptLineRow = ({
  scriptId,
  line,
  cast,
  highlighted,
  readOnly,
  isDragging = false,
  mobile = false,
  shotLink = null,
  orphaned = false,
  onKeyNav,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop
}: ScriptLineRowProps) => {
  const { t } = useTranslation();
  const { voiceLine, takeActions: TakeActions, waveform: ScriptTakeWaveform = DefaultWaveform } = useScriptTools();
const playTake = useTakePlayer();
const patchLine = useScriptStore((s) => s.patchLine);
  const removeLine = useScriptStore((s) => s.removeLine);
  const duplicateLine = useScriptStore((s) => s.duplicateLine);
  const voicing = useLineVoicing(line.id);
  const [galleryAnchor, setGalleryAnchor] = useState<HTMLElement | null>(null);
  const [moreAnchor, setMoreAnchor] = useState<HTMLElement | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [directionOpen, setDirectionOpen] = useState(false);

  const voice = effectiveVoice(line, cast);
  const speed = useScriptSpeed(scriptId);
  const status = lineStatus(line, voice, speed);
  const speaker = cast.find((s) => s.id === line.speakerId) ?? null;

  const onTextChange = useCallback(
    (value: string) =>
      patchLine(scriptId, line.id, { text: value }),
    [patchLine, scriptId, line.id]
  );

  const onDirectionChange = useCallback(
    (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      // Keep the field mounted while it is edited: clearing the note to
      // retype it must not unmount the input under the caret.
      setDirectionOpen(true);
      patchLine(scriptId, line.id, { direction: e.target.value });
    },
    [patchLine, scriptId, line.id]
  );

  const onVoice = useCallback(async () => {
    setVoiceError(null);
    try {
      await voiceLine?.(scriptId, line.id);
    } catch (error) {
      setVoiceError(getErrorMessage(error) || t("i18n-next25.script.line.voicingFailed"));
    }
  }, [scriptId, line.id, t, voiceLine]);

  // Voicing needs a voice and some text; the button says which is missing.
  const hasText = line.text.trim() !== "";
  const canVoice = !!voiceLine && !!voice && hasText && !voicing;

  // Text-field keyboard shortcuts (ElevenLabs-Studio feel). The row reads the
  // caret from the textarea and bubbles an intent; the pane applies it.
  const onTextKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (readOnly) return;
      // Mod+Enter voices the line being written, so a creator can hear it
      // without leaving the keyboard.
      if (
        e.key === "Enter" &&
        (e.metaKey || e.ctrlKey) &&
        !e.nativeEvent.isComposing
      ) {
        e.preventDefault();
        if (canVoice) {
          void onVoice();
        }
        return;
      }
      if (!onKeyNav) return;
      const el = e.target as HTMLTextAreaElement;
      // Enter splits the line at the caret; Shift+Enter keeps a soft newline.
      // Skip while an IME composition is open so committing a candidate with
      // Enter doesn't create a line.
      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        const caret = el.selectionStart ?? el.value.length;
        onKeyNav(line.id, {
          type: "split",
          before: el.value.slice(0, caret),
          after: el.value.slice(caret)
        });
        return;
      }
      const atStart = el.selectionStart === 0 && el.selectionEnd === 0;
      const atEnd =
        el.selectionStart === el.value.length &&
        el.selectionEnd === el.value.length;
      if (e.key === "Backspace" && el.value === "" && line.takes.length === 0) {
        e.preventDefault();
        onKeyNav(line.id, { type: "delete-empty" });
      } else if (e.key === "ArrowUp" && atStart) {
        onKeyNav(line.id, { type: "focus", dir: -1 });
      } else if (e.key === "ArrowDown" && atEnd) {
        onKeyNav(line.id, { type: "focus", dir: 1 });
      }
    },
    [readOnly, canVoice, onVoice, onKeyNav, line.id, line.takes.length]
  );

  const playCurrent = useCallback(async () => {
    const take = line.takes.find((t) => t.id === line.currentTakeId);
    if (take) {
      await playTake(take.assetId);
    }
  }, [line.takes, line.currentTakeId, playTake]);

  const currentTake = line.takes.find((t) => t.id === line.currentTakeId);
  const hasCurrentTake = !!currentTake;
  // A direction is opt-in: an empty one stays out of the reading flow until
  // the author asks for it, so untouched lines sit as tight as printed dialogue.
  const hasDirection = !!line.direction?.trim();
  const showDirection = hasDirection || directionOpen;
  const pauseMs = line.pauseAfterMs ?? 0;
  const pauseLabel = pauseMs > 0 ? (pauseMs < 1000 ? `${pauseMs}ms` : `${pauseMs/1000}s`) : null;

  const toggleDirection = useCallback(() => {
    if (showDirection) {
      if (hasDirection) {
        patchLine(scriptId, line.id, { direction: "" });
      }
      setDirectionOpen(false);
      return;
    }
    setDirectionOpen(true);
  }, [showDirection, hasDirection, patchLine, scriptId, line.id]);

  const closeMore = useCallback(() => setMoreAnchor(null), []);

  const setPause = useCallback(
    (ms: number) => {
      patchLine(scriptId, line.id, { pauseAfterMs: ms || undefined });
      closeMore();
    },
    [patchLine, scriptId, line.id, closeMore]
  );

  const draggable = !readOnly && !mobile && !!onDragStart;

  const handleDragStart = useCallback(
    (e: DragEvent<HTMLElement>) => {
      // Some browsers only initiate a drag once dataTransfer carries a payload.
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", line.id);
      onDragStart?.(e);
    },
    [onDragStart, line.id]
  );

  const speakerButton = (
    <ScriptSpeakerPicker
      scriptId={scriptId}
      lineId={line.id}
      speaker={speaker}
      cast={cast}
      readOnly={readOnly}
      mobile={mobile}
    />
  );

  // Gutter link block: the covering shot's still (click through to the board),
  // or the badge saying the linked board covers this line with no shot at all.
  const shotGutter =
    shotLink || orphaned ? (
      <FlexRow
        align="center"
        gap={SPACING.xs}
        className={cn(
          "nt-script-shot-gutter",
          mobile && "nt-script-shot-gutter--mobile"
        )}
      >
        {shotLink && (
          <ScriptShotChip shot={shotLink.shot} onOpen={shotLink.open} />
        )}
        {orphaned && (
          <Tooltip title={t("i18n-next25.script.line.noStoryboardShotTooltip")}>
            <Text size="smaller" color="warning">
              {t("i18n-next25.script.line.noShot")}
            </Text>
          </Tooltip>
        )}
      </FlexRow>
    ) : null;

  const gutter = shotGutter ? (
    <FlexColumn
      gap={SPACING.xs}
      align="flex-start"
      className={cn("nt-script-gutter", mobile && "nt-script-gutter--mobile")}
    >
      {speakerButton}
      {shotGutter}
    </FlexColumn>
  ) : (
    speakerButton
  );

  const directionField = showDirection && (
    <TextInput
      autoFocus={!hasDirection}
      value={line.direction ?? ""}
      onChange={onDirectionChange}
      placeholder={t("i18n-next25.script.line.directionPlaceholder")}
      hideLabel
      label={t("i18n-next25.script.line.directionLabel")}
      compact
      appearance="quiet"
      className="nt-script-direction-input"
      fullWidth
      disabled={readOnly}
    />
  );

  const textColumn = (
    <FlexColumn gap={SPACING.none} className="nt-script-text-col">
      {directionField}
      <TextArea
        value={line.text}
        onChange={onTextChange}
        onKeyDown={onTextKeyDown}
        placeholder={t("i18n-next25.script.line.textPlaceholder")}
        hideLabel
        label={t("i18n-next25.script.line.textLabel")}
        compact
        appearance="quiet"
        className="nt-script-dialogue-input"
        fullWidth
        disabled={readOnly}
        inputDataAttributes={{ "data-script-line": line.id }}
      />
      {pauseLabel && (
        <Caption color="secondary" className="nt-script-pause-caption">
          {t("i18n-next25.script.line.pauseCaption", { pause: pauseLabel })}
        </Caption>
      )}
      {voiceError && (
        <Text role="alert" color="error">{voiceError}</Text>
      )}
    </FlexColumn>
  );

  const takeNumber = currentTake
    ? line.takes.findIndex((t) => t.id === currentTake.id) + 1
    : 0;

  const statusIndicator =
    status === "stale" ? (
      <Tooltip title={t("i18n-next25.script.line.staleTakeTooltip")}>
        <StatusPill tone="warning" className="nt-script-status-pill">
          <RefreshIcon fontSize="inherit" />
          {t("i18n-next25.script.line.stale")}
        </StatusPill>
      </Tooltip>
    ) : status === "voiced" ? (
      <StatusPill tone="done" className="nt-script-status-pill">
        <CheckIcon fontSize="inherit" />
          {t("i18n-next25.script.line.takeNumber", { count: takeNumber })}
      </StatusPill>
    ) : (
      <StatusPill tone="neutral" className="nt-script-status-pill">
        {t("i18n-next25.script.line.draft")}
      </StatusPill>
    );

  const duration = currentTake ? (
    <Box component="span" className="nt-script-duration">
      {(currentTake.durationMs / 1000).toFixed(1)} s
    </Box>
  ) : null;

  const voiceButton = voicing ? (
    <FlexRow align="center" className="nt-script-voice-spinner">
      <LoadingSpinner size="small" />
    </FlexRow>
  ) : (
    !readOnly && !!voiceLine && (
      <Tooltip
        title={
          !voice
            ? t("i18n-next25.script.line.assignVoiceFirst")
            : !hasText
              ? t("i18n-next25.script.line.writeLineFirst")
              : t("i18n-next25.script.line.voiceShortcut", {
                  action:
                    status === "stale"
                      ? t("i18n-next25.script.line.revoice")
                      : t("i18n-next25.script.line.voice"),
                  shortcut: `${/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl"}+Enter`
                })
        }
      >
        <span>
          <EditorButton
            size="small"
            variant="outlined"
            aria-label={t("i18n-next25.script.line.voice")}
            disabled={!voice || !hasText}
            onClick={() => void onVoice()}
            startIcon={<MicNoneIcon />}
            className={cn(
              "nt-script-voice-btn",
              status === "stale" && "nt-script-voice-btn--stale"
            )}
          >
            {t("i18n-next25.script.line.voice")}
          </EditorButton>
        </span>
      </Tooltip>
    )
  );

  const moreMenu = !readOnly && (
    <>
      <ToolbarIconButton
        tooltip={t("i18n-next25.script.line.moreActions")}
        ariaLabel={t("i18n-next25.script.line.moreActions")}
        onClick={(e: MouseEvent<HTMLElement>) => setMoreAnchor(e.currentTarget)}
        icon={<MoreVertIcon fontSize="small" />}
      />
      <EditorMenu
        anchorEl={moreAnchor}
        open={!!moreAnchor}
        onClose={closeMore}
        placement="bottom-right"
      >
        {PAUSE_AFTER_MS.map((ms) => (
          <MenuItemPrimitive
            key={ms}
            label={t(`i18n-next25.script.line.pauseOption.${ms}`)}
            selected={pauseMs === ms}
            onClick={() => setPause(ms)}
          />
        ))}
        <MenuItemPrimitive
          dividerBefore
          label={t("i18n-next25.script.line.duplicate")}
          icon={<ContentCopyIcon fontSize="small" />}
          onClick={() => {
            duplicateLine(scriptId, line.id);
            closeMore();
          }}
        />
        <MenuItemPrimitive
          color="error"
          dividerBefore
          label={t("i18n-next25.script.line.delete")}
          icon={<DeleteOutlineIcon fontSize="small" />}
          onClick={() => {
            removeLine(scriptId, line.id);
            closeMore();
          }}
        />
      </EditorMenu>
    </>
  );

  // Secondary actions stay out of the reading flow until the row is hovered
  // or focused; the voice button and the take status are always on screen.
  const actions = (
    <FlexRow
      gap={SPACING.none}
      align="center"
      wrap={mobile}
    >
      {!readOnly && (
        <ToolbarIconButton
          tooltip={showDirection ? t("i18n-next25.script.line.deleteDirection") : t("i18n-next25.script.line.addDirection")}
          onClick={toggleDirection}
          icon={<TheaterComedyIcon fontSize="small" />}
          className={showDirection ? "nt-script-dir-btn--active" : undefined}
        />
      )}
      <ToolbarIconButton
        tooltip={t("i18n-next25.script.line.playCurrentTake")}
        disabled={!hasCurrentTake}
        onClick={() => void playCurrent()}
        icon={<PlayArrowIcon fontSize="small" />}
      />
      {currentTake && TakeActions && (
        <TakeActions take={currentTake}
          tooltip={t("i18n-next25.script.line.sendTakeToWorkflow")}
        />
      )}
      <ToolbarIconButton
        tooltip={t("i18n-next25.script.line.takes", { count: line.takes.length })}
        onClick={(e: MouseEvent<HTMLElement>) =>
          setGalleryAnchor(e.currentTarget)
        }
        icon={<HistoryIcon fontSize="small" />}
      />
      {moreMenu}
    </FlexRow>
  );

  const speakerColor = speaker?.color ?? "var(--nt-color-text-secondary)";

  // The take strip: status, length, the waveform once a take exists, and the
  // voice button. A line with no take shows no strip at all, so a freshly
  // written script reads as tight as the page it came from. When the column
  // drops under the dialogue, the strip shares one row with the status.
  const waveform = currentTake ? (
    <Box className="nt-script-take-wave script-line-take-wave">
      <ScriptTakeWaveform
        take={currentTake}
        color={speakerColor}
        stale={status === "stale"}
        onPlay={() => void playCurrent()}
      />
    </Box>
  ) : null;

  const takeColumn = (
    <FlexColumn
      className="nt-script-take script-line-take"
      gap={SPACING.sm}
    >
      <FlexRow
        className="nt-script-take-head script-line-take-head"
        align="center"
        gap={SPACING.md}
        fullWidth
      >
        {statusIndicator}
        {duration}
        <Box className="nt-script-take-spacer script-line-take-spacer" />
        <Box className="nt-script-take-voice script-line-take-voice">{voiceButton}</Box>
      </FlexRow>
      {waveform}
    </FlexColumn>
  );

  const gallery = (
    <Popover
      open={!!galleryAnchor}
      anchorEl={galleryAnchor}
      onClose={() => setGalleryAnchor(null)}
      placement="bottom-right"
    >
      <ScriptTakeGallery
        scriptId={scriptId}
        lineId={line.id}
        takes={line.takes}
        currentTakeId={line.currentTakeId ?? null}
        readOnly={readOnly}
      />
    </Popover>
  );

  // The active line (playing, or jumped to) is marked by a bar in the
  // speaker's colour down its left edge, over a faint lift.
  const accentStyle = highlighted
    ? ({ "--nt-script-row-accent": speakerColor } as CSSProperties)
    : undefined;

  if (mobile) {
    // Stacked layout: speaker tag + always-visible actions on top, dialogue
    // and take below. No hover reveal, no drag rail — none of which work on
    // touch.
    return (
      <FlexColumn
        gap={SPACING.sm}
        fullWidth
        data-line-id={line.id}
        className={cn(
          "nt-script-line-mobile",
          hasCurrentTake && "nt-script-line--has-take",
          highlighted && "nt-script-line--highlighted"
        )}
        style={accentStyle}
      >
        <FlexRow align="center" gap={SPACING.sm} fullWidth>
          {gutter}
          <Box className="nt-script-flex-spacer" />
          {actions}
        </FlexRow>
        {textColumn}
        {takeColumn}
        {gallery}
      </FlexColumn>
    );
  }

  return (
    <Box
      data-line-id={line.id}
      onDragOver={onDragOver}
      onDrop={onDrop}
      className={cn(
        "nt-script-line",
        isDragging && "nt-script-line--dragging",
        hasCurrentTake && "nt-script-line--has-take",
        highlighted && "nt-script-line--highlighted"
      )}
      style={accentStyle}
    >
      {draggable ? (
        <Tooltip title={t("i18n-next25.script.line.dragToReorder")}>
          <FlexRow
            className="nt-script-line-drag script-line-drag"
            draggable
            onDragStart={handleDragStart}
            onDragEnd={onDragEnd}
            aria-label={t("i18n-next25.script.line.dragToReorderLine")}
            justify="center"
          >
            <DragIndicatorIcon fontSize="small" />
          </FlexRow>
        </Tooltip>
      ) : (
        <Box />
      )}

      {gutter}

      {textColumn}

      {takeColumn}

      {/* Secondary actions float over the dialogue's top-right corner. */}
      <Box className="nt-script-line-toolbar script-line-toolbar">
        {actions}
      </Box>

      {gallery}
    </Box>
  );
};

/** Only the edited line's `line` changes identity (see `mapLine` in
 *  ScriptStore), so the rest of the document skips the row body entirely. */
export default memo(ScriptLineRow);
