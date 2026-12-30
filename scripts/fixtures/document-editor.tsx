import { createRoot } from "react-dom/client";
import { DocumentEditor } from "@nodetool-ai/document-editor";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { ThemeRoot } from "@nodetool-ai/ui";
import { ThemeNodetool } from "@nodetool-ai/ui/themes";

const id = "0123456789abcdef0123456789abcdef";
const mediaId = "abcdef0123456789abcdef0123456789";
const source = `# Notes\n\n![Photo](asset://${mediaId})\n\nCaption\n`;
const file = new Blob(
  ['<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>'],
  {
    type: "image/svg+xml"
  }
);
const host = createMemoryHost({
  documents: [
    {
      kind: "text-document",
      id,
      document: {
        id,
        name: "notes.md",
        content_type: "text/markdown",
        text: source
      }
    }
  ],
  media: [{ id: mediaId, name: "photo.svg", file }]
});
const root = createRoot(
  document.body.appendChild(document.createElement("main"))
);
const ref = { kind: "text-document" as const, id, userId: host.userId };

async function until<T>(check: () => T | null, message: string): Promise<T> {
  const start = performance.now();
  while (performance.now() - start < 8000) {
    const result = check();
    if (result !== null) {
      return result;
    }
    if (host.errors.length) {
      throw host.errors[0].error;
    }
    await new Promise(requestAnimationFrame);
  }
  throw new Error(message);
}

async function click(label: string): Promise<void> {
  const button = await until(
    () =>
      Array.from(document.querySelectorAll("button")).find(
        (item) => !item.disabled && item.textContent?.trim() === label
      ) ?? null,
    "Missing document button " + label
  );
  button.click();
}

try {
  root.render(
    <ThemeRoot theme={ThemeNodetool}>
      <DocumentEditor host={host} documentId={id} name="notes.md" />
    </ThemeRoot>
  );
  await until(() => document.querySelector("h1"), "Missing formatted heading");
  await click("Markdown");
  const input = await until(
    () =>
      Array.from(document.querySelectorAll("textarea")).find(
        (field) => field.value === source
      ) ?? null,
    "Markdown source lost an embed"
  );
  const external = source.replace("Notes", "Review");
  await host.documents.applyOp({
    ...ref,
    op: { op: "replaceText", text: external },
    expectedRevision: 0,
    mutationId: "a".repeat(32)
  });
  await until(
    () => (input.value === external ? true : null),
    "Remote edit missing in source view"
  );
  const updated = external.replace("Caption", "Updated caption");
  const setter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value"
  )?.set;
  setter?.call(input, updated);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await click("Formatted");
  await click("Save");
  await until(
    () => (document.body.textContent?.includes("Saved") ? true : null),
    "Save did not finish"
  );
  const saved = await host.documents.getSnapshot<{
    text: string;
    metadata: { document_blocks: { blocks: object[] } };
  }>(ref);
  if (
    saved.document.text !== updated ||
    saved.document.metadata.document_blocks.blocks.length !== 3
  ) {
    throw new Error(
      "Formatted Markdown did not round-trip the edit and block identities"
    );
  }
} finally {
  root.unmount();
  host.dispose();
}
document.body.dataset.ready = "true";
