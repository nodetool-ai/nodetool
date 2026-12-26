import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { extractPdfText, parsePdfBuffer } from "../src/index.js";

async function createPdf(pageTexts: string[]): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const text of pageTexts) {
    pdf.addPage().drawText(text, { font });
  }
  return Buffer.from(await pdf.save());
}

describe("shared PDF text parser", () => {
  it("extracts the actual text layer from PDF bytes", async () => {
    const buffer = await createPdf(["NodeTool document fixture"]);
    const result = await extractPdfText(buffer);
    expect(result.pages).toBe(1);
    expect(result.text).toContain("NodeTool document fixture");
  });

  it("disables JSON serialization and deprecated bounding box calculation", async () => {
    const buffer = await createPdf(["First page content"]);
    const result = await parsePdfBuffer(buffer);
    expect(result.pages).toHaveLength(1);
    expect(result.pages[0]?.text).toContain("First page content");
    expect(result.text).toContain("First page content");
    expect(result.json).toBeUndefined();
    expect(result.pages[0]?.boundingBoxes ?? []).toEqual([]);
  });

  it("honors a positive integer maxPages limit", async () => {
    const buffer = await createPdf(["Page one", "Page two", "Page three"]);
    const result = await parsePdfBuffer(buffer, { maxPages: 2 });
    expect(result.pages).toHaveLength(2);
    expect(result.text).toContain("Page one");
    expect(result.text).toContain("Page two");
    expect(result.text).not.toContain("Page three");
  });

  it("rejects non-PDF buffers without leaking LiteParse temp directories", async () => {
    const isolatedTmp = await mkdtemp(join(tmpdir(), "doc-proc-test-"));
    const previousTmp = process.env.LITEPARSE_TMPDIR;
    process.env.LITEPARSE_TMPDIR = isolatedTmp;
    try {
      const nonPdfInputs = [
        Buffer.alloc(0),
        Buffer.from("not a pdf at all", "utf8"),
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), // PNG
        Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]), // ZIP/DOCX
        Buffer.from(" %PDF-1.4\n", "ascii"), // Leading byte before header
        Buffer.from("%PDF", "ascii") // Truncated header
      ];

      for (const input of nonPdfInputs) {
        await expect(parsePdfBuffer(input)).rejects.toThrow("missing %PDF- header");
        await expect(extractPdfText(input)).rejects.toThrow("missing %PDF- header");
      }

      expect(await readdir(isolatedTmp)).toEqual([]);
    } finally {
      if (previousTmp === undefined) {
        delete process.env.LITEPARSE_TMPDIR;
      } else {
        process.env.LITEPARSE_TMPDIR = previousTmp;
      }
      await rm(isolatedTmp, { recursive: true, force: true });
    }
  });

  it("rejects non-positive or non-integer maxPages values", async () => {
    const buffer = await createPdf(["Valid page"]);
    const invalidMaxPages = [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY
    ];

    for (const maxPages of invalidMaxPages) {
      await expect(parsePdfBuffer(buffer, { maxPages })).rejects.toThrow(RangeError);
    }
  });
});
