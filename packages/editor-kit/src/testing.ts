import type { DocumentChangeEvent } from "@nodetool-ai/protocol";
import type { CoreHost } from "./ports.js";

/** A transport fixture can deliver the probe through memory, a socket or the web resource handler. */
export interface HostFixture {
  readonly host: CoreHost;
  readonly publish: (event: DocumentChangeEvent) => void | Promise<void>;
  readonly notifications: () => readonly string[];
}

/** Run without depending on a particular test framework or including one in a consumer bundle. */
export async function assertEditorHostContract(fixture: HostFixture): Promise<void> {
  const { host, publish, notifications } = fixture;
  const event: DocumentChangeEvent = {
    kind: "script", id: "host-probe", revision: 1, baseRevision: 0
  };
  const received: Array<DocumentChangeEvent | null> = [];
  const sibling: Array<DocumentChangeEvent | null> = [];
  const wrong: Array<DocumentChangeEvent | null> = [];
  const release = host.documents.subscribe(event.kind, event.id, (value) => received.push(value));
  const close = host.documents.subscribe(event.kind, event.id, (value) => sibling.push(value));
  const other = host.documents.subscribe("storyboard", event.id, (value) => wrong.push(value));
  try {
    await publish(event);
    release();
    release();
    await publish({ ...event, revision: 2, baseRevision: 1 });
    if (received.length !== 1 || received[0]?.revision !== 1 ||
        sibling.length !== 2 || sibling[1]?.revision !== 2 || wrong.length) {
      throw new Error("Document subscriptions did not isolate sibling views and unrelated document kinds.");
    }
  } finally {
    release();
    close();
    other();
  }
  const message = "Editor host probe";
  const previous = notifications().length;
  host.notify.notify({ severity: "info", message });
  if (notifications().length !== previous + 1 || notifications().at(-1) !== message) {
    throw new Error("The editor notification was lost or delivered more than once.");
  }
  const url = await host.media.resolve("https://example.test/preview.png");
  if (url !== "https://example.test/preview.png") {
    throw new Error("A resolved media URL changed at the editor host boundary.");
  }
}
