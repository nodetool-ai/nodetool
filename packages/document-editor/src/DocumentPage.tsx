import {
  useCallback,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type RefObject
} from "react";
import { RichTextPlugin } from "@lexical/react/LexicalRichTextPlugin";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { $isLinkNode } from "@lexical/link";
import {
  $getSelection,
  $isRangeSelection,
  $setSelection,
  type BaseSelection
} from "lexical";
import { useHost } from "@nodetool-ai/editor-kit/host";
import { FlexColumn } from "@nodetool-ai/ui";
import "./styles.css";
import { insertEmbeds, setLink } from "./documentCommands.js";
import DocumentToolbar from "./DocumentToolbar.js";
import DocumentInsertPopover, {
  type DocumentInsertRequest,
  type DocumentInsertKind
} from "./DocumentInsertPopover.js";
import { DocumentShortcutsPlugin } from "./DocumentShortcutsPlugin.js";
import DocumentPersistentSelectionPlugin from "./DocumentPersistentSelectionPlugin.js";
import type { DocumentWorkspace } from "./useDocumentWorkspace.js";
import { useDocumentTranslation } from "./i18n.js";

export interface DocumentEmbedPicker {
  readonly open: boolean;
  onClose(): void;
  onInsert(embeds: readonly { src: string; alt: string }[]): void;
}

interface DocumentPageProps {
  workspace: DocumentWorkspace;
  name?: string;
  pageRef?: RefObject<HTMLDivElement | null>;
  className?: string;
  scrollStyle?: CSSProperties;
  zoom?: number;
  onSave?: () => void;
  embedPicker?: (picker: DocumentEmbedPicker) => ReactNode;
}

/** Where the insert form opens: under the selection, else the page top. */
function selectionAnchor(fallback: HTMLElement | null): {
  top: number;
  left: number;
} {
  const selection = window.getSelection();
  if (selection && selection.rangeCount > 0) {
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) {
      return { top: rect.bottom, left: rect.left };
    }
  }
  const rect = fallback?.getBoundingClientRect();
  return { top: rect?.top ?? 0, left: rect?.left ?? 0 };
}

export function DocumentPage({
  workspace,
  name,
  pageRef: supplied,
  className = "doc-scroll",
  scrollStyle,
  zoom,
  onSave,
  embedPicker
}: DocumentPageProps): ReactElement {
  const local = useRef<HTMLDivElement>(null);
  const pageRef = supplied ?? local;
  const { editor, view, sync } = workspace;
  const { readOnly } = useHost();
  const { t } = useDocumentTranslation();
  // The insert form takes focus, so remember the selection it applies to.
  const [insert, setInsert] = useState<DocumentInsertRequest | null>(null);
  const savedSelection = useRef<BaseSelection | null>(null);
  const openInsert = useCallback(
    (kind: DocumentInsertKind) => {
      let initialUrl: string | undefined;
      editor.getEditorState().read(() => {
        const selection = $getSelection();
        savedSelection.current = selection?.clone() ?? null;
        if (kind === "link" && $isRangeSelection(selection)) {
          const node = selection.anchor.getNode();
          const link = $isLinkNode(node) ? node : node.getParent();
          if ($isLinkNode(link)) {
            initialUrl = link.getURL();
          }
        }
      });
      setInsert({ kind, initialUrl, ...selectionAnchor(pageRef.current) });
    },
    [editor, pageRef]
  );
  const openLink = useCallback(() => openInsert("link"), [openInsert]);
  const [embedOpen, setEmbedOpen] = useState(false);
  const openEmbed = useCallback(() => {
    editor.getEditorState().read(() => {
      savedSelection.current = $getSelection()?.clone() ?? null;
    });
    setEmbedOpen(true);
  }, [editor]);
  const withSavedSelection = (apply: () => void) => {
    editor.focus();
    editor.update(() => {
      if (savedSelection.current) {
        $setSelection(savedSelection.current.clone());
      }
      apply();
    });
  };

  const visible = view === "formatted" && sync.loadState === "ready";

  return (
    <FlexColumn
      hidden={!visible}
      className="nt-document-page-shell"
    >
      {!readOnly && (
        <DocumentToolbar
          onLink={openLink}
          onEmbed={embedPicker ? openEmbed : undefined}
        />
      )}
      <div className={className} style={scrollStyle}>
        <div className="doc-page" ref={pageRef}>
          <RichTextPlugin
            contentEditable={
              <ContentEditable
                className="doc-input"
                aria-label={name ?? t("label")}
                aria-placeholder={t("placeholder")}
                placeholder={
                  <div className="doc-placeholder">{t("placeholder")}</div>
                }
              />
            }
            ErrorBoundary={LexicalErrorBoundary}
          />
        </div>
      </div>
      {!readOnly && (
        <DocumentShortcutsPlugin onLink={openLink} onSave={onSave} />
      )}
      {view === "formatted" && (
        <DocumentPersistentSelectionPlugin containerRef={pageRef} zoom={zoom} />
      )}
      <DocumentInsertPopover
        request={insert}
        onClose={() => setInsert(null)}
        onLink={(url) => withSavedSelection(() => setLink(editor, url))}
      />
      {embedPicker?.({
        open: embedOpen,
        onClose: () => setEmbedOpen(false),
        onInsert: (embeds) =>
          withSavedSelection(() => insertEmbeds(editor, embeds))
      })}
    </FlexColumn>
  );
}
