import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";

import { changeJournal, emptyJournal } from "../../plugins/pi-roam-shared/history.ts";

function step(state, actor, kind, document) {
  const result = changeJournal(state, actor, state.revision, { kind, document });
  expect(result.ok).toBe(true);
  return result.journal;
}

describe("Pi Roam document history", () => {
  it("only lets the author of the current step undo or redo it", () => {
    const first = step(emptyJournal(""), "alice", "edit", "A");
    const second = step(first, "bob", "edit", "AB");
    expect(changeJournal(second, "alice", 2, { kind: "undo" })).toEqual({ ok: false, reason: "changed" });
    const undone = step(second, "bob", "undo");
    expect(undone).toMatchObject({ revision: 3, document: "A" });
    expect(changeJournal(undone, "alice", 3, { kind: "redo" })).toEqual({ ok: false, reason: "changed" });
    const empty = step(undone, "alice", "undo");
    expect(empty.document).toBe("");
    const restored = step(step(empty, "alice", "redo"), "bob", "redo");
    expect(restored).toMatchObject({ revision: 6, document: "AB", redo: [] });
    expect(second).toMatchObject({ revision: 2, document: "AB", redo: [] });
  });

  it("uses a monotonic revision, including when a previous document is restored", () => {
    const before = emptyJournal({ nodes: [] });
    const withNode = step(before, "alice", "edit", { nodes: ["a"] });
    const undone = step(withNode, "alice", "undo");
    for (const action of [{ kind: "edit", document: { nodes: ["b"] } }, { kind: "undo" }, { kind: "redo" }]) {
      expect(changeJournal(undone, "alice", before.revision, action)).toEqual({ ok: false, reason: "changed" });
    }
    const same = step(undone, "bob", "edit", { nodes: [] });
    expect(same).toEqual(undone);
    expect(step(same, "alice", "redo").document).toEqual({ nodes: ["a"] });
    const branch = step(same, "bob", "edit", { nodes: ["b"] });
    expect(changeJournal(branch, "alice", branch.revision, { kind: "redo" }))
      .toEqual({ ok: false, reason: "changed" });
  });

  it("keeps a contiguous recent history under the step limit", () => {
    let journal = emptyJournal(0);
    for (let n = 1; n <= 80; n++) {
      journal = step(journal, "alice", "edit", n);
    }
    expect(journal.undo).toHaveLength(64);
    while (journal.undo.length > 0) {
      journal = step(journal, "alice", "undo");
    }
    expect(journal.document).toBe(16);
    expect(journal.redo).toHaveLength(64);
  });

  it("bounds multibyte snapshots and discards the oldest steps first", () => {
    const text = "é".repeat(220_000);
    let journal = emptyJournal({ text, id: 0 });
    for (let id = 1; id <= 6; id++) {
      journal = step(journal, "alice", "edit", { text, id });
    }
    expect(journal.undo.map((entry) => entry.document.id)).toEqual([3, 4, 5]);
    expect(Buffer.byteLength(JSON.stringify(journal))).toBeLessThan(2 * 1024 * 1024);
    expect(changeJournal(journal, "alice", 6, { kind: "edit", document: { text: text + text, id: 7 } }))
      .toEqual({ ok: false, reason: "tooLarge" });
    expect(step(journal, "alice", "undo").document.id).toBe(5);
  });
});
