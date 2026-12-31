/**
 * The JS script body in Monaco. Unlike the Code node assistant — which edits a
 * draft and commits it on Apply — this edits the persistent document: every
 * keystroke lands in the store and autosaves.
 */
import { memo, useCallback, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";

import {
  Text,
  Box,
  FlexColumn,
  LoadingSpinner,
  useBreakpointDown,
  useDrawPalette
} from "@nodetool-ai/ui";
import "./styles.css";
import { useMonacoEditor } from "./useMonacoEditor.js";
import {
  useJsScriptCode,
  useJsScriptStore
} from "./JsScriptStore.js";

interface JsScriptEditorPaneProps {
  scriptId: string;
  readOnly?: boolean;
  deterministicReadOnly?: boolean;
  onCommandMenu?: () => void;
}

const JsScriptEditorPane = ({
  scriptId,
  readOnly = false,
  onCommandMenu,
  deterministicReadOnly = false
}: JsScriptEditorPaneProps) => {
  const { t } = useTranslation("translation", { keyPrefix: "screen_scripts_js" });
  const palette = useDrawPalette();
  const isMobile = useBreakpointDown("sm");
  const code = useJsScriptCode(scriptId);
  const setCode = useJsScriptStore((state) => state.setCode);

  const { MonacoEditor, monacoLoadError, isMonacoLoading, loadMonacoIfNeeded } =
    useMonacoEditor();
  useEffect(() => {
    if (!deterministicReadOnly) { void loadMonacoIfNeeded(); }
  }, [deterministicReadOnly, loadMonacoIfNeeded]);

  const handleChange = useCallback(
    (next: string | undefined) => {
      if (!readOnly) { setCode(scriptId, next ?? ""); }
    },
    [readOnly, scriptId, setCode]
  );

  // On a phone there is no horizontal room to pan and no gutter to spare, so
  // lines wrap, the line numbers and folding controls go away, and the
  // scrollbars shrink to what a thumb can still hit.
  const editorOptions = useMemo(
    () => ({
      minimap: { enabled: false },
      automaticLayout: true,
      // Monaco rejects pending occurrence lookups when a tab closes during typing.
      occurrencesHighlight: "off" as const,
      scrollBeyondLastLine: false,
      tabSize: 2,
      readOnly,
      wordWrap: isMobile ? ("on" as const) : ("off" as const),
      lineNumbers: isMobile ? ("off" as const) : ("on" as const),
      folding: !isMobile,
      lineDecorationsWidth: isMobile ? 0 : 10,
      scrollbar: isMobile
        ? { horizontal: "hidden" as const, verticalScrollbarSize: 8 }
        : undefined
    }),
    [readOnly, isMobile]
  );

  return (
    <FlexColumn fullHeight className="nt-jsscript-pane">
      <Box className="nt-jsscript-editor-frame">
        {!deterministicReadOnly && MonacoEditor ? (
          <MonacoEditor
            value={code}
            onChange={handleChange}
            onMount={(editor, monaco) => {
              if (onCommandMenu) {
                editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK, onCommandMenu);
              }
            }}
            language="javascript"
            theme={palette.mode === "dark" ? "vs-dark" : "vs"}
            width="100%"
            height="100%"
            options={editorOptions}
          />
        ) : !deterministicReadOnly && monacoLoadError ? (
          <Text role="alert">{t("editor.loadError")}</Text>
        ) : !deterministicReadOnly && isMonacoLoading ? (
          <LoadingSpinner />
        ) : (
          <Box
            component="pre"
            aria-label={t("editor.bodyLabel")}
            className="nt-jsscript-code-fallback"
          >
            <code data-focus-id="jsscript-code-content">{code}</code>
          </Box>
        )}
      </Box>
    </FlexColumn>
  );
};

export default memo(JsScriptEditorPane);
