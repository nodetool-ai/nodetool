/**
 * The marks on blocks an outside write changed (document editor PRD R9).
 *
 * The plugin outlines each changed block on the page and drops a block's
 * mark once the user edits it. The bar above the page lists every change,
 * a removed block included, with its revert, remove or restore action.
 */
import { useEffect, useState } from "react";
import { useDocumentTranslation } from "./i18n.js";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { $getNodeByKey } from "lexical";

import {
  Caption,
  EditorButton,
  FlexColumn,
  FlexRow,
  GAP,
  Text
} from "@nodetool-ai/ui";
import "./styles.css";
import type { BlockChange } from "./documentChanges.js";
import {
  DOCUMENT_LOAD_TAG,
  type MarkdownDocumentBinding
} from "./markdownBlockCodec.js";

const MARK_CLASS: Record<"modified" | "inserted", string> = {
  modified: "doc-change-modified",
  inserted: "doc-change-inserted"
};

interface DocumentChangeMarksPluginProps {
  binding: MarkdownDocumentBinding;
  changes: readonly BlockChange[];
  /** The user edited these marked blocks. */
  onEdited: (blockIds: string[]) => void;
}

export function DocumentChangeMarksPlugin({
  binding,
  changes,
  onEdited
}: DocumentChangeMarksPluginProps): null {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    const marked = changes.filter(
      (
        change
      ): change is Extract<BlockChange, { kind: "modified" | "inserted" }> =>
        change.kind !== "deleted"
    );
    const paint = (): void => {
      for (const change of marked) {
        for (const key of binding.keysOf(change.blockId)) {
          editor.getElementByKey(key)?.classList.add(MARK_CLASS[change.kind]);
        }
      }
    };
    paint();
    const markedIds = new Set(marked.map((change) => change.blockId));
    const unregister = editor.registerUpdateListener(
      ({ editorState, dirtyElements, dirtyLeaves, tags }) => {
        // The reconciler can replace a block's element: paint it again.
        paint();
        if (tags.has(DOCUMENT_LOAD_TAG) || markedIds.size === 0) {
          return;
        }
        const edited = new Set<string>();
        editorState.read(() => {
          for (const key of [...dirtyLeaves, ...dirtyElements.keys()]) {
            if (key === "root") {
              continue;
            }
            const top = $getNodeByKey(key)?.getTopLevelElement();
            const blockId = top ? binding.blockIdOf(top.getKey()) : null;
            if (blockId && markedIds.has(blockId)) {
              edited.add(blockId);
            }
          }
        });
        if (edited.size > 0) {
          onEdited([...edited]);
        }
      }
    );
    return () => {
      unregister();
      for (const change of marked) {
        for (const key of binding.keysOf(change.blockId)) {
          editor
            .getElementByKey(key)
            ?.classList.remove(MARK_CLASS[change.kind]);
        }
      }
    };
  }, [binding, changes, editor, onEdited]);

  return null;
}

/** The first line of a block, for the list. */
const excerpt = (text: string): string => {
  const line = text.split("\n").find((entry) => entry.trim() !== "") ?? "";
  return line.replace(/^[#>*\-+\d.\s[\]x|`]+/, "").slice(0, 80) || "…";
};

interface DocumentChangesBarProps {
  changes: readonly BlockChange[];
  /** The block's current Markdown, for an inserted or modified block. */
  textOf: (blockId: string) => string | null;
  onRevert: (blockId: string) => void;
  onDismiss: (blockIds?: readonly string[]) => void;
}

export function DocumentChangesBar({
  changes,
  textOf,
  onRevert,
  onDismiss
}: DocumentChangesBarProps) {
  const { t } = useDocumentTranslation();
  const [open, setOpen] = useState(false);
  if (changes.length === 0) {
    return null;
  }
  return (
    <FlexColumn className="nt-document-changes-bar">
      <FlexRow gap={GAP.normal} align="center">
        <Text size="small" className="nt-document-changes-title">
          {t("changes.title", { count: changes.length })}
        </Text>
        <EditorButton
          variant="text"
          density="compact"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? t("changes.hide") : t("changes.show")}
        </EditorButton>
        <EditorButton
          variant="text"
          density="compact"
          onClick={() => onDismiss()}
        >
          {t("changes.dismissAll")}
        </EditorButton>
      </FlexRow>
      {open && (
        <FlexColumn gap={GAP.tight} className="nt-document-changes-list">
          {changes.map((change) => {
            const text =
              change.kind === "deleted"
                ? change.previous.text
                : (textOf(change.blockId) ?? "");
            return (
              <FlexRow
                key={change.blockId}
                gap={GAP.normal}
                align="center"
                className="nt-document-changes-row"
              >
                <Caption color="secondary" className="nt-document-changes-kind">
                  {t(`changes.kinds.${change.kind}`)}
                </Caption>
                <Text
                  size="small"
                  className={
                    change.kind === "deleted"
                      ? "nt-document-changes-excerpt nt-document-changes-excerpt--deleted"
                      : "nt-document-changes-excerpt"
                  }
                  lineClamp={1}
                >
                  {excerpt(text)}
                </Text>
                <EditorButton
                  variant="text"
                  density="compact"
                  onClick={() => onRevert(change.blockId)}
                >
                  {t(`changes.actions.${change.kind}`)}
                </EditorButton>
                <EditorButton
                  variant="text"
                  density="compact"
                  onClick={() => onDismiss([change.blockId])}
                  className="nt-document-changes-dismiss"
                >
                  {t("changes.dismiss")}
                </EditorButton>
              </FlexRow>
            );
          })}
        </FlexColumn>
      )}
    </FlexColumn>
  );
}
