/**
 * Publishes the writes of other processes on a local SQLite folder (D14,
 * section 7.5 of docs/plans/native-apps/host-interface-native.md). A poll of
 * `PRAGMA data_version` on its own connection sees a commit of another
 * connection. Then it reads the new `change_log` rows and publishes each on
 * the change bus, except a row this server has published already.
 */
import Database from "better-sqlite3";
import { createLogger } from "@nodetool-ai/config";
import type { ResourceBusSignal, ResourceChange, ResourceChangeBus } from "./resource-change-bus.js";

const log = createLogger("nodetool.websocket.change-log-reader");

/** The bus's `resource_type` of each `change_log` kind. */
const RESOURCE_TYPES: Record<string, string> = {
  asset: "asset",
  workflow: "workflow",
  job: "job",
  thread: "thread",
  message: "message",
  script: "script",
  storyboard: "storyboard",
  image_document: "imagedocument",
  timeline: "timelinesequence",
  project: "project"
};

/** How many published changes the reader remembers to skip their log rows. */
const REMEMBERED = 4096;

interface LogRow {
  seq: number;
  kind: string;
  row_id: string;
  event: string;
  updated_at: string | null;
  schema_version: number | null;
  owner_user_id: string | null;
  project_id: string | null;
  shared_with_json: string | null;
  writer_instance: string | null;
  ops_json: string | null;
}

const keyOf = (type: string, id: unknown, event: string, updatedAt: unknown): string =>
  `${type}\u0000${String(id)}\u0000${event}\u0000${typeof updatedAt === "string" ? updatedAt : ""}`;

const parseArray = (text: string | null): unknown[] | undefined => {
  if (!text) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

export interface ChangeLogReaderOptions {
  dbPath: string;
  bus: ResourceChangeBus;
  intervalMs?: number;
  /** Runs for every new row, owned or not: drop cached state of the row. */
  invalidate?: (change: { resourceType: string; id: string }) => void;
}

export class ChangeLogReader {
  private readonly db: Database.Database;
  private readonly published = new Set<string>();
  private readonly unsubscribe: () => void;
  private timer: NodeJS.Timeout | null = null;
  private dataVersion: number;
  private lastSeq: number;

  constructor(private readonly options: ChangeLogReaderOptions) {
    this.db = new Database(options.dbPath, { readonly: true, fileMustExist: true });
    this.dataVersion = this.readDataVersion();
    // The log before the start is history: the caches are empty.
    const { seq } = this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM change_log").get() as { seq: number };
    this.lastSeq = seq;
    this.unsubscribe = options.bus.subscribe((signal) => this.remember(signal));
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.poll(), this.options.intervalMs ?? 250);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.unsubscribe();
    this.db.close();
  }

  /** Reads and publishes the rows since the last poll. Returns how many it read. */
  poll(): number {
    const version = this.readDataVersion();
    if (version === this.dataVersion) return 0;
    this.dataVersion = version;
    let rows: LogRow[];
    try {
      rows = this.db
        .prepare("SELECT * FROM change_log WHERE seq > ? ORDER BY seq")
        .all(this.lastSeq) as LogRow[];
    } catch (error) {
      log.warn("change_log read failed", { error: String(error) });
      return 0;
    }
    for (const row of rows) {
      this.lastSeq = row.seq;
      this.publish(row);
    }
    return rows.length;
  }

  private readDataVersion(): number {
    return this.db.pragma("data_version", { simple: true }) as number;
  }

  private remember(signal: ResourceBusSignal): void {
    if (!("resource_type" in signal)) return;
    const key = keyOf(signal.resource_type, signal.resource["id"], signal.event, signal.resource["updated_at"]);
    if (this.published.has(key)) return;
    this.published.add(key);
    if (this.published.size > REMEMBERED) {
      const oldest = this.published.values().next().value;
      if (oldest !== undefined) this.published.delete(oldest);
    }
  }

  private publish(row: LogRow): void {
    const resourceType = RESOURCE_TYPES[row.kind];
    if (!resourceType) return;
    if (row.event !== "created" && row.event !== "updated" && row.event !== "deleted") return;
    this.options.invalidate?.({ resourceType, id: row.row_id });
    // An ownerless change would reach every connection.
    if (!row.owner_user_id) return;
    if (this.published.has(keyOf(resourceType, row.row_id, row.event, row.updated_at))) return;
    const resource: Record<string, unknown> = { id: row.row_id };
    if (row.project_id) resource["project_id"] = row.project_id;
    if (row.updated_at) resource["updated_at"] = row.updated_at;
    const change: ResourceChange = {
      resource_type: resourceType,
      event: row.event,
      resource,
      owner_user_id: row.owner_user_id
    };
    const sharedWith = parseArray(row.shared_with_json)?.filter((u): u is string => typeof u === "string");
    if (sharedWith?.length) change.shared_with = sharedWith;
    const ops = parseArray(row.ops_json);
    if (ops?.length) change.ops = ops;
    if (row.writer_instance) change.writer_instance = row.writer_instance;
    if (typeof row.schema_version === "number") change.schema_version = row.schema_version;
    this.options.bus.publish(change);
  }
}
