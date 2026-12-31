import { describe, it, expect } from "vitest";
/**
 * Exhaustive pin of the per-unit decision table in `mergeByUnits`: every
 * combination of base, draft and server for two units, each absent or holding
 * one of three values, under a write that touches every unit, a write the
 * adapter cannot attribute, and a write with no ops.
 */
import {
  mergeByUnits,
  structuralEqual,
  type DocumentMergeAdapter
} from "../src/documentMerge.js";
import type { DocumentOp } from "@nodetool-ai/protocol";

type Slot = string | undefined;
interface Doc {
  items: { id: string; v: string }[];
}

const IDS = ["x", "y"];
const VALUES: Slot[] = [undefined, "A", "B", "C"];

const adapter: DocumentMergeAdapter<Doc> = {
  collections: [
    {
      kind: "unit",
      read: (doc) => doc.items,
      write: (doc, units) => ({ ...doc, items: units as Doc["items"] }),
      unitId: (unit) => (unit as { id: string }).id,
      unitLabel: (unit) => (unit as { id: string }).id
    }
  ]
};
const touchAll: DocumentMergeAdapter<Doc> = {
  ...adapter,
  unitsTouchedByOp: () => [{ kind: "unit" }]
};

const doc = (slots: Slot[]): Doc => ({
  items: IDS.flatMap((id, i) =>
    slots[i] === undefined ? [] : [{ id, v: slots[i] as string }]
  )
});
const byId = (d: Doc): Record<string, string> =>
  Object.fromEntries(d.items.map((u) => [u.id, u.v]));

function triples(): Slot[][][] {
  const pairs = VALUES.flatMap((a) => VALUES.map((b) => [a, b]));
  return pairs.flatMap((b) => pairs.flatMap((d) => pairs.map((s) => [b, d, s])));
}

function expectedUnit(b: Slot, d: Slot, s: Slot) {
  if (d === s) return { value: d, conflict: null, nextBase: s };
  if (d === b) return { value: s, conflict: null, nextBase: s };
  if (s === b) return { value: d, conflict: null, nextBase: s };
  const reason = d === undefined || s === undefined ? "deleted" : "edited";
  return { value: d, conflict: reason, nextBase: s === undefined ? undefined : (b ?? s) };
}

describe("mergeByUnits decision table", () => {
  it.each([
    ["a write touching every unit", touchAll, [{ tool: "t" }]],
    ["an unattributed write", adapter, [{ tool: "unknown" }]]
  ] as const)("resolves every base/draft/server combination under %s", (_n, ad, ops) => {
    let checked = 0;
    for (const [b, d, s] of triples()) {
      const r = mergeByUnits(doc(b), doc(d), doc(s), ad, {
        ops: ops as unknown as DocumentOp[]
      });
      const expected = IDS.map((_id, i) => expectedUnit(b[i], d[i], s[i]));
      const merged = byId(r.doc);
      const nextBase = byId(r.nextBase);
      IDS.forEach((id, i) => {
        expect({ id, value: merged[id], b, d, s }).toEqual({
          id,
          value: expected[i].value,
          b,
          d,
          s
        });
        expect(nextBase[id]).toBe(expected[i].nextBase);
      });
      const reasons = r.conflicts.map((c) => `${c.unit.id}:${c.reason}`).sort();
      const wanted = IDS.flatMap((id, i) =>
        expected[i].conflict ? [`${id}:${expected[i].conflict}`] : []
      ).sort();
      expect(reasons).toEqual(wanted);
      checked += 1;
    }
    expect(checked).toBe(VALUES.length ** 6);
  });

  it("keeps the draft and lists one replaced conflict when the write has no ops", () => {
    for (const [b, d, s] of triples()) {
      const r = mergeByUnits(doc(b), doc(d), doc(s), adapter);
      expect(r.doc).toEqual(doc(d));
      expect(r.nextBase).toEqual(doc(b));
      expect(r.conflicts.map((c) => c.reason)).toEqual(["replaced"]);
    }
  });
});

describe("structuralEqual boundaries", () => {
  it.each([
    [{ a: 1 }, { a: 1 }, true],
    [[], {}, false],
    [[1, 2], [2, 1], false],
    [{ a: undefined }, {}, false],
    [{ a: undefined }, { b: undefined }, false],
    [null, {}, false],
    [null, null, true],
    [NaN, NaN, false],
    [{ a: { b: [1, { c: 2 }] } }, { a: { b: [1, { c: 2 }] } }, true],
    [{ a: { b: [1, { c: 2 }] } }, { a: { b: [1, { c: 3 }] } }, false]
  ])("structuralEqual(%j, %j) is %s", (a, b, expected) => {
    expect(structuralEqual(a, b)).toBe(expected);
  });
});
