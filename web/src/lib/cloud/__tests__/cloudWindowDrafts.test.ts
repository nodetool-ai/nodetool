/**
 * The drafts driver of the cloud window's D26 kinds: it stores an edit within
 * the saved-state rule, accepts the draft after the editor's save, takes a
 * waiting draft up again and never writes over an unsent one.
 */
import { describe, expect, it } from "@jest/globals";

import {
  CloudWindowDraftDriver,
  discardCloudWindowDraft,
  registerCloudWindowDraftDiscard,
  STALE_DRAFT_REASON,
  type DraftableEditor,
  type DraftStoreForDriver
} from "../cloudWindowDrafts";
import type { CloudBase, CloudDocumentKey, StoredDraft } from "../CloudDocumentSaver";

class FakeStore implements DraftStoreForDriver {
  stored: StoredDraft | null = null;
  puts: { base: CloudBase; draft: string }[] = [];
  accepted: string[] = [];
  unsent: { draftId: string; reason: string }[] = [];
  discarded = 0;

  async load(key: CloudDocumentKey) {
    return { draft: this.stored ? { ...this.stored, key } : null };
  }
  async put(_key: CloudDocumentKey, base: CloudBase, draft: string) {
    this.puts.push({ base, draft });
    return `d${this.puts.length}`;
  }
  async accept(_key: CloudDocumentKey, draftId: string) {
    this.accepted.push(draftId);
    return "deleted" as const;
  }
  async markUnsent(_key: CloudDocumentKey, draftId: string, reason: string) {
    this.unsent.push({ draftId, reason });
    return true;
  }
  async discard() {
    this.discarded += 1;
    this.stored = null;
    return true;
  }
}

class FakeEditor implements DraftableEditor {
  readonly kind = "jsscript";
  readonly documentId = "j1";
  rev: string | null = "r1";
  isDirty = false;
  text = "a";
  resumed: StoredDraft[] = [];
  revision() {
    return this.rev;
  }
  dirty() {
    return this.isDirty;
  }
  content() {
    return this.text;
  }
  document() {
    return this.text;
  }
  resume(draft: StoredDraft) {
    this.resumed.push(draft);
    this.text = draft.draft;
    this.isDirty = true;
    return true;
  }
}

const waiting = (state: StoredDraft["state"]): StoredDraft => ({
  key: { serverKey: "k", accountId: "u1", kind: "jsscript", documentId: "j1" },
  draftId: "old",
  base: { updatedAt: "r1", contentHash: "" },
  draft: "from before",
  state,
  refusal: state === "unsent" ? "FILE_NOT_READABLE" : ""
});

const OWNER = { serverKey: "k", accountId: "u1" };

describe("CloudWindowDraftDriver", () => {
  it("stores an edit after a pause and accepts it once the save lands", async () => {
    const editor = new FakeEditor();
    const store = new FakeStore();
    const driver = new CloudWindowDraftDriver(editor, store, OWNER);
    await driver.tick(0);
    await driver.tick(10);
    editor.text = "ab";
    editor.isDirty = true;
    await driver.tick(100);
    expect(store.puts).toHaveLength(0);
    await driver.tick(400);
    expect(store.puts).toEqual([{ base: { updatedAt: "r1", contentHash: "" }, draft: "ab" }]);

    editor.isDirty = false;
    editor.rev = "r2";
    await driver.tick(700);
    expect(store.accepted).toEqual(["d1"]);
  });

  it("reports no status until the mirror runs, then what it holds", async () => {
    const editor = new FakeEditor();
    const store = new FakeStore();
    const driver = new CloudWindowDraftDriver(editor, store, OWNER);
    expect(driver.status()).toBeNull();
    await driver.tick(0);
    expect(driver.status()).toBe("clean");
    editor.text = "ab";
    editor.isDirty = true;
    await driver.tick(10);
    expect(driver.status()).toBe("storing");
    await driver.tick(400);
    expect(driver.status()).toBe("stored");
  });

  it("writes the latest edit at once when flushed, and nothing for an unsent draft", async () => {
    const editor = new FakeEditor();
    const store = new FakeStore();
    const driver = new CloudWindowDraftDriver(editor, store, OWNER);
    await driver.tick(0);
    editor.text = "ab";
    editor.isDirty = true;
    await driver.tick(10);
    expect(store.puts).toHaveLength(0);
    await driver.flush();
    expect(store.puts.map((put) => put.draft)).toEqual(["ab"]);
    // An edit no tick has seen yet is written too.
    editor.text = "abc";
    await driver.flush();
    expect(store.puts.map((put) => put.draft)).toEqual(["ab", "abc"]);

    const refused = new FakeStore();
    refused.stored = waiting("unsent");
    const off = new CloudWindowDraftDriver(new FakeEditor(), refused, OWNER);
    await off.tick(0);
    await off.flush();
    expect(refused.puts).toHaveLength(0);
  });

  it("waits for the document to load before it asks for a draft", async () => {
    const editor = new FakeEditor();
    editor.rev = null;
    const store = new FakeStore();
    store.stored = waiting("waiting");
    const driver = new CloudWindowDraftDriver(editor, store, OWNER);
    await driver.tick(0);
    expect(editor.resumed).toHaveLength(0);
    editor.rev = "r1";
    await driver.tick(250);
    expect(editor.resumed.map((draft) => draft.draftId)).toEqual(["old"]);
  });

  it("takes a waiting draft up again and accepts it after the save", async () => {
    const editor = new FakeEditor();
    const store = new FakeStore();
    store.stored = waiting("waiting");
    const driver = new CloudWindowDraftDriver(editor, store, OWNER);
    await driver.tick(0);
    expect(editor.text).toBe("from before");
    editor.isDirty = false;
    editor.rev = "r2";
    await driver.tick(250);
    await driver.tick(500);
    expect(store.accepted).toEqual(["old"]);
  });

  it("does not send a draft over a cloud document that changed since the draft was written", async () => {
    const editor = new FakeEditor();
    editor.rev = "r2";
    editor.text = "edited on another device";
    const store = new FakeStore();
    store.stored = waiting("waiting");
    const driver = new CloudWindowDraftDriver(editor, store, OWNER);
    await driver.tick(0);
    expect(editor.resumed).toHaveLength(0);
    expect(editor.text).toBe("edited on another device");
    expect(editor.isDirty).toBe(false);
    // The draft is kept as unsent, and the driver writes nothing over it.
    expect(store.unsent).toEqual([{ draftId: "old", reason: STALE_DRAFT_REASON }]);
    expect(store.discarded).toBe(0);
    editor.text = "edited here";
    editor.isDirty = true;
    await driver.tick(1000);
    await driver.tick(2000);
    expect(store.puts).toHaveLength(0);
  });

  it("deletes a draft whose edits the server already holds", async () => {
    const editor = new FakeEditor();
    editor.rev = "r2";
    editor.text = "from before";
    const store = new FakeStore();
    store.stored = waiting("waiting");
    const driver = new CloudWindowDraftDriver(editor, store, OWNER);
    await driver.tick(0);
    expect(editor.resumed).toHaveLength(0);
    expect(store.discarded).toBe(1);
    expect(store.unsent).toHaveLength(0);
    expect(driver.status()).toBe("clean");
  });

  it("accepts the draft when the last save lands after the document closed", async () => {
    const editor = new FakeEditor();
    const store = new FakeStore();
    const driver = new CloudWindowDraftDriver(editor, store, OWNER);
    await driver.tick(0);
    editor.text = "ab";
    editor.isDirty = true;
    await driver.tick(10);
    await driver.tick(400);
    expect(store.puts).toHaveLength(1);
    // The document closes here. Its last save is still on its way.
    expect(await driver.settle(500)).toBe(false);
    expect(store.puts).toHaveLength(1);
    editor.isDirty = false;
    editor.rev = "r2";
    expect(await driver.settle(750)).toBe(true);
    expect(store.accepted).toEqual(["d1"]);
  });

  it("deletes the draft and writes nothing more once the person discards the edits", async () => {
    const editor = new FakeEditor();
    const store = new FakeStore();
    const driver = new CloudWindowDraftDriver(editor, store, OWNER);
    const unregister = registerCloudWindowDraftDiscard(editor.kind, editor.documentId, () => driver.discard());
    await driver.tick(0);
    editor.text = "ab";
    editor.isDirty = true;
    await driver.tick(10);
    await driver.tick(400);
    expect(store.puts).toHaveLength(1);

    await discardCloudWindowDraft("jsscript", "other");
    expect(store.discarded).toBe(0);
    await discardCloudWindowDraft(editor.kind, editor.documentId);
    expect(store.discarded).toBe(1);
    editor.text = "abc";
    await driver.tick(2000);
    await driver.flush();
    expect(store.puts).toHaveLength(1);
    expect(await driver.settle(3000)).toBe(true);

    unregister();
    await discardCloudWindowDraft(editor.kind, editor.documentId);
    expect(store.discarded).toBe(1);
  });

  it("leaves an unsent draft in place when the person discards the open edits", async () => {
    const store = new FakeStore();
    store.stored = waiting("unsent");
    const driver = new CloudWindowDraftDriver(new FakeEditor(), store, OWNER);
    await driver.tick(0);
    await driver.discard();
    expect(store.discarded).toBe(0);
  });

  it("never writes over a draft the server refused", async () => {
    const editor = new FakeEditor();
    const store = new FakeStore();
    store.stored = waiting("unsent");
    const driver = new CloudWindowDraftDriver(editor, store, OWNER);
    await driver.tick(0);
    expect(editor.resumed).toHaveLength(0);
    editor.text = "edited";
    editor.isDirty = true;
    await driver.tick(1000);
    await driver.tick(2000);
    expect(store.puts).toHaveLength(0);
  });
});
