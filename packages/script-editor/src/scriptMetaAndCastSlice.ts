import type { ScriptDraft, VoiceBinding } from "./scriptTypes.js";
import {
  uid,
  withScript,
  type ScriptLiveDispatch,
  type ScriptStoreGet,
  type ScriptStoreSet,
  type ScriptStoreState
} from "./scriptStoreTypes.js";

type ScriptMetaAndCastSliceKeys =
  | "setTitle"
  | "setCreativeContext"
  | "setSetup"
  | "applyWrittenScript"
  | "setTimelineLink"
  | "setStoryboardLink"
  | "clearStoryboardLink"
  | "addSpeaker"
  | "updateSpeaker"
  | "removeSpeaker"
  | "addSection"
  | "setSectionTitle"
  | "setSectionLines"
  | "patchSection"
  | "removeSection";

export function createScriptMetaAndCastSlice(
  set: ScriptStoreSet,
  get: ScriptStoreGet,
  live: ScriptLiveDispatch
): Pick<ScriptStoreState, ScriptMetaAndCastSliceKeys> {
  const { dispatchLiveOp } = live;

  return {
    setTitle: (scriptId, title) => {
      if (
        dispatchLiveOp(
          scriptId,
          { op: "setScriptMeta", name: title },
          { groupId: "title", label: "Rename script" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(
          state,
          scriptId,
          (s) => (s.title === title ? s : { ...s, title }),
          { coalesceKey: "title" }
        )
      );
    },

    setCreativeContext: (scriptId, creativeContext) => {
      if (
        dispatchLiveOp(
          scriptId,
          {
            op: "setScriptMeta",
            creative_context: creativeContext ?? null
          },
          { groupId: "creative-context", label: "Update creative context" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(
          state,
          scriptId,
          (script) => {
            if (
              JSON.stringify(script.creativeContext ?? null) ===
              JSON.stringify(creativeContext ?? null)
            ) {
              return script;
            }
            if (creativeContext === undefined) {
              const next = { ...script };
              delete next.creativeContext;
              return next;
            }
            return { ...script, creativeContext };
          },
          { coalesceKey: "creative-context" }
        )
      );
    },

    setSetup: (scriptId, patch) => {
      if (
        dispatchLiveOp(
          scriptId,
          { op: "setScriptSetup", patch },
          { groupId: `setup:${Object.keys(patch).sort().join(",")}` }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(
          state,
          scriptId,
          (s) => ({
            ...s,
            setup: { stage: "idea", brief: "", ...s.setup, ...patch }
          }),
          // Setup is where the creator is standing, not an authoring edit: an
          // undo checkpoint per keystroke of the brief would bury the edits they
          // actually want back.
          false
        )
      );
    },

    applyWrittenScript: (scriptId, written) => {
      if (
        dispatchLiveOp(
          scriptId,
          {
            op: "applyWrittenScript",
            cast: written.cast.map((sp) => ({ id: sp.id, name: sp.name })),
            sections: written.sections.map((sec) => ({
              id: sec.id,
              title: sec.title,
              lines: sec.lines.map((l) => ({ ...l }))
            }))
          },
          { label: "Apply written script" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (script) => {
          const heldLines = new Map(
            script.sections.flatMap((section) =>
              section.lines.map((line) => [line.id, line] as const)
            )
          );
          const heldSpeakers = new Map(
            script.cast.map((speaker) => [speaker.id, speaker] as const)
          );
          return {
            ...script,
            cast: written.cast.map((speaker) => {
              const held = heldSpeakers.get(speaker.id);
              return held ? { ...held, name: speaker.name } : { ...speaker };
            }),
            sections: written.sections.map((section) => ({
              id: section.id,
              title: section.title,
              lines: section.lines.map((line) => {
                const held = heldLines.get(line.id);
                return {
                  ...held,
                  id: line.id,
                  speakerId: line.speakerId,
                  text: line.text,
                  direction: line.direction,
                  targetDurationMs: line.targetDurationMs,
                  takes: held?.takes ?? [],
                  currentTakeId: held?.currentTakeId ?? null
                };
              })
            }))
          };
        })
      );
    },

    setTimelineLink: (scriptId, timelineId) => {
      if (
        dispatchLiveOp(scriptId, { op: "setScriptMeta", timelineId }).handled
      ) {
        return;
      }
      set((state) =>
        withScript(
          state,
          scriptId,
          (s) => (s.timelineId === timelineId ? s : { ...s, timelineId }),
          // A timeline handoff isn't an authoring edit — keep it out of undo.
          false
        )
      );
    },

    setStoryboardLink: (scriptId, storyboardId) => {
      if (
        dispatchLiveOp(scriptId, { op: "setScriptMeta", storyboardId }).handled
      ) {
        return;
      }
      set((state) =>
        withScript(
          state,
          scriptId,
          (s) => (s.storyboardId === storyboardId ? s : { ...s, storyboardId }),
          // A link handoff isn't an authoring edit — keep it out of undo.
          false
        )
      );
    },

    clearStoryboardLink: (storyboardId) => {
      const state = get();
      const linked = Object.values(state.scripts).filter(
        (script) => script.storyboardId === storyboardId
      );
      if (linked.length === 0) {
        return;
      }
      const unattached: ScriptDraft[] = [];
      for (const script of linked) {
        if (
          !dispatchLiveOp(script.id, {
            op: "setScriptMeta",
            storyboardId: null
          }).handled
        ) {
          unattached.push(script);
        }
      }
      if (unattached.length === 0) {
        return;
      }
      set((s) => {
        const scripts = { ...s.scripts };
        for (const script of unattached) {
          if (scripts[script.id]?.storyboardId === storyboardId) {
            scripts[script.id] = {
              ...scripts[script.id],
              storyboardId: null,
              updatedAt: Date.now()
            };
          }
        }
        return { scripts };
      });
    },

    addSpeaker: (scriptId, speaker) => {
      if (
        dispatchLiveOp(
          scriptId,
          {
            op: "addScriptSpeaker",
            speakerId: speaker.id,
            name: speaker.name,
            ...(speaker.color !== undefined && { color: speaker.color }),
            ...(speaker.voice !== undefined && { voice: speaker.voice }),
            ...(speaker.entityId !== undefined && {
              entityId: speaker.entityId
            })
          },
          { label: "Add speaker" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) => ({
          ...s,
          cast: [...s.cast, speaker]
        }))
      );
    },

    updateSpeaker: (scriptId, speakerId, patch) => {
      const livePatch: {
        name?: string;
        color?: string | null;
        voice?: VoiceBinding | null;
        entityId?: string | null;
      } = {};
      if ("name" in patch && patch.name !== undefined) {
        livePatch.name = patch.name;
      }
      if ("color" in patch) {
        livePatch.color = patch.color ?? null;
      }
      if ("voice" in patch) {
        livePatch.voice = patch.voice ?? null;
      }
      if ("entityId" in patch) {
        livePatch.entityId = patch.entityId ?? null;
      }
      const keys = Object.keys(patch).sort().join(",");
      if (
        dispatchLiveOp(
          scriptId,
          {
            op: "updateScriptSpeaker",
            speakerId,
            patch: livePatch
          },
          {
            groupId: `speaker:${speakerId}:${keys}`,
            label: "Update speaker"
          }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) => {
          const cast = s.cast.map((sp) =>
            sp.id === speakerId ? { ...sp, ...patch } : sp
          );
          return { ...s, cast };
        })
      );
    },

    removeSpeaker: (scriptId, speakerId) => {
      if (
        dispatchLiveOp(
          scriptId,
          { op: "removeScriptSpeaker", speakerId },
          { label: "Remove speaker" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) => {
          const cast = s.cast.filter((sp) => sp.id !== speakerId);
          if (cast.length === s.cast.length) return s;
          // Unassign the removed speaker from every line.
          const sections = s.sections.map((section) => ({
            ...section,
            lines: section.lines.map((line) =>
              line.speakerId === speakerId
                ? { ...line, speakerId: null }
                : line
            )
          }));
          return { ...s, cast, sections };
        })
      );
    },

    addSection: (scriptId, section) => {
      const id = section?.id ?? uid();
      if (
        dispatchLiveOp(
          scriptId,
          {
            op: "addScriptSection",
            sectionId: id,
            ...(section?.title !== undefined && { title: section.title }),
            ...(section?.lines !== undefined && { lines: section.lines })
          },
          { label: "Add section" }
        ).handled
      ) {
        return id;
      }
      set((state) =>
        withScript(state, scriptId, (s) => ({
          ...s,
          sections: [
            ...s.sections,
            { id, title: section?.title, lines: section?.lines ?? [] }
          ]
        }))
      );
      return id;
    },

    setSectionTitle: (scriptId, sectionId, title) => {
      if (
        dispatchLiveOp(
          scriptId,
          { op: "setScriptSectionTitle", sectionId, title },
          { groupId: `section:${sectionId}`, label: "Rename section" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(
          state,
          scriptId,
          (s) => ({
            ...s,
            sections: s.sections.map((section) =>
              section.id === sectionId ? { ...section, title } : section
            )
          }),
          { coalesceKey: `section:${sectionId}` }
        )
      );
    },

    setSectionLines: (scriptId, sectionId, lines) => {
      if (
        dispatchLiveOp(scriptId, {
          op: "setScriptSectionLines",
          sectionId,
          lines
        }).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (script) => {
          const sections = script.sections.map((section) =>
            section.id === sectionId ? { ...section, lines } : section
          );
          if (sections.every((section, i) => section === script.sections[i])) {
            return null;
          }
          return { ...script, sections };
        })
      );
    },

    patchSection: (scriptId, sectionId, patch) => {
      const livePatch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(patch)) {
        livePatch[k] = v === undefined ? null : v;
      }
      if (
        dispatchLiveOp(
          scriptId,
          { op: "patchScriptSection", sectionId, patch: livePatch },
          { label: "Update section" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) => {
          const sections = s.sections.map((section) =>
            section.id === sectionId ? { ...section, ...patch } : section
          );
          if (sections.every((section, i) => section === s.sections[i])) {
            return null;
          }
          return { ...s, sections };
        })
      );
    },

    removeSection: (scriptId, sectionId) => {
      if (
        dispatchLiveOp(
          scriptId,
          { op: "removeScriptSection", sectionId },
          { label: "Remove section" }
        ).handled
      ) {
        return;
      }
      set((state) =>
        withScript(state, scriptId, (s) => {
          const sections = s.sections.filter((sec) => sec.id !== sectionId);
          return sections.length === s.sections.length
            ? s
            : { ...s, sections };
        })
      );
    }
  };
}
