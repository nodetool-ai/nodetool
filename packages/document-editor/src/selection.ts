import {
  $createRangeSelection,
  $getNodeByKey,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  $isRootNode,
  $isTextNode,
  $setSelection,
  SKIP_DOM_SELECTION_TAG,
  type LexicalEditor,
  type LexicalNode,
  type PointType
} from "lexical";
import {
  DOCUMENT_LOAD_TAG,
  type MarkdownDocumentBinding
} from "./markdownBlockCodec.js";

interface Bookmark {
  readonly block: string;
  readonly part: number;
  readonly path: number[];
  readonly offset: number;
}

function bookmark(
  point: PointType,
  binding: MarkdownDocumentBinding
): Bookmark | null {
  const path: number[] = [];
  let node = point.getNode();
  for (
    let parent = node.getParent();
    parent && !$isRootNode(parent);
    parent = node.getParent()
  ) {
    path.unshift(node.getIndexWithinParent());
    node = parent;
  }
  const block = binding.blockIdOf(node.getKey());
  if (!block) {
    return null;
  }
  return {
    block,
    part: binding.keysOf(block).indexOf(node.getKey()),
    path,
    offset: point.offset
  };
}

function restore(
  point: PointType,
  saved: Bookmark,
  binding: MarkdownDocumentBinding
): boolean {
  const key = binding.keysOf(saved.block)[saved.part];
  if (!key) {
    return false;
  }
  let node: LexicalNode | null = $getNodeByKey(key);
  for (const index of saved.path) {
    if (!$isElementNode(node)) {
      return false;
    }
    node = node.getChildAtIndex(index);
  }
  if ($isTextNode(node)) {
    point.set(
      node.getKey(),
      Math.min(saved.offset, node.getTextContentSize()),
      "text"
    );
  } else if ($isElementNode(node)) {
    point.set(
      node.getKey(),
      Math.min(saved.offset, node.getChildrenSize()),
      "element"
    );
  } else {
    return false;
  }
  return true;
}

/** Node keys change on import. Follow the block and its child path through the reload. */
export function preserveSelection(
  editor: LexicalEditor,
  binding: MarkdownDocumentBinding,
  load: () => void
): void {
  const saved = editor.getEditorState().read(() => {
    const selection = $getSelection();
    if (!$isRangeSelection(selection)) {
      return null;
    }
    const anchor = bookmark(selection.anchor, binding);
    const focus = bookmark(selection.focus, binding);
    return anchor && focus ? { anchor, focus } : null;
  });
  const root = editor.getRootElement();
  const focused = root?.contains(root.ownerDocument.activeElement);
  load();
  if (!saved) {
    return;
  }
  editor.update(
    () => {
      const selection = $createRangeSelection();
      if (
        restore(selection.anchor, saved.anchor, binding) &&
        restore(selection.focus, saved.focus, binding)
      ) {
        $setSelection(selection);
      }
    },
    {
      discrete: true,
      tag: focused
        ? DOCUMENT_LOAD_TAG
        : [DOCUMENT_LOAD_TAG, SKIP_DOM_SELECTION_TAG]
    }
  );
}
