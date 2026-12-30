import { create } from "zustand";
import { CLIP_RESOLUTION } from "@nodetool-ai/protocol";

export const MIN_CARD_SIZE = 24;
export const MAX_CARD_SIZE = 72;
export const DEFAULT_CARD_SIZE = 36;

export interface StoryboardViewState {
  cardSize: number;
  setCardSize(size: number): void;
  stillsOnly: boolean;
  setStillsOnly(show: boolean): void;
}

export interface StoryboardRenderPrefsState {
  clipResolution: string;
  setClipResolution(resolution: string): void;
}

export function createStoryboardViewStore() {
  return create<StoryboardViewState>((set) => ({
    cardSize: DEFAULT_CARD_SIZE,
    setCardSize(size) {
      const cardSize = Number.isFinite(size)
        ? Math.min(MAX_CARD_SIZE, Math.max(MIN_CARD_SIZE, Math.round(size)))
        : DEFAULT_CARD_SIZE;
      set({ cardSize });
    },
    stillsOnly: false,
    setStillsOnly: (stillsOnly) => set({ stillsOnly })
  }));
}

export function createStoryboardRenderPrefsStore() {
  return create<StoryboardRenderPrefsState>((set) => ({
    clipResolution: CLIP_RESOLUTION,
    setClipResolution: (clipResolution) => set({ clipResolution })
  }));
}
