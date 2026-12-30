/**
 * CodeProperty — Monaco editor for a node's inline `code` property.
 *
 * The node body already renders code in Monaco (`CodeBody`); the inspector
 * used to fall back to the generic three-row text field, so the same string
 * was edited with syntax highlighting on the canvas and without it in the
 * inspector. This component closes that gap.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type * as monaco from "monaco-editor";

import PropertyLabel from "../node/PropertyLabel";
import { PropertyProps } from "../node/PropertyInput";
import TextEditorModal from "./TextEditorModal";
import ConnectedBadge from "./ConnectedBadge";
import isEqual from "../../utils/isEqual";
import {
  CopyButton,
  LoadingSpinner,
  ToolbarIconButton
} from "../ui_primitives";
import { OpenInFullIcon } from "@nodetool-ai/ui/icons";
import { EditorActivationCover, cn } from "../editor_ui";
import {
  useMonacoEditor,
  type MonacoEditorOptions
} from "../../hooks/editor/useMonacoEditor";
import { useCodeEditorActivation } from "../../hooks/editor/useCodeEditorActivation";
import { useInspectorHeaderSupplementalRegistration } from "../../hooks/useInspectorHeaderSupplemental";
import { useIsConnectedSelector } from "../../hooks/nodes/useIsConnected";
import { useUndoGroup } from "../../hooks/useUndoGroup";
import { useNodes } from "../../contexts/NodeContext";
import { getCodeNodeLanguage, isCodeNode } from "../node/codeNodeUi";
import { isString } from "../../utils/typePredicates";
import "./CodeProperty.css";

const EDITOR_OPTIONS = {
  minimap: { enabled: false },
  automaticLayout: true,
  scrollBeyondLastLine: false,
  lineNumbers: "on",
  folding: false,
  glyphMargin: false,
  lineDecorationsWidth: 4,
  lineNumbersMinChars: 2,
  fontSize: 12,
  wordWrap: "off",
  renderLineHighlight: "none",
  tabSize: 2,
  scrollbar: {
    verticalScrollbarSize: 8,
    horizontalScrollbarSize: 8
  }
} satisfies MonacoEditorOptions;

const CodeProperty = ({
  property,
  propertyIndex,
  value,
  onChange,
  onChangeComplete,
  nodeId,
  nodeType,
  isDynamicProperty,
  isInspector,
  onPropertyContextMenu
}: PropertyProps) => {
  const { t } = useTranslation();
  const id = `code-${property.name}-${propertyIndex}`;
  const storeValue = isString(value) ? value : "";
  const language = getCodeNodeLanguage(nodeType);
  const showExpandEditor = !isCodeNode(nodeType);

  const [code, setCode] = useState(storeValue);
  const [isFocused, setIsFocused] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [isHovered, setIsHovered] = useState(false);

  // Follow external writes (undo/redo, snippet load, agent edits) while the
  // user is not typing.
  useEffect(() => {
    if (!isFocused && storeValue !== code) {
      setCode(storeValue);
    }
  }, [storeValue, isFocused, code]);

  const isConnectedSelector = useIsConnectedSelector(nodeId, property.name);
  const isConnected = useNodes(isConnectedSelector);

  const {
    MonacoEditor,
    monacoLoadError,
    isMonacoLoading,
    loadMonacoIfNeeded,
    monacoOnMount
  } = useMonacoEditor();
  // On the canvas the editor stays covered until clicked; see the hook.
  const activation = useCodeEditorActivation();
  const { attachEditor } = activation;

  // The inspector is an editing surface — a selected code node is about to be
  // edited, so fetch the bundle instead of waiting for a hover.
  useEffect(() => {
    void loadMonacoIfNeeded();
  }, [loadMonacoIfNeeded]);

  const handleChange = useCallback(
    (next: string | undefined) => {
      const nextCode = next ?? "";
      setCode(nextCode);
      onChange(nextCode);
    },
    [onChange]
  );

  const completeRef = useRef(onChangeComplete);
  useEffect(() => {
    completeRef.current = onChangeComplete;
  }, [onChangeComplete]);

  // Typing between focus and blur undoes as one step.
  const { begin: beginUndoGroup, end: endUndoGroup } = useUndoGroup();

  const handleEditorMount = useCallback(
    (editor: monaco.editor.IStandaloneCodeEditor) => {
      monacoOnMount(editor);
      attachEditor(editor);
      const focus = editor.onDidFocusEditorText(() => {
        setIsFocused(true);
        beginUndoGroup();
      });
      const blur = editor.onDidBlurEditorText(() => {
        endUndoGroup();
        setIsFocused(false);
        completeRef.current?.();
      });
      editor.onDidDispose(() => {
        focus.dispose();
        blur.dispose();
      });
    },
    [monacoOnMount, attachEditor, beginUndoGroup, endUndoGroup]
  );

  const toggleExpand = useCallback(() => {
    setIsExpanded((prev) => {
      const next = !prev;
      if (next) {
        window.dispatchEvent(new Event("close-text-editor-modal"));
      }
      return next;
    });
  }, []);

  const handleModalChange = useCallback(
    (next: string) => {
      setCode(next);
      onChange(next);
      onChangeComplete?.();
    },
    [onChange, onChangeComplete]
  );

  const editorActions = useMemo(
    () => (
      <>
        {showExpandEditor && (
          <ToolbarIconButton
            className="inspector-supplemental-action nt-code-inspector-action"
            tooltip={t("i18n-next63.properties.openEditor")}
            icon={<OpenInFullIcon />}
            onClick={toggleExpand}
            size="small"
          />
        )}
        <CopyButton
          className="inspector-supplemental-action nt-code-inspector-action"
          value={code}
          buttonSize="small"
        />
      </>
    ),
    [code, showExpandEditor, t, toggleExpand]
  );

  useInspectorHeaderSupplementalRegistration(
    editorActions,
    isInspector === true
  );

  if (isConnected) {
    return (
      <div className="code-property connected">
        <PropertyLabel
          name={property.name}
          description={property.description}
          id={id}
        />
        <ConnectedBadge />
      </div>
    );
  }

  return (
    <div
      className="code-property"
      data-inspector={isInspector ? "true" : "false"}
    >
      <div
        className="property-row"
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        onContextMenuCapture={onPropertyContextMenu}
      >
        <PropertyLabel
          name={property.name}
          description={property.description}
          id={id}
          isDynamicProperty={isDynamicProperty}
        />
        {!isInspector && isHovered ? (
          <div className="code-action-buttons">
            {showExpandEditor && (
              <ToolbarIconButton
                tooltip={t("i18n-next63.properties.openEditor")}
                icon={<OpenInFullIcon />}
                onClick={toggleExpand}
                size="small"
              />
            )}
            <CopyButton value={code} buttonSize="small" />
          </div>
        ) : null}
        <div
          className={cn(
            "editor-wrapper",
            (isInspector || activation.isActive) && "nodrag",
            isFocused && "nowheel"
          )}
        >
          {!isInspector && activation.editor && !activation.isActive && (
            <EditorActivationCover onActivate={activation.activateAt} />
          )}
          {MonacoEditor ? (
            <MonacoEditor
              value={code}
              onChange={handleChange}
              language={language === "text" ? "plaintext" : language}
              theme="vs-dark"
              width="100%"
              height="100%"
              onMount={handleEditorMount}
              options={EDITOR_OPTIONS}
            />
          ) : monacoLoadError ? (
            <div className="editor-error">{monacoLoadError}</div>
          ) : isMonacoLoading ? (
            <div className="editor-loading">
              <LoadingSpinner />
            </div>
          ) : (
            <div className="editor-placeholder">{code}</div>
          )}
        </div>
      </div>
      {showExpandEditor && isExpanded && (
        <TextEditorModal
          value={code}
          language={language}
          nodeType={nodeType}
          propertyType={property.type?.type}
          onChange={handleModalChange}
          onClose={toggleExpand}
          propertyName={property.name}
          propertyDescription={property.description || ""}
        />
      )}
    </div>
  );
};

export default memo(CodeProperty, isEqual);
