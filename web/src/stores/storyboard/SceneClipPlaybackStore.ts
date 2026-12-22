/**
 * SceneClipPlaybackStore — the one scene clip playing from its bracket.
 *
 * The bracket surface drives it. The canvas reads it from each shot node,
 * which is its own React Flow node and cannot take props from the strip.
 */

import { create } from "zustand";

export interface SceneClipPlayback {
  /** The bracket surface that started it, so only one plays the sound. */
  surfaceId: string;
  boardId: string;
  groupId: string;
  /** Seconds from the start of the clip. */
  seconds: number;
  /** The shot whose window is playing. */
  currentShotId: string;
  /** Opens the clip at the time now playing. */
  open: () => void;
}

interface SceneClipPlaybackState {
  playback: SceneClipPlayback | null;
  play: (playback: SceneClipPlayback) => void;
  seek: (seconds: number, currentShotId: string) => void;
  stop: (surfaceId?: string) => void;
}

export const useSceneClipPlaybackStore = create<SceneClipPlaybackState>(
  (set) => ({
    playback: null,
    play: (playback) => set({ playback }),
    seek: (seconds, currentShotId) =>
      set((state) =>
        state.playback
          ? { playback: { ...state.playback, seconds, currentShotId } }
          : state
      ),
    stop: (surfaceId) =>
      set((state) =>
        !surfaceId || state.playback?.surfaceId === surfaceId
          ? { playback: null }
          : state
      )
  })
);
