/**
 * The generic row operations of the daemon (sidecar.md 4.2, daemon.md 7.2)
 * for the four generation kinds: filtered and ordered lists, put, patch and
 * batch. A write travels as the request payload, so the daemon keeps the key
 * order of its JSON columns.
 */
import { isRecord } from "@nodetool-ai/protocol";
import type { WriteRefusal } from "@nodetool-ai/runtime-core";

import { codeOf, payloadRow, type DaemonCall, type Row } from "./wire.js";

export type RowKind = "prediction" | "generation_attempt" | "generation_output" | "generation_attachment";

/** One filter of `rows.list`. The filters of one list join with AND. */
export interface Filter {
  column: string;
  op: "=" | "in" | "<" | ">" | "is null";
  value?: unknown;
}

export interface OrderKey {
  column: string;
  direction?: "asc" | "desc";
}

export const eq = (column: string, value: unknown): Filter => ({ column, op: "=", value });
export const oneOf = (column: string, values: readonly unknown[]): Filter => ({ column, op: "in", value: [...values] });
export const isNull = (column: string): Filter => ({ column, op: "is null" });
export const before = (column: string, value: unknown): Filter => ({ column, op: "<", value });
export const after = (column: string, value: unknown): Filter => ({ column, op: ">", value });

/**
 * `column <= value` for a text column. The filters have no `<=`, and SQLite
 * compares text byte by byte, a prefix first. So the least string after
 * `value` is `value` followed by U+0000, and `< ` that string is `<= value`.
 */
export const atOrBefore = (column: string, value: string): Filter => ({ column, op: "<", value: `${value}\u0000` });

/** The largest page `rows.list` answers. */
const MAX_PAGE = 1000;

/** What a page visitor does with a row. */
export type Visit = "take" | "skip" | "stop";

/** One operation of `rows.batch`. */
export type BatchOp =
  | { op: "put"; kind: RowKind; row: Row }
  | { op: "patch"; kind: RowKind; id: string; expect?: Row; set: Row }
  | { op: "check"; kind: RowKind; id: string; expect: Row };

export interface GenericRows {
  /**
   * The first row that the filters match, or null. With `columns`, the row
   * holds its id and those columns only.
   */
  first(kind: RowKind, where: Filter[], columns?: readonly string[]): Promise<Row | null>;
  /** One cursor-paged list of rows matching `where`, ordered by `order`. */
  page(
    kind: RowKind,
    where: Filter[],
    order: OrderKey[],
    limit: number,
    cursor?: string | null,
    columns?: readonly string[]
  ): Promise<{ rows: Row[]; next: string | null }>;
  /**
   * Pages through the rows in `order` and keeps the ones `visit` takes, until
   * `limit` rows are kept, `visit` stops or the rows end.
   */
  collect(kind: RowKind, where: Filter[], order: OrderKey[], visit: (row: Row) => Visit, limit?: number): Promise<Row[]>;
  put(kind: RowKind, row: Row): Promise<Row>;
  patch(kind: RowKind, id: string, set: Row, expect?: Row): Promise<Row>;
  /** Runs the operations in one transaction and answers one row for each. */
  batch(ops: BatchOp[]): Promise<Row[]>;
}

export function genericRows(call: DaemonCall): GenericRows {
  const page = async (
    kind: RowKind,
    where: Filter[],
    order: OrderKey[],
    limit: number,
    cursor: string | null,
    columns?: readonly string[]
  ): Promise<{ rows: Row[]; next: string | null }> => {
    const params: Row = { kind, where, limit };
    if (order.length > 0) params.order = order;
    if (cursor) params.cursor = cursor;
    if (columns) params.columns = columns;
    const body = payloadRow(await call("rows.list", params));
    const rows = body && Array.isArray(body.rows) ? body.rows.filter(isRecord) : [];
    const next = body && typeof body.next === "string" && body.next ? body.next : null;
    return { rows, next };
  };
  const written = (row: Row | null, method: string): Row => {
    if (!row) throw new Error(`${method} answered no row`);
    return row;
  };
  return {
    async first(kind, where, columns) {
      return (await page(kind, where, [], 1, null, columns)).rows[0] ?? null;
    },
    async page(kind, where, order, limit, cursor = null, columns) {
      return page(kind, where, order, limit, cursor, columns);
    },
    async collect(kind, where, order, visit, limit = Number.POSITIVE_INFINITY) {
      const kept: Row[] = [];
      let cursor: string | null = null;
      do {
        const wanted = Number.isFinite(limit) ? Math.min(MAX_PAGE, Math.max(1, limit - kept.length)) : MAX_PAGE;
        const current: { rows: Row[]; next: string | null } = await page(kind, where, order, wanted, cursor);
        for (const row of current.rows) {
          const verdict = visit(row);
          if (verdict === "stop") return kept;
          if (verdict === "take") kept.push(row);
          if (kept.length >= limit) return kept;
        }
        cursor = current.next;
      } while (cursor);
      return kept;
    },
    async put(kind, row) {
      return written(payloadRow(await call("rows.put", {}, { kind, row })), "rows.put");
    },
    async patch(kind, id, set, expect) {
      const body: Row = { kind, id, set };
      if (expect && Object.keys(expect).length > 0) body.expect = expect;
      return written(payloadRow(await call("rows.patch", {}, body)), "rows.patch");
    },
    async batch(ops) {
      const body = payloadRow(await call("rows.batch", {}, { ops }));
      return body && Array.isArray(body.rows) ? body.rows.filter(isRecord) : [];
    }
  };
}

/**
 * Resolves to `{ok: true, value}`, or to the refusal when the daemon answers
 * `conflict` or `not_found`. Other errors reject.
 */
export async function refusable<T>(write: () => Promise<T>): Promise<{ ok: true; value: T } | WriteRefusal> {
  try {
    return { ok: true, value: await write() };
  } catch (error) {
    const code = codeOf(error);
    if (code === "conflict" || code === "not_found") return { ok: false, error: code };
    throw error;
  }
}

export function refused(error: WriteRefusal["error"]): WriteRefusal {
  return { ok: false, error };
}

/** The values of `columns` in `row`, as an `expect` of `rows.patch`. Absent is null. */
export function expectOf(row: Row, columns: readonly string[]): Row {
  const expect: Row = {};
  for (const column of columns) expect[column] = row[column] ?? null;
  return expect;
}
