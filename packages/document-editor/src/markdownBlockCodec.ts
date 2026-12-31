/**
 * The block codec between a Markdown file and the Lexical editor (document
 * editor PRD R4 and R20).
 *
 * Each block of the file is imported on its own, so every top-level Lexical
 * node belongs to exactly one block. Saving walks the top-level nodes:
 *
 * - A block no update has touched since the load is written from the bytes
 *   it was read from, with no export. An update listener records the
 *   top-level node of every node an update dirtied.
 * - A touched block is exported. When the export equals the export of the
 *   nodes as loaded (an edit that was undone, a neighbour that Lexical only
 *   relinked), the source bytes are still written.
 * - Otherwise the block is written from the export, keeping its id and the
 *   blank lines after it.
 *
 * Exports are cached per top-level node until an update touches it again, so
 * an autosave re-exports only the blocks that changed since the last one. Opening and saving an unedited
 * document writes identical bytes; an edit rewrites only the blocks it
 * touched.
 *
 * A block is only editable when its export says what its source says. A block
 * the importer reads differently from how it is written (a fence with an info
 * string, an aligned table, a mixed nested list) loads as a
 * {@link RawMarkdownNode}, so an edit can never rewrite it into something
 * else.
 */
import { AutoLinkNode, LinkNode } from "@lexical/link";
import { ListItemNode, ListNode } from "@lexical/list";
import { CodeHighlightNode, CodeNode } from "@lexical/code-core";
import {
  $convertFromMarkdownString,
  $convertToMarkdownString
} from "@lexical/markdown";
import { HeadingNode, QuoteNode } from "@lexical/rich-text";
import { TableCellNode, TableNode, TableRowNode } from "@lexical/table";
import {
  $createParagraphNode,
  $getNodeByKey,
  $getRoot,
  $isElementNode,
  $parseSerializedNode,
  $setSelection,
  createEditor,
  HISTORIC_TAG,
  type EditorState,
  type Klass,
  type LexicalEditor,
  type LexicalNode,
  type NodeKey,
  type SerializedElementNode,
  type SerializedLexicalNode
} from "lexical";
import {
  splitMarkdownBlocks,
  type MarkdownBlock,
  type MarkdownBlockDocument,
  type MarkdownBlockKind,
  type MarkdownBlockSource
} from "@nodetool-ai/protocol";

import { HorizontalRuleNode } from "./textEditor/HorizontalRuleNode.js";
import { DOCUMENT_TRANSFORMERS } from "./documentTransformers.js";
import { DocumentEmbedNode } from "./nodes/DocumentEmbedNode.js";
import { RawMarkdownNode } from "./nodes/RawMarkdownNode.js";

/** Every node class a document can hold. */
export const DOCUMENT_NODES: ReadonlyArray<Klass<LexicalNode>> = [
  HeadingNode,
  QuoteNode,
  ListNode,
  ListItemNode,
  CodeNode,
  CodeHighlightNode,
  LinkNode,
  AutoLinkNode,
  HorizontalRuleNode,
  TableNode,
  TableRowNode,
  TableCellNode,
  DocumentEmbedNode,
  RawMarkdownNode
];

/** The update tag of a load, which is not an edit. */
export const DOCUMENT_LOAD_TAG = "document-load";

/** Blocks the formatted editor keeps as source, see {@link RawMarkdownNode}. */
const RAW_KINDS: ReadonlySet<MarkdownBlockKind> = new Set([
  "front_matter",
  "html",
  "definition",
  "indented_code"
]);

const rawJSON = (markdown: string): SerializedLexicalNode =>
  ({ type: "raw-markdown", version: 1, markdown }) as SerializedLexicalNode;

/** A node and its descendants as JSON, the shape `$parseSerializedNode` reads. */
export function $exportNodeTree(node: LexicalNode): SerializedLexicalNode {
  const json = node.exportJSON();
  if ($isElementNode(node)) {
    (json as SerializedElementNode).children = node
      .getChildren()
      .map($exportNodeTree);
  }
  return json;
}

const LIST_MARKER = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+|$)(.*)$/;
const FENCE_LINE = /^[ \t]*(?:`{3,}|~{3,})/;

/** The column a run of leading spaces and tabs ends at, with tab stops of four. */
const indentWidth = (whitespace: string): number => {
  let width = 0;
  for (const char of whitespace) {
    width = char === "\t" ? width + 4 - (width % 4) : width + 1;
  }
  return width;
};

/**
 * A block's text as the importer reads it. Lexical nests a list item once per
 * four spaces and checks a task only for a lower-case `x`, so a list nested
 * by its items' content columns is re-indented in steps of four and `[X]`
 * becomes `[x]`. Neither changes what the Markdown means. A list this cannot
 * re-indent safely is returned as written.
 */
export function prepareBlockText(block: MarkdownBlockSource): string {
  const text = block.text.replace(/\r\n/g, "\n");
  if (block.kind !== "list") {
    return text;
  }
  const lines = text.split("\n");
  const tasks = lines.map((line) =>
    line.replace(/^([ \t]*[-*+][ \t]+)\[X\](?=[ \t])/, "$1[x]")
  );
  if (lines.some((line) => FENCE_LINE.test(line))) {
    return tasks.join("\n");
  }
  /** The content column of each open item, outermost first. */
  const open: number[] = [];
  let moved = false;
  let onlyItems = true;
  const indented = tasks.map((line) => {
    const match = LIST_MARKER.exec(line);
    if (!match) {
      onlyItems = false;
      return line;
    }
    const [, whitespace, marker, space, rest] = match;
    const width = indentWidth(whitespace);
    while (open.length > 0 && width < open[open.length - 1]) {
      open.pop();
    }
    if (open.length > 0 && width >= open[open.length - 1] + 4) {
      // Deeper than a nested item can start: leave the reading to Lexical.
      onlyItems = false;
    }
    const level = open.length;
    const padding = indentWidth(space);
    open.push(
      width + marker.length + (padding >= 1 && padding <= 4 ? padding : 1)
    );
    const next = `${" ".repeat(level * 4)}${marker}${space}${rest}`;
    if (next !== line) {
      moved = true;
    }
    return next;
  });
  // Moving an item under a continuation line or a blank line could change
  // which item that line belongs to.
  return moved && !onlyItems ? tasks.join("\n") : indented.join("\n");
}

const TABLE_DIVIDER_CELL = /^(:?)-+(:?)$/;

const trimSpacesAndTabs = (value: string): string => {
  let start = 0;
  let end = value.length;
  while (start < end && (value[start] === " " || value[start] === "\t")) {
    start++;
  }
  while (end > start && (value[end - 1] === " " || value[end - 1] === "\t")) {
    end--;
  }
  return value.slice(start, end);
};

const splitTableCells = (trimmed: string): string[] => {
  const cells: string[] = [];
  let start = 0;
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === "|" && (i === 0 || trimmed[i - 1] !== "\\")) {
      cells.push(trimSpacesAndTabs(trimmed.slice(start, i)));
      start = i + 1;
    }
  }
  cells.push(trimSpacesAndTabs(trimmed.slice(start)));
  return cells;
};

/** A table row without the spacing around its pipes or the length of its dashes. */
const normalizeTableLine = (line: string): string =>
  splitTableCells(line.trim())
    .map((cell) => cell.replace(TABLE_DIVIDER_CELL, "$1---$2"))
    .join("|");

const RULE_LINE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;

/**
 * Whether `exported` says what `source` says. The export may differ from the
 * source only in spelling that cannot change the meaning: `_` or `*` as the
 * emphasis mark, an added backslash before `*`, `_` or `~`, the mark of a
 * rule, and the spacing of table pipes.
 */
export function sameMarkdown(
  source: string,
  exported: string,
  kind: MarkdownBlockKind
): boolean {
  if (source === exported) {
    return true;
  }
  if (kind === "rule") {
    return RULE_LINE.test(source) && RULE_LINE.test(exported);
  }
  if (kind === "fence") {
    // Code is literal: every byte of it counts.
    return false;
  }
  let a = source;
  let b = exported;
  if (kind === "table") {
    a = a.split("\n").map(normalizeTableLine).join("\n");
    b = b.split("\n").map(normalizeTableLine).join("\n");
  }
  // A backslash inside math or a bare URL is part of the content.
  const escapesAllowed = !/\$|:\/\/|www\./.test(source);
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else if (a[i] === "_" && b[j] === "*") {
      i++;
      j++;
    } else if (
      escapesAllowed &&
      b[j] === "\\" &&
      b[j + 1] === a[i] &&
      (a[i] === "*" || a[i] === "_" || a[i] === "~")
    ) {
      i++;
      j += 2;
    } else {
      return false;
    }
  }
  return i === a.length && j === b.length;
}

/**
 * A kramdown attribute line, `{: .callout-note}`. On the line after a block
 * it sets that block's class or id, which Jekyll sites use for callouts.
 */
const ATTRIBUTE_LINE = /^ {0,3}\{:[^\n]*\}[ \t]*$/;

/**
 * Join the exports of one block's nodes: a blank line between them, except
 * before an attribute line, which only applies from the line right after
 * its block.
 */
const joinBlockParts = (parts: readonly string[], eol: string): string => {
  const present = parts.filter((part) => part !== "");
  // An attribute line whose block was emptied would attach to the next block.
  if (present.every((part) => ATTRIBUTE_LINE.test(part))) {
    return "";
  }
  return present.reduce(
    (text, part, index) =>
      index === 0
        ? part
        : text + (ATTRIBUTE_LINE.test(part) ? eol : eol + eol) + part,
    ""
  );
};

/** Imports kept per block text: a load after an edit re-imports few blocks. */
const IMPORT_CACHE_LIMIT = 4000;

/**
 * A Lexical editor with no DOM that converts between Markdown and node JSON.
 * The live editor never imports or exports Markdown itself, so its own state
 * and history are untouched by a conversion.
 */
export class HeadlessMarkdown {
  private readonly editor: LexicalEditor = createEditor({
    namespace: "document-codec",
    nodes: [...DOCUMENT_NODES],
    onError: (error) => {
      throw error;
    }
  });
  private readonly imports = new Map<string, SerializedLexicalNode[]>();

  /**
   * The top-level nodes one block imports to, never none. A block whose
   * export would not say what its source says imports as one raw node.
   */
  importBlock(block: MarkdownBlockSource): SerializedLexicalNode[] {
    if (RAW_KINDS.has(block.kind)) {
      return [rawJSON(block.text)];
    }
    const cacheKey = `${block.kind}\n${block.text}`;
    const cached = this.imports.get(cacheKey);
    if (cached) {
      return cached;
    }
    const prepared = prepareBlockText(block);
    let result = this.importEditable(prepared, block.kind);
    if (!result && block.kind === "quote") {
      // Lexical reads a trailing attribute line as quoted text. Keep the line
      // as source below the quote, so the quote itself stays editable.
      const lines = prepared.split("\n");
      const last = lines[lines.length - 1];
      if (lines.length > 1 && ATTRIBUTE_LINE.test(last)) {
        const quote = this.importEditable(
          lines.slice(0, -1).join("\n"),
          block.kind
        );
        result = quote && [...quote, rawJSON(last)];
      }
    }
    result ??= [rawJSON(block.text)];
    if (this.imports.size >= IMPORT_CACHE_LIMIT) {
      this.imports.clear();
    }
    this.imports.set(cacheKey, result);
    return result;
  }

  /** The nodes `text` imports to, or null when their export says something else. */
  private importEditable(
    text: string,
    kind: MarkdownBlockKind
  ): SerializedLexicalNode[] | null {
    let nodes: SerializedLexicalNode[] = [];
    this.editor.update(
      () => {
        $convertFromMarkdownString(text, DOCUMENT_TRANSFORMERS);
        nodes = $getRoot().getChildren().map($exportNodeTree);
      },
      { discrete: true }
    );
    const exported = joinBlockParts(
      nodes.map((json) => this.exportNode(json)),
      "\n"
    );
    return nodes.length > 0 && sameMarkdown(text, exported, kind)
      ? nodes
      : null;
  }

  /** The Markdown of one top-level node. */
  exportNode(json: SerializedLexicalNode): string {
    let markdown = "";
    this.editor.update(
      () => {
        const root = $getRoot();
        root.clear();
        root.append($parseSerializedNode(json));
        markdown = $convertToMarkdownString(DOCUMENT_TRANSFORMERS);
      },
      { discrete: true }
    );
    return markdown;
  }
}

/** How each block was loaded. `nodes` is null for a block made after load. */
interface BlockOrigin {
  block: MarkdownBlock;
  keys: NodeKey[];
  nodes: LexicalNode[] | null;
  /** The editor state `nodes` belong to. */
  state: EditorState | null;
  /**
   * Following blocks whose nodes Lexical merged into this block's on load,
   * such as two adjacent lists of the same type. They save with this block.
   */
  absorbed: MarkdownBlock[];
}

interface Group {
  id: string | null;
  keys: NodeKey[];
  nodes: LexicalNode[];
}

const sameList = <T>(a: readonly T[], b: readonly T[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

const hasBlankLine = (gap: string): boolean => /\n[ \t]*\r?\n/.test(gap);

const kindOf = (text: string): MarkdownBlockKind =>
  splitMarkdownBlocks(text).blocks[0]?.kind ?? "paragraph";

/** Binds one Markdown document to one live Lexical editor. */
export class MarkdownDocumentBinding {
  private readonly codec = new HeadlessMarkdown();
  private leading = "";
  private finalGap = "\n";
  private eol = "\n";
  private origins = new Map<string, BlockOrigin>();
  private blockOfKey = new Map<NodeKey, string>();
  private originalNext = new Map<string, string | null>();
  private exportCache = new Map<NodeKey, string>();
  private touched = new Set<NodeKey>();
  private canonical = new Map<BlockOrigin, string>();
  /**
   * Origins {@link replaceBlocks} replaced, by their first node key. Undo
   * brings their nodes back, and they still save from their source bytes.
   */
  private retired = new Map<NodeKey, BlockOrigin>();

  private isUntouched(origin: BlockOrigin, group: Group): boolean {
    return (
      origin.nodes !== null &&
      sameList(origin.keys, group.keys) &&
      group.keys.every((key) => !this.touched.has(key))
    );
  }

  /** The origin whose nodes `group` holds: the current one or one undo restored. */
  private originOf(group: Group): BlockOrigin | undefined {
    if (group.id === null) {
      return undefined;
    }
    const current = this.origins.get(group.id);
    if (current && sameList(current.keys, group.keys)) {
      return current;
    }
    const retired = this.retired.get(group.keys[0]);
    return retired &&
      retired.block.id === group.id &&
      sameList(retired.keys, group.keys)
      ? retired
      : current;
  }

  constructor(private readonly newId: () => string) {}

  /**
   * Replace the editor's content with `document`. The load is one discrete
   * update tagged {@link DOCUMENT_LOAD_TAG}; the caller clears the history.
   */
  load(editor: LexicalEditor, document: MarkdownBlockDocument): void {
    const imported = document.blocks.map((block) =>
      this.codec.importBlock(block)
    );
    const keysPerBlock: NodeKey[][] = [];
    editor.update(
      () => {
        $setSelection(null);
        const root = $getRoot();
        root.clear();
        imported.forEach((jsons) => {
          const keys: NodeKey[] = [];
          for (const json of jsons) {
            const node = $parseSerializedNode(json);
            root.append(node);
            keys.push(node.getKey());
          }
          keysPerBlock.push(keys);
        });
        if (document.blocks.length === 0) {
          root.append($createParagraphNode());
        }
      },
      { discrete: true, tag: DOCUMENT_LOAD_TAG }
    );

    this.leading = document.leading;
    const last = document.blocks[document.blocks.length - 1];
    this.finalGap = last ? last.gap : "\n";
    const sample =
      document.leading + document.blocks.map((block) => block.gap).join("");
    this.eol = sample.includes("\r\n") ? "\r\n" : "\n";
    this.origins = new Map();
    this.blockOfKey = new Map();
    this.originalNext = new Map();
    this.exportCache = new Map();
    this.touched = new Set();
    this.canonical = new Map();
    this.retired = new Map();
    const state = editor.getEditorState();
    state.read(() => {
      let owner: BlockOrigin | null = null;
      document.blocks.forEach((block, index) => {
        const present = keysPerBlock[index].filter(
          (key) => $getNodeByKey(key) !== null
        );
        if (owner && present.length < keysPerBlock[index].length) {
          // A node transform merged this block into the one before it.
          owner.absorbed.push(block);
          owner.keys.push(...present);
          for (const key of present) {
            this.blockOfKey.set(key, owner.block.id);
          }
          this.originalNext.set(
            block.id,
            document.blocks[index + 1]?.id ?? null
          );
          return;
        }
        owner = { block, keys: present, nodes: null, state, absorbed: [] };
        this.origins.set(block.id, owner);
        for (const key of present) {
          this.blockOfKey.set(key, block.id);
        }
        this.originalNext.set(block.id, document.blocks[index + 1]?.id ?? null);
      });
      for (const origin of this.origins.values()) {
        const nodes = origin.keys.map((key) => $getNodeByKey(key));
        origin.nodes = nodes.every((node) => node !== null)
          ? (nodes as LexicalNode[])
          : null;
      }
    });
  }

  /** The top-level node keys the block `blockId` loaded into, for marking it. */
  keysOf(blockId: string): NodeKey[] {
    return this.origins.get(blockId)?.keys ?? [];
  }

  /** The id of the loaded block a top-level node belongs to, or null for a new node. */
  blockIdOf(key: NodeKey): string | null {
    return this.blockOfKey.get(key) ?? null;
  }

  /**
   * Replace the content of some blocks as one edit that stays on the undo
   * stack. `document` is the editor's document with blocks changed, removed
   * or inserted; blocks it shares with the editor keep their nodes. Falls
   * back to {@link load} when the result cannot be tracked per block.
   */
  replaceBlocks(editor: LexicalEditor, document: MarkdownBlockDocument): void {
    const current = this.serialize(editor.getEditorState());
    const currentText = new Map(
      current.blocks.map((block) => [block.id, block.text])
    );
    const currentKeys = new Map<string, NodeKey[]>();
    editor.getEditorState().read(() => {
      for (const node of $getRoot().getChildren()) {
        const id = this.blockOfKey.get(node.getKey());
        if (id === undefined) {
          continue;
        }
        const keys = currentKeys.get(id) ?? [];
        keys.push(node.getKey());
        currentKeys.set(id, keys);
      }
    });
    const kept = new Set(document.blocks.map((block) => block.id));
    const sameOrder = sameList(
      current.blocks
        .filter((block) => kept.has(block.id))
        .map((block) => block.id),
      document.blocks
        .filter((block) => currentText.has(block.id))
        .map((block) => block.id)
    );
    if (!sameOrder || document.leading !== current.leading) {
      this.load(editor, document);
      return;
    }

    const replaced: Array<{ block: MarkdownBlock; keys: NodeKey[] }> = [];
    editor.update(
      () => {
        const root = $getRoot();
        for (const block of current.blocks) {
          if (kept.has(block.id)) {
            continue;
          }
          for (const key of currentKeys.get(block.id) ?? []) {
            $getNodeByKey(key)?.remove();
          }
        }
        let previous: LexicalNode | null = null;
        for (const block of document.blocks) {
          const oldKeys = currentKeys.get(block.id) ?? [];
          if (currentText.get(block.id) === block.text && oldKeys.length > 0) {
            previous = $getNodeByKey(oldKeys[oldKeys.length - 1]);
            continue;
          }
          const keys: NodeKey[] = [];
          for (const json of this.codec.importBlock(block)) {
            const node = $parseSerializedNode(json);
            if (previous) {
              previous.insertAfter(node);
            } else {
              const first = root.getFirstChild();
              if (first) {
                first.insertBefore(node);
              } else {
                root.append(node);
              }
            }
            previous = node;
            keys.push(node.getKey());
          }
          for (const key of oldKeys) {
            $getNodeByKey(key)?.remove();
          }
          replaced.push({ block, keys });
        }
        if (root.getChildrenSize() === 0) {
          root.append($createParagraphNode());
        }
      },
      { discrete: true }
    );

    const state = editor.getEditorState();
    const intact = state.read(() =>
      replaced.every(({ keys }) =>
        keys.every((key) => $getNodeByKey(key) !== null)
      )
    );
    if (!intact) {
      // A node transform merged an inserted node into its neighbour.
      this.load(editor, document);
      return;
    }
    state.read(() => {
      for (const { block, keys } of replaced) {
        const before = this.origins.get(block.id);
        if (before && before.keys.length > 0) {
          this.retired.set(before.keys[0], before);
        }
        const origin: BlockOrigin = {
          block,
          keys,
          nodes: keys.map((key) => $getNodeByKey(key) as LexicalNode),
          state,
          absorbed: []
        };
        this.origins.set(block.id, origin);
        for (const key of keys) {
          this.blockOfKey.set(key, block.id);
          this.touched.delete(key);
          this.exportCache.delete(key);
        }
      }
    });
    const last = document.blocks[document.blocks.length - 1];
    if (last) {
      this.finalGap = last.gap;
    }
    document.blocks.forEach((block, index) => {
      if (
        !this.originalNext.has(block.id) ||
        replaced.some((entry) => entry.block === block)
      ) {
        this.originalNext.set(block.id, document.blocks[index + 1]?.id ?? null);
      }
    });
  }

  /**
   * Record which top-level nodes each update touches. `onEdit` runs after
   * every update that changed content and was not a load. Returns the
   * unsubscribe function.
   */
  attach(editor: LexicalEditor, onEdit?: () => void): () => void {
    return editor.registerUpdateListener(
      ({ editorState, prevEditorState, dirtyElements, dirtyLeaves, tags }) => {
        if (tags.has(DOCUMENT_LOAD_TAG)) {
          return;
        }
        let onlyRoot = dirtyLeaves.size === 0 && dirtyElements.size > 0;
        for (const key of dirtyElements.keys()) {
          if (key !== "root") {
            onlyRoot = false;
          }
        }
        if (tags.has(HISTORIC_TAG) || onlyRoot) {
          // Undo, redo and `setEditorState` swap the whole state and report
          // no dirty nodes: find what changed by comparing the two states.
          if (this.touchChangedNodes(prevEditorState, editorState)) {
            onEdit?.();
          }
          return;
        }
        if (dirtyElements.size === 0 && dirtyLeaves.size === 0) {
          return;
        }
        editorState.read(() => {
          for (const key of [...dirtyLeaves, ...dirtyElements.keys()]) {
            if (key === "root") {
              continue;
            }
            const top = $getNodeByKey(key)?.getTopLevelElement();
            if (!top) {
              continue;
            }
            this.touched.add(top.getKey());
            this.exportCache.delete(top.getKey());
          }
        });
        onEdit?.();
      }
    );
  }

  /**
   * Touch the top-level node of every node that differs between two states.
   * Lexical clones a node to change it, so a changed node is a different
   * object under the same key. Returns whether anything differed.
   */
  private touchChangedNodes(before: EditorState, after: EditorState): boolean {
    if (before === after) {
      return false;
    }
    let changed = false;
    after.read(() => {
      for (const [key, node] of after._nodeMap) {
        if (before._nodeMap.get(key) === node) {
          continue;
        }
        changed = true;
        if (key === "root") {
          continue;
        }
        const top = node.isAttached() ? node.getTopLevelElement() : null;
        if (!top) {
          continue;
        }
        this.touched.add(top.getKey());
        this.exportCache.delete(top.getKey());
      }
    });
    if (before._nodeMap.size !== after._nodeMap.size) {
      changed = true;
    }
    return changed;
  }

  /** The document the editor holds now, as blocks with stable ids. */
  serialize(state: EditorState): MarkdownBlockDocument {
    const groups: Group[] = [];
    const pending = new Map<NodeKey, SerializedLexicalNode>();
    const needCanonical: BlockOrigin[] = [];

    state.read(() => {
      const seen = new Set<string>();
      let current = null as Group | null;
      for (const node of $getRoot().getChildren()) {
        const key = node.getKey();
        let id = this.blockOfKey.get(key) ?? null;
        if (id !== null && current?.id === id) {
          current.keys.push(key);
          current.nodes.push(node);
          continue;
        }
        if (id !== null && seen.has(id)) {
          id = null;
        }
        if (id !== null) {
          seen.add(id);
        }
        current = { id, keys: [key], nodes: [node] };
        groups.push(current);
      }
      for (const group of groups) {
        const origin = this.originOf(group);
        if (origin && this.isUntouched(origin, group)) {
          continue;
        }
        if (
          origin?.nodes &&
          sameList(origin.keys, group.keys) &&
          !this.canonical.has(origin)
        ) {
          needCanonical.push(origin);
        }
        for (const node of group.nodes) {
          if (
            !this.exportCache.has(node.getKey()) &&
            !pending.has(node.getKey())
          ) {
            pending.set(node.getKey(), $exportNodeTree(node));
          }
        }
      }
    });

    // The nodes as loaded only read correctly inside the state they belong to.
    const canonicalJSON = new Map<BlockOrigin, SerializedLexicalNode[]>();
    for (const origin of needCanonical) {
      const { nodes } = origin;
      if (!nodes || !origin.state) {
        continue;
      }
      origin.state.read(() => {
        canonicalJSON.set(origin, nodes.map($exportNodeTree));
      });
    }
    for (const [key, json] of pending) {
      this.exportCache.set(key, this.codec.exportNode(json));
    }
    for (const [origin, jsons] of canonicalJSON) {
      this.canonical.set(
        origin,
        this.joinExports(jsons.map((json) => this.codec.exportNode(json)))
      );
    }

    const blocks: MarkdownBlock[] = [];
    // The id whose original successor decides a block's gap: a merged block
    // ends where the last block it absorbed ended.
    const endsAs = new Map<string, string>();
    for (const group of groups) {
      const origin = this.originOf(group);
      const exported = (): string =>
        this.joinExports(
          group.keys.map((key) => this.exportCache.get(key) ?? "")
        );
      if (
        origin &&
        (this.isUntouched(origin, group) ||
          (origin.nodes !== null &&
            sameList(origin.keys, group.keys) &&
            exported() === this.canonical.get(origin)))
      ) {
        blocks.push(origin.block, ...origin.absorbed);
        continue;
      }
      const text = exported();
      if (text === "") {
        continue;
      }
      if (origin) {
        const last =
          origin.absorbed[origin.absorbed.length - 1] ?? origin.block;
        blocks.push({
          ...origin.block,
          text,
          gap: last.gap,
          kind: kindOf(text)
        });
        endsAs.set(origin.block.id, last.id);
        continue;
      }
      // A block made after the load keeps the id it gets here.
      const id = this.newId();
      const block: MarkdownBlock = {
        id,
        text,
        gap: this.eol + this.eol,
        kind: kindOf(text)
      };
      this.origins.set(id, {
        block,
        keys: group.keys,
        nodes: null,
        state: null,
        absorbed: []
      });
      for (const key of group.keys) {
        this.blockOfKey.set(key, id);
      }
      blocks.push(block);
    }

    // Keep the gaps of untouched neighbours; separate new neighbours by a
    // blank line and end the file the way it ended.
    for (let index = 0; index < blocks.length; index++) {
      const block = blocks[index];
      const next = blocks[index + 1];
      const originalNext = this.originalNext.get(
        endsAs.get(block.id) ?? block.id
      );
      if (next) {
        if (!hasBlankLine(block.gap) && originalNext !== next.id) {
          blocks[index] = { ...block, gap: this.eol + this.eol };
        }
      } else if (originalNext !== null) {
        blocks[index] = { ...block, gap: this.finalGap || this.eol };
      }
    }
    return { leading: this.leading, blocks };
  }

  private joinExports(parts: readonly string[]): string {
    return joinBlockParts(parts, this.eol);
  }
}
