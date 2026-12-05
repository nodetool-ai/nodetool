import { useEffect, useMemo, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { useRunningJobs } from "../../../hooks/useRunningJobs";
import { useGenerationActivityStore } from "../../../stores/GenerationActivityStore";
import { useActivitySessionStore } from "../../../stores/ActivitySessionStore";
import {
  isGenerationActive,
  isGenerationFailed,
  isJobActive,
  isJobFailed
} from "./activityItems";

export type ActivityState = "running" | "failed" | "done" | "idle";

export interface ActivityStatus {
  /** Show the control: something ran this session, or the panel is open. */
  visible: boolean;
  state: ActivityState;
  /** Running and queued runs plus generations still generating. */
  running: number;
  /** Failures since the panel was last seen. */
  failed: number;
}

/**
 * Watches runs and generations for the status bar's Activity control. An item
 * counts as finished in this session only when it was seen running first, so
 * the history the app loads at startup never lights the bar up.
 */
export const useActivityStatus = (panelOpen: boolean): ActivityStatus => {
  const { data: jobs } = useRunningJobs();
  const generations = useGenerationActivityStore((state) => state.generations);
  const { active, unseenDone, unseenFailed, noteActive, noteFinished, markSeen } =
    useActivitySessionStore(
      useShallow((state) => ({
        active: state.active,
        unseenDone: state.unseenDone,
        unseenFailed: state.unseenFailed,
        noteActive: state.noteActive,
        noteFinished: state.noteFinished,
        markSeen: state.markSeen
      }))
    );

  // What was running at the last look, and everything that existed when the
  // app first heard back. A run that appears and finishes between two looks
  // (a fast run) is still this session's.
  const activeIds = useRef<Set<string> | null>(null);
  const baselineIds = useRef<Set<string> | null>(null);

  const snapshot = useMemo(() => {
    const running = new Set<string>();
    const finished = new Map<string, boolean>();
    for (const job of jobs ?? []) {
      const key = `job:${job.id}`;
      if (isJobActive(job)) {
        running.add(key);
      } else {
        finished.set(key, isJobFailed(job));
      }
    }
    for (const generation of Object.values(generations)) {
      const key = `generation:${generation.id}`;
      if (isGenerationActive(generation)) {
        running.add(key);
      } else {
        finished.set(key, isGenerationFailed(generation));
      }
    }
    return { running, finished, loaded: jobs !== undefined };
  }, [jobs, generations]);

  useEffect(() => {
    if (!snapshot.loaded) {
      return;
    }
    const previous = activeIds.current;
    activeIds.current = snapshot.running;
    if (snapshot.running.size > 0) {
      noteActive();
    }
    if (!baselineIds.current) {
      baselineIds.current = new Set([
        ...snapshot.running,
        ...snapshot.finished.keys()
      ]);
      return;
    }
    for (const [key, failed] of snapshot.finished) {
      if (previous?.has(key) || !baselineIds.current.has(key)) {
        noteFinished(key, failed);
        baselineIds.current.add(key);
      }
    }
  }, [snapshot, noteActive, noteFinished]);

  // Looking at the panel is seeing what finished.
  useEffect(() => {
    if (panelOpen) {
      markSeen();
    }
  }, [panelOpen, unseenDone, unseenFailed, markSeen]);

  const running = snapshot.running.size;
  const state: ActivityState =
    running > 0
      ? "running"
      : unseenFailed.length > 0
        ? "failed"
        : unseenDone.length > 0
          ? "done"
          : "idle";

  return {
    visible: active || running > 0 || panelOpen,
    state,
    running,
    failed: unseenFailed.length
  };
};
