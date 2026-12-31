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
  paused: boolean;
  /** Where the creator last put the playhead. A new object is a new jump. */
  cue: { seconds: number };
  /** Pauses the clip, or plays on from the same place. */
  toggle: () => void;
}

export interface SceneClipPlaybackState {
  playback: SceneClipPlayback | null;
  play: (playback: SceneClipPlayback) => void;
  /** The clip reached this time by itself. */
  seek: (seconds: number, currentShotId: string) => void;
  /** The creator moved the playhead here. */
  jump: (seconds: number, currentShotId: string) => void;
  togglePaused: () => void;
  stop: (surfaceId?: string) => void;
}

export const createSceneClipPlaybackStore = () => create<SceneClipPlaybackState>(
  (set) => ({
    playback: null,
    play: (playback) => set({ playback }),
    seek: (seconds, currentShotId) =>
      set((state) =>
        state.playback
          ? { playback: { ...state.playback, seconds, currentShotId } }
          : state
      ),
    jump: (seconds, currentShotId) =>
      set((state) =>
        state.playback
          ? {
              playback: {
                ...state.playback,
                seconds,
                currentShotId,
                cue: { seconds }
              }
            }
          : state
      ),
    togglePaused: () =>
      set((state) =>
        state.playback
          ? {
              playback: { ...state.playback, paused: !state.playback.paused }
            }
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
