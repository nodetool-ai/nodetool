import { describe, expect, it } from "vitest";
import {
  assetMarkdownBlocks,
  markdownBlockMetadata
} from "../src/markdown-block-metadata.js";

describe("Markdown asset block identity", () => {
  it("preserves IDs and unrelated metadata when an embed moves and a paragraph changes", () => {
    const id = "0123456789abcdef0123456789abcdef";
    const embed = "![Take](asset://abcdef0123456789abcdef0123456789)";
    const original = assetMarkdownBlocks(id, 12, `# A\n\nBody\n\n${embed}\n`, null);
    const metadata = markdownBlockMetadata({ keep: "yes" }, original);
    const next = assetMarkdownBlocks(id, 13, `${embed}\n\n# A\n\nDraft\n`, metadata);
    expect(next.blocks.map((block) => block.id)).toEqual([
      original.blocks[2].id, original.blocks[0].id, original.blocks[1].id
    ]);
    expect(next.blocks.every((block) => /^[0-9a-f]{32}$/.test(block.id))).toBe(true);
    expect(markdownBlockMetadata(metadata, next)).toMatchObject({
      keep: "yes", document_blocks: { version: 1 }
    });
  });

  it("uses the same initial ids in two clients and discards malformed cache entries", () => {
    const content = "First\n\nSecond";
    const invalid = { document_blocks: { blocks: [null, { hash: 0 }] } };
    expect(assetMarkdownBlocks("notes", 8, content, invalid)).toEqual(
      assetMarkdownBlocks("notes", 8, content, undefined)
    );
    expect(assetMarkdownBlocks("notes", 8, content, {})).not.toEqual(
      assetMarkdownBlocks("other", 8, content, {})
    );
  });
});
