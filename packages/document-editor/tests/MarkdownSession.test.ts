import { describe, expect, it, vi } from "vitest";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { createEditingInstance } from "@nodetool-ai/editor-kit/liveSession";
import { assetMarkdownBlocks } from "@nodetool-ai/protocol";
import {
  MarkdownSession,
  MarkdownRevisionChanged
} from "../src/MarkdownSession.js";

const id = "0123456789abcdef0123456789abcdef";
const mediaId = "abcdef0123456789abcdef0123456789";
const text = `# Notes\n\n![Photo](asset://${mediaId})\n\nCaption\n`;
const asset = {
  id,
  name: "notes.md",
  content_type: "text/markdown",
  metadata: { keep: true },
  text
};
const setup = () =>
  createMemoryHost({
    documents: [{ id, kind: "text-document", document: asset }]
  });

describe("Markdown live session", () => {
  it("preserves embedded asset locators, block IDs and asset metadata on remote edit and reopen", async () => {
    const host = setup();
    const remote = vi.fn();
    const left = new MarkdownSession(host, id, remote);
    const right = new MarkdownSession(host, id, vi.fn());
    await Promise.all([left.ready, right.ready]);
    const initial = left.snapshot();
    const expected = assetMarkdownBlocks(
      id,
      0,
      text,
      initial.document.metadata
    );
    const edited = text.replace("Caption", "Updated caption");
    await right.write(edited, 0);
    await vi.waitFor(() => expect(left.snapshot().document.text).toBe(edited));
    expect(remote).toHaveBeenCalled();
    await expect(left.write("stale", initial.revision)).rejects.toBeInstanceOf(
      MarkdownRevisionChanged
    );
    left.dispose();
    right.dispose();
    const reopened = new MarkdownSession(host, id, vi.fn());
    await reopened.ready;
    const saved = reopened.snapshot();
    expect(saved).toMatchObject({
      revision: 1,
      document: { id, text: edited, metadata: { keep: true } }
    });
    const next = assetMarkdownBlocks(
      id,
      saved.revision,
      edited,
      saved.document.metadata
    );
    expect(next.blocks.map((block) => block.id)).toEqual(
      expected.blocks.map((block) => block.id)
    );
    reopened.dispose();
    host.dispose();
  });

  it("refuses to replay a whole-file replacement across a concurrent server write", async () => {
    const host = setup();
    const write = host.documents.applyOp;
    const external = text.replace("Notes", "External");
    let writing = false;
    const writer = new MarkdownSession(
      {
        ...host,
        documents: {
          ...host.documents,
          async applyOp(request) {
            if (!writing) {
              writing = true;
              await write({
                ...request,
                op: { op: "replaceText", text: external },
                mutationId: createEditingInstance(),
                editingInstance: createEditingInstance()
              });
            }
            return write(request);
          }
        }
      },
      id,
      vi.fn()
    );
    await writer.ready;
    await expect(writer.write("Local", 0)).rejects.toBeInstanceOf(
      MarkdownRevisionChanged
    );
    expect(writer.snapshot().document.text).toBe(external);
    await writer.write(external.replace("Caption", "Local"), 1);
    expect(writer.snapshot().document.text).toContain("External");
    expect(writer.snapshot().document.text).toContain("Local");
    writer.dispose();
    host.dispose();
  });
});
