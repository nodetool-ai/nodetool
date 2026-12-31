import { expect, it } from "vitest";
import { assertEditorHostContract } from "@nodetool-ai/editor-kit/testing";
import { createDocumentFeed } from "@nodetool-ai/editor-kit/feed";
import { createServerHost } from "../src/index.js";

it("conforms with the browser host when a shared connection supplies document changes", async () => {
  const feed = createDocumentFeed();
  const messages: string[] = [];
  const host = createServerHost({ baseUrl: "https://editor.example", subscribe: feed.subscribe });
  host.onNotification(({ message }) => { messages.push(message); });
  try {
    await assertEditorHostContract({
      host, notifications: () => messages,
      publish: (event) => { feed.publish(event.kind, event.id, event); }
    });
    expect(feed.has("script", "host-probe")).toBe(false);
  } finally {
    host.dispose();
  }
});
