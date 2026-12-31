import {
  createContext,
  createElement,
  useContext,
  type ReactElement,
  type ReactNode
} from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import {
  EMPTY_DOCUMENT_HISTORY_SUMMARY,
  paceSpeed,
  type DocumentHistorySummary
} from "@nodetool-ai/protocol";
import type { ScriptSetup } from "@nodetool-ai/protocol/api-schemas/scripts.js";
import { canRedo, canUndo } from "@nodetool-ai/editor-kit/documentHistory";
import type {
  ScriptSaveStatus,
  ScriptSection,
  ScriptSpeaker
} from "./scriptTypes.js";
import type { ScriptInstance, ScriptStoreState } from "./scriptStoreTypes.js";

const InstanceContext = createContext<ScriptInstance | null>(null);

export function ScriptProvider({
  instance,
  children
}: {
  readonly instance: ScriptInstance;
  readonly children?: ReactNode;
}): ReactElement {
  return createElement(InstanceContext.Provider, { value: instance }, children);
}

export function useOptionalScriptInstance(): ScriptInstance | null {
  return useContext(InstanceContext);
}

export function useScriptInstance(): ScriptInstance {
  const instance = useOptionalScriptInstance();
  if (!instance) {
    throw new Error("Mount the script in a ScriptProvider.");
  }
  return instance;
}

export function useScriptStore<T>(
  selector: (state: ScriptStoreState) => T
): T {
  return useStore(useScriptInstance().store, selector);
}

// ── Selector hooks ───────────────────────────────────────────────────────────

const EMPTY_CAST: ScriptSpeaker[] = [];
const EMPTY_SECTIONS: ScriptSection[] = [];

/** Bind the same selectors to a host's context-aware store hook. */
export function bindScriptSelectors(
  useBoundScriptStore: <T>(selector: (state: ScriptStoreState) => T) => T
) {
  /** Reactive multi-value view of a script (shallow-compared). */
  const useScript = (
    id: string
  ): {
    title: string;
    cast: ScriptSpeaker[];
    sections: ScriptSection[];
    timelineId: string | null;
  } =>
    useBoundScriptStore(
      useShallow((state) => {
        const s = state.scripts[id];
        return {
          title: s?.title ?? "",
          cast: s?.cast ?? EMPTY_CAST,
          sections: s?.sections ?? EMPTY_SECTIONS,
          timelineId: s?.timelineId ?? null
        };
      })
    );

  /**
   * Reactive cast list for a script. Narrower than {@link useScript}, whose
   * `sections` field changes on every keystroke — a component that only needs the
   * cast subscribes here so typing doesn't re-render it.
   */
  const useScriptCast = (scriptId: string): ScriptSpeaker[] =>
    useBoundScriptStore((state) => state.scripts[scriptId]?.cast ?? EMPTY_CAST);

  /** Reactive storyboard back-pointer for a script, or null when unlinked. */
  const useScriptStoryboardLink = (scriptId: string): string | null =>
    useBoundScriptStore(
      (state) => state.scripts[scriptId]?.storyboardId ?? null
    );

  /** Reactive title for a script — see {@link useScriptCast} on why it's narrow. */
  const useScriptTitle = (scriptId: string): string =>
    useBoundScriptStore((state) => state.scripts[scriptId]?.title ?? "");

  /**
   * Reactive guided-setup state for a script. Null means the script was written
   * before the flow existed, which every surface reads as "open the editor".
   */
  const useScriptSetup = (scriptId: string): ScriptSetup | null =>
    useBoundScriptStore((state) => state.scripts[scriptId]?.setup ?? null);

  /**
   * Reactive pace speed a voicing of this script sends (null for the provider
   * default) — the third argument of {@link lineStatus}.
   */
  const useScriptSpeed = (scriptId: string): number | null =>
    useBoundScriptStore(
      (state) => paceSpeed(state.scripts[scriptId]?.setup?.pace) ?? null
    );

  /** Reactive transient voicing flag for a line. */
  const useLineVoicing = (lineId: string): boolean =>
    useBoundScriptStore((state) => !!state.voicingLineIds[lineId]);

  /** Reactive "an undo step is available" flag for a script. */
  const useScriptCanUndo = (scriptId: string): boolean =>
    useBoundScriptStore((state) => {
      const session = state.liveSessions[scriptId];
      if (session && !session.isDisposed()) {
        return state.liveHistories[scriptId]?.canUndo ?? false;
      }
      return canUndo(state.history, scriptId);
    });

  /** Reactive "a redo step is available" flag for a script. */
  const useScriptCanRedo = (scriptId: string): boolean =>
    useBoundScriptStore((state) => {
      const session = state.liveSessions[scriptId];
      if (session && !session.isDisposed()) {
        return state.liveHistories[scriptId]?.canRedo ?? false;
      }
      return canRedo(state.history, scriptId);
    });

  /** Reactive live history summary for a script (falls back to empty when unattached). */
  const useScriptLiveHistory = (scriptId: string): DocumentHistorySummary =>
    useBoundScriptStore(
      (state) => state.liveHistories[scriptId] ?? EMPTY_DOCUMENT_HISTORY_SUMMARY
    );

  /**
   * Reactive autosave status for a script. Defaults to `saved` (idle) before the
   * first save cycle so the indicator starts calm rather than alarming.
   */
  const useScriptSaveStatus = (scriptId: string): ScriptSaveStatus =>
    useBoundScriptStore((state) => state.saveStatus[scriptId] ?? "saved");

  return {
    useScript,
    useScriptCast,
    useScriptStoryboardLink,
    useScriptTitle,
    useScriptSetup,
    useScriptSpeed,
    useLineVoicing,
    useScriptCanUndo,
    useScriptCanRedo,
    useScriptLiveHistory,
    useScriptSaveStatus
  };
}

export const {
  useScript,
  useScriptCast,
  useScriptStoryboardLink,
  useScriptTitle,
  useScriptSetup,
  useScriptSpeed,
  useLineVoicing,
  useScriptCanUndo,
  useScriptCanRedo,
  useScriptLiveHistory,
  useScriptSaveStatus
} = bindScriptSelectors(useScriptStore);
