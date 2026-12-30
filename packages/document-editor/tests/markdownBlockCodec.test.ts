import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $isElementNode,
  createEditor,
  HISTORIC_TAG,
  type LexicalEditor
} from "lexical";
import {
  identifyBlocks,
  serializeMarkdownBlocks,
  splitMarkdownBlocks,
  type MarkdownBlockDocument
} from "@nodetool-ai/protocol";

import {
  DOCUMENT_NODES,
  HeadlessMarkdown,
  MarkdownDocumentBinding
} from "../src/markdownBlockCodec.js";

const idCounter = () => {
  let next = 0;
  return () => `b${++next}`;
};

const toDocument = (source: string): MarkdownBlockDocument => {
  const split = splitMarkdownBlocks(source);
  return {
    leading: split.leading,
    blocks: identifyBlocks([], split.blocks, idCounter())
  };
};

const open = (source: string) => {
  const editor: LexicalEditor = createEditor({
    namespace: "test",
    nodes: [...DOCUMENT_NODES],
    onError: (error) => {
      throw error;
    }
  });
  const binding = new MarkdownDocumentBinding(idCounter());
  const document = toDocument(source);
  binding.load(editor, document);
  binding.attach(editor);
  const save = () =>
    serializeMarkdownBlocks(binding.serialize(editor.getEditorState()));
  return { editor, binding, document, save };
};

/** Replace the content of top-level node `index` with plain `text`. */
const setText = (editor: LexicalEditor, index: number, text: string) => {
  editor.update(
    () => {
      const top = $getRoot().getChildren()[index];
      if ($isElementNode(top)) {
        top.clear();
        top.append($createTextNode(text));
      }
    },
    { discrete: true }
  );
};

const SAMPLE = [
  "---",
  "title: Launch notes",
  "---",
  "",
  "# Launch   notes",
  "Intro with *emphasis* and __strong__ text.",
  "",
  "* first",
  "* second",
  "",
  "1) one",
  "2) two",
  "",
  "- [ ] open task",
  "- [x] done task",
  "",
  "| Name | Value |",
  "|:-----|------:|",
  "| a    | 1     |",
  "",
  "```ts",
  "const x = 1;",
  "",
  "const y = 2;",
  "```",
  "",
  "> quoted",
  "> lines",
  "",
  "***",
  "",
  '![Diagram](assets/diagram.png "Flow")',
  "",
  "<details>",
  "<summary>More</summary>",
  "</details>",
  "",
  "[ref]: https://example.com",
  "",
  "Last paragraph",
  ""
].join("\n");

describe("MarkdownDocumentBinding", () => {
  it("writes an unedited document back byte for byte", () => {
    const { save } = open(SAMPLE);
    expect(save()).toBe(SAMPLE);
  });

  it("writes every Markdown file in the repository docs back unchanged", () => {
    const root = resolve(import.meta.dirname, "../../../docs");
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          walk(path);
        } else if (name.endsWith(".md")) {
          files.push(path);
        }
      }
    };
    walk(root);
    expect(files.length).toBeGreaterThan(20);
    // Every tenth file keeps the suite fast; the protocol suite splits all.
    for (const file of files.sort().filter((_, index) => index % 10 === 0)) {
      const source = readFileSync(file, "utf8");
      expect(open(source).save()).toBe(source);
    }
  });

  it("rewrites only the block an edit touched", () => {
    const { editor, save } = open(SAMPLE);
    // Top-level 0 is the front matter, 1 the heading, 2 the intro paragraph.
    setText(editor, 2, "A new intro.");
    const saved = save();
    expect(saved).toBe(
      SAMPLE.replace(
        "Intro with *emphasis* and __strong__ text.",
        "A new intro."
      )
    );
  });

  it("keeps the source bytes when an edit is reverted", () => {
    const { editor, save } = open(SAMPLE);
    setText(editor, 1, "Changed");
    setText(editor, 1, "Launch   notes");
    expect(save()).toBe(SAMPLE);
  });

  it("separates an inserted paragraph by a blank line and keeps its id", () => {
    const { editor, binding, save } = open("# Title\n\nBody\n");
    editor.update(
      () => {
        const paragraph = $createParagraphNode().append(
          $createTextNode("Inserted")
        );
        $getRoot().getChildren()[0].insertAfter(paragraph);
      },
      { discrete: true }
    );
    expect(save()).toBe("# Title\n\nInserted\n\nBody\n");
    const first = binding.serialize(editor.getEditorState()).blocks[1].id;
    const second = binding.serialize(editor.getEditorState()).blocks[1].id;
    expect(first).toBe(second);
  });

  it("ends a new document with a newline and keeps block ids", () => {
    const { editor, binding, document, save } = open("");
    expect(document.blocks).toEqual([]);
    editor.update(
      () => {
        const paragraph = $getRoot().getFirstChild();
        if ($isElementNode(paragraph)) {
          paragraph.append($createTextNode("Hello"));
        }
      },
      { discrete: true }
    );
    expect(save()).toBe("Hello\n");
    const ids = binding
      .serialize(editor.getEditorState())
      .blocks.map((b) => b.id);
    expect(ids).toHaveLength(1);
  });

  it("keeps the ids of untouched blocks across edits", () => {
    const { editor, binding, document } = open("one\n\ntwo\n\nthree\n");
    setText(editor, 1, "TWO");
    const after = binding.serialize(editor.getEditorState());
    expect(after.blocks.map((block) => block.id)).toEqual(
      document.blocks.map((block) => block.id)
    );
    expect(after.blocks[1].text).toBe("TWO");
  });

  // Undo and redo swap the editor state and report no dirty nodes.
  it("saves the text an undo restored, and the text a redo brought back", () => {
    const source = "# Title\n\npara one\n";
    const { editor, save } = open(source);
    const before = editor.getEditorState();
    setText(editor, 1, "para one EDITED");
    // The autosave between the edit and the undo fills the export cache.
    expect(save()).toBe("# Title\n\npara one EDITED\n");
    const edited = editor.getEditorState();

    editor.setEditorState(before, { tag: HISTORIC_TAG });
    expect(save()).toBe(source);

    editor.setEditorState(edited, { tag: HISTORIC_TAG });
    expect(save()).toBe("# Title\n\npara one EDITED\n");
  });

  it("reports an undo as an edit and a selection change as none", () => {
    const editor = createEditor({
      namespace: "test",
      nodes: [...DOCUMENT_NODES],
      onError: (error) => {
        throw error;
      }
    });
    const binding = new MarkdownDocumentBinding(idCounter());
    binding.load(editor, toDocument("one\n\ntwo\n"));
    let edits = 0;
    binding.attach(editor, () => {
      edits++;
    });
    const before = editor.getEditorState();
    setText(editor, 0, "ONE");
    expect(edits).toBe(1);
    editor.setEditorState(before, { tag: HISTORIC_TAG });
    expect(edits).toBe(2);
    editor.update(() => $getRoot().selectEnd(), { discrete: true });
    expect(edits).toBe(2);
  });

  it("keeps the source bytes of blocks an undo did not change", () => {
    const { editor, save } = open(SAMPLE);
    const before = editor.getEditorState();
    setText(editor, 2, "A new intro.");
    save();
    editor.setEditorState(before, { tag: HISTORIC_TAG });
    expect(save()).toBe(SAMPLE);
  });

  describe("blocks the editor cannot write back", () => {
    const codec = new HeadlessMarkdown();
    const isRaw = (source: string): boolean => {
      const [block] = splitMarkdownBlocks(source).blocks;
      const nodes = codec.importBlock(block);
      return nodes.length === 1 && nodes[0].type === "raw-markdown";
    };

    it.each([
      ["a fence with an info string", "```ts title=x\nconst a = 1;\n```"],
      ["a fence with blank edge lines", "```\n\ncode\n\n```"],
      ["a tilde fence", "~~~\ncode\n~~~"],
      ["a quote with an empty quoted line", "> a\n>\n> b"],
      ["an aligned table", "| a | b |\n|:--|--:|\n| 1 | 2 |"],
      ["a table with a pipe in code", "| a | b |\n|---|---|\n| `x|y` | c |"],
      ["an ordered list with nested bullets", "1. a\n   - b\n   - c\n2. d"],
      ["a setext heading", "Title\n---"],
      ["math with underscores", "$$x_1 + y_2$$"],
      ["a bare URL with underscores", "http://a.b/c_d_e and www.x_y_z.com"],
      ["an escaped bracket", "\\[not a link\\](x)"]
    ])("loads %s as source", (_name, source) => {
      expect(isRaw(source)).toBe(true);
    });

    it.each([
      ["a paragraph", "Intro with *emphasis* and __strong__ text."],
      ["a star list", "* first\n* second"],
      ["a compact table", "| a | b |\n|---|---|\n| 1 | 2 |"],
      ["a checked task in upper case", "- [X] done"],
      ["a list nested by two spaces", "- a\n  - b\n    - c\n- d"],
      ["a list nested under an ordered item", "1. a\n   1. b\n   2. c\n2. d"],
      ["an escaped heading mark", "\\# not a heading"],
      ["a long rule", "----------"]
    ])("keeps %s editable", (_name, source) => {
      expect(isRaw(source)).toBe(false);
    });

    it("saves an edit next to such a block without rewriting the block", () => {
      const source =
        "```ts title=x\nconst a = 1;\n```\n\nBody\n\n> a\n>\n> b\n";
      const { editor, save } = open(source);
      setText(editor, 1, "Body, edited");
      expect(save()).toBe(source.replace("Body", "Body, edited"));
    });
  });

  describe("an edit inside a block", () => {
    /** Append `suffix` to the last text node of top-level node `index`. */
    const appendText = (
      editor: LexicalEditor,
      index: number,
      suffix: string
    ) => {
      editor.update(
        () => {
          const top = $getRoot().getChildren()[index];
          if ($isElementNode(top)) {
            const texts = top.getAllTextNodes();
            const last = texts[texts.length - 1];
            last.setTextContent(last.getTextContent() + suffix);
          }
        },
        { discrete: true }
      );
    };

    it("keeps an upper-case task checked", () => {
      const { editor, save } = open("- [X] done\n- [ ] open\n");
      appendText(editor, 0, "!");
      expect(save()).toBe("- [x] done\n- [ ] open!\n");
    });

    it("keeps the levels of a list nested by two spaces", () => {
      const { editor, save } = open("- a\n  - b\n    - c\n- d\n");
      appendText(editor, 0, "!");
      expect(save()).toBe("- a\n    - b\n        - c\n- d!\n");
    });

    it("keeps an ordered list with nested numbers in one list", () => {
      const { editor, save } = open("1. a\n   1. b\n   2. c\n2. d\n");
      appendText(editor, 0, "!");
      expect(save()).toBe("1. a\n    1. b\n    2. c\n2. d!\n");
    });

    it.each([
      ["\\# not a heading"],
      ["\\- not a list"],
      ["1\\. not a list"],
      ["\\> not a quote"]
    ])("keeps the escape that starts %s", (line) => {
      const { editor, save } = open(`${line}\n`);
      appendText(editor, 0, "!");
      expect(save()).toBe(`${line}!\n`);
    });
  });

  describe("a quote with a kramdown attribute line", () => {
    const callout =
      "> **Runs:** locally. **Needs:** no API key.\n{: .callout-note}";
    const source = `Intro\n\n${callout}\n\nOutro\n`;

    it("loads as an editable quote and the attribute line as source", () => {
      const [block] = splitMarkdownBlocks(callout).blocks;
      const nodes = new HeadlessMarkdown().importBlock(block);
      expect(nodes.map((node) => node.type)).toEqual(["quote", "raw-markdown"]);
      expect(nodes[1]).toMatchObject({ markdown: "{: .callout-note}" });
      expect(open(source).save()).toBe(source);
    });

    it("keeps the line directly under the quote after an edit", () => {
      const { editor, binding, document, save } = open(source);
      setText(editor, 1, "Edited callout");
      expect(save()).toBe(
        "Intro\n\n> Edited callout\n{: .callout-note}\n\nOutro\n"
      );
      // Still one block with the id it loaded with.
      expect(
        binding.serialize(editor.getEditorState()).blocks.map((b) => b.id)
      ).toEqual(document.blocks.map((b) => b.id));
    });

    it("drops the line with a quote that was deleted", () => {
      const { editor, save } = open(source);
      editor.update(() => $getRoot().getChildren()[1].remove(), {
        discrete: true
      });
      // Left alone, the line would attach to the next block.
      expect(save()).toBe("Intro\n\nOutro\n");
    });

    it("keeps a quote whose body does not round-trip as source, line included", () => {
      const [block] = splitMarkdownBlocks("> a\n>\n> b\n{: .note}").blocks;
      const nodes = new HeadlessMarkdown().importBlock(block);
      expect(nodes).toHaveLength(1);
      expect(nodes[0]).toMatchObject({
        type: "raw-markdown",
        markdown: block.text
      });
    });
  });

  describe("replaceBlocks", () => {
    const withBlock = (
      document: MarkdownBlockDocument,
      index: number,
      text: string
    ): MarkdownBlockDocument => ({
      ...document,
      blocks: document.blocks.map((block, at) =>
        at === index ? { ...block, text } : block
      )
    });

    it("replaces one block and leaves the nodes of the others", () => {
      const { editor, binding, document, save } = open(SAMPLE);
      const keysBefore = editor
        .getEditorState()
        .read(() => $getRoot().getChildrenKeys());
      binding.replaceBlocks(editor, withBlock(document, 1, "# Renamed"));
      const keysAfter = editor
        .getEditorState()
        .read(() => $getRoot().getChildrenKeys());
      expect(keysAfter.filter((key) => keysBefore.includes(key))).toHaveLength(
        keysBefore.length - 1
      );
      expect(save()).toBe(SAMPLE.replace("# Launch   notes", "# Renamed"));
    });

    it("keeps every source byte when the replacement is undone", () => {
      const { editor, binding, document, save } = open(SAMPLE);
      const before = editor.getEditorState();
      binding.replaceBlocks(editor, withBlock(document, 1, "# Renamed"));
      save();
      // Undo restores the nodes the block had before the replacement.
      editor.setEditorState(before, { tag: HISTORIC_TAG });
      expect(save()).toBe(SAMPLE);
    });

    it("removes and inserts blocks", () => {
      const { editor, binding, document, save } = open("one\n\ntwo\n\nthree\n");
      binding.replaceBlocks(editor, {
        ...document,
        blocks: document.blocks.filter((_, index) => index !== 1)
      });
      expect(save()).toBe("one\n\nthree\n");
      binding.replaceBlocks(editor, document);
      expect(save()).toBe("one\n\ntwo\n\nthree\n");
    });
  });
});
