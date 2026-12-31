import { type DocumentDelta, type DocumentOperation } from "@nodetool-ai/protocol";
import { isRecord, isString } from "./predicates.js";

// ── JS Script Minimal Code Patch & 3-Way Line Merge ─────────────────────────

export interface CodeRangePatch {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly insertText: string;
}

/**
 * Computes the minimal single-range UTF-16 splice transforming `prevCode` into
 * `nextCode`, without splitting surrogate pairs. Returns `null` when equal.
 */
export function computeMinimalCodeRangePatch(
  prevCode: string,
  nextCode: string
): CodeRangePatch | null {
  if (prevCode === nextCode) {
    return null;
  }
  const minLen = Math.min(prevCode.length, nextCode.length);
  let prefix = 0;
  while (
    prefix < minLen &&
    prevCode.charCodeAt(prefix) === nextCode.charCodeAt(prefix)
  ) {
    prefix += 1;
  }
  if (prefix > 0 && prefix < minLen) {
    const prevUnit = prevCode.charCodeAt(prefix - 1);
    if (prevUnit >= 0xd800 && prevUnit <= 0xdbff) {
      prefix -= 1;
    }
  }
  let prevEnd = prevCode.length;
  let nextEnd = nextCode.length;
  while (
    prevEnd > prefix &&
    nextEnd > prefix &&
    prevCode.charCodeAt(prevEnd - 1) === nextCode.charCodeAt(nextEnd - 1)
  ) {
    prevEnd -= 1;
    nextEnd -= 1;
  }
  if (prevEnd > prefix && prevEnd < prevCode.length) {
    const unit = prevCode.charCodeAt(prevEnd);
    if (unit >= 0xdc00 && unit <= 0xdfff) {
      prevEnd += 1;
      nextEnd += 1;
    }
  }
  return {
    startOffset: prefix,
    endOffset: prevEnd,
    insertText: nextCode.slice(prefix, nextEnd)
  };
}

export function applyCodeRangePatch(code: string, patch: CodeRangePatch): string {
  const start = Math.max(0, Math.min(code.length, patch.startOffset));
  const end = Math.max(start, Math.min(code.length, patch.endOffset));
  return code.slice(0, start) + patch.insertText + code.slice(end);
}

interface LineHunk {
  readonly start: number;
  readonly end: number;
  readonly replacement: readonly string[];
}

function splitLinesPreservingNewlines(text: string): string[] {
  if (text.length === 0) {
    return [];
  }
  const lines: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      lines.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) {
    lines.push(text.slice(start));
  }
  return lines;
}

function computeLineHunk(
  baseLines: readonly string[],
  otherLines: readonly string[]
): LineHunk | null {
  let prefix = 0;
  const minLen = Math.min(baseLines.length, otherLines.length);
  while (prefix < minLen && baseLines[prefix] === otherLines[prefix]) {
    prefix += 1;
  }
  let baseEnd = baseLines.length;
  let otherEnd = otherLines.length;
  while (
    baseEnd > prefix &&
    otherEnd > prefix &&
    baseLines[baseEnd - 1] === otherLines[otherEnd - 1]
  ) {
    baseEnd -= 1;
    otherEnd -= 1;
  }
  if (prefix === baseEnd && prefix === otherEnd) {
    return null;
  }
  return {
    start: prefix,
    end: baseEnd,
    replacement: otherLines.slice(prefix, otherEnd)
  };
}

function computeLineHunks(
  baseLines: readonly string[],
  otherLines: readonly string[]
): LineHunk[] {
  // Fast common prefix/suffix trim before LCS for small changed spans.
  const minLen = Math.min(baseLines.length, otherLines.length);
  let prefix = 0;
  while (prefix < minLen && baseLines[prefix] === otherLines[prefix]) {
    prefix += 1;
  }
  let baseEnd = baseLines.length;
  let otherEnd = otherLines.length;
  while (
    baseEnd > prefix &&
    otherEnd > prefix &&
    baseLines[baseEnd - 1] === otherLines[otherEnd - 1]
  ) {
    baseEnd -= 1;
    otherEnd -= 1;
  }
  if (prefix === baseEnd && prefix === otherEnd) {
    return [];
  }
  const bLen = baseEnd - prefix;
  const oLen = otherEnd - prefix;
  // Cap DP size for huge diffs; fall back to single coarse hunk.
  if (bLen * oLen > 40_000) {
    const single = computeLineHunk(baseLines, otherLines);
    return single ? [single] : [];
  }
  const dp: Uint32Array[] = Array.from(
    { length: bLen + 1 },
    () => new Uint32Array(oLen + 1)
  );
  for (let i = bLen - 1; i >= 0; i -= 1) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    const bLine = baseLines[prefix + i]!;
    for (let j = oLen - 1; j >= 0; j -= 1) {
      if (bLine === otherLines[prefix + j]!) {
        row[j] = nextRow[j + 1]! + 1;
      } else {
        const down = nextRow[j]!;
        const right = row[j + 1]!;
        row[j] = down >= right ? down : right;
      }
    }
  }
  const hunks: LineHunk[] = [];
  let i = 0;
  let j = 0;
  let hunkStart: number | null = null;
  let hunkRepStart = 0;
  while (i < bLen || j < oLen) {
    if (
      i < bLen &&
      j < oLen &&
      baseLines[prefix + i] === otherLines[prefix + j]
    ) {
      if (hunkStart !== null) {
        hunks.push({
          start: prefix + hunkStart,
          end: prefix + i,
          replacement: otherLines.slice(prefix + hunkRepStart, prefix + j)
        });
        hunkStart = null;
      }
      i += 1;
      j += 1;
    } else {
      if (hunkStart === null) {
        hunkStart = i;
        hunkRepStart = j;
      }
      if (i < bLen && (j >= oLen || dp[i + 1]![j]! >= dp[i]![j + 1]!)) {
        i += 1;
      } else {
        j += 1;
      }
    }
  }
  if (hunkStart !== null) {
    hunks.push({
      start: prefix + hunkStart,
      end: prefix + i,
      replacement: otherLines.slice(prefix + hunkRepStart, prefix + j)
    });
  }
  return hunks;
}

/**
 * 3-way line-based merge for JS script source edits.
 * Returns `{ ok: true, merged }` for disjoint changes and `{ ok: false }` when
 * remote and local modified overlapping lines.
 */
export function mergeCodeThreeWay(
  baseCode: string,
  localCode: string,
  remoteCode: string
): { readonly ok: true; readonly merged: string } | { readonly ok: false } {
  if (remoteCode === baseCode || localCode === remoteCode) {
    return { ok: true, merged: localCode };
  }
  if (localCode === baseCode) {
    return { ok: true, merged: remoteCode };
  }
  const baseLines = splitLinesPreservingNewlines(baseCode);
  const localLines = splitLinesPreservingNewlines(localCode);
  const remoteLines = splitLinesPreservingNewlines(remoteCode);
  const localHunks = computeLineHunks(baseLines, localLines);
  const remoteHunks = computeLineHunks(baseLines, remoteLines);

  const merged: string[] = [];
  let cursor = 0;
  let li = 0;
  let ri = 0;
  while (li < localHunks.length || ri < remoteHunks.length) {
    const lh = localHunks[li];
    const rh = remoteHunks[ri];
    if (lh && rh) {
      const disjointLocalFirst =
        lh.end < rh.start || (lh.end === rh.start && lh.start < rh.start);
      const disjointRemoteFirst =
        rh.end < lh.start || (rh.end === lh.start && rh.start < lh.start);
      if (disjointLocalFirst) {
        merged.push(...baseLines.slice(cursor, lh.start), ...lh.replacement);
        cursor = lh.end;
        li += 1;
        continue;
      }
      if (disjointRemoteFirst) {
        merged.push(...baseLines.slice(cursor, rh.start), ...rh.replacement);
        cursor = rh.end;
        ri += 1;
        continue;
      }
      // Same span & identical replacement is not a conflict.
      if (
        lh.start === rh.start &&
        lh.end === rh.end &&
        lh.replacement.length === rh.replacement.length &&
        lh.replacement.every((line, idx) => line === rh.replacement[idx])
      ) {
        merged.push(...baseLines.slice(cursor, lh.start), ...lh.replacement);
        cursor = lh.end;
        li += 1;
        ri += 1;
        continue;
      }
      return { ok: false };
    }
    const only = lh ?? rh!;
    merged.push(...baseLines.slice(cursor, only.start), ...only.replacement);
    cursor = only.end;
    if (lh) li += 1;
    else ri += 1;
  }
  merged.push(...baseLines.slice(cursor));
  return { ok: true, merged: merged.join("") };
}

function computeJsScriptArrayOrderAfterOp(
  doc: Record<string, unknown>,
  field: "inputs" | "outputs" | "tests",
  items: readonly { op: string; item: Record<string, unknown>; index?: number; removeName?: string }[]
): string[] | undefined {
  const rawArr = Array.isArray(doc[field]) ? doc[field].filter(isRecord) : [];
  const names: string[] = [];
  for (const entry of rawArr) {
    if (isString(entry["name"])) {
      names.push(entry["name"]);
    }
  }
  for (const change of items) {
    if (change.op === "remove" && isString(change.removeName)) {
      const idx = names.indexOf(change.removeName);
      if (idx !== -1) names.splice(idx, 1);
    } else if (change.op === "upsert" && isString(change.item["name"])) {
      const name = change.item["name"];
      const existing = names.indexOf(name);
      if (typeof change.index === "number" && Number.isInteger(change.index) && change.index >= 0) {
        if (existing !== -1) names.splice(existing, 1);
        const clamped = Math.min(change.index, names.length);
        names.splice(clamped, 0, name);
      } else if (existing === -1) {
        names.push(name);
      }
    }
  }
  return names;
}

export function jsScriptOpsHaveOrderChanges(
  ops: readonly DocumentOperation[]
): boolean {
  return ops.some(
    (op) =>
      op.op === "upsertInputPort" ||
      op.op === "upsertOutputPort" ||
      op.op === "upsertTestCase" ||
      op.op === "replaceJsScript"
  );
}

export function enrichJsScriptDeltaWithOrder(
  baseDoc: Record<string, unknown>,
  ops: readonly DocumentOperation[],
  delta: DocumentDelta
): DocumentDelta {
  if (delta.kind !== "jsscript") {
    return delta;
  }
  const d = delta as unknown as Record<string, unknown>;
  let nextDelta: Record<string, unknown> = d;
  const fields = ["inputs", "outputs", "tests"] as const;
  for (const field of fields) {
    const existingField = isRecord(d[field]) ? d[field] : null;
    if (existingField && Array.isArray(existingField["order"])) {
      continue;
    }
    const changes: Array<{
      op: string;
      item: Record<string, unknown>;
      index?: number;
      removeName?: string;
    }> = [];
    let replacedOrder: string[] | undefined;
    for (const op of ops) {
      const rec = op as Record<string, unknown>;
      if (op.op === "replaceJsScript" && isRecord(rec["document"])) {
        const repDoc = rec["document"];
        const repArr = Array.isArray(repDoc[field])
          ? repDoc[field].filter(isRecord)
          : [];
        replacedOrder = repArr
          .map((item) => item["name"])
          .filter(isString);
        changes.length = 0;
        continue;
      }
      const opIndex = typeof rec["index"] === "number" ? rec["index"] : undefined;
      if (field === "inputs" && op.op === "removeInputPort" && isString(rec["name"])) {
        changes.push({ op: "remove", item: {}, removeName: rec["name"] });
      } else if (field === "inputs" && op.op === "upsertInputPort" && isRecord(rec["port"])) {
        changes.push({ op: "upsert", item: rec["port"], index: opIndex });
      } else if (field === "outputs" && op.op === "removeOutputPort" && isString(rec["name"])) {
        changes.push({ op: "remove", item: {}, removeName: rec["name"] });
      } else if (field === "outputs" && op.op === "upsertOutputPort" && isRecord(rec["port"])) {
        changes.push({ op: "upsert", item: rec["port"], index: opIndex });
      } else if (field === "tests" && op.op === "removeTestCase" && isString(rec["name"])) {
        changes.push({ op: "remove", item: {}, removeName: rec["name"] });
      } else if (field === "tests" && op.op === "upsertTestCase" && isRecord(rec["test"])) {
        changes.push({ op: "upsert", item: rec["test"], index: opIndex });
      }
    }
    if (changes.length === 0 && replacedOrder === undefined) {
      continue;
    }
    const order =
      replacedOrder ??
      computeJsScriptArrayOrderAfterOp(baseDoc, field, changes);
    if (!order) {
      continue;
    }
    if (nextDelta === d) {
      nextDelta = { ...d };
    }
    nextDelta[field] = {
      ...(existingField ?? {}),
      order
    };
  }
  return nextDelta as DocumentDelta;
}

// ── Core Result & Delta Diff Helpers ────────────────────────────────────────

