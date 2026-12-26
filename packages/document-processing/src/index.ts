import type { LiteParseConfig, ParseResult } from "@llamaindex/liteparse";
import { importOptionalModule } from "@nodetool-ai/config";
import { missingRuntimePackageError } from "@nodetool-ai/protocol";

/** Load the explicitly installed PDF parser without launching it at import time. */
export async function loadLiteParse(): Promise<typeof import("@llamaindex/liteparse")> {
  try {
    return await importOptionalModule<typeof import("@llamaindex/liteparse")>("@llamaindex/liteparse");
  } catch (cause) {
    throw missingRuntimePackageError("@llamaindex/liteparse", "pdf-js", cause);
  }
}

const PDF_MAGIC_HEADER = Buffer.from("%PDF-", "ascii");

function assertPdfBuffer(buffer: Buffer): void {
  if (
    buffer.length < PDF_MAGIC_HEADER.length ||
    !buffer.subarray(0, PDF_MAGIC_HEADER.length).equals(PDF_MAGIC_HEADER)
  ) {
    throw new Error("Input buffer is not a valid PDF (missing %PDF- header)");
  }
}

/**
 * Parse document bytes using the same parser as the full server. `maxPages`
 * stops the parser after that many pages instead of parsing the whole file.
 */
export async function parsePdfBuffer(
  buffer: Buffer,
  options: { maxPages?: number } = {}
): Promise<ParseResult> {
  assertPdfBuffer(buffer);
  if (
    options.maxPages !== undefined &&
    (!Number.isSafeInteger(options.maxPages) || options.maxPages < 1)
  ) {
    throw new RangeError("maxPages must be a positive integer");
  }
  const { LiteParse } = await loadLiteParse();
  const config: Partial<LiteParseConfig> = {
    ocrEnabled: false,
    outputFormat: "text",
    preciseBoundingBox: false
  };
  if (options.maxPages !== undefined) {
    config.maxPages = options.maxPages;
  }
  return new LiteParse(config).parse(buffer, true);
}

export interface PdfTextResult { readonly text: string; readonly pages: number }

/** Extract the PDF text layer, leaving scanned pages empty. */
export async function extractPdfText(buffer: Buffer): Promise<PdfTextResult> {
  const result = await parsePdfBuffer(buffer);
  return { text: result.pages.map((page) => page.text).join("\n\n").trim(), pages: result.pages.length };
}
