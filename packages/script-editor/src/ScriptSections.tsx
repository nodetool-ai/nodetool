import { memo, useCallback, useMemo, useRef, useState, type DragEvent, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { AddOutlinedIcon as AddIcon, CloseOutlinedIcon as CloseIcon } from "@nodetool-ai/ui/icons";
import {
  FlexColumn, FlexRow, Box, TextInput, EditorButton, ToolbarIconButton,
  SPACING, BORDER_RADIUS, SPACING_PX, EYEBROW, CONTROL, MOTION, Z_INDEX
} from "@nodetool-ai/ui";
import { useScript, useScriptCast, useScriptInstance, useScriptStore,
  type ScriptLine, type ScriptSection, type ScriptSpeaker
} from "./ScriptStore.js";
import { useScriptTools } from "./ScriptTools.js";
import ScriptLineRow, { TEXT_INSET, type LineKeyNav } from "./ScriptLineRow.js";

/** A pending drop position: land the dragged line before `beforeLineId` (or at
 * the end of `sectionId` when null). */
interface DropTarget {
  sectionId: string;
  beforeLineId: string | null;
}

interface LineDnd {
  draggingLineId: string | null;
  dropTarget: DropTarget | null;
  onLineDragStart: (lineId: string) => void;
  onLineDragEnd: () => void;
  setDropTarget: (target: DropTarget | null) => void;
  onLineDrop: () => void;
}

/**
 * A hover-revealed seam between lines: a hairline with a "+" that inserts a
 * new line at this position. It overlays the divider between two rows, so the
 * script keeps its printed rhythm, and doubles as a drop target so a line can
 * be dropped precisely between two others.
 */
const InsertLineGap = ({
  onInsert,
  onDragOver,
  onDrop,
  active,
  inset,
  edge
}: {
  onInsert: () => void;
  onDragOver: (e: DragEvent<HTMLElement>) => void;
  onDrop: (e: DragEvent<HTMLElement>) => void;
  active: boolean;
  inset: number;
  /** Where the seam sits: on the row's top border, or inside its bottom edge. */
  edge: "top" | "first" | "bottom";
}) => {
  const { t } = useTranslation();
  return (
  <FlexRow
    align="center"
    onDragOver={onDragOver}
    onDrop={onDrop}
    sx={{
      position: "absolute",
      left: `${inset}px`,
      right: 0,
      ...(edge === "bottom" ? { bottom: 0 } : { top: 0 }),
      transform: edge === "top" ? "translateY(-50%)" : undefined,
      height: SPACING_PX.lg,
      zIndex: Z_INDEX.raised,
      cursor: "pointer",
      "& .insert-line-rule": {
        opacity: active ? 1 : 0,
        transition: MOTION.opacity
      },
      "&:hover .insert-line-rule, &:focus-within .insert-line-rule": {
        opacity: 1
      }
    }}
  >
    <Box
      component="button"
      type="button"
      onClick={onInsert}
      aria-label={t("i18n-next25.script.document.insertLineHere")}
      className="insert-line-rule"
      sx={{
        display: "flex",
        alignItems: "center",
        gap: SPACING.xs,
        width: "100%",
        padding: SPACING.none,
        border: "none",
        background: "none",
        cursor: "pointer",
        color: "primary.main"
      }}
    >
      <AddIcon size="xs" />
      <Box
        sx={{
          flex: 1,
          height: 2,
          borderRadius: BORDER_RADIUS.sm,
          backgroundColor: "primary.main"
        }}
      />
    </Box>
  </FlexRow>
  );
};

/**
 * One line: the insert/drop gap above it plus the row itself. Owns the per-line
 * closures the row needs, so typing in one line leaves every other row — six
 * icon buttons and a text field each — untouched.
 */
const SectionLine = memo(function SectionLine({
  scriptId,
  line,
  index,
  nextLineId,
  cast,
  highlighted,
  readOnly,
  mobile,
  inset,
  gapActive,
  isDragging,
  dragActive,
  onKeyNav,
  onInsert,
  onDragStart,
  onDragEnd,
  onDropTarget,
  onDrop
}: {
  scriptId: string;
  line: ScriptLine;
  index: number;
  nextLineId: string | null;
  cast: ScriptSpeaker[];
  highlighted: boolean;
  readOnly: boolean;
  mobile: boolean;
  inset: number;
  /** True when the pending drop lands right above this line. */
  gapActive: boolean;
  isDragging: boolean;
  /** True while any line in the document is being dragged. */
  dragActive: boolean;
  onKeyNav: (lineId: string, nav: LineKeyNav) => void;
  onInsert: (index: number) => void;
  onDragStart: (lineId: string) => void;
  onDragEnd: () => void;
  onDropTarget: (beforeLineId: string | null) => void;
  onDrop: () => void;
}) {
  const handleInsert = useCallback(
    () => onInsert(index),
    [onInsert, index]
  );

  const handleGapDragOver = useCallback(
    (e: DragEvent<HTMLElement>) => {
      if (!dragActive) return;
      e.preventDefault();
      onDropTarget(line.id);
    },
    [dragActive, onDropTarget, line.id]
  );

  // Snap a drag hovering the row to the nearest gap (before this line, or before
  // the next one), so the active gap's rule marks where the drop will land.
  const handleRowDragOver = useCallback(
    (e: DragEvent<HTMLElement>) => {
      if (!dragActive) return;
      e.preventDefault();
      const rect = e.currentTarget.getBoundingClientRect();
      const after = e.clientY - rect.top > rect.height / 2;
      onDropTarget(after ? nextLineId : line.id);
    },
    [dragActive, onDropTarget, nextLineId, line.id]
  );

  const handleDrop = useCallback(
    (e: DragEvent<HTMLElement>) => {
      e.preventDefault();
      onDrop();
    },
    [onDrop]
  );

  const handleDragStart = useCallback(
    () => onDragStart(line.id),
    [onDragStart, line.id]
  );

  // The storyboard side of the link: which shot covers this line, or that none
  // does. Nothing when the script links no board.
  const { linkedLine: Row = ScriptLineRow } = useScriptTools();

  return (
    <Box
      data-focus-id={`script-line-${line.id}`}
      sx={{
        position: "relative",
        borderTop: index === 0 ? "none" : "1px solid",
        borderColor: "divider"
      }}
    >
      {!readOnly && (
        <InsertLineGap
          onInsert={handleInsert}
          onDragOver={handleGapDragOver}
          onDrop={handleDrop}
          active={gapActive}
          inset={inset}
          edge={index === 0 ? "first" : "top"}
        />
      )}
      <Row
        scriptId={scriptId}
        line={line}
        cast={cast}
        highlighted={highlighted}
        readOnly={readOnly}
        mobile={mobile}
        onKeyNav={onKeyNav}
        isDragging={isDragging}
        onDragStart={readOnly ? undefined : handleDragStart}
        onDragEnd={readOnly ? undefined : onDragEnd}
        onDragOver={handleRowDragOver}
        onDrop={handleDrop}
      />
    </Box>
  );
});

const SectionBlockInner = ({
  scriptId,
  section,
  highlightedLineId,
  readOnly,
  mobile,
  dnd,
  onKeyNav
}: {
  scriptId: string;
  section: ScriptSection;
  /** The line drawn as highlighted: the one playing, or one jumped to. */
  highlightedLineId: string | null;
  readOnly: boolean;
  mobile: boolean;
  dnd: LineDnd;
  onKeyNav: (lineId: string, nav: LineKeyNav) => void;
}) => {
  const { t } = useTranslation();
  const cast = useScriptCast(scriptId);
  const setSectionTitle = useScriptStore((s) => s.setSectionTitle);
  const addLine = useScriptStore((s) => s.addLine);
  const insertLine = useScriptStore((s) => s.insertLine);
  const removeSection = useScriptStore((s) => s.removeSection);

  // On mobile the wide speaker gutter collapses, so insert affordances and
  // add-line buttons align to the left edge instead of under the dialogue.
  const inset = mobile ? 0 : TEXT_INSET;

  const isTarget = (beforeLineId: string | null): boolean =>
    dnd.dropTarget?.sectionId === section.id &&
    dnd.dropTarget.beforeLineId === beforeLineId;

  const dragActive = dnd.draggingLineId !== null;
  const { setDropTarget, onLineDragStart, onLineDragEnd, onLineDrop } = dnd;

  const onDropTarget = useCallback(
    (beforeLineId: string | null) =>
      setDropTarget({ sectionId: section.id, beforeLineId }),
    [setDropTarget, section.id]
  );

  const onInsertAt = useCallback(
    (index: number) => insertLine(scriptId, section.id, index),
    [insertLine, scriptId, section.id]
  );

  const onGapDragOver =
    (beforeLineId: string | null) => (e: DragEvent<HTMLElement>) => {
      if (!dragActive) return;
      e.preventDefault();
      onDropTarget(beforeLineId);
    };

  const onGapDrop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    onLineDrop();
  };

  return (
    <FlexColumn
      gap={SPACING.xs}
      fullWidth
      sx={{
        "& .section-remove": { opacity: 0, transition: MOTION.opacity },
        "&:hover .section-remove, &:focus-within .section-remove": {
          opacity: 1
        }
      }}
    >
      <FlexRow align="center" gap={SPACING.sm} fullWidth>
        <TextInput
          value={section.title ?? ""}
          onChange={(e) =>
            setSectionTitle(scriptId, section.id, e.target.value)
          }
          placeholder={t("i18n-next25.script.document.untitledSection")}
          hideLabel
          label={t("i18n-next25.script.document.sectionTitle")}
          compact
          fullWidth
          disabled={readOnly}
          sx={{
            "& .MuiOutlinedInput-root.MuiInputBase-root": {
              backgroundColor: "transparent"
            },
            "& .MuiOutlinedInput-notchedOutline": { border: "none" },
            "& .MuiOutlinedInput-input": {
              paddingLeft: SPACING.none,
              ...EYEBROW,
              color: "text.secondary"
            },
            "& .MuiOutlinedInput-input.Mui-disabled": {
              WebkitTextFillColor: "inherit"
            }
          }}
        />
        {!readOnly && (
          <Box className="section-remove">
            <ToolbarIconButton
              tooltip={t("i18n-next25.script.document.deleteSection")}
              onClick={() => removeSection(scriptId, section.id)}
              icon={<CloseIcon fontSize="small" />}
            />
          </Box>
        )}
      </FlexRow>
      {/* An empty section has no rows or seams to drop on: while a line is
          dragged it shows one drop zone. */}
      {section.lines.length === 0 && dragActive && !readOnly && (
        <Box
          aria-hidden
          data-empty-section-drop={section.id}
          onDragOver={onGapDragOver(null)}
          onDrop={onGapDrop}
          sx={{
            marginLeft: `${inset}px`,
            height: CONTROL.height.md,
            borderRadius: BORDER_RADIUS.lg,
            border: "1px dashed",
            borderColor: isTarget(null) ? "primary.main" : "divider",
            transition: MOTION.border
          }}
        />
      )}
      {/* The section's lines read as one sheet, a hairline between rows. */}
      {section.lines.length > 0 && (
      <Box
        sx={{
          position: "relative",
          borderRadius: BORDER_RADIUS.lg,
          border: "1px solid",
          borderColor: "divider",
          backgroundColor: "background.paper",
          overflow: "hidden"
        }}
      >
        {section.lines.map((line, index) => (
          <SectionLine
            key={line.id}
            scriptId={scriptId}
            line={line}
            index={index}
            nextLineId={section.lines[index + 1]?.id ?? null}
            cast={cast}
            highlighted={line.id === highlightedLineId}
            readOnly={readOnly}
            mobile={mobile}
            inset={inset}
            gapActive={isTarget(line.id)}
            isDragging={dnd.draggingLineId === line.id}
            dragActive={dragActive}
            onKeyNav={onKeyNav}
            onInsert={onInsertAt}
            onDragStart={onLineDragStart}
            onDragEnd={onLineDragEnd}
            onDropTarget={onDropTarget}
            onDrop={onLineDrop}
          />
        ))}
        {!readOnly && (
          <InsertLineGap
            onInsert={() =>
              insertLine(scriptId, section.id, section.lines.length)
            }
            onDragOver={onGapDragOver(null)}
            onDrop={onGapDrop}
            active={isTarget(null)}
            inset={inset}
            edge="bottom"
          />
        )}
      </Box>
      )}
      {!readOnly && (
        <FlexRow sx={{ marginLeft: `${inset}px` }}>
          <EditorButton
            size="small"
            variant="text"
            startIcon={<AddIcon />}
            onClick={() => addLine(scriptId, section.id)}
          >
            {t("i18n-next25.script.document.addLine")}
          </EditorButton>
        </FlexRow>
      )}
    </FlexColumn>
  );
};

/** `mapLine` keeps unedited sections referentially stable, so a keystroke only
 *  re-renders the section being edited. */
const SectionBlock = memo(SectionBlockInner);

export function ScriptSections({scriptId, readOnly, mobile = false, highlightedLineId = null}: {
  scriptId: string;
  readOnly: boolean;
  mobile?: boolean;
  highlightedLineId?: string | null;
}): ReactElement {
  const container = useRef<HTMLDivElement>(null);
  const { store } = useScriptInstance();
  const { sections } = useScript(scriptId);
  const moveLine = useScriptStore((state) => state.moveLine);
  const splitLine = useScriptStore((state) => state.splitLine);
  const removeLine = useScriptStore((state) => state.removeLine);
  const [draggingLineId, setDraggingLineId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);

  const onLineDragEnd = useCallback(() => {
    setDraggingLineId(null);
    setDropTarget(null);
  }, []);

  const onLineDrop = useCallback(() => {
    if (draggingLineId && dropTarget)
      moveLine(
        scriptId,
        draggingLineId,
        dropTarget.sectionId,
        dropTarget.beforeLineId
      );
    setDraggingLineId(null);
    setDropTarget(null);
  }, [draggingLineId, dropTarget, moveLine, scriptId]);

  // Changes only when a drag starts, moves, or ends — never on a keystroke,
  // which would invalidate every memoized section.
  const dnd: LineDnd = useMemo(
    () => ({
      draggingLineId,
      dropTarget,
      onLineDragStart: setDraggingLineId,
      onLineDragEnd,
      setDropTarget,
      onLineDrop
    }),
    [draggingLineId, dropTarget, onLineDragEnd, onLineDrop]
  );

  // Focus a line's text field once React has committed the mutation, placing
  // the caret at the start or end.
  const focusLine = useCallback((lineId: string, caret: "start" | "end") => {
    requestAnimationFrame(() => {
      const el = container.current?.querySelector<HTMLTextAreaElement>(
        `[data-script-line="${CSS.escape(lineId)}"]`
      );
      if (!el) return;
      el.focus();
      const pos = caret === "start" ? 0 : el.value.length;
      el.setSelectionRange(pos, pos);
    });
  }, []);

  // Reads the document from the store rather than closing over `sections`, so
  // typing doesn't hand every row a new callback.
  const onLineKeyNav = useCallback(
    (lineId: string, nav: LineKeyNav) => {
      const script = store.getState().getScript(scriptId);
      if (!script) return;
      if (nav.type === "split") {
        // One undo step. The new line continues the same speaker and
        // direction, so a run of dialogue doesn't need re-tagging after
        // every Enter.
        const newId = splitLine(scriptId, lineId, nav.before, nav.after);
        if (newId) focusLine(newId, "start");
        return;
      }

      // Flat, document-order line id list — drives arrow-key focus moves and
      // delete-and-focus-previous.
      const flatLineIds = script.sections.flatMap((s) =>
        s.lines.map((l) => l.id)
      );
      if (nav.type === "delete-empty") {
        const pos = flatLineIds.indexOf(lineId);
        const prevId = pos > 0 ? flatLineIds[pos - 1] : null;
        removeLine(scriptId, lineId);
        if (prevId) focusLine(prevId, "end");
        return;
      }
      // Arrow move: hop to the sibling in document order.
      const pos = flatLineIds.indexOf(lineId);
      const targetId = flatLineIds[pos + nav.dir];
      if (targetId) focusLine(targetId, nav.dir < 0 ? "end" : "start");
    },
    [store, scriptId, splitLine, removeLine, focusLine]
  );


  return <FlexColumn ref={container} fullWidth gap={SPACING.lg} sx={{ containerName:"script-lines", containerType: "inline-size" }}>
    {sections.map((section) => (
      <SectionBlock key={section.id} scriptId={scriptId} section={section} highlightedLineId={highlightedLineId}
        readOnly={readOnly} mobile={mobile} dnd={dnd} onKeyNav={onLineKeyNav} />
    ))}
  </FlexColumn>;
}
