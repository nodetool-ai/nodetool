/**
 * One beat on the beat sheet. At rest it reads as a line of a printed sheet:
 * timecode, label, sentence, length. The row's actions take the place of the
 * length under the pointer or keyboard focus. A press opens the editor in the
 * same place, and the editor writes every change to the board as it is typed.
 */

import React, { memo, useCallback, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import AddIcon from "@mui/icons-material/AddOutlined";
import ArrowDownwardIcon from "@mui/icons-material/ArrowDownwardOutlined";
import ArrowUpwardIcon from "@mui/icons-material/ArrowUpwardOutlined";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import RemoveIcon from "@mui/icons-material/RemoveOutlined";
import ViewModuleOutlinedIcon from "@mui/icons-material/ViewModuleOutlined";
import {
  DEFAULT_BEAT_DURATION_SECONDS,
  formatBeatTimecode,
  type Entity,
  type StoryboardBeat
} from "@nodetool-ai/protocol";

import {
  Box,
  Caption,
  EditorButton,
  FlexColumn,
  FlexRow,
  HoverActionGroup,
  NumericField,
  TextArea,
  TextInput,
  ToolbarIconButton,
  BORDER_RADIUS,
  MOTION,
  SPACING,
  TYPOGRAPHY,
  Z_INDEX,
  activateOnKey,
  focusRing,
  getSpacingPx,
  reducedMotion
} from "../../components/ui_primitives";
import { BeatMention } from "./BeatMention";
import { parseBeatLineMentions } from "./beatSheetMentions";

/** The panel width, px, from which a beat reads on one line. */
const ONE_LINE_FROM = 640;
/** Room for the four row actions, so showing them never moves the text. */
const ACTIONS_WIDTH = "7.5rem";
/** Room for the shot number and length of a row that has no actions. */
const META_WIDTH = "5.5rem";
const MIN_DURATION_SECONDS = 0.5;
const REVEAL_ON = ".beat-row:is(:hover, :focus-within)";

export type BeatPatch = Partial<Omit<StoryboardBeat, "id">>;

export interface BeatSheetRowProps {
  beat: StoryboardBeat;
  index: number;
  isLast: boolean;
  startSeconds: number;
  entities: readonly Entity[];
  /** 1-based number of the linked shot, or null when the beat has none. */
  shotNumber: number | null;
  isEditing: boolean;
  /** The sheet is focused on an entity this beat does not use. */
  dimmed: boolean;
  /** The entity under the pointer or pinned, drawn stronger in the line. */
  highlightedEntityId: string | null;
  readOnly: boolean;
  /** The line field of the open editor, where a reference is inserted. */
  lineFieldRef: React.RefObject<HTMLTextAreaElement | null>;
  onEdit: (beatId: string) => void;
  onCloseEditor: () => void;
  onUpdate: (beatId: string, patch: BeatPatch) => void;
  onLineChange: (beatId: string, line: string) => void;
  onInsertEntity: (entity: Entity) => void;
  onAddBeatAfter: (index: number) => void;
  onAddToBoard: (beatId: string) => void;
  onMove: (beatId: string, toIndex: number) => void;
  onDelete: (beatId: string) => void;
  onHoverBeat: (beatId: string | null) => void;
  onHoverEntity: (entityId: string | null) => void;
}

const timecodeSx = {
  ...TYPOGRAPHY.mono.code,
  fontVariantNumeric: "tabular-nums",
  color: "text.secondary"
} as const;

const labelTypeSx = {
  ...TYPOGRAPHY.sans.label,
  textTransform: "uppercase",
  letterSpacing: "0.08em"
} as const;

const beatSeconds = (beat: StoryboardBeat): number =>
  beat.duration_seconds ?? DEFAULT_BEAT_DURATION_SECONDS;

type BeatEditorProps = Pick<
  BeatSheetRowProps,
  | "beat"
  | "index"
  | "startSeconds"
  | "entities"
  | "highlightedEntityId"
  | "lineFieldRef"
  | "onUpdate"
  | "onLineChange"
  | "onInsertEntity"
  | "onAddBeatAfter"
  | "onHoverEntity"
> & { onClose: () => void };

const BeatEditor: React.FC<BeatEditorProps> = ({
  beat,
  index,
  startSeconds,
  entities,
  highlightedEntityId,
  lineFieldRef,
  onUpdate,
  onLineChange,
  onInsertEntity,
  onAddBeatAfter,
  onHoverEntity,
  onClose
}) => {
  const { t } = useTranslation();
  const seconds = beatSeconds(beat);

  // Writing starts at the end of the sentence that is already there.
  useEffect(() => {
    const field = lineFieldRef.current;
    if (field) {
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    }
  }, [lineFieldRef]);

  const setSeconds = useCallback(
    (next: number) => {
      if (next > 0) {
        onUpdate(beat.id, { duration_seconds: next });
      }
    },
    [beat.id, onUpdate]
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const target = event.target;
      // React also bubbles keys from the writing assistant's popover, which is
      // outside this element.
      if (
        !(target instanceof Node) ||
        !event.currentTarget.contains(target) ||
        event.nativeEvent.isComposing
      ) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      const inField =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement;
      if (event.key !== "Enter" || event.shiftKey || !inField) {
        return;
      }
      event.preventDefault();
      if (event.metaKey || event.ctrlKey) {
        onAddBeatAfter(index);
      } else {
        onClose();
      }
    },
    [index, onAddBeatAfter, onClose]
  );

  return (
    <FlexColumn
      gap={SPACING.lg}
      data-testid={`beat-editor-${index}`}
      onKeyDown={handleKeyDown}
      sx={{
        // The timecode stays where the closed row shows it.
        m: SPACING.xs,
        p: SPACING.lg,
        borderRadius: BORDER_RADIUS.lg,
        border: "1px solid",
        borderColor: "divider",
        backgroundColor: "background.default"
      }}
    >
      <FlexRow gap={SPACING.md} align="center" wrap>
        <Box sx={{ ...timecodeSx, minWidth: "2.5rem" }}>
          {formatBeatTimecode(startSeconds)}
        </Box>
        <TextInput
          value={beat.label}
          onChange={(event) => onUpdate(beat.id, { label: event.target.value })}
          placeholder={t("storyboardBeatSheet.labelPlaceholder", {
            defaultValue: "Label (e.g. Hook)"
          })}
          label={t("storyboardBeatSheet.beatLabelAria", {
            defaultValue: "Beat label"
          })}
          hideLabel
          fullWidth={false}
          size="small"
          sx={{ width: "12rem", maxWidth: "100%" }}
        />
        <FlexRow gap={SPACING.xs} align="center">
          <ToolbarIconButton
            icon={<RemoveIcon />}
            tooltip={t("storyboardBeatSheet.shorter", {
              defaultValue: "One second shorter"
            })}
            disabled={seconds <= 1}
            onClick={() => setSeconds(Math.max(1, seconds - 1))}
          />
          <NumericField
            value={seconds}
            onCommit={setSeconds}
            min={MIN_DURATION_SECONDS}
            step={1}
            label={t("storyboardBeatSheet.durationAria", {
              defaultValue: "Beat duration in seconds"
            })}
            sx={{
              flex: "none",
              width: "3.5rem",
              "& input": { textAlign: "center" }
            }}
          />
          <ToolbarIconButton
            icon={<AddIcon />}
            tooltip={t("storyboardBeatSheet.longer", {
              defaultValue: "One second longer"
            })}
            onClick={() => setSeconds(seconds + 1)}
          />
          <Caption color="secondary">
            {t("storyboardBeatSheet.seconds", { defaultValue: "seconds" })}
          </Caption>
        </FlexRow>
        <Box sx={{ flex: 1 }} />
        <EditorButton variant="outlined" size="small" onClick={onClose}>
          {t("common.done", { defaultValue: "Done" })}
        </EditorButton>
      </FlexRow>
      <TextArea
        inputRef={lineFieldRef}
        value={beat.line}
        onChange={(line) => onLineChange(beat.id, line)}
        minRows={2}
        placeholder={t("storyboardBeatSheet.linePlaceholder", {
          defaultValue: "Describe what happens in this beat"
        })}
        label={t("storyboardBeatSheet.beatLineAria", {
          defaultValue: "Beat description"
        })}
        hideLabel
      />
      <FlexRow gap={SPACING.md} align="center" justify="space-between" wrap>
        <FlexRow
          gap={SPACING.sm}
          align="center"
          wrap
          sx={{ minWidth: 0 }}
          role={entities.length > 0 ? "group" : undefined}
          aria-label={
            entities.length > 0
              ? t("storyboardBeatSheet.insertReference", {
                  defaultValue: "Insert a reference"
                })
              : undefined
          }
        >
          {entities.map((entity) => (
            <BeatMention
              key={entity.id}
              entity={entity}
              highlighted={highlightedEntityId === entity.id}
              onHoverEntity={onHoverEntity}
              onInsert={onInsertEntity}
              insertLabel={t("storyboardBeatSheet.insertNamed", {
                name: entity.name,
                defaultValue: "Insert {{name}} in this beat"
              })}
            />
          ))}
        </FlexRow>
        <Caption color="secondary">
          {t("storyboardBeatSheet.editorKeys", {
            defaultValue: "Enter to finish · Shift+Enter for a new line"
          })}
        </Caption>
      </FlexRow>
    </FlexColumn>
  );
};

const BeatSheetRowInner: React.FC<BeatSheetRowProps> = ({
  beat,
  index,
  isLast,
  startSeconds,
  entities,
  shotNumber,
  isEditing,
  dimmed,
  highlightedEntityId,
  readOnly,
  lineFieldRef,
  onEdit,
  onCloseEditor,
  onUpdate,
  onLineChange,
  onInsertEntity,
  onAddBeatAfter,
  onAddToBoard,
  onMove,
  onDelete,
  onHoverBeat,
  onHoverEntity
}) => {
  const { t } = useTranslation();
  const lineRef = useRef<HTMLDivElement | null>(null);
  const restoreFocus = useRef(false);
  const segments = useMemo(
    () => parseBeatLineMentions(beat.line, entities),
    [beat.line, entities]
  );

  // The editor takes the line's place, so focus returns to the line with it.
  useEffect(() => {
    if (!isEditing && restoreFocus.current) {
      restoreFocus.current = false;
      lineRef.current?.focus();
    }
  }, [isEditing]);

  const handleClose = useCallback(() => {
    restoreFocus.current = true;
    onCloseEditor();
  }, [onCloseEditor]);
  const handleEdit = useCallback(() => onEdit(beat.id), [beat.id, onEdit]);

  const endWidth = readOnly ? META_WIDTH : ACTIONS_WIDTH;
  const meta = [
    shotNumber === null
      ? null
      : t("storyboardBeatSheet.linkedShot", {
          number: shotNumber,
          defaultValue: "Shot {{number}}"
        }),
    t("storyboardBeatSheet.beatLength", {
      seconds: beatSeconds(beat),
      defaultValue: "{{seconds}}s"
    })
  ]
    .filter((part) => part !== null)
    .join(" · ");

  return (
    <Box
      className="beat-row"
      data-testid={`beat-row-${index}`}
      data-dimmed={dimmed || undefined}
      onMouseEnter={() => onHoverBeat(beat.id)}
      onMouseLeave={() => onHoverBeat(null)}
      onFocus={() => onHoverBeat(beat.id)}
      onBlur={() => onHoverBeat(null)}
      sx={{
        position: "relative",
        // A hairline between beats, inset to the text.
        "& + .beat-row::before": {
          content: '""',
          position: "absolute",
          top: 0,
          left: getSpacingPx(SPACING.xl),
          right: getSpacingPx(SPACING.xl),
          borderTop: "1px solid",
          borderColor: "divider"
        },
        opacity: dimmed ? 0.35 : 1,
        transition: `${MOTION.opacity}, ${MOTION.background}`,
        ...reducedMotion({ transition: MOTION.none }),
        "&:hover, &:focus-within": {
          opacity: 1,
          backgroundColor: isEditing || readOnly ? undefined : "action.hover"
        }
      }}
    >
      {isEditing ? (
        <BeatEditor
          beat={beat}
          index={index}
          startSeconds={startSeconds}
          entities={entities}
          highlightedEntityId={highlightedEntityId}
          lineFieldRef={lineFieldRef}
          onUpdate={onUpdate}
          onLineChange={onLineChange}
          onInsertEntity={onInsertEntity}
          onAddBeatAfter={onAddBeatAfter}
          onHoverEntity={onHoverEntity}
          onClose={handleClose}
        />
      ) : (
        <Box
          sx={(theme) => ({
            display: "grid",
            gridTemplateColumns: `3rem minmax(0, 1fr) ${endWidth}`,
            gridTemplateAreas: '"time label end" "line line line"',
            alignItems: "baseline",
            columnGap: getSpacingPx(SPACING.lg),
            rowGap: getSpacingPx(SPACING.sm),
            px: SPACING.xl,
            py: SPACING.xl,
            [theme.containerQueries.up(ONE_LINE_FROM)]: {
              gridTemplateColumns: `3rem 6rem minmax(0, 1fr) ${endWidth}`,
              gridTemplateAreas: '"time label line end"'
            }
          })}
        >
          <Box sx={{ ...timecodeSx, gridArea: "time" }}>
            {formatBeatTimecode(startSeconds)}
          </Box>
          <Box
            sx={{
              ...labelTypeSx,
              gridArea: "label",
              color: "warning.main",
              overflowWrap: "anywhere"
            }}
          >
            {beat.label}
          </Box>
          <Box
            ref={lineRef}
            role={readOnly ? undefined : "button"}
            tabIndex={readOnly ? undefined : 0}
            onClick={readOnly ? undefined : handleEdit}
            onKeyDown={readOnly ? undefined : activateOnKey(handleEdit)}
            sx={[
              {
                ...TYPOGRAPHY.sans.body,
                // Room for the mention pills when the line wraps.
                lineHeight: 1.8,
                gridArea: "line",
                minWidth: 0,
                color: "text.primary",
                overflowWrap: "anywhere",
                whiteSpace: "pre-line"
              },
              !readOnly &&
                ((theme) => ({
                  cursor: "text",
                  outline: "none",
                  // The whole row is the target, not only the words.
                  "&::after": {
                    content: '""',
                    position: "absolute",
                    inset: 0
                  },
                  "&:focus-visible::after": focusRing(theme)
                }))
            ]}
          >
            {segments.length === 0 ? (
              <Box component="span" sx={{ color: "text.secondary" }}>
                {readOnly
                  ? t("storyboardBeatSheet.noLine", {
                      defaultValue: "No description"
                    })
                  : t("storyboardBeatSheet.emptyLine", {
                      defaultValue: "Describe this beat"
                    })}
              </Box>
            ) : (
              segments.map((segment, position) =>
                segment.kind === "entity" ? (
                  <BeatMention
                    key={position}
                    entity={segment.entity}
                    highlighted={highlightedEntityId === segment.entity.id}
                    onHoverEntity={onHoverEntity}
                  />
                ) : (
                  <React.Fragment key={position}>{segment.text}</React.Fragment>
                )
              )
            )}
          </Box>
          <Box
            data-testid={`beat-meta-${index}`}
            sx={{
              ...TYPOGRAPHY.mono.caption,
              gridArea: "end",
              textAlign: "right",
              whiteSpace: "nowrap",
              color: "text.secondary",
              ...(!readOnly && {
                transition: MOTION.opacity,
                ...reducedMotion({ transition: MOTION.none }),
                [`${REVEAL_ON} &`]: { opacity: 0 },
                "@media (hover: none)": { opacity: 0 }
              })
            }}
          >
            {meta}
          </Box>
          {!readOnly && (
            <HoverActionGroup
              triggerSelector={REVEAL_ON}
              gap={SPACING.micro}
              data-testid={`beat-actions-${index}`}
              sx={{
                gridArea: "end",
                justifySelf: "end",
                alignSelf: "center",
                position: "relative",
                zIndex: Z_INDEX.raised,
                // The buttons are taller than the text and must not add height.
                my: `-${getSpacingPx(SPACING.sm)}`,
                ...reducedMotion({ transition: MOTION.none })
              }}
            >
              {shotNumber === null && (
                <ToolbarIconButton
                  icon={<ViewModuleOutlinedIcon />}
                  tooltip={t("storyboardBeatSheet.addToBoard", {
                    defaultValue: "Add to board"
                  })}
                  onClick={() => onAddToBoard(beat.id)}
                />
              )}
              <ToolbarIconButton
                icon={<ArrowUpwardIcon />}
                tooltip={t("storyboardBeatSheet.moveUp", {
                  defaultValue: "Move up"
                })}
                disabled={index === 0}
                onClick={() => onMove(beat.id, index - 1)}
              />
              <ToolbarIconButton
                icon={<ArrowDownwardIcon />}
                tooltip={t("storyboardBeatSheet.moveDown", {
                  defaultValue: "Move down"
                })}
                disabled={isLast}
                onClick={() => onMove(beat.id, index + 1)}
              />
              <ToolbarIconButton
                icon={<DeleteOutlineIcon />}
                tooltip={t("storyboardBeatSheet.deleteBeat", {
                  defaultValue: "Delete beat"
                })}
                onClick={() => onDelete(beat.id)}
              />
            </HoverActionGroup>
          )}
        </Box>
      )}
    </Box>
  );
};

export const BeatSheetRow = memo(BeatSheetRowInner);
BeatSheetRow.displayName = "BeatSheetRow";

export default BeatSheetRow;
