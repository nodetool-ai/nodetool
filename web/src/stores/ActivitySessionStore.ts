/**
 * What the status bar's Activity control knows about this session: whether
 * anything has run or generated since the app opened, and which runs and
 * generations finished since the person last looked at the Activity panel.
 *
 * Not persisted. A new session starts with an empty bar, so someone who has
 * never run anything sees no run tools at all (UX study 26, study-26-I1).
 */
import { create } from "zustand";

interface ActivitySessionState {
  /** Something ran or generated in this session. */
  active: boolean;
  /** Finished since the Activity panel was last seen, by id. */
  unseenDone: string[];
  /** Failed since the Activity panel was last seen, by id. */
  unseenFailed: string[];
  noteActive: () => void;
  noteFinished: (id: string, failed: boolean) => void;
  markSeen: () => void;
  reset: () => void;
}

const initial = { active: false, unseenDone: [], unseenFailed: [] };

export const useActivitySessionStore = create<ActivitySessionState>(
  (set) => ({
    ...initial,
    noteActive: () =>
      set((state) => (state.active ? state : { active: true })),
    noteFinished: (id, failed) =>
      set((state) => {
        const key = failed ? "unseenFailed" : "unseenDone";
        if (state[key].includes(id)) {
          return { active: true };
        }
        return { active: true, [key]: [...state[key], id] };
      }),
    markSeen: () =>
      set((state) =>
        state.unseenDone.length === 0 && state.unseenFailed.length === 0
          ? state
          : { unseenDone: [], unseenFailed: [] }
      ),
    reset: () => set(initial)
  })
);
