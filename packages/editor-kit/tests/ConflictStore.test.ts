import { expect, it, vi } from "vitest";
import { conflictActionId, createConflictStore } from "../src/ConflictStore.js";
import type { MergeConflict } from "../src/documentMerge.js";

function offer(kind: string, value: string): MergeConflict {
  return {
    unit: { kind, id: "shared", label: kind },
    reason: "edited",
    external: value
  };
}

it("keeps a newer offer that arrives while accepting the previous value", () => {
  const store = createConflictStore();
  const current = offer("input", "first");
  const newer = offer("input", "next");
  const other = offer("output", "unrelated");
  const next = { onAccept: vi.fn(), onDiscard: vi.fn() };
  const target = { actionId: conflictActionId(current.unit) };
  store.getState().addConflicts("doc", [current, other], {
    onAccept: () => store.getState().addConflicts("doc", [newer], next),
    onDiscard: vi.fn()
  });
  store.getState().accept("doc", target);
  expect(store.getState().byKey.doc.conflicts).toEqual([newer, other]);
  store.getState().accept("doc", target);
  expect(next.onAccept).toHaveBeenCalledExactlyOnceWith("shared", newer);
  expect(store.getState().byKey.doc.conflicts).toEqual([other]);
});
