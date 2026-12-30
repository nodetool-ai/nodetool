import { deriveDeterministicDocumentId } from "./document-ops/contracts.js";
import {
  hashMarkdownBlock,
  identifyBlocks,
  splitMarkdownBlocks,
  type KnownMarkdownBlock,
  type MarkdownBlockDocument
} from "./markdown-blocks.js";
import { isRecord } from "./predicates.js";

/** Match the saved cache before minting the same missing block IDs in each replica. */
export function assetMarkdownBlocks(
  assetId: string,
  revision: number,
  text: string,
  metadata: unknown,
  before?: MarkdownBlockDocument
): MarkdownBlockDocument {
  const cache = isRecord(metadata) ? metadata.document_blocks : undefined;
  const previous: KnownMarkdownBlock[] = [];
  const seen = new Set<string>();
  if (isRecord(cache) && Array.isArray(cache.blocks)) {
    for (const entry of cache.blocks) {
      if (
        isRecord(entry) &&
        typeof entry.id === "string" &&
        entry.id &&
        typeof entry.hash === "string" &&
        !seen.has(entry.id)
      ) {
        previous.push({ id: entry.id, hash: entry.hash });
        seen.add(entry.id);
      }
    }
  }
  const split = splitMarkdownBlocks(text);
  let ordinal = 0;
  const created: string[] = [];
  const known = before?.blocks ?? previous;
  for (const block of known) {
    seen.add(block.id);
  }
  const blocks = identifyBlocks(known, split.blocks, () => {
    let id = deriveDeterministicDocumentId(assetId, revision, ordinal++);
    while (seen.has(id)) {
      id = deriveDeterministicDocumentId(assetId, revision, ordinal++);
    }
    seen.add(id);
    created.push(id);
    return id;
  });
  // A move can split the gap used by identifyBlocks. One unmatched pair
  // still identifies the edited block unambiguously.
  if (created.length === 1 && blocks.length === known.length) {
    const matched = new Set(blocks.map((block) => block.id));
    const prior = known.find((block) => !matched.has(block.id));
    const index = blocks.findIndex((block) => block.id === created[0]);
    if (prior && index >= 0) {
      blocks[index] = { ...blocks[index], id: prior.id };
    }
  }
  return { leading: split.leading, blocks };
}

/** Keep unrelated asset metadata when writing the cache alongside a live text change. */
export function markdownBlockMetadata(
  metadata: unknown,
  document: MarkdownBlockDocument
): Record<string, unknown> {
  const previous = isRecord(metadata) ? metadata : {};
  return {
    ...previous,
    document_blocks: {
      version: 1,
      blocks: document.blocks.map(({ id, text }) => ({
        id,
        hash: hashMarkdownBlock(text)
      }))
    }
  };
}

/** Leave other text assets untouched. Their metadata belongs to their own editors. */
export function liveMarkdownMetadata(
  assetId: string,
  revision: number,
  envelope: unknown,
  previousText?: string
): Record<string, unknown> | undefined {
  if (!isRecord(envelope) || typeof envelope.text !== "string") {
    return undefined;
  }
  const { metadata, name, content_type } = envelope;
  if (
    content_type !== "text/markdown" &&
    content_type !== "text/x-markdown" &&
    !(typeof name === "string" && /\.(md|markdown)$/i.test(name)) &&
    !(isRecord(metadata) && isRecord(metadata.document_blocks))
  ) {
    return undefined;
  }
  const before =
    previousText === undefined
      ? undefined
      : assetMarkdownBlocks(
          assetId,
          Math.max(revision - 1, 0),
          previousText,
          metadata
        );
  return markdownBlockMetadata(
    metadata,
    assetMarkdownBlocks(assetId, revision, envelope.text, metadata, before)
  );
}
