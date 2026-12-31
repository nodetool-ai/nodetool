/**
 * Model3DCameraDragStore — whether a plain drag in the timeline preview moves
 * the selected 3D clip's camera.
 *
 * The camera gestures are otherwise behind Alt, which many Linux desktops take
 * for moving the window, so the gesture never reaches the page there. With
 * this on, a drag orbits (Shift trucks) and the wheel dollies (Ctrl changes the
 * lens) without Alt. In memory only, and off until the user turns it on.
 */
import { useTimelineInstance } from "./TimelineInstance.js";
import { create } from "zustand";

export interface Model3DCameraDragState {
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
}

export const createCameraDragStore = () => create<Model3DCameraDragState>(
  (set) => ({
    enabled: false,
    setEnabled: (enabled) => set({ enabled })
  })
);

export function useModel3DCameraDragStore<T>(select: (state: Model3DCameraDragState) => T): T {
  return useTimelineInstance().cameraDrag(select);
}
