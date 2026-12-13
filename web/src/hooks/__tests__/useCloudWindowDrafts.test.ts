/**
 * In the cloud window the drafts hook reports the open document's
 * synchronization status, and removes it when the document closes.
 */
import { describe, expect, it, jest } from "@jest/globals";
import { renderHook, waitFor } from "@testing-library/react";

import { discardCloudWindowDraft, type DraftableEditor } from "../../lib/cloud/cloudWindowDrafts";
import { flushCloudWindow } from "../../lib/cloud/cloudWindowClosing";
import { useCloudSyncStatusStore } from "../../stores/CloudSyncStatusStore";
import { useCloudWindowDrafts } from "../useCloudWindowDrafts";

jest.mock("../../lib/cloud/cloudWindow", () => ({
  CLOUD_WINDOW: { server: "https://cloud.example", account: "u1" }
}));

jest.mock("../../lib/cloud/localDraftStore", () => ({
  desktopCloudLocalDraftsClient: () => ({}),
  serverKeyOf: async () => "k",
  LocalDraftStore: class {
    async load() {
      return { draft: null };
    }
    async put(_key: unknown, _base: unknown, draft: string) {
      mockPuts.push(draft);
      return draft === "unwritable edit" ? null : "d1";
    }
    async accept(key: { documentId: string }, draftId: string) {
      mockAccepted.push(`${key.documentId}:${draftId}`);
      return "deleted";
    }
    async markUnsent() {
      return true;
    }
    async discard() {
      mockDiscards.count += 1;
      return true;
    }
  }
}));

const mockPuts: string[] = [];
const mockAccepted: string[] = [];
const mockDiscards = { count: 0 };

const editor = {
  dirty: false,
  text: "a",
  rev: "r1",
  make(documentId: string): DraftableEditor {
    return {
      kind: "jsscript",
      documentId,
      revision: () => editor.rev,
      dirty: () => editor.dirty,
      content: () => editor.text,
      document: () => editor.text,
      resume: () => false
    };
  }
};
const makeEditor = (id: string): DraftableEditor => editor.make(id);
const subscribe = (): (() => void) => () => undefined;

describe("useCloudWindowDrafts", () => {
  it("reports the document's status while it is open", async () => {
    const { unmount } = renderHook(() => useCloudWindowDrafts("j1", makeEditor, subscribe));
    await waitFor(() => expect(useCloudSyncStatusStore.getState().statuses["jsscript:j1"]).toBe("savedToCloud"));

    editor.text = "ab";
    editor.dirty = true;
    await waitFor(() => expect(useCloudSyncStatusStore.getState().statuses["jsscript:j1"]).toBe("changesWaiting"));

    unmount();
    expect(useCloudSyncStatusStore.getState().statuses["jsscript:j1"]).toBeUndefined();
  });

  it("writes the open document's latest edit when the window closes", async () => {
    editor.text = "a";
    editor.dirty = false;
    mockPuts.length = 0;
    const { unmount } = renderHook(() => useCloudWindowDrafts("j2", makeEditor, subscribe));
    await waitFor(() => expect(useCloudSyncStatusStore.getState().statuses["jsscript:j2"]).toBe("savedToCloud"));
    editor.text = "closing edit";
    editor.dirty = true;
    await flushCloudWindow();
    expect(mockPuts).toContain("closing edit");
    unmount();
  });

  it("reports a refused draft write to the desktop shutdown flush", async () => {
    editor.text = "a";
    editor.dirty = false;
    const { unmount } = renderHook(() => useCloudWindowDrafts("failed", makeEditor, subscribe));
    await waitFor(() => expect(useCloudSyncStatusStore.getState().statuses["jsscript:failed"]).toBe("savedToCloud"));
    editor.text = "unwritable edit";
    editor.dirty = true;
    await expect(flushCloudWindow()).resolves.toBe(false);
    expect(mockPuts).toContain("unwritable edit");
    editor.text = "retry edit";
    await expect(flushCloudWindow()).resolves.toBe(true);
    editor.dirty = false;
    unmount();
  });

  it("accepts the draft when the last save lands after the document closed", async () => {
    editor.text = "a";
    editor.dirty = false;
    editor.rev = "r1";
    mockAccepted.length = 0;
    const { unmount } = renderHook(() => useCloudWindowDrafts("j3", makeEditor, subscribe));
    await waitFor(() => expect(useCloudSyncStatusStore.getState().statuses["jsscript:j3"]).toBe("savedToCloud"));
    editor.text = "last edit";
    editor.dirty = true;
    await flushCloudWindow();
    unmount();
    // An earlier test's closed document may still be followed: only j3 counts.
    const accepted = (): string[] => mockAccepted.filter((entry) => entry.startsWith("j3:"));
    expect(accepted()).toEqual([]);
    editor.dirty = false;
    editor.rev = "r2";
    await waitFor(() => expect(accepted()).toEqual(["j3:d1"]));
  });

  it("deletes the stored draft when the person discards the closed document's edits", async () => {
    editor.text = "a";
    editor.dirty = false;
    editor.rev = "r1";
    mockDiscards.count = 0;
    mockPuts.length = 0;
    const { unmount } = renderHook(() => useCloudWindowDrafts("j4", makeEditor, subscribe));
    await waitFor(() => expect(useCloudSyncStatusStore.getState().statuses["jsscript:j4"]).toBe("savedToCloud"));
    editor.text = "thrown away";
    editor.dirty = true;
    await flushCloudWindow();
    unmount();
    await discardCloudWindowDraft("jsscript", "j4");
    expect(mockDiscards.count).toBe(1);
    editor.dirty = false;
  });
});
