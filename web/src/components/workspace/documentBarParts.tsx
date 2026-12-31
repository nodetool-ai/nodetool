/**
 * Shared pieces of the workspace document bars: the frame that puts a bar
 * over a surface, the primary Save button, the ⋮ menu, the save status of an
 * editor with an explicit Save, and the Undo/Redo state of a Monaco editor.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type * as monaco from "monaco-editor";

import type { WorkspaceTab } from "../../stores/WorkspaceTabsStore";
import {
  Box,
  FlexColumn
} from "../ui_primitives";
import type {
  DocumentBarRender,
  DocumentBarSlots
} from "../ui_primitives";
import WorkspaceDocumentBar from "./WorkspaceDocumentBar";
import "./documentBarParts.css";

/** The bar of one workspace tab, drawn from an editor's slots. */
export const workspaceDocumentBar =
  (tab: WorkspaceTab): DocumentBarRender =>
  (slots) => <WorkspaceDocumentBar tab={tab} {...slots} />;

/**
 * The bar of a surface whose editor sits deeper in its layout than the top
 * row, such as a script between its cast and assistant docks. The surface
 * puts `host` first; the editor draws the bar into it through `render`.
 * `view` (the surface's panel toggles) fills the View slot.
 */
export const useDocumentBarHost = (tab: WorkspaceTab, view?: React.ReactNode) => {
  const [hostElement, setHostElement] = useState<HTMLDivElement | null>(null);
  const render = useCallback<DocumentBarRender>(
    (slots) =>
      hostElement
        ? createPortal(
            <WorkspaceDocumentBar tab={tab} {...slots} view={view ?? slots.view} />,
            hostElement
          )
        : null,
    [hostElement, tab, view]
  );
  const host = <Box ref={setHostElement} className="nt-web-document-bar-parts-764475-sx-1" />;
  return { host, render };
};

interface WithDocumentBarProps extends DocumentBarSlots {
  /** The workspace tab. Without one (outside the workspace) there is no bar. */
  tab?: WorkspaceTab;
  children: React.ReactNode;
}

/**
 * A surface state with the tab's document bar on top: the viewer, the
 * loading and error states. The body fills the rest of the tab.
 */
export const WithDocumentBar = ({
  tab,
  children,
  ...slots
}: WithDocumentBarProps) =>
  !tab ? (
    <>{children}</>
  ) : (
    <>
      <WorkspaceDocumentBar tab={tab} {...slots} />
      <FlexColumn className="nt-web-document-bar-parts-764475-sx-2">
        {children}
      </FlexColumn>
    </>
  );

export { DocumentSaveButton, DocumentMoreMenu, explicitSaveStatus } from "@nodetool-ai/editor-kit/documentBar";

interface MonacoHistory {
  editorRef: React.RefObject<monaco.editor.IStandaloneCodeEditor | null>;
  onEditorMount: (editor: monaco.editor.IStandaloneCodeEditor) => void;
  canUndo: boolean;
  canRedo: boolean;
  undo: () => void;
  redo: () => void;
}

/** Undo and Redo of a Monaco editor, for the History slot. */
export const useMonacoHistory = (): MonacoHistory => {
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const subscriptions = useRef<monaco.IDisposable[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  const detachEditor = useCallback(() => {
    for (const subscription of subscriptions.current) {
      subscription.dispose();
    }
    subscriptions.current = [];
    editorRef.current = null;
  }, []);

  useEffect(() => detachEditor, [detachEditor]);

  const updateHistoryState = useCallback(() => {
    const model = editorRef.current?.getModel();
    setCanUndo(model?.canUndo() ?? false);
    setCanRedo(model?.canRedo() ?? false);
  }, []);

  const onEditorMount = useCallback(
    (editor: monaco.editor.IStandaloneCodeEditor) => {
      detachEditor();
      editorRef.current = editor;
      subscriptions.current = [
        editor.onDidChangeModelContent(updateHistoryState),
        editor.onDidChangeModel(updateHistoryState),
        editor.onDidDispose(() => {
          detachEditor();
          updateHistoryState();
        })
      ];
      updateHistoryState();
    },
    [detachEditor, updateHistoryState]
  );

  const undo = useCallback(() => {
    editorRef.current?.trigger("toolbar", "undo", null);
    updateHistoryState();
  }, [updateHistoryState]);

  const redo = useCallback(() => {
    editorRef.current?.trigger("toolbar", "redo", null);
    updateHistoryState();
  }, [updateHistoryState]);

  return { editorRef, onEditorMount, canUndo, canRedo, undo, redo };
};
