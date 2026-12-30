/** @jsxImportSource @emotion/react */
import { css } from "@emotion/react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type * as monaco from "monaco-editor";
import { PropertyProps } from "../node/PropertyInput";
import PropertyLabel from "../node/PropertyLabel";
import isEqual from "../../utils/isEqual";
import { useTheme } from "@mui/material/styles";
import type { Theme } from "@mui/material/styles";
import { CopyButton, LoadingSpinner, ToolbarIconButton, SPACING, BORDER_RADIUS, Z_INDEX, getSpacingPx } from "../ui_primitives";
import { OpenInFullIcon } from "@nodetool-ai/ui/icons";
import TextEditorModal from "./TextEditorModal";
import { useMonacoEditor } from "../../hooks/editor/useMonacoEditor";
import { useCodeEditorActivation } from "../../hooks/editor/useCodeEditorActivation";
import { EditorActivationCover, cn } from "../editor_ui";
import { useInspectorHeaderSupplementalRegistration } from "../../hooks/useInspectorHeaderSupplemental";

interface JSONValue {
  type: "json";
  data: string;
}

const rootStyles = (theme: Theme) =>
  css({
    ".property-row": {
      display: "flex",
      flexDirection: "column",
      gap: getSpacingPx(SPACING.xs)
    },
    ".value-container": {
      width: "100%",
      position: "relative"
    },
    ".json-action-buttons": {
      position: "absolute",
      right: 0,
      top: `-${getSpacingPx(SPACING.micro)}`,
      opacity: 0.8,
      zIndex: Z_INDEX.dropdown
    },
    ".json-action-buttons .MuiIconButton-root": {
      margin: `0 0 0 ${theme.spacing(SPACING.sm)}`,
      padding: 0
    },
    ".json-action-buttons .MuiIconButton-root svg": {
      fontSize: "var(--fontSizeSmall)",
      "--nt-icon-size": "var(--fontSizeSmall)"
    },
    ".editor-wrapper": {
      position: "relative",
      height: "120px",
      overflow: "hidden",
      backgroundColor: "var(--palette-grey-600)",
      border: "1px solid var(--palette-grey-500)",
      borderRadius: BORDER_RADIUS.sm
    },
    ".editor-wrapper:focus-within": {
      borderColor: "var(--palette-grey-400)"
    },
    ".editor-loading, .editor-error, .editor-placeholder": {
      height: "100%",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      fontSize: "var(--fontSizeSmaller)",
      color: "var(--palette-text-secondary)"
    },
    ".editor-placeholder": {
      padding: `0 ${getSpacingPx(SPACING.md)}`,
      fontFamily: "var(--fontFamily2)",
      whiteSpace: "pre-wrap",
      overflow: "hidden",
      alignItems: "flex-start",
      paddingTop: getSpacingPx(SPACING.sm),
      cursor: "text"
    },
    ".error-message": {
      fontSize: "var(--fontSizeSmaller)",
      color: "var(--palette-error-main)"
    }
  });

const JSONProperty = (props: PropertyProps<JSONValue | null>) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const id = `json-${props.property.name}-${props.propertyIndex}`;
  const rootCss = useMemo(() => rootStyles(theme), [theme]);
  const inspectorToolbarActionSx = useMemo(
    () => ({
      color: theme.vars.palette.text.primary,
      "& svg": { fontSize: "var(--fontSizeNormal)", "--nt-icon-size": "var(--fontSizeNormal)" }
    }),
    [theme]
  );
  const [error, setError] = useState<{ message: string; line: number } | null>(
    null
  );
  const [value, setValue] = useState(props?.value?.data || "");
  const [isExpanded, setIsExpanded] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [isFocused, setIsFocused] = useState(false);

  // Follow external writes (reset, undo/redo, agent edits) while the user is
  // not typing, so blur never writes stale text back.
  const storeValue = props.value?.data ?? "";
  useEffect(() => {
    if (!isFocused && storeValue !== value) {
      setValue(storeValue);
    }
  }, [storeValue, isFocused, value]);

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

  const toggleExpand = useCallback(() => {
    setIsExpanded((prev) => {
      const next = !prev;
      if (next) {
        window.dispatchEvent(new Event("close-text-editor-modal"));
      }
      return next;
    });
  }, []);

  const onChange = props.onChange;
  const validateJSON = useCallback(
    (code: string) => {
      if (!code.trim()) {
        setError(null);
        onChange({
          type: "json",
          data: code
        });
        return;
      }

      try {
        JSON.parse(code);
        setError(null);
      } catch (e) {
        const errorMessage = e instanceof Error ? e.message : String(e);
        const lineMatch = errorMessage.match(/line (\d+)/);
        const lineNumber = lineMatch ? parseInt(lineMatch[1], 10) : 1;
        setError({ message: errorMessage, line: lineNumber });
      }
      onChange({
        type: "json",
        data: code
      });
    },
    [onChange]
  );

  // Refs keep Monaco event listeners pointing at the latest callbacks so
  // they don't capture stale closures when parent passes inline lambdas.
  const validateJSONRef = useRef(validateJSON);
  useEffect(() => {
    validateJSONRef.current = validateJSON;
  }, [validateJSON]);

  const handleChange = useCallback((code: string | undefined) => {
    setValue(code ?? "");
  }, []);

  const handleEditorMount = useCallback(
    (editor: monaco.editor.IStandaloneCodeEditor) => {
      monacoOnMount(editor);
      attachEditor(editor);
      const blur = editor.onDidBlurEditorText(() => {
        setIsFocused(false);
        validateJSONRef.current(editor.getValue());
      });
      const focus = editor.onDidFocusEditorText(() => {
        setIsFocused(true);
      });
      editor.onDidDispose(() => {
        blur.dispose();
        focus.dispose();
      });
    },
    [monacoOnMount, attachEditor]
  );

  // Defer Monaco loading until the user shows interest — hovering the
  // field is enough signal that they may edit it. This keeps the heavy
  // editor bundle out of the initial render path for read-only views.
  const handleInteract = useCallback(() => {
    void loadMonacoIfNeeded();
  }, [loadMonacoIfNeeded]);

  const editorActions = useMemo(
    () => (
      <>
        <ToolbarIconButton
          className="inspector-supplemental-action"
          tooltip={t("i18n-next63.properties.openEditor")}
          icon={<OpenInFullIcon />}
          onClick={toggleExpand}
          size="small"
          sx={inspectorToolbarActionSx}
        />
        <CopyButton
          className="inspector-supplemental-action"
          value={value}
          buttonSize="small"
          sx={inspectorToolbarActionSx}
        />
      </>
    ),
    [inspectorToolbarActionSx, t, toggleExpand, value]
  );

  useInspectorHeaderSupplementalRegistration(
    editorActions,
    props.isInspector === true
  );

  return (
    <div className="json-property" css={rootCss}>
      <div
        className="property-row"
        onMouseEnter={() => {
          setIsHovered(true);
          handleInteract();
        }}
        onMouseLeave={() => setIsHovered(false)}
        onContextMenuCapture={props.onPropertyContextMenu}
      >
        <PropertyLabel
          name={props.property.name}
          description={props.property.description}
          id={id}
        />
        {!props.isInspector && isHovered ? (
          <div className="json-action-buttons">
            <ToolbarIconButton
              tooltip={t("i18n-next63.properties.openEditor")}
              icon={<OpenInFullIcon />}
              onClick={toggleExpand}
              size="small"
            />
            <CopyButton value={value} buttonSize="small" />
          </div>
        ) : null}
        <div
          className="value-container"
          onContextMenuCapture={props.onPropertyContextMenu}
          onMouseDown={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div
            className={cn(
              "editor-wrapper",
              (props.isInspector === true || activation.isActive) && "nodrag",
              isFocused && "nowheel"
            )}
            onFocus={handleInteract}
            onClick={handleInteract}
          >
            {props.isInspector !== true &&
              activation.editor &&
              !activation.isActive && (
                <EditorActivationCover onActivate={activation.activateAt} />
              )}
            {MonacoEditor ? (
              <MonacoEditor
                value={value}
                onChange={handleChange}
                language="json"
                theme="vs-dark"
                width="100%"
                height="100%"
                onMount={handleEditorMount}
                options={{
                  minimap: { enabled: false },
                  automaticLayout: true,
                  scrollBeyondLastLine: false,
                  lineNumbers: "off",
                  folding: false,
                  glyphMargin: false,
                  lineDecorationsWidth: 4,
                  lineNumbersMinChars: 0,
                  fontSize: 12,
                  wordWrap: "on",
                  renderLineHighlight: "none",
                  scrollbar: {
                    verticalScrollbarSize: 8,
                    horizontalScrollbarSize: 8
                  }
                }}
              />
            ) : monacoLoadError ? (
              <div className="editor-error">{monacoLoadError}</div>
            ) : isMonacoLoading ? (
              <div className="editor-loading">
                <LoadingSpinner />
              </div>
            ) : (
              <div className="editor-placeholder">
                {value}
              </div>
            )}
          </div>
        </div>
        {error && <div className="error-message">{error.message}</div>}
      </div>
      {isExpanded && (
        <TextEditorModal
          value={value || ""}
          language="json"
          onChange={(newValue: string) => {
            setValue(newValue);
            validateJSON(newValue);
          }}
          onClose={toggleExpand}
          propertyName={props.property.name}
          propertyDescription={props.property.description || ""}
        />
      )}
    </div>
  );
};

export default memo(JSONProperty, isEqual);
