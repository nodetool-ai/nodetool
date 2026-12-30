import type { DocumentOp } from "@nodetool-ai/protocol";
import type { JsScriptDocument } from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import {
  mergeByUnits,
  type DocumentMergeAdapter,
  type MergeConflict,
  type MergeResult
} from "@nodetool-ai/editor-kit/documentMerge";
import { isRecord, isString } from "@nodetool-ai/editor-kit/predicates";

/** Script name lives on the row. The remaining fields live in the document. */
export type JsScriptMergeDoc = JsScriptDocument & { name: string };

const METADATA = [
  "name",
  "description",
  "secrets",
  "timeoutSeconds",
  "palette"
] as const;
const FIELDS = ["code", ...METADATA] as const;
const COLLECTIONS = [
  { kind: "input", field: "inputs" },
  { kind: "output", field: "outputs" },
  { kind: "test", field: "tests" }
] as const;

const byName = (unit: unknown): string =>
  isRecord(unit) && isString(unit.name) ? unit.name : "";

// The engine only moves values between the same fields of the three
// documents. Local ports may still have blank names while the user types.
export const jsScriptMergeAdapter: DocumentMergeAdapter<JsScriptMergeDoc> = {
  collections: COLLECTIONS.map(({ kind, field }) => ({
    kind,
    read: (doc) => doc[field],
    write: (doc, units) => ({ ...doc, [field]: units }),
    unitId: byName,
    unitLabel: (unit) => `${kind} ${byName(unit)}`
  })),
  scalars: FIELDS.map((name) => ({
    name,
    read: (doc) => doc[name],
    write: (doc, value) => ({ ...doc, [name]: value })
  })),
  unitsTouchedByOp(op) {
    switch (op.tool) {
      case "set_ports":
        return [{ kind: "input" }, { kind: "output" }];
      case "set_tests":
        return [{ kind: "test" }];
      case "set_code":
        return [{ kind: "field", unitId: "code" }];
      case "set_meta":
        return METADATA.map((unitId) => ({ kind: "field", unitId }));
      default:
        return [];
    }
  }
};

export function mergeJsScriptDocuments(
  base: JsScriptMergeDoc,
  draft: JsScriptMergeDoc,
  server: JsScriptMergeDoc,
  ops?: DocumentOp[]
): MergeResult<JsScriptMergeDoc> {
  return mergeByUnits(base, draft, server, jsScriptMergeAdapter, { ops });
}

/** Apply just the offered field, named port or test from the validated row. */
export function acceptJsScriptConflict(
  draft: JsScriptMergeDoc,
  server: JsScriptMergeDoc,
  conflict: MergeConflict
): JsScriptMergeDoc {
  if (conflict.reason === "replaced") {
    return server;
  }
  const { kind, id } = conflict.unit;
  if (kind === "field") {
    const field = FIELDS.find((name) => name === id);
    return field ? { ...draft, [field]: server[field] } : draft;
  }
  const collection = COLLECTIONS.find((entry) => entry.kind === kind);
  if (!collection) {
    return draft;
  }
  const { field } = collection;
  const items = draft[field];
  const incoming = server[field].find((item) => item.name === id);
  const updated = !incoming
    ? items.filter((item) => item.name !== id)
    : items.some((item) => item.name === id)
      ? items.map((item) => (item.name === id ? incoming : item))
      : [...items, incoming];
  return { ...draft, [field]: updated };
}
