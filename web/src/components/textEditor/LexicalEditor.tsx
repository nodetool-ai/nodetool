import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { EditorState, LexicalEditor } from "lexical";
import { RichTextPlugin } from "@lexical/react/LexicalRichTextPlugin";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin";
import { OnChangePlugin } from "@lexical/react/LexicalOnChangePlugin";
import { CodeHighlightPlugin } from "./CodeHighlightPlugin";
import { MarkdownPastePlugin } from "./MarkdownPastePlugin";
import { AutoLinkPlugin } from "@nodetool-ai/document-editor/text";
import { HorizontalRulePlugin } from "@nodetool-ai/document-editor/text";
import { LinkPlugin } from "@lexical/react/LexicalLinkPlugin";
import "./LexicalEditor.css";

function BlurPlugin({
  onBlur
}: {
  onBlur: (editorState: EditorState) => void;
}) {
  const [editor] = useLexicalComposerContext();
  useEffect(() => {
    const onBlurHandler = () => onBlur(editor.getEditorState());
    return editor.registerRootListener((rootElement, prevRootElement) => {
      if (prevRootElement) {
        prevRootElement.removeEventListener("blur", onBlurHandler);
      }
      if (rootElement) {
        rootElement.addEventListener("blur", onBlurHandler, true);
      }
    });
  }, [editor, onBlur]);
  return null;
}

interface LexicalPluginsProps {
  onChange: (editorState: EditorState, editor: LexicalEditor) => void;
  onBlur?: (editorState: EditorState) => void;
  onFocusChange?: (isFocused: boolean) => void;
  wordWrapEnabled?: boolean;
}

const LexicalPlugins = ({
  onChange,
  onBlur,
  onFocusChange,
  wordWrapEnabled = true
}: LexicalPluginsProps) => {
  const [isFocused, setIsFocused] = useState(false);
  const { t } = useTranslation();

  const handleFocus = () => {
    setIsFocused(true);
    onFocusChange?.(true);
  };

  const handleInternalBlur = () => {
    setIsFocused(false);
    onFocusChange?.(false);
  };

  return (
    <>
      {/* Wrap in a block container to avoid Chrome flex + contenteditable focus issues */}
      <div style={{ display: "block", flex: 1, minHeight: 0, overflow: "auto" }}>
        <RichTextPlugin
          contentEditable={
            <ContentEditable
              className={`editor editor-input nodrag ${
                isFocused ? "focused  nowheel" : ""
              } ${wordWrapEnabled ? "word-wrap" : "no-wrap"}`.trim()}
              spellCheck={false}
              onClick={(e) => e.stopPropagation()}
              onFocus={handleFocus}
              onBlur={handleInternalBlur}
            />
          }
          placeholder={
            <div className="editor-placeholder">
              {isFocused ? "" : t("i18n-next83.lexicalEditor.placeholder")}
            </div>
          }
          ErrorBoundary={() => null}
        />
      </div>
      <HistoryPlugin />
      <OnChangePlugin onChange={onChange} />
      <LinkPlugin />
      <CodeHighlightPlugin />
      <MarkdownPastePlugin />
      <AutoLinkPlugin />
      <HorizontalRulePlugin />
      {onBlur && <BlurPlugin onBlur={onBlur} />}
    </>
  );
};

export default LexicalPlugins;
