/**
 * CodeBody — bespoke node body for nodes with an inline `code` property.
 *
 * Replaces the generic property-list body with a Monaco code editor bound to
 * the node's inline `code` property, with syntax highlighting derived from the
 * node type. The rest of the generic body — input handles, dynamic inputs/outputs, exposed inputs, outputs and
 * progress — is preserved so the node keeps its full behavior.
 *
 * Routed from `NodeContent` via the `isCodeBodyNode` predicate.
 */

import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import { shallow } from "zustand/shallow";
import type * as monaco from "monaco-editor";
import { OpenInFullIcon, AutoAwesomeIcon } from "@nodetool-ai/ui/icons";

import {
  CopyButton,
  FlexColumn,
  LoadingSpinner,
  ToolbarIconButton
} from "../ui_primitives";
import { EditorActivationCover, editorClassNames, cn } from "../editor_ui";
import HandleColumn from "../node/HandleColumn";
import { NodeInputs } from "../node/NodeInputs";
import { NodeOutputs } from "../node/NodeOutputs";
import NodeProgress from "../node/NodeProgress";
import NodePropertyForm from "../node/NodePropertyForm";
import ExposedLabeledInputs from "../node/ExposedLabeledInputs";
import TextEditorModal from "../properties/TextEditorModal";

import type { NodeMetadata } from "../../stores/ApiTypes";
import type { NodeData } from "../../stores/NodeData";
import {
  useMonacoEditor,
  type MonacoEditorOptions
} from "../../hooks/editor/useMonacoEditor";
import { useCodeEditorActivation } from "../../hooks/editor/useCodeEditorActivation";
import { useBespokePropertyWriter } from "../../hooks/nodes/useBespokePropertyWriter";
import { useDynamicProperty } from "../../hooks/nodes/useDynamicProperty";
import { useUndoGroup } from "../../hooks/useUndoGroup";
import { useNodes, useNodeStoreRef } from "../../contexts/NodeContext";
import {
  connectedSourceHandles,
  deriveCodeIOUpdates
} from "../../utils/codeOutputInference";
import {
  getCodeNodeLanguage,
  codeLanguageLabel,
  isCodeNode
} from "../node/codeNodeUi";
import { resolveExposedInputNames } from "../../utils/exposedInputs";
import { nodeInputsToCodeGenPorts } from "../../utils/codeGenSubmission";
import CodeAssistantDialog from "./code_assistant/CodeAssistantDialog";
import CodeNodeScriptLink from "./CodeNodeScriptLink";
import { isObjectLike, isString } from "../../utils/typePredicates";
import "./CodeBody.css";

interface CodeBodyProps {
  id: string;
  nodeType: string;
  nodeMetadata: NodeMetadata;
  data: NodeData;
  workflowId: string;
  status?: string;
  isOutputNode: boolean;
}

/** True when the node's `script` property pins a linked script version. */
const readsScriptLink = (value: unknown): boolean =>
  isObjectLike(value) &&
  !Array.isArray(value) &&
  isString((value as { id?: unknown }).id) &&
  (value as { id: string }).id !== "";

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

const CodeBodyInner: React.FC<CodeBodyProps> = ({
  id,
  nodeType,
  nodeMetadata,
  data,
  workflowId,
  status,
  isOutputNode
}) => {
  const { t } = useTranslation();

  const language = getCodeNodeLanguage(nodeType);
  const languageLabel = codeLanguageLabel(language);

  const properties = nodeMetadata.properties ?? [];

  // Exposed input-field handles (left column). Code executors usually declare
  // no input fields, but honor any the node author or user promoted.
  const inputProperties = useMemo(() => {
    const inputNames = new Set(resolveExposedInputNames(nodeMetadata, data));
    return properties.filter((p) => inputNames.has(p.name));
  }, [nodeMetadata, data, properties]);

  // Other inline properties (everything inline except `code`, which the editor
  // renders). NodeInputs also renders the node's dynamic inputs.
  const otherInlineProperties = useMemo(() => {
    const inline = new Set(nodeMetadata.inline_fields ?? []);
    return properties.filter((p) => inline.has(p.name) && p.name !== "code");
  }, [nodeMetadata.inline_fields, properties]);

  const storeCode =
    isString(data.properties?.code)
      ? data.properties.code
      : "";

  const [value, setValue] = useState(storeCode);
  const [isFocused, setIsFocused] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [isCodeGenOpen, setIsCodeGenOpen] = useState(false);

  // Keep the editor in sync with external store changes (undo/redo, snippet
  // load, agent edits) while the user is not actively typing.
  useEffect(() => {
    if (!isFocused && storeCode !== value) {
      setValue(storeCode);
    }
  }, [storeCode, isFocused, value]);

  const { setProperty, setPropertyComplete } = useBespokePropertyWriter({
    nodeId: id,
    nodeType
  });

  const { handleAddProperty } = useDynamicProperty(id, data.dynamic_properties);
  const handleAddInput = useCallback(
    (name: string) => {
      handleAddProperty(name, {
        type: "any",
        type_args: [],
        optional: false
      });
    },
    [handleAddProperty]
  );

  const { findNode, updateNodeData } = useNodes(
    (state) => ({
      findNode: state.findNode,
      updateNodeData: state.updateNodeData
    }),
    shallow
  );
  const nodeStore = useNodeStoreRef();

  // The universal Code node derives extra handles from the code: names
  // read off `inputs` or `stream(...)` become input slots, keys of the
  // last `return {…}` or `emit`/`output` calls become outputs. Existing
  // slots stay so Add input is not wiped on edit.
  const inferIO = nodeType === "nodetool.code.Code";

  const {
    MonacoEditor,
    monacoLoadError,
    isMonacoLoading,
    loadMonacoIfNeeded,
    monacoOnMount
  } = useMonacoEditor();
  const activation = useCodeEditorActivation();
  const { attachEditor } = activation;

  // Monaco measures its container when the editor instance is created. Inside a
  // ReactFlow node the body starts at zero size during the first layout passes,
  // so creating the editor immediately leaves it stuck tiny. Gate creation on
  // the editor area actually having a measured size, and relayout on resize.
  const editorAreaRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const [hasSize, setHasSize] = useState(false);

  useEffect(() => {
    const el = editorAreaRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      const ready = width > 0 && height > 0;
      setHasSize(ready);
      if (ready) {
        editorRef.current?.layout({ width, height });
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Prefetch the bundle once sized so the editor appears without a load delay.
  useEffect(() => {
    if (hasSize) {
      void loadMonacoIfNeeded();
    }
  }, [hasSize, loadMonacoIfNeeded]);

  // Refs keep Monaco's mount-time listeners pointing at the latest writer so
  // they don't capture stale closures.
  const setPropertyRef = useRef(setProperty);
  const completeRef = useRef(setPropertyComplete);
  const inferRef = useRef({ inferIO, findNode, updateNodeData });
  useEffect(() => {
    setPropertyRef.current = setProperty;
    completeRef.current = setPropertyComplete;
    inferRef.current = { inferIO, findNode, updateNodeData };
  }, [setProperty, setPropertyComplete, inferIO, findNode, updateNodeData]);

  const handleChange = useCallback((next: string | undefined) => {
    const code = next ?? "";
    setValue(code);
    setPropertyRef.current("code", code);

    const { inferIO, findNode, updateNodeData } = inferRef.current;
    if (inferIO) {
      const node = findNode(id);
      updateNodeData(
        id,
        deriveCodeIOUpdates(
          code,
          node?.data?.dynamic_properties || {},
          node?.data?.dynamic_outputs || {},
          connectedSourceHandles(nodeStore.getState().edges, id)
        )
      );
    }
  }, [id, nodeStore]);

  // Typing between focus and blur undoes as one step.
  const { begin: beginUndoGroup, end: endUndoGroup } = useUndoGroup();

  const handleEditorMount = useCallback(
    (editor: monaco.editor.IStandaloneCodeEditor) => {
      monacoOnMount(editor);
      attachEditor(editor);
      editorRef.current = editor;
      // Lay out against the current container size immediately — the gate
      // guarantees the area is measured by the time we mount.
      const el = editorAreaRef.current;
      if (el) {
        editor.layout({ width: el.clientWidth, height: el.clientHeight });
      }
      const focus = editor.onDidFocusEditorText(() => {
        setIsFocused(true);
        beginUndoGroup();
      });
      const blur = editor.onDidBlurEditorText(() => {
        endUndoGroup();
        setIsFocused(false);
        completeRef.current();
      });
      editor.onDidDispose(() => {
        focus.dispose();
        blur.dispose();
        if (editorRef.current === editor) {
          editorRef.current = null;
        }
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
      setValue(next);
      setProperty("code", next);
      setPropertyComplete();
      if (inferIO) {
        const node = findNode(id);
        updateNodeData(
          id,
          deriveCodeIOUpdates(
            next,
            node?.data?.dynamic_properties || {},
            node?.data?.dynamic_outputs || {},
            connectedSourceHandles(nodeStore.getState().edges, id)
          )
        );
      }
    },
    [setProperty, setPropertyComplete, inferIO, findNode, updateNodeData, id, nodeStore]
  );

  // AI authoring targets the Code node only. An accepted submission replaces
  // the code buffer and the dynamic interface wholesale, so it can drop edges
  // and overwrite a body — the dialog's own confirmation carries that.
  const supportsCodeGen = isCodeNode(nodeType);
  const codeGenInputs = useMemo(
    () => nodeInputsToCodeGenPorts(data.dynamic_inputs),
    [data.dynamic_inputs]
  );
  const openCodeGen = useCallback(() => setIsCodeGenOpen(true), []);
  const closeCodeGen = useCallback(() => setIsCodeGenOpen(false), []);

  const isDynamic =
    nodeMetadata.supports_dynamic_inputs ||
    nodeMetadata.supports_dynamic_outputs;

  // A linked node runs the pinned script's body, so editing the mirrored copy
  // here would change nothing that runs.
  const isLinkedToScript =
    supportsCodeGen && readsScriptLink(data.properties?.script);
  const editorOptions = useMemo(
    () =>
      isLinkedToScript
        ? { ...EDITOR_OPTIONS, readOnly: true }
        : EDITOR_OPTIONS,
    [isLinkedToScript]
  );

  return (
    <FlexColumn
      fullWidth
      fullHeight
      className="nt-web-code-body-3d226b-sx-1"
    >
      <div className="code-body" data-bespoke-body="Code">
        <HandleColumn id={id} properties={inputProperties} />

        {supportsCodeGen && (
          <CodeNodeScriptLink id={id} data={data} nodeType={nodeType} />
        )}

        <div className="code-toolbar">
          <span className="code-language">{languageLabel}</span>
          <div className="code-actions">
            {supportsCodeGen && (
              <ToolbarIconButton
                tooltip={t("i18n-next64.code.askAi")}
                aria-label={t("i18n-next64.code.askAi")}
                icon={
                  <AutoAwesomeIcon
                    size="sm"
                  />
                }
                onClick={openCodeGen}
                size="small"
              />
            )}
            {!supportsCodeGen && (
              <ToolbarIconButton
                tooltip={t("i18n-next64.code.openEditor")}
                aria-label={t("i18n-next64.code.openEditor")}
                icon={<OpenInFullIcon size="sm" />}
                onClick={toggleExpand}
                size="small"
              />
            )}
            <CopyButton value={value} buttonSize="small" />
          </div>
        </div>

        <div
          ref={editorAreaRef}
          className={cn(
            "editor-area",
            activation.isActive && editorClassNames.nodrag,
            isFocused && editorClassNames.nowheel
          )}
        >
          {activation.editor && !activation.isActive && (
            <EditorActivationCover onActivate={activation.activateAt} />
          )}
          {MonacoEditor && hasSize ? (
            <MonacoEditor
              value={value}
              onChange={handleChange}
              language={language === "text" ? "plaintext" : language}
              theme="vs-dark"
              width="100%"
              height="100%"
              onMount={handleEditorMount}
              options={editorOptions}
            />
          ) : monacoLoadError ? (
            <div className="editor-error">{monacoLoadError}</div>
          ) : isMonacoLoading ? (
            <div className="editor-loading">
              <LoadingSpinner />
            </div>
          ) : (
            <div className="editor-placeholder">{value}</div>
          )}
        </div>

        {otherInlineProperties.length > 0 || isDynamic ? (
          <NodeInputs
            id={id}
            nodeMetadata={nodeMetadata}
            layout={nodeMetadata.layout}
            properties={otherInlineProperties}
            nodeType={nodeType}
            data={data}
          />
        ) : null}

        <ExposedLabeledInputs
          id={id}
          nodeMetadata={nodeMetadata}
          nodeType={nodeType}
          data={data}
          properties={properties}
        />

        {isDynamic && (
          <NodePropertyForm
            id={id}
            isDynamic={nodeMetadata.supports_dynamic_inputs}
            supportsDynamicOutputs={nodeMetadata.supports_dynamic_outputs}
            dynamicOutputs={data.dynamic_outputs || {}}
            onAddProperty={handleAddInput}
            nodeType={nodeType}
          />
        )}

        {!isOutputNode && (
          <div className="outputs-row">
            <NodeOutputs id={id} outputs={nodeMetadata.outputs} />
          </div>
        )}

        {status === "running" && (
          <NodeProgress id={id} workflowId={workflowId} />
        )}
      </div>

      {!supportsCodeGen && isExpanded && (
        <TextEditorModal
          value={value}
          language={language}
          nodeType={nodeType}
          propertyType="str"
          onChange={handleModalChange}
          onClose={toggleExpand}
          propertyName="code"
          propertyDescription=""
        />
      )}

      {supportsCodeGen && isCodeGenOpen && (
        <CodeAssistantDialog
          open
          nodeId={id}
          onClose={closeCodeGen}
          inputs={codeGenInputs}
        />
      )}
    </FlexColumn>
  );
};

export const CodeBody = memo(CodeBodyInner);
CodeBody.displayName = "CodeBody";

export default CodeBody;
