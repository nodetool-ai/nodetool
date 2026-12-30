import { memo, useState, useCallback, useEffect, useRef, useMemo } from "react";
import { NodeProps, Node } from "@xyflow/react";
import { debounce } from "../../utils/lodashAlternatives";
import isEqual from "../../utils/isEqual";
import { Container, getSpacingPx, SPACING } from "../ui_primitives";
import { NodeData } from "../../stores/NodeData";
import { hexToRgba } from "../../utils/ColorUtils";
import { useTheme } from "@mui/material/styles";
import ColorPicker from "../inputs/ColorPicker";
import NodeResizeHandle from "./NodeResizeHandle";
import { useNodes } from "../../contexts/NodeContext";
import LexicalPlugins from "../textEditor/LexicalEditor";
import {
  $createParagraphNode,
  $getRoot,
  EditorState,
  LexicalEditor
} from "lexical";
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import type { InitialConfigType } from "@lexical/react/LexicalComposer";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import ToolbarPlugin from "../textEditor/ToolbarPlugin";
import { HeadingNode, QuoteNode } from "@lexical/rich-text";
import { ListItemNode, ListNode } from "@lexical/list";
import { CodeHighlightNode, CodeNode } from "@lexical/code";
import { AutoLinkNode, LinkNode } from "@lexical/link";
import { HorizontalRuleNode } from "@nodetool-ai/document-editor/text";
import { $convertFromMarkdownString, TRANSFORMERS } from "@lexical/markdown";
import { shallow } from "zustand/shallow";
import { isObjectLike, isString } from "../../utils/typePredicates";
import "./CommentNode.css";

function getContrastTextColor(hexColor: string): string {
  if (!hexColor) {
    return "#000000";
  } // Default to black if no color
  let hex = hexColor.replace("#", "");

  if (hex.length === 3) {
    hex = hex
      .split("")
      .map((char) => char + char)
      .join("");
  }

  if (hex.length !== 6) {
    return "#000000";
  }

  const r = parseInt(hex.substring(0, 2), 16);
  const g = parseInt(hex.substring(2, 4), 16);
  const b = parseInt(hex.substring(4, 6), 16);

  if (isNaN(r) || isNaN(g) || isNaN(b)) {
    return "#000000";
  }

  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

  return luminance > 0.5 ? "#000000" : "#FFFFFF";
}

const initialConfigTemplate = {
  namespace: "CommentNodeEditor",
  onError: (error: Error) => {
    console.error(error);
  },
  nodes: [
    HeadingNode,
    QuoteNode,
    ListNode,
    ListItemNode,
    CodeNode,
    CodeHighlightNode,
    AutoLinkNode,
    LinkNode,
    HorizontalRuleNode
  ] as InitialConfigType["nodes"],
  theme: {
    text: {
      large: "font-size-large",
      bold: "editor-text-bold",
      italic: "editor-text-italic",
      underline: "editor-text-underline",
      strikethrough: "editor-text-strikethrough",
      code: "editor-text-code"
    },
    link: "editor-link",
    code: "editor-code",
    heading: {
      h1: "editor-heading-h1",
      h2: "editor-heading-h2",
      h3: "editor-heading-h3",
      h4: "editor-heading-h4",
      h5: "editor-heading-h5",
      h6: "editor-heading-h6"
    },
    list: {
      ul: "editor-list-ul",
      ol: "editor-list-ol",
      listitem: "editor-listitem"
    },
    quote: "editor-quote"
  }
};

interface ExternalCommentSyncProps {
  comment: unknown;
  /** The stored comment the editor last wrote or was loaded from. */
  lastStoredRef: React.MutableRefObject<unknown>;
  onApplied: (editorJson: unknown) => void;
}

/**
 * Lexical reads `initialConfig` only at mount. This pushes a comment written
 * from outside the editor (undo/redo, paste, agent edits) into it.
 */
const ExternalCommentSync = ({
  comment,
  lastStoredRef,
  onApplied
}: ExternalCommentSyncProps): null => {
  const [editor] = useLexicalComposerContext();
  useEffect(() => {
    if (isEqual(comment, lastStoredRef.current)) {
      return;
    }
    lastStoredRef.current = comment;
    if (isObjectLike(comment) && "root" in comment) {
      editor.setEditorState(editor.parseEditorState(JSON.stringify(comment)));
    } else {
      editor.update(
        () => {
          if (isString(comment) && comment.length > 0) {
            $convertFromMarkdownString(comment, TRANSFORMERS);
          } else {
            const root = $getRoot();
            root.clear();
            root.append($createParagraphNode());
          }
        },
        { discrete: true }
      );
    }
    onApplied(editor.getEditorState().toJSON());
  }, [comment, editor, lastStoredRef, onApplied]);
  return null;
};

const CommentNode: React.FC<NodeProps<Node<NodeData>>> = (props) => {
  const theme = useTheme();
  const { updateNodeData, updateNode } = useNodes(
    (state) => ({
      updateNodeData: state.updateNodeData,
      updateNode: state.updateNode
    }),
    shallow
  );
  // Derived from props so undo/redo of a color change shows up.
  const color =
    (props.data.properties.comment_color as string) ||
    theme.vars.palette.c_bg_comment ||
    "#ffffff";
  const containerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const contentOnFocusRef = useRef<EditorState | null>(null);
  const [isEditorFocused, setIsEditorFocused] = useState(false);
  const propsDataRef = useRef(props.data);
  propsDataRef.current = props.data;

  const editorConfig = useMemo((): InitialConfigType => {
    const comment = props.data.properties.comment;

    let editorState: InitialConfigType["editorState"];

    // Handle string comments as markdown
    if (isString(comment) && comment.length > 0) {
      editorState = (_editor: LexicalEditor) => {
        $convertFromMarkdownString(comment, TRANSFORMERS);
      };
    }
    // Handle existing Lexical editor state
    else if (
      comment &&
      isObjectLike(comment) &&
      "root" in comment &&
      Object.keys(comment).length > 0
    ) {
      editorState = JSON.stringify(comment);
    }

    // Lexical reads `editorState` only when it is present, so a comment with
    // no saved state starts the editor empty.
    return editorState === undefined
      ? initialConfigTemplate
      : { ...initialConfigTemplate, editorState };
  }, [props.data.properties.comment]);

  const textColor = useMemo(() => {
    if (color.trim().startsWith("var(")) {
      return theme.vars.palette.text?.primary || "#000000";
    }
    return getContrastTextColor(color);
  }, [color, theme]);

  // The stored comment the editor last wrote or loaded, and the editor JSON
  // that matches the store. Together they tell an outside write apart from
  // the editor's own echo.
  const lastStoredCommentRef = useRef<unknown>(props.data.properties.comment);
  const syncedEditorJsonRef = useRef<unknown>(null);
  const pendingEditorStateRef = useRef<EditorState | null>(null);

  const writeComment = useCallback(
    (newEditorState: EditorState) => {
      pendingEditorStateRef.current = null;
      const comment = newEditorState.toJSON();
      lastStoredCommentRef.current = comment;
      syncedEditorJsonRef.current = comment;
      const currentData = propsDataRef.current;
      updateNodeData(props.id, {
        ...currentData,
        properties: {
          ...currentData.properties,
          comment
        }
      });
    },
    [props.id, updateNodeData]
  );

  const debouncedUpdate = useMemo(
    () => debounce(writeComment, 500),
    [writeComment]
  );

  // Write pending text instead of dropping it when the node unmounts.
  useEffect(
    () => () => {
      debouncedUpdate.cancel();
      if (pendingEditorStateRef.current) {
        writeComment(pendingEditorStateRef.current);
      }
    },
    [debouncedUpdate, writeComment]
  );

  const handleExternalCommentApplied = useCallback(
    (editorJson: unknown) => {
      debouncedUpdate.cancel();
      pendingEditorStateRef.current = null;
      syncedEditorJsonRef.current = editorJson;
    },
    [debouncedUpdate]
  );

  const handleEditorChange = useCallback(
    (editorState: EditorState) => {
      if (!contentOnFocusRef.current) {
        contentOnFocusRef.current = editorState;
      }
      if (isEqual(editorState.toJSON(), syncedEditorJsonRef.current)) {
        return;
      }
      pendingEditorStateRef.current = editorState;
      debouncedUpdate(editorState);
    },
    [debouncedUpdate]
  );

  const handleScaleToFit = useCallback(() => {
    if (editorRef.current && containerRef.current) {
      const editorDiv = editorRef.current.querySelector(".editor-input");
      if (!(editorDiv instanceof HTMLDivElement)) {
        return;
      }

      const containerDiv = containerRef.current;

      const MIN_WIDTH = 100;
      const MAX_WIDTH = 600;
      const bufferX = 20;

      const newWidth = editorDiv.scrollWidth + bufferX;
      const finalWidth = Math.min(Math.max(newWidth, MIN_WIDTH), MAX_WIDTH);

      const currentDOMWidth = containerDiv.offsetWidth;
      const widthNeedsUpdate = Math.abs(currentDOMWidth - finalWidth) > 1;

      if (widthNeedsUpdate) {
        updateNode(props.id, {
          width: finalWidth,
          height: containerDiv.offsetHeight
        });
      }

      requestAnimationFrame(() => {
        const contentHeight = editorDiv.scrollHeight;
        const paddingTop =
          parseFloat(getComputedStyle(containerDiv).paddingTop) || 0;
        const paddingBottom =
          parseFloat(getComputedStyle(containerDiv).paddingBottom) || 0;
        const bufferY = 2;
        const newHeight = contentHeight + paddingTop + paddingBottom + bufferY;
        const MIN_HEIGHT = 40;
        const finalHeight = Math.max(newHeight, MIN_HEIGHT);

        const currentDOMHeight = containerDiv.offsetHeight;
        const heightNeedsUpdate = Math.abs(currentDOMHeight - finalHeight) > 1;

        if (heightNeedsUpdate || widthNeedsUpdate) {
          updateNode(props.id, {
            width: finalWidth,
            height: finalHeight,
            data: {
              ...props.data,
              size: { width: finalWidth, height: finalHeight }
            }
          });
        }
      });
    }
  }, [props.id, props.data, updateNode]);

  const handleBlur = useCallback(
    (latestEditorState: EditorState) => {
      if (
        contentOnFocusRef.current &&
        !isEqual(contentOnFocusRef.current.toJSON(), latestEditorState.toJSON())
      ) {
        handleScaleToFit();
      }
      contentOnFocusRef.current = null;
    },
    [handleScaleToFit]
  );

  const handleColorChange = useCallback(
    (newColor: string | null) => {
      updateNodeData(props.id, {
        ...props.data,
        properties: {
          ...props.data.properties,
          comment_color: newColor
        }
      });
    },
    [props.id, props.data, updateNodeData]
  );

  const containerStyle = useMemo<React.CSSProperties>(
    () => ({
      // hexToRgba cannot read a CSS variable (the theme default) and would
      // emit invalid CSS, leaving the comment with no background.
      backgroundColor: color.trim().startsWith("var(")
        ? `color-mix(in srgb, ${color} 50%, transparent)`
        : hexToRgba(color, 0.5),
      color: textColor,
      paddingRight: getSpacingPx(SPACING.xxxl)
    }),
    [color, textColor]
  );

  return (
    <LexicalComposer initialConfig={editorConfig}>
      <ExternalCommentSync
        comment={props.data.properties.comment}
        lastStoredRef={lastStoredCommentRef}
        onApplied={handleExternalCommentApplied}
      />
      <Container
        ref={containerRef}
        style={containerStyle}
        className={[`node-drag-handle comment-node ${
          props.selected ? "selected" : ""
        } ${isEditorFocused ? "focused" : ""}`.trim(), "nt-web-comment-node-61ef62-styles"].filter(Boolean).join(" ")}
       
      >
        <div className="format-toolbar-container">
          <ToolbarPlugin />
        </div>
        <div ref={editorRef} className="text-editor-container">
          <LexicalPlugins
            onChange={handleEditorChange}
            onBlur={handleBlur}
            onFocusChange={setIsEditorFocused}
          />
        </div>
        <div className="color-picker-container">
          <ColorPicker
            color={color}
            buttonSize={16}
            onColorChange={handleColorChange}
            showCustom={false}
          />
        </div>
        <NodeResizeHandle minWidth={30} minHeight={40} />
      </Container>
    </LexicalComposer>
  );
};

export default memo(CommentNode, isEqual);
