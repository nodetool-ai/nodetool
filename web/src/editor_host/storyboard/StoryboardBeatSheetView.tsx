/**
 * StoryboardBeatSheetView
 *
 * The beat sheet beside the references that hold it together:
 *   - Left: the beats in order, each `timecode | LABEL | sentence`, with the
 *     entities it names drawn in their kind colour. Beats are edited in place
 *     and become shots on the board.
 *   - Right: the project references. A beat under the pointer lights up its
 *     references, and a pressed reference focuses the sheet on its beats.
 *
 * The columns follow the width of the pane, not the window, because the
 * assistant can take a third of the window.
 */

import React, { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import AddIcon from "@mui/icons-material/AddOutlined";
import AutoAwesomeOutlinedIcon from "@mui/icons-material/AutoAwesomeOutlined";
import PersonOutlineIcon from "@mui/icons-material/PersonOutline";
import ViewModuleOutlinedIcon from "@mui/icons-material/ViewModuleOutlined";
import {
  DEFAULT_BEAT_DURATION_SECONDS,
  beatSheetTotalSeconds,
  beatStartSeconds,
  type Entity,
  type Shot,
  type StoryboardBeat
} from "@nodetool-ai/protocol";

import { useNotificationStore } from "../../stores/NotificationStore";
import { useOptionalStoryboardInstance, useStoryboardStore, workspaceStoryboardStore } from "./StoryboardStore";
import { useEntities } from "../../serverState/useEntities";
import { ENTITY_KIND_COLOR } from "../../components/entities/entityKind";
import EntityPicker from "../../components/entities/EntityPicker";
import {
  Box,
  Caption,
  Card,
  Chip,
  EditorButton,
  EmptyState,
  FlexColumn,
  FlexRow,
  Popover,
  Text,
  ICON_SIZE,
  SPACING,
  getSpacingPx
} from "../../components/ui_primitives";
import { BeatReferenceCard } from "./BeatReferenceCard";
import { BeatSheetRow, type BeatPatch } from "./BeatSheetRow";
import {
  beatEntityIds,
  beatsFromShots,
  insertMention,
  syncBeatEntityIds
} from "./beatSheetMentions";

export interface StoryboardBeatSheetViewProps {
  boardId: string;
  readOnly?: boolean;
  /** Hide the inline "Add N shots to board" action (e.g. inside the setup flow where the step button creates the storyboard). */
  hideApplyToBoard?: boolean;
  /** Optional callback invoked after applying beats to shots (e.g. switch to Board view). */
  onOpenBoard?: () => void;
}

const EMPTY_BEATS: readonly StoryboardBeat[] = [];
const EMPTY_SHOTS: readonly Shot[] = [];
const EMPTY_ENTITY_IDS: readonly string[] = [];
const NO_ENTITIES: ReadonlySet<string> = new Set();

const makeBeatId = (): string =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? `beat_${crypto.randomUUID()}`
    : `beat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

/** One height for both panel headers, so their rules line up. */
const panelHeaderSx = {
  minHeight: getSpacingPx(14),
  px: SPACING.xl,
  py: SPACING.md,
  borderBottom: "1px solid",
  borderColor: "divider"
} as const;

const panelFooterSx = {
  px: SPACING.md,
  py: SPACING.md,
  borderTop: "1px solid",
  borderColor: "divider"
} as const;

const quietButtonSx = {
  color: "text.secondary",
  "&:hover": { color: "text.primary" }
} as const;

const StoryboardBeatSheetViewInner: React.FC<StoryboardBeatSheetViewProps> = ({
  boardId,
  readOnly = false,
  hideApplyToBoard = false,
  onOpenBoard
}) => {
  const { t } = useTranslation();
  const store = useOptionalStoryboardInstance()?.store ?? workspaceStoryboardStore;
  const beats = useStoryboardStore(
    (state) => state.boards[boardId]?.beats ?? EMPTY_BEATS
  );
  const shots = useStoryboardStore(
    (state) => state.boards[boardId]?.shots ?? EMPTY_SHOTS
  );
  const entityIds = useStoryboardStore(
    (state) => state.boards[boardId]?.entityIds ?? EMPTY_ENTITY_IDS
  );
  const setBeats = useStoryboardStore((state) => state.setBeats);
  const addBeat = useStoryboardStore((state) => state.addBeat);
  const updateBeat = useStoryboardStore((state) => state.updateBeat);
  const removeBeat = useStoryboardStore((state) => state.removeBeat);
  const moveBeat = useStoryboardStore((state) => state.moveBeat);
  const setEntityIds = useStoryboardStore((state) => state.setEntityIds);
  const addShot = useStoryboardStore((state) => state.addShot);
  const updateShot = useStoryboardStore((state) => state.updateShot);
  const undo = useStoryboardStore((state) => state.undo);
  const addNotification = useNotificationStore(
    (state) => state.addNotification
  );

  const { data: allEntities } = useEntities();
  const [openBeatId, setOpenBeatId] = useState<string | null>(null);
  const [hoveredBeatId, setHoveredBeatId] = useState<string | null>(null);
  const [hoveredEntityId, setHoveredEntityId] = useState<string | null>(null);
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  // The picker opens under the control that asked for it. The references body
  // stays mounted when the first reference replaces the empty state, so an
  // anchor taken from it never detaches while the picker is open.
  const [pickerAnchor, setPickerAnchor] = useState<HTMLElement | null>(null);
  const pickerOpen = pickerAnchor !== null;
  const referencesBodyRef = useRef<HTMLDivElement | null>(null);
  const lineFieldRef = useRef<HTMLTextAreaElement | null>(null);

  const lockedEntities = useMemo(() => {
    const byId = new Map((allEntities ?? []).map((e) => [e.id, e]));
    return entityIds
      .map((id) => byId.get(id))
      .filter((e): e is Entity => !!e);
  }, [allEntities, entityIds]);

  const entitiesByBeat = useMemo(
    () =>
      new Map(beats.map((beat) => [beat.id, beatEntityIds(beat, lockedEntities)])),
    [beats, lockedEntities]
  );
  const beatCountByEntity = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ids of entitiesByBeat.values()) {
      for (const id of ids) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return counts;
  }, [entitiesByBeat]);
  const shotNumberById = useMemo(
    () =>
      new Map(
        [...shots]
          .sort((a, b) => a.index - b.index)
          .map((shot, position) => [shot.id, position + 1])
      ),
    [shots]
  );

  // An agent or another tab can remove what these ids point at.
  const editingBeatId =
    !readOnly && openBeatId !== null && entitiesByBeat.has(openBeatId)
      ? openBeatId
      : null;
  const pinnedEntity =
    lockedEntities.find((entity) => entity.id === pinnedId) ?? null;

  const highlightedEntityId = hoveredEntityId ?? pinnedEntity?.id ?? null;
  const activeBeatId = hoveredBeatId ?? editingBeatId;
  const activeEntityIds =
    (activeBeatId !== null && entitiesByBeat.get(activeBeatId)) || NO_ENTITIES;

  const totalSeconds = useMemo(() => beatSheetTotalSeconds(beats), [beats]);
  const unlinkedBeatCount = beats.filter(
    (beat) => !beat.shot_id || !shotNumberById.has(beat.shot_id)
  ).length;

  const handleEdit = useCallback((beatId: string) => {
    setPinnedId(null);
    setHoveredEntityId(null);
    setOpenBeatId(beatId);
  }, []);
  const handleCloseEditor = useCallback(() => {
    setHoveredEntityId(null);
    setOpenBeatId(null);
  }, []);

  const insertBeatAt = useCallback(
    (position: number) => {
      const id = makeBeatId();
      const count =
        store.getState().boards[boardId]?.beats?.length ?? 0;
      addBeat(
        boardId,
        {
          id,
          label: `Beat ${count + 1}`,
          line: "",
          duration_seconds: DEFAULT_BEAT_DURATION_SECONDS
        },
        position
      );
      handleEdit(id);
    },
    [addBeat, boardId, handleEdit, store]
  );
  const handleAddBeat = useCallback(
    () => insertBeatAt(beats.length),
    [beats.length, insertBeatAt]
  );
  const handleAddBeatAfter = useCallback(
    (index: number) => insertBeatAt(index + 1),
    [insertBeatAt]
  );

  const handleUpdate = useCallback(
    (beatId: string, patch: BeatPatch) => updateBeat(boardId, beatId, patch),
    [boardId, updateBeat]
  );
  const handleLineChange = useCallback(
    (beatId: string, line: string) => {
      const beat = store
        .getState()
        .boards[boardId]?.beats?.find((entry) => entry.id === beatId);
      if (beat) {
        updateBeat(boardId, beatId, {
          line,
          entity_ids: syncBeatEntityIds(beat, line, lockedEntities)
        });
      }
    },
    [boardId, lockedEntities, updateBeat, store]
  );
  const handleMove = useCallback(
    (beatId: string, toIndex: number) => moveBeat(boardId, beatId, toIndex),
    [boardId, moveBeat]
  );
  const handleDelete = useCallback(
    (beatId: string) => {
      setHoveredBeatId(null);
      const before = store.getState().boards[boardId];
      const beat = before?.beats?.find((entry) => entry.id === beatId);
      if (!before || !beat) {
        return;
      }
      removeBeat(boardId, beatId);
      const after = store.getState().boards[boardId];
      // Deleting a beat also deletes its shot when nothing was rendered for
      // it yet, so the message names that shot.
      const removedShotNumber =
        beat.shot_id &&
        after &&
        !after.shots.some((shot) => shot.id === beat.shot_id)
          ? shotNumberById.get(beat.shot_id)
          : undefined;
      const name = beat.label.trim() || t("storyboardBeatSheet.untitledBeat", {
        defaultValue: "Untitled beat"
      });
      addNotification({
        type: "success",
        alert: true,
        dedupeKey: `beat-deleted:${boardId}`,
        replaceExisting: true,
        content:
          removedShotNumber !== undefined
            ? t("storyboardBeatSheet.deletedBeatAndShot", {
                name,
                number: removedShotNumber,
                defaultValue: "Deleted beat {{name}} and shot {{number}}"
              })
            : t("storyboardBeatSheet.deletedBeat", {
                name,
                defaultValue: "Deleted beat {{name}}"
              }),
        action: {
          label: t("common.undo", { defaultValue: "Undo" }),
          onClick: () => {
            // Undo only while the delete is still the board's last edit, so
            // the button never reverts something the person did afterwards.
            const current = store.getState().boards[boardId];
            if (
              after &&
              current?.beats === after.beats &&
              current.shots === after.shots
            ) {
              undo(boardId);
            }
          }
        }
      });
    },
    [addNotification, boardId, removeBeat, shotNumberById, t, undo, store]
  );

  // Restore the caret in the same commit, before a second selection can
  // be overwritten by work from the previous insertion.
  const pendingCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const caret = pendingCaret.current;
    pendingCaret.current = null;
    if (caret !== null) {
      lineFieldRef.current?.focus();
      lineFieldRef.current?.setSelectionRange(caret, caret);
    }
  }, [beats]);

  const handleInsertEntity = useCallback(
    (entity: Entity) => {
      const field = lineFieldRef.current;
      if (!field || editingBeatId === null) {
        return;
      }
      const { line, caret } = insertMention(
        field.value,
        entity,
        field.selectionStart,
        field.selectionEnd
      );
      if (field.value === line) {
        field.focus();
        field.setSelectionRange(caret, caret);
        return;
      }
      pendingCaret.current = caret;
      handleLineChange(editingBeatId, line);
    },
    [editingBeatId, handleLineChange]
  );

  const handlePopulateFromShots = useCallback(() => {
    setBeats(boardId, beatsFromShots(shots));
  }, [boardId, setBeats, shots]);

  const createShotFor = useCallback(
    (beat: StoryboardBeat): string | null => {
      const shotId = addShot(boardId);
      if (!shotId) {
        return null;
      }
      const shotPatch: Partial<Shot> = {
        slug: beat.label,
        action: beat.line.trim() || beat.label,
        duration_seconds: beat.duration_seconds ?? DEFAULT_BEAT_DURATION_SECONDS
      };
      if (beat.entity_ids && beat.entity_ids.length > 0) {
        shotPatch.entity_ids = beat.entity_ids;
      }
      updateShot(boardId, shotId, shotPatch);
      return shotId;
    },
    [addShot, boardId, updateShot]
  );
  const handleAddToBoard = useCallback(
    (beatId: string) => {
      const beat = beats.find((entry) => entry.id === beatId);
      const shotId = beat ? createShotFor(beat) : null;
      if (shotId) {
        updateBeat(boardId, beatId, { shot_id: shotId });
      }
    },
    [beats, boardId, createShotFor, updateBeat]
  );
  const handleApplyToBoard = useCallback(() => {
    setBeats(
      boardId,
      beats.map((beat) => {
        if (beat.shot_id && shotNumberById.has(beat.shot_id)) {
          return beat;
        }
        const shotId = createShotFor(beat);
        return shotId ? { ...beat, shot_id: shotId } : beat;
      })
    );
    onOpenBoard?.();
  }, [beats, boardId, createShotFor, onOpenBoard, setBeats, shotNumberById]);

  const handleRemoveEntity = useCallback(
    (entity: Entity) => {
      setHoveredEntityId(null);
      setEntityIds(
        boardId,
        entityIds.filter((id) => id !== entity.id)
      );
    },
    [boardId, entityIds, setEntityIds]
  );
  const handlePickEntity = useCallback(
    (entity: Entity) => {
      if (entityIds.includes(entity.id)) {
        handleRemoveEntity(entity);
      } else {
        setEntityIds(boardId, [...entityIds, entity.id]);
      }
    },
    [boardId, entityIds, handleRemoveEntity, setEntityIds]
  );
  const handlePressReference = useCallback(
    (entity: Entity) => {
      if (editingBeatId !== null) {
        handleInsertEntity(entity);
      } else {
        setPinnedId((current) => (current === entity.id ? null : entity.id));
      }
    },
    [editingBeatId, handleInsertEntity]
  );
  const clearPin = useCallback(() => setPinnedId(null), []);
  const openPickerFromEmpty = useCallback(
    () => setPickerAnchor(referencesBodyRef.current),
    []
  );
  const openPickerFromFooter = useCallback(
    (event: React.MouseEvent<HTMLElement>) =>
      setPickerAnchor(event.currentTarget),
    []
  );
  const closePicker = useCallback(() => setPickerAnchor(null), []);
  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.key === "Escape" && pinnedEntity) {
        event.stopPropagation();
        clearPin();
      }
    },
    [clearPin, pinnedEntity]
  );

  const pinnedCount = pinnedEntity
    ? (beatCountByEntity.get(pinnedEntity.id) ?? 0)
    : 0;
  const summary = [
    t("storyboardBeatSheet.beatCount", {
      count: beats.length,
      defaultValue: beats.length === 1 ? "{{count}} beat" : "{{count}} beats"
    }),
    t("storyboardBeatSheet.beatLength", {
      seconds: totalSeconds,
      defaultValue: "{{seconds}}s"
    })
  ].join(" · ");

  return (
    <Box sx={{ width: "100%", containerType: "inline-size" }}>
      <Box
        data-testid="storyboard-beat-sheet"
        onKeyDown={handleKeyDown}
        sx={(theme) => ({
          display: "grid",
          gridTemplateColumns: "minmax(0, 1fr)",
          gap: getSpacingPx(SPACING.xl),
          [theme.containerQueries.up("md")]: {
            gridTemplateColumns: "minmax(0, 1.62fr) minmax(0, 1fr)"
          }
        })}
      >
        {/* Left column: Beat Sheet */}
        <Card
          variant="outlined"
          padding="none"
          radius="lg"
          sx={{ overflow: "hidden", containerType: "inline-size" }}
        >
          <FlexRow
            align="center"
            justify="space-between"
            gap={SPACING.md}
            wrap
            sx={panelHeaderSx}
          >
            <Text size="big" component="h3">
              {t("storyboardBeatSheet.title", { defaultValue: "Beat sheet" })}
            </Text>
            {beats.length > 0 && (
              <FlexRow align="center" gap={SPACING.lg} wrap>
                {pinnedEntity ? (
                  <Chip
                    compact
                    color={ENTITY_KIND_COLOR[pinnedEntity.kind]}
                    label={t("storyboardBeatSheet.pinnedBeats", {
                      name: pinnedEntity.name,
                      count: pinnedCount,
                      defaultValue:
                        pinnedCount === 1
                          ? "{{name}} · {{count}} beat"
                          : "{{name}} · {{count}} beats"
                    })}
                    onDelete={clearPin}
                  />
                ) : (
                  <Caption color="secondary">{summary}</Caption>
                )}
                {!readOnly && !hideApplyToBoard && unlinkedBeatCount > 0 && (
                  <EditorButton
                    variant="outlined"
                    size="small"
                    startIcon={<ViewModuleOutlinedIcon />}
                    onClick={handleApplyToBoard}
                  >
                    {t("storyboardBeatSheet.createShots", {
                      count: unlinkedBeatCount,
                      defaultValue:
                        unlinkedBeatCount === 1
                          ? "Add {{count}} shot to board"
                          : "Add {{count}} shots to board"
                    })}
                  </EditorButton>
                )}
              </FlexRow>
            )}
          </FlexRow>

          {beats.length === 0 ? (
            <FlexColumn
              align="center"
              gap={SPACING.md}
              sx={{ px: SPACING.xl, py: SPACING.xxxl }}
            >
              <EmptyState
                title={t("storyboardBeatSheet.emptyTitle", {
                  defaultValue: "No beats yet"
                })}
                description={t("storyboardBeatSheet.emptyDescription", {
                  defaultValue:
                    "Write the story one beat at a time, then turn the beats into shots."
                })}
                actionText={
                  !readOnly
                    ? t("storyboardBeatSheet.addFirstBeat", {
                        defaultValue: "Add first beat"
                      })
                    : undefined
                }
                onAction={!readOnly ? handleAddBeat : undefined}
              />
              {!readOnly && shots.length > 0 && (
                <EditorButton
                  variant="text"
                  startIcon={<AutoAwesomeOutlinedIcon />}
                  onClick={handlePopulateFromShots}
                  sx={quietButtonSx}
                >
                  {t("storyboardBeatSheet.populateFromShots", {
                    defaultValue: "Populate from shots"
                  })}
                </EditorButton>
              )}
            </FlexColumn>
          ) : (
            <>
              <Box>
                {beats.map((beat, index) => (
                  <BeatSheetRow
                    key={beat.id}
                    beat={beat}
                    index={index}
                    isLast={index === beats.length - 1}
                    startSeconds={beatStartSeconds(beats, index)}
                    entities={lockedEntities}
                    shotNumber={
                      (beat.shot_id && shotNumberById.get(beat.shot_id)) || null
                    }
                    isEditing={editingBeatId === beat.id}
                    dimmed={
                      pinnedEntity !== null &&
                      !entitiesByBeat.get(beat.id)?.has(pinnedEntity.id)
                    }
                    highlightedEntityId={highlightedEntityId}
                    readOnly={readOnly}
                    lineFieldRef={lineFieldRef}
                    onEdit={handleEdit}
                    onCloseEditor={handleCloseEditor}
                    onUpdate={handleUpdate}
                    onLineChange={handleLineChange}
                    onInsertEntity={handleInsertEntity}
                    onAddBeatAfter={handleAddBeatAfter}
                    onAddToBoard={handleAddToBoard}
                    onMove={handleMove}
                    onDelete={handleDelete}
                    onHoverBeat={setHoveredBeatId}
                    onHoverEntity={setHoveredEntityId}
                  />
                ))}
              </Box>
              {!readOnly && (
                <FlexRow sx={panelFooterSx}>
                  <EditorButton
                    variant="text"
                    startIcon={<AddIcon />}
                    onClick={handleAddBeat}
                    sx={quietButtonSx}
                  >
                    {t("storyboardBeatSheet.addBeat", {
                      defaultValue: "Add beat"
                    })}
                  </EditorButton>
                </FlexRow>
              )}
            </>
          )}
        </Card>

        {/* Right column: Project References. The panel is as tall as the beat
            sheet, and its content stays in view while a long sheet scrolls. */}
        <Card
          variant="outlined"
          padding="none"
          radius="lg"
          data-testid="beat-sheet-references"
        >
          <Box sx={{ position: "sticky", top: 0 }}>
            <FlexRow
              align="center"
              justify="space-between"
              gap={SPACING.md}
              sx={panelHeaderSx}
            >
              <FlexRow align="center" gap={SPACING.md} sx={{ minWidth: 0 }}>
                <PersonOutlineIcon
                  sx={{ color: "primary.main", fontSize: ICON_SIZE.lg }}
                  aria-hidden
                />
                <Text size="big" component="h3">
                  {t("storyboardBeatSheet.referencesTitle", {
                    defaultValue: "Project references"
                  })}
                </Text>
              </FlexRow>
              {lockedEntities.length > 0 && (
                <Chip
                  compact
                  color="success"
                  sx={{ flexShrink: 0 }}
                  label={t("storyboardBeatSheet.lockedCount", {
                    count: lockedEntities.length,
                    defaultValue: "{{count}} locked"
                  })}
                />
              )}
            </FlexRow>

            <Box ref={referencesBodyRef}>
              {lockedEntities.length === 0 ? (
                <Box sx={{ px: SPACING.xl, py: SPACING.xxxl }}>
                  <EmptyState
                    icon={<PersonOutlineIcon />}
                    actionText={
                      !readOnly
                        ? t("storyboardBeatSheet.addReference", {
                            defaultValue: "Add reference"
                          })
                        : undefined
                    }
                    onAction={!readOnly ? openPickerFromEmpty : undefined}
                    title={t("storyboardBeatSheet.noReferencesTitle", {
                      defaultValue: "No references yet"
                    })}
                    description={t(
                      "storyboardBeatSheet.noReferencesDescription",
                      {
                        defaultValue:
                          "Add the characters, locations, props and styles that must look the same in every shot."
                      }
                    )}
                  />
                </Box>
              ) : (
                <Box
                  sx={{
                    display: "grid",
                    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                    gap: SPACING.lg,
                    p: SPACING.xl
                  }}
                >
                  {lockedEntities.map((entity) => (
                    <BeatReferenceCard
                      key={entity.id}
                      entity={entity}
                      beatCount={beatCountByEntity.get(entity.id) ?? 0}
                      highlighted={
                        hoveredEntityId !== null
                          ? hoveredEntityId === entity.id
                          : activeEntityIds.has(entity.id)
                      }
                      pinned={pinnedEntity?.id === entity.id}
                      inserting={editingBeatId !== null}
                      readOnly={readOnly}
                      onPress={handlePressReference}
                      onHoverEntity={setHoveredEntityId}
                      onRemove={handleRemoveEntity}
                    />
                  ))}
                </Box>
              )}
            </Box>

            {/* The empty state carries its own "Add reference" button, so the
                footer only appears once there is a reference to add to. */}
            {!readOnly && lockedEntities.length > 0 && (
              <FlexRow sx={panelFooterSx}>
                <EditorButton
                  variant="text"
                  startIcon={<AddIcon />}
                  onClick={openPickerFromFooter}
                  aria-haspopup="dialog"
                  aria-expanded={pickerOpen}
                  sx={quietButtonSx}
                >
                  {t("storyboardBeatSheet.addReference", {
                    defaultValue: "Add reference"
                  })}
                </EditorButton>
              </FlexRow>
            )}
            {!readOnly && (
              <Popover
                open={pickerOpen}
                anchorEl={pickerAnchor}
                onClose={closePicker}
                placement="bottom-left"
                maxWidth="28rem"
              >
                <Box sx={{ p: SPACING.md, width: "28rem", maxWidth: "100%" }}>
                  <EntityPicker
                    onSelect={handlePickEntity}
                    selectedIds={entityIds}
                    height="20rem"
                    autoFocus
                  />
                </Box>
              </Popover>
            )}
          </Box>
        </Card>
      </Box>
    </Box>
  );
};

export const StoryboardBeatSheetView = memo(StoryboardBeatSheetViewInner);
StoryboardBeatSheetView.displayName = "StoryboardBeatSheetView";

export default StoryboardBeatSheetView;
