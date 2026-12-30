import { useStore } from "zustand";
import type { HarmonyUIState } from "../../../stores/HarmonyUIStore.js";
import { useTimelineInstance } from "../../../stores/TimelineInstance.js";

export type { ChordSnap, SelectedChord } from "../../../stores/HarmonyUIStore.js";

export function useHarmonyUIStore<T>(select: (state: HarmonyUIState) => T): T {
  return useStore(useTimelineInstance().harmony, select);
}
