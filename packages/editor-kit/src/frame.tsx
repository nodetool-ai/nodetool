import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode
} from "react";
import type { DocumentCheckpointOutcome } from "@nodetool-ai/protocol";
import { DocumentBar, FlexColumn } from "@nodetool-ai/ui";
import { getErrorMessage } from "./saveErrors.js";
import "./styles.css";

export interface EditorShortcuts {
  readonly undo?: () => void;
  readonly redo?: () => void;
  readonly save?: () => void;
}

interface ManualSaveTarget {
  flush(): Promise<{ ok: true } | { ok: false; error: string }>;
  readonly store: {
    getState(): {
      checkpoint(
        id: string,
        options: { saveType: "manual" }
      ): Promise<DocumentCheckpointOutcome | null>;
    };
  };
}

/** A closing view can finish saving, but cannot checkpoint its successor. */
export function useManualSave(
  instance: ManualSaveTarget,
  id: string,
  onError: (error: Error) => void
): () => void {
  const active = useRef<symbol | null>(null);
  useEffect(() => {
    active.current = Symbol();
    return () => {
      active.current = null;
    };
  }, [instance, id]);
  return useCallback(() => {
    const owner = active.current;
    if (!owner) {
      return;
    }
    const save = async (): Promise<void> => {
      try {
        const result = await instance.flush();
        if (owner !== active.current) {
          return;
        }
        if (!result.ok) {
          throw new Error(result.error);
        }
        await instance.store.getState().checkpoint(id, { saveType: "manual" });
      } catch (error) {
        if (owner === active.current) {
          onError(
            error instanceof Error ? error : new Error(getErrorMessage(error))
          );
        }
      }
    };
    void save();
  }, [instance, id, onError]);
}

/** Events bubble from the focused editor. A nested field can retain native text undo. */
export function EditorFrame({
  bar,
  shortcuts,
  children
}: {
  readonly bar?: ComponentProps<typeof DocumentBar>;
  readonly shortcuts?: EditorShortcuts;
  readonly children: ReactNode;
}): ReactElement {
  const onKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (
        !shortcuts ||
        event.defaultPrevented ||
        event.nativeEvent.isComposing ||
        event.altKey ||
        !(event.ctrlKey || event.metaKey)
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      const target = event.target;
      if (
        key !== "s" &&
        target instanceof Element &&
        target.closest("input,textarea,[contenteditable=true]")
      ) {
        return;
      }
      const action =
        key === "s"
          ? shortcuts.save
          : key === "y" || (key === "z" && event.shiftKey)
            ? shortcuts.redo
            : key === "z"
              ? shortcuts.undo
              : undefined;
      if (action) {
        event.preventDefault();
        event.stopPropagation();
        action();
      }
    },
    [shortcuts]
  );
  return (
    <FlexColumn
      fullHeight
      onKeyDown={onKeyDown}
      className="nt-editor-kit-frame"
    >
      {bar && <DocumentBar {...bar} />}
      {children}
    </FlexColumn>
  );
}

export function useEditorDock<T extends string>(
  initial: T | null
): {
  readonly active: T | null;
  readonly toggle: (panel: T) => void;
  readonly close: () => void;
} {
  const [active, setActive] = useState<T | null>(initial);
  const toggle = useCallback(
    (panel: T) => setActive((current) => (current === panel ? null : panel)),
    []
  );
  const close = useCallback(() => setActive(null), []);
  return { active, toggle, close };
}
