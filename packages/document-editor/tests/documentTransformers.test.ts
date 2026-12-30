import { describe, expect, it } from "vitest";
import {
  $convertFromMarkdownString,
  $convertToMarkdownString
} from "@lexical/markdown";
import { createEditor } from "lexical";

import { DOCUMENT_TRANSFORMERS } from "../src/documentTransformers.js";
import { DOCUMENT_NODES } from "../src/markdownBlockCodec.js";

/** Import Markdown and export it again through the document transformers. */
const roundTrip = (markdown: string): string => {
  const editor = createEditor({
    namespace: "test",
    nodes: [...DOCUMENT_NODES],
    onError: (error) => {
      throw error;
    }
  });
  editor.update(
    () => $convertFromMarkdownString(markdown, DOCUMENT_TRANSFORMERS),
    {
      discrete: true
    }
  );
  return editor
    .getEditorState()
    .read(() => $convertToMarkdownString(DOCUMENT_TRANSFORMERS));
};

describe("document transformers", () => {
  it("keeps brackets and backslashes in image descriptions", () => {
    const markdown = "![a \\[b\\] c\\\\d](assets/x.png)";
    expect(roundTrip(markdown)).toBe(markdown);
  });

  it("keeps video, audio, asset and storyboard shot embeds byte for byte", () => {
    const markdown = [
      "![Teaser](assets/teaser%20cut.mp4)",
      "",
      "![Voice](../audio/voice.m4a)",
      "",
      "![](asset://0123456789abcdef0123456789abcdef)",
      "",
      '![SH 03 · Rooftop](storyboard://b1#shot=s3 "Shot")'
    ].join("\n");
    expect(roundTrip(markdown)).toBe(markdown);
  });

  it("keeps escaped pipes and backslashes in table cells", () => {
    const markdown = "| a \\| b | C:\\\\dir |\n| --- | --- |\n| 1 | 2 |";
    expect(roundTrip(markdown)).toBe(markdown);
  });

  it("reads an upper-case task mark as checked", () => {
    expect(roundTrip("- [X] done")).toBe("- [x] done");
  });

  it("keeps a paragraph line that starts like a block a paragraph", () => {
    for (const markdown of [
      "\\# not a heading",
      "\\- not a list",
      "\\+ not a list",
      "1\\. not a list",
      "2\\) not a list",
      "\\> not a quote"
    ]) {
      expect(roundTrip(markdown)).toBe(markdown);
    }
  });

  it("leaves a mark inside a line alone", () => {
    const markdown = "a # b - c 1. d > e and #hashtag";
    expect(roundTrip(markdown)).toBe(markdown);
  });

  it("reads a rule of any length", () => {
    expect(roundTrip("----------")).toBe("---");
  });
});
