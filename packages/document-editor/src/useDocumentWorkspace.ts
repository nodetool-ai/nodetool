import { useState, useCallback, useEffect, useRef } from "react";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { mergeRegister } from "@lexical/utils";
import {
  CAN_REDO_COMMAND,
  CAN_UNDO_COMMAND,
  COMMAND_PRIORITY_LOW,
  REDO_COMMAND,
  UNDO_COMMAND,
  type LexicalEditor
} from "lexical";
import { useHost } from "@nodetool-ai/editor-kit/host";
import { createEditingInstance } from "@nodetool-ai/editor-kit/liveSession";
import { MarkdownDocumentBinding } from "./markdownBlockCodec.js";
import {
  useMarkdownDocumentSync,
  type MarkdownSourceView,
  type MarkdownSync
} from "./useMarkdownDocumentSync.js";
import type { MarkdownSnapshot } from "./MarkdownSession.js";

const SOURCE_APPLY_DELAY_MS = 400;
export type DocumentView = "formatted" | "markdown";
interface DocumentHistory {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  undo(): void;
  redo(): void;
}

export interface DocumentWorkspace {
  readonly editor: LexicalEditor;
  readonly binding: MarkdownDocumentBinding;
  readonly sync: MarkdownSync;
  readonly history: DocumentHistory;
  readonly source: string;
  readonly view: DocumentView;
  changeView(view: DocumentView): void;
  handleSourceChange(text: string): void;
  setSource(text: string): void;
  flushSource(): void;
  flushDraft(): Promise<void>;
}
/** Undo and Redo state of the formatted view. */
function useLexicalHistoryState(): DocumentHistory {
  const [editor] = useLexicalComposerContext();
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  useEffect(
    () =>
      mergeRegister(
        editor.registerCommand(
          CAN_UNDO_COMMAND,
          (value) => {
            setCanUndo(value);
            return false;
          },
          COMMAND_PRIORITY_LOW
        ),
        editor.registerCommand(
          CAN_REDO_COMMAND,
          (value) => {
            setCanRedo(value);
            return false;
          },
          COMMAND_PRIORITY_LOW
        )
      ),
    [editor]
  );
  return {
    canUndo,
    canRedo,
    undo: () => editor.dispatchCommand(UNDO_COMMAND, undefined),
    redo: () => editor.dispatchCommand(REDO_COMMAND, undefined)
  };
}

export function useDocumentWorkspace(
  id: string,
  onConfirmed?: (snapshot: MarkdownSnapshot) => void
): DocumentWorkspace {
  const host = useHost();
  const [editor] = useLexicalComposerContext();
  const [binding] = useState(
    () => new MarkdownDocumentBinding(createEditingInstance)
  );
  const history = useLexicalHistoryState();
  const sourceViewRef = useRef<MarkdownSourceView | null>(null);
  const sync = useMarkdownDocumentSync(
    host,
    id,
    editor,
    binding,
    sourceViewRef,
    onConfirmed
  );
  const { applySource, getSource, flush } = sync;
  useEffect(() => {
    editor.setEditable(!host.readOnly);
  }, [editor, host.readOnly]);
  const [view, setView] = useState<DocumentView>("formatted");
  const [source, setSource] = useState("");
  const pendingSource = useRef<string | null>(null);
  const applyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flushSource = useCallback(() => {
    if (applyTimer.current) {
      clearTimeout(applyTimer.current);
      applyTimer.current = null;
    }
    if (pendingSource.current !== null) {
      applySource(pendingSource.current);
      pendingSource.current = null;
    }
  }, [applySource]);

  useEffect(() => flushSource, [flushSource]);

  // The Markdown view edits its own copy of the text. An outside write, a
  // merge or a revert replaces the draft underneath it: without a refresh the
  // next keystroke would write the stale copy over that change.
  const viewRef = useRef(view);
  viewRef.current = view;
  sourceViewRef.current = {
    flushPending: flushSource,
    refresh: () => {
      if (viewRef.current === "markdown") {
        setSource(getSource());
      }
    }
  };

  const flushDraft = useCallback(async () => {
    flushSource();
    await flush();
  }, [flush, flushSource]);

  const handleSourceChange = useCallback(
    (next: string) => {
      setSource(next);
      pendingSource.current = next;
      if (applyTimer.current) {
        clearTimeout(applyTimer.current);
      }
      applyTimer.current = setTimeout(flushSource, SOURCE_APPLY_DELAY_MS);
    },
    [flushSource]
  );

  const changeView = useCallback(
    (next: DocumentView) => {
      if (next === view) {
        return;
      }
      if (next === "markdown") {
        setSource(getSource());
      } else {
        flushSource();
      }
      setView(next);
    },
    [view, getSource, flushSource]
  );

  return {
    editor,
    binding,
    sync,
    history,
    source,
    view,
    changeView,
    handleSourceChange,
    setSource,
    flushSource,
    flushDraft
  };
}
