/**
 * The version-history tools of workflows, JS scripts, sketches and timelines:
 * the `list_*_versions` schema properties, the snapshot-document parse, and
 * {@link versionCapabilities}, which builds the five tools from one
 * {@link VersionStore} per document kind.
 */

import { isNonBlankString, isString } from "../utils/type-guards.js";
import { type ToolError, isToolError } from "./tool-error.js";
import type { CapabilityExport, CapabilityRun, CapabilitySpec } from "./types.js";

const DEFAULT_VERSION_LIMIT = 20;
const MAX_VERSION_LIMIT = 100;

export const SAVE_TYPE_PROPERTY = {
  type: "string" as const,
  enum: ["manual", "autosave", "restore"],
  description:
    "Only versions of this kind: 'manual' (a save someone asked for), " +
    "'autosave' (taken on a document write), 'restore' (the pre-restore " +
    "snapshot). Omit for all of them."
};

export const VERSION_LIMIT_PROPERTY = {
  type: "number" as const,
  description: `Max versions to return (default ${DEFAULT_VERSION_LIMIT}, max ${MAX_VERSION_LIMIT}).`
};

/** The `limit` argument of a `list_*_versions` call, clamped to 1..MAX. */
function versionLimit(value: unknown): number {
  return Math.max(
    1,
    Math.min(Number(value) || DEFAULT_VERSION_LIMIT, MAX_VERSION_LIMIT)
  );
}

/** A positive integer version, or an error naming the tool that lists them. */
export function versionNumber(
  value: unknown,
  listTool: string
): number | ToolError {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) {
    return {
      error: `version must be a positive integer (use ${listTool} to see the available ones).`
    };
  }
  return n;
}

/**
 * A snapshot's document is JSON text on SQLite and an object on Postgres, so
 * parse only when it is a string. A row that is neither is corrupt, and saying
 * so beats handing back a string the caller will treat as a document.
 */
export function parseVersionDocument(raw: unknown): unknown {
  if (!isString(raw)) return raw;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return { error: "The stored version document is not valid JSON." };
  }
}

/** A snapshot's parsed document, as `get_*_version` returns it. */
export function versionDocument(version: {
  document?: unknown;
}): { document: unknown } | ToolError {
  const document = parseVersionDocument(version.document);
  return isToolError(document) ? document : { document };
}

/** One version operation, for {@link VersionStore.unavailable}. */
export type VersionOperation = "list" | "get" | "create" | "restore" | "delete";

/**
 * How one document kind keeps its versions. {@link versionCapabilities} turns
 * it into the five version tools, so the parts every kind shares (the
 * availability check, the ownership load, the version-number check, the
 * not-found answer and the result envelope) live in one place.
 */
export interface VersionStore<Doc, Version> {
  /** The document kind in errors: "Workflow", "JS script". */
  readonly label: string;
  /** The result key naming the document: "workflow_id". */
  readonly idKey: string;
  /** The tool the not-found and bad-number errors point to. */
  readonly listTool: string;
  /** True when this run's store cannot do `op`. */
  unavailable?(run: CapabilityRun, op: VersionOperation): Promise<boolean>;
  /** The caller's document, or why it cannot be read. */
  load(
    run: CapabilityRun,
    params: Record<string, unknown>
  ): Promise<Doc | ToolError>;
  id(doc: Doc): string;
  name(doc: Doc): string;
  list(
    run: CapabilityRun,
    doc: Doc,
    options: { limit: number; saveType?: string }
  ): Promise<readonly Version[]>;
  find(run: CapabilityRun, doc: Doc, version: number): Promise<Version | null>;
  /** The metadata a list entry shows for a version. */
  item(version: Version): Record<string, unknown>;
  /** What `get_*_version` adds to the item: the snapshot's content. */
  content(version: Version): Record<string, unknown> | ToolError;
  create(
    run: CapabilityRun,
    doc: Doc,
    params: Record<string, unknown>
  ): Promise<Version | ToolError>;
  /** Write `version` over the document; the result after the id key. */
  restore(
    run: CapabilityRun,
    doc: Doc,
    version: Version,
    number: number
  ): Promise<Record<string, unknown>>;
  /** Delete one version; false when it does not exist. */
  remove(run: CapabilityRun, doc: Doc, version: number): Promise<boolean>;
  /** The result fields after the id key once a version is deleted. */
  deleted?(version: number): Record<string, unknown>;
}

/** The list, get, create, restore and delete tools over one {@link VersionStore}. */
export function versionCapabilities<Doc, Version>(
  store: VersionStore<Doc, Version>,
  specs: Readonly<Record<VersionOperation, CapabilitySpec>>
): Readonly<Record<VersionOperation, CapabilityExport>> {
  const missing = (doc: Doc, number: number): ToolError => ({
    error: `${store.label} ${store.id(doc)} has no version ${number}. Call ${store.listTool} to see the available ones.`
  });

  /** The availability check and the document load every tool starts with. */
  const open = async (
    run: CapabilityRun,
    params: Record<string, unknown>,
    op: VersionOperation
  ): Promise<Doc | ToolError> => {
    if (await store.unavailable?.(run, op)) {
      return { error: `${specs[op].name} is not available on this store.` };
    }
    return store.load(run, params);
  };

  /** The document and the version number the call addresses. */
  const address = async (
    run: CapabilityRun,
    params: Record<string, unknown>,
    op: VersionOperation
  ): Promise<{ doc: Doc; number: number } | ToolError> => {
    const doc = await open(run, params, op);
    if (isToolError(doc)) return doc;
    const number = versionNumber(params["version"], store.listTool);
    if (isToolError(number)) return number;
    return { doc, number };
  };

  return {
    list: {
      spec: specs.list,
      impl: async (run, params) => {
        const doc = await open(run, params, "list");
        if (isToolError(doc)) return doc;
        const options: { limit: number; saveType?: string } = {
          limit: versionLimit(params["limit"])
        };
        if (isNonBlankString(params["save_type"])) {
          options.saveType = params["save_type"].trim();
        }
        const versions = await store.list(run, doc, options);
        return {
          [store.idKey]: store.id(doc),
          name: store.name(doc),
          versions: versions.map((version) => store.item(version))
        };
      }
    },
    get: {
      spec: specs.get,
      impl: async (run, params) => {
        const target = await address(run, params, "get");
        if (isToolError(target)) return target;
        const { doc, number } = target;
        const version = await store.find(run, doc, number);
        if (!version) return missing(doc, number);
        const content = store.content(version);
        if (isToolError(content)) return content;
        return {
          [store.idKey]: store.id(doc),
          ...store.item(version),
          ...content
        };
      }
    },
    create: {
      spec: specs.create,
      impl: async (run, params) => {
        const doc = await open(run, params, "create");
        if (isToolError(doc)) return doc;
        const version = await store.create(run, doc, params);
        if (isToolError(version)) return version;
        return {
          ok: true,
          [store.idKey]: store.id(doc),
          ...store.item(version)
        };
      }
    },
    restore: {
      spec: specs.restore,
      impl: async (run, params) => {
        const target = await address(run, params, "restore");
        if (isToolError(target)) return target;
        const { doc, number } = target;
        const version = await store.find(run, doc, number);
        if (!version) return missing(doc, number);
        return store.restore(run, doc, version, number);
      }
    },
    delete: {
      spec: specs.delete,
      impl: async (run, params) => {
        const target = await address(run, params, "delete");
        if (isToolError(target)) return target;
        const { doc, number } = target;
        if (!(await store.remove(run, doc, number))) {
          return missing(doc, number);
        }
        return {
          ok: true,
          [store.idKey]: store.id(doc),
          ...(store.deleted?.(number) ?? { deleted_version: number })
        };
      }
    }
  };
}
