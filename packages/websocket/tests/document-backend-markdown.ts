import { expect, vi } from "vitest";
import {
  MarkdownRevisionChanged,
  MarkdownSession
} from "@nodetool-ai/document-editor/session";
import type { CoreHost } from "@nodetool-ai/editor-kit/ports";
import { assetMarkdownBlocks } from "@nodetool-ai/protocol";

/** Reproduce an intervening edit with the subscriber offline, then reopen. */
export async function exerciseMarkdownEditor(
  host: CoreHost,
  id: string,
  text: string
) {
  const offline = {
    ...host,
    documents: { ...host.documents, subscribe: () => () => {} }
  };
  const local = new MarkdownSession(offline, id, vi.fn());
  const remote = new MarkdownSession(host, id, vi.fn());
  const outside = text.replace("Notes", "Budget notes");
  const merged = outside.replace("Caption", "Updated caption");
  try {
    await Promise.all([local.ready, remote.ready]);
    const initial = local.snapshot();
    expect(initial.document.text).toBe(text);
    await remote.write(outside, initial.revision);
    await expect(
      local.write("stale draft", initial.revision)
    ).rejects.toBeInstanceOf(MarkdownRevisionChanged);
    expect(local.snapshot().document.text).toBe(outside);
    await local.write(merged, local.snapshot().revision);
  } finally {
    local.dispose();
    remote.dispose();
  }
  const reopened = new MarkdownSession(host, id, vi.fn());
  try {
    await reopened.ready;
    const { document, revision } = reopened.snapshot();
    expect(document).toMatchObject({
      id,
      text: merged,
      metadata: { keep: true }
    });
    const ids = assetMarkdownBlocks(
      id,
      revision,
      document.text,
      document.metadata
    ).blocks.map((block) => block.id);
    expect(ids).toEqual(
      assetMarkdownBlocks(id, 0, text, {}).blocks.map((block) => block.id)
    );
    return { text: document.text, revision, ids };
  } finally {
    reopened.dispose();
  }
}
