import type { ScriptOperation } from "@nodetool-ai/protocol";
import type { ScriptLine } from "./scriptTypes.js";
import {
  mapLine,
  toLiveLinePatch,
  uid,
  withScript,
  type ScriptLiveDispatch,
  type ScriptStoreGet,
  type ScriptStoreSet,
  type ScriptStoreState
} from "./scriptStoreTypes.js";

type ScriptLineAndTakeSliceKeys =
  | "addLine"
  | "insertLine"
  | "duplicateLine"
  | "splitLine"
  | "patchLine"
  | "removeLine"
  | "reorderLines"
  | "moveLine"
  | "appendTake"
  | "setCurrentTake"
  | "toggleTakeFavorite"
  | "removeTake"
  | "setVoicing";

export function createScriptLineAndTakeSlice(
  set: ScriptStoreSet,
  get: ScriptStoreGet,
  live: ScriptLiveDispatch
): Pick<ScriptStoreState, ScriptLineAndTakeSliceKeys> {
  const { dispatchLiveOp } = live;

  return {
    addLine: (scriptId, sectionId) => {
      const lineId = uid();
      const newSectionId =
        (get().scripts[scriptId]?.sections.length ?? 0) === 0
          ? uid()
          : undefined;
      if (
        dispatchLiveOp(
          scriptId,
          {
            op: "addScriptLine",
            lineId,
            ...(sectionId !== undefined && { sectionId }),
            ...(newSectionId !== undefined && { newSectionId })
          },
          { label: "Add line" }
        ).handled
      ) {
        return lineId;
      }
      const newLine: ScriptLine = { id: lineId, text: "", takes: [] };
      set((state) =>
        withScript(state, scriptId, (s) => {
          // No target section (or none exist yet): append to the last section,
          // creating one when the script is empty.
          let sections = s.sections;
          if (sections.length === 0) {
            sections = [{ id: newSectionId ?? uid(), lines: [newLine] }];
            return { ...s, sections };
          }
          const targetId = sectionId ?? sections[sections.length - 1].id;
          return {
            ...s,
            sections: sections.map((section) =>
              section.id === targetId
                ? { ...section, lines: [...section.lines, newLine] }
                : section
            )
          };
        })
      );
      return lineId;
    },

    insertLine: (scriptId, sectionId, index) => {
      const lineId = uid();
      const clampedIndex = Math.max(0, Math.floor(index));
      if (
        dispatchLiveOp(
          scriptId,
          {
            op: "insertScriptLine",
            sectionId,
            index: clampedIndex,
            lineId
          },
          { label: "Insert line" }
        ).handled
      ) {
        return lineId;
      }
      const newLine: ScriptLine = { id: lineId, text: "", takes: [] };
      set((state) =>
        withScript(state, scriptId, (s) => ({
          ...s,
          sections: s.sections.map((section) => {
            if (section.id !== sectionId) return section;
            const lines = [...section.lines];
            const at = Math.max(0, Math.min(index, lines.length));
            lines.splice(at, 0, newLine);
            return { ...section, lines };
          })
        }))
      );
      return lineId;
    },

    duplicateLine: (scriptId, lineId) => {
      const newId = uid();
      const liveRes = dispatchLiveOp(
        scriptId,
        { op: "duplicateScriptLine", lineId, newLineId: newId },
        { label: "Duplicate line" }
      );
      if (liveRes.handled) {
        return liveRes.result?.ok ? newId : null;
      }
      let created = false;
      set((state) =>
        withScript(state, scriptId, (s) => {
          let done = false;
          const sections = s.sections.map((section) => {
            if (done) return section;
            const idx = section.lines.findIndex((l) => l.id === lineId);
            if (idx < 0) return section;
            const src = section.lines[idx];
            const clone: ScriptLine = {
              id: newId,
              text: src.text,
              speakerId: src.speakerId ?? null,
              direction: src.direction,
              pauseAfterMs: src.pauseAfterMs,
              targetDurationMs: src.targetDurationMs,
              voiceOverride: src.voiceOverride,
              takes: [],
              currentTakeId: null
            };
            const lines = [...section.lines];
            lines.splice(idx + 1, 0, clone);
            done = true;
            created = true;
            return { ...section, lines };
          });
          return done ? { ...s, sections } : s;
        })
      );
      return created ? newId : null;
    },

    splitLine: (scriptId, lineId, before, after) => {
      const newId = uid();
      const liveRes = dispatchLiveOp(
        scriptId,
        {
          op: "splitScriptLine",
          lineId,
          before,
          after,
          newLineId: newId
        },
        { label: "Split line" }
      );
      if (liveRes.handled) {
        return liveRes.result?.ok ? newId : null;
      }
      let created = false;
      set((state) =>
        withScript(state, scriptId, (s) => {
          const sections = s.sections.map((section) => {
            const idx = section.lines.findIndex((l) => l.id === lineId);
            if (created || idx < 0) return section;
            const src = section.lines[idx];
            const head: ScriptLine = { ...src, text: before };
            delete head.pauseAfterMs;
            const tail: ScriptLine = {
              id: newId,
              text: after,
              speakerId: src.speakerId ?? null,
              direction: src.direction,
              pauseAfterMs: src.pauseAfterMs,
              voiceOverride: src.voiceOverride,
              takes: [],
              currentTakeId: null
            };
            const lines = [...section.lines];
            lines.splice(idx, 1, head, tail);
            created = true;
            return { ...section, lines };
          });
          return created ? { ...s, sections } : s;
        })
      );
      return created ? newId : null;
    },

    patchLine: (scriptId, lineId, patch) => {
      const keys = Object.keys(patch).sort();
      const groupId = `line:${lineId}:${keys.join(",")}`;
      const liveOp: ScriptOperation =
        keys.length === 1 && keys[0] === "text" && typeof patch.text === "string"
          ? { op: "patchScriptLineText", lineId, text: patch.text }
          : { op: "patchScriptLine", lineId, patch: toLiveLinePatch(patch) };
      if (
        dispatchLiveOp(scriptId, liveOp, {
          groupId,
          label: "Edit line"
        }).handled
      ) {
        return;
      }
      set((state) =>
        withScript(
          state,
          scriptId,
          (s) =>
            mapLine(s, lineId, (line) => {
              const unchanged = keys.every((k) =>
                Object.is(
                  line[k as keyof typeof patch],
                  patch[k as keyof typeof patch]
                )
              );
              return unchanged ? line : { ...line, ...patch };
            }),
          // Fold a run of edits to the same field of the same line (typing) into
          // one undo step.
          { coalesceKey: groupId }
        )
      );
    },

    removeLine: (scriptId, lineId) => {
      if (
        dispatchLiveOp(
          scriptId,
          { op: "removeScriptLine", lineId },
          { label: "Remove line" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) => {
          let changed = false;
          const sections = s.sections.map((section) => {
            const lines = section.lines.filter((l) => l.id !== lineId);
            if (lines.length !== section.lines.length) changed = true;
            return lines.length === section.lines.length
              ? section
              : { ...section, lines };
          });
          return changed ? { ...s, sections } : s;
        })
      );
    },

    reorderLines: (scriptId, sectionId, orderedLineIds) => {
      if (
        dispatchLiveOp(
          scriptId,
          { op: "reorderScriptLines", sectionId, orderedLineIds },
          { label: "Reorder lines" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) => ({
          ...s,
          sections: s.sections.map((section) => {
            if (section.id !== sectionId) return section;
            const byId = new Map(section.lines.map((l) => [l.id, l]));
            const lines = orderedLineIds
              .map((id) => byId.get(id))
              .filter((l): l is ScriptLine => !!l);
            // Keep any lines the order list forgot (defensive).
            for (const line of section.lines)
              if (!orderedLineIds.includes(line.id)) lines.push(line);
            return { ...section, lines };
          })
        }))
      );
    },

    moveLine: (scriptId, lineId, targetSectionId, beforeLineId) => {
      if (
        dispatchLiveOp(
          scriptId,
          {
            op: "moveScriptLine",
            lineId,
            targetSectionId,
            beforeLineId
          },
          { label: "Move line" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) => {
          if (lineId === beforeLineId) return s;
          let moved: ScriptLine | undefined;
          const stripped = s.sections.map((section) => {
            const idx = section.lines.findIndex((l) => l.id === lineId);
            if (idx < 0) return section;
            moved = section.lines[idx];
            return {
              ...section,
              lines: section.lines.filter((l) => l.id !== lineId)
            };
          });
          if (!moved) return s;
          const line = moved;
          let inserted = false;
          const sections = stripped.map((section) => {
            if (section.id !== targetSectionId) return section;
            const lines = [...section.lines];
            const at =
              beforeLineId == null
                ? lines.length
                : (() => {
                    const i = lines.findIndex((l) => l.id === beforeLineId);
                    return i < 0 ? lines.length : i;
                  })();
            lines.splice(at, 0, line);
            inserted = true;
            return { ...section, lines };
          });
          return inserted ? { ...s, sections } : s;
        })
      );
    },

    appendTake: (scriptId, lineId, take) => {
      if (
        dispatchLiveOp(
          scriptId,
          { op: "appendScriptTake", lineId, take },
          { label: "Add take" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) =>
          mapLine(s, lineId, (line) => ({
            ...line,
            takes: [...line.takes, take],
            currentTakeId: take.id
          }))
        )
      );
    },

    setCurrentTake: (scriptId, lineId, takeId) => {
      if (
        dispatchLiveOp(
          scriptId,
          { op: "setScriptCurrentTake", lineId, takeId },
          { label: "Select take" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) =>
          mapLine(s, lineId, (line) =>
            line.currentTakeId === takeId
              ? line
              : { ...line, currentTakeId: takeId }
          )
        )
      );
    },

    toggleTakeFavorite: (scriptId, lineId, takeId) => {
      if (
        dispatchLiveOp(
          scriptId,
          { op: "toggleScriptTakeFavorite", lineId, takeId },
          { label: "Toggle favorite take" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) =>
          mapLine(s, lineId, (line) => ({
            ...line,
            takes: line.takes.map((t) =>
              t.id === takeId ? { ...t, favorite: !t.favorite } : t
            )
          }))
        )
      );
    },

    removeTake: (scriptId, lineId, takeId) => {
      if (
        dispatchLiveOp(
          scriptId,
          { op: "removeScriptTake", lineId, takeId },
          { label: "Remove take" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) =>
          mapLine(s, lineId, (line) => {
            const takes = line.takes.filter((t) => t.id !== takeId);
            if (takes.length === line.takes.length) return line;
            const currentTakeId =
              line.currentTakeId === takeId
                ? (takes[takes.length - 1]?.id ?? null)
                : line.currentTakeId;
            return { ...line, takes, currentTakeId };
          })
        )
      );
    },

    setVoicing: (lineId, voicing) =>
      set((state) => {
        const voicingLineIds = { ...state.voicingLineIds };
        if (voicing) voicingLineIds[lineId] = true;
        else delete voicingLineIds[lineId];
        return { voicingLineIds };
      })
  };
}
