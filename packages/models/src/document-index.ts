/**
 * Every document a project holds, as a navigator needs them.
 *
 * The left rail lists every kind of document and shows a name and an icon for
 * each. It used to build that list from eight list endpoints, and every one of
 * them answered with whole rows: `SELECT *` over tables whose bulk is a JSON
 * document column — a board's every shot and take, a sketch's every layer, a
 * workflow's whole graph. Printing a name cost megabytes per kind, eight round
 * trips deep, and the panel showed a spinner until the slowest of them landed.
 * Over a cloud database that is the difference between a panel and a wait.
 *
 * So the index asks for the three columns a row in the panel actually draws,
 * across every table at once. Entities are the exception that proves the rule:
 * they are image assets carrying a marker under `metadata.nodetool_entity`, so
 * the client used to read a thousand asset rows to find the handful that are
 * entities. The marker is a substring of the stored JSON, so the database
 * filters on it and only entities cross the wire.
 *
 * One read per kind also means one way to fail per kind. The reads are
 * gathered so that a kind whose read errors costs the navigator that kind, not
 * the panel: the index
 * says it is partial and names the failure in the log, rather than answering
 * the whole request with a database error. Only a request where every kind
 * failed throws, because then there is no index to show.
 */

import {
  and,
  desc,
  eq,
  inArray,
  isNull,
  like,
  or,
  type SQL
} from "drizzle-orm";
import { createLogger } from "@nodetool-ai/config";
import type { Entity } from "@nodetool-ai/protocol";

import { getPortableDb } from "./db-runtime.js";
import { entityFromAsset } from "./entity.js";
import { applications } from "./schema/applications.js";
import { assets } from "./schema/assets.js";
import { games } from "./schema/games.js";
import { imageDocuments } from "./schema/image-documents.js";
import { jsScripts } from "./schema/js-scripts.js";
import { scripts } from "./schema/scripts.js";
import { storyboards } from "./schema/storyboards.js";
import { timelineSequences } from "./schema/timeline-sequences.js";
import { workflows } from "./schema/workflows.js";
import { Workflow, type WorkflowGraph } from "./workflow.js";

/**
 * What counts as a project document: every kind that opens in a workspace tab,
 * spelled as that tab type. The Documents panel and the home documents strip
 * both list exactly these, read by {@link projectDocumentKinds}, so the two
 * agree on what a document is. A `text` document is a text file asset — a
 * Markdown or plain-text note the user created in the project.
 */
export type ProjectDocumentKind =
  | "workflow"
  | "application"
  | "sketch"
  | "script"
  | "storyboard"
  | "timeline"
  | "jsscript"
  | "game"
  | "text";

/**
 * The kinds the navigator lists: every {@link ProjectDocumentKind}, plus
 * `entity`, which has no tab — it opens an editor in place.
 */
export type DocumentIndexType = ProjectDocumentKind | "entity";

/** One row of the navigator. */
export interface DocumentIndexEntry {
  id: string;
  type: DocumentIndexType;
  name: string;
  updatedAt: string;
  /**
   * Set only on `entity` rows. An entity is edited in place rather than opened
   * as a tab, and it is small enough to carry here, so the editor opens without
   * a second read.
   */
  entity?: Entity;
}

export interface DocumentIndex {
  documents: DocumentIndexEntry[];
  /** True when a kind filled its cap, so documents are missing from this index. */
  partial: boolean;
}

/**
 * Rows read per kind. The navigator is a list to scroll and search, not a
 * paginated surface, so the cap is high enough that hitting it is unusual — and
 * when it is hit, the index says so instead of looking complete.
 */
const DOCUMENT_INDEX_PER_TYPE = 500;

/** The marker key, as it appears in the stored metadata JSON. */
const ENTITY_MARKER_KEY = "nodetool_entity";

const log = createLogger("nodetool.models.document-index");

/**
 * The document tables. They differ in everything but the five columns this
 * reads, which is why one query shape serves all of them.
 */
export type DocumentTable =
  | typeof workflows
  | typeof games
  | typeof applications
  | typeof imageDocuments
  | typeof scripts
  | typeof storyboards
  | typeof timelineSequences
  | typeof jsScripts
  | typeof assets;

export interface NamedRow {
  id: string;
  name: string;
  updated_at: string;
}

/**
 * A workflow listing shows standalone workflows plus the legacy layer/clip
 * rows, matching `Workflow.paginate`'s default. Selecting every run mode would
 * put rows in the navigator that no other surface shows.
 */
function listedRunModes(): SQL<unknown> {
  const condition = or(
    eq(workflows.run_mode, "workflow"),
    eq(workflows.run_mode, "layer"),
    eq(workflows.run_mode, "clip"),
    eq(workflows.run_mode, "comfy"),
    isNull(workflows.run_mode)
  );
  if (!condition) {
    throw new Error("Expected SQL condition");
  }
  return condition;
}

/**
 * Content types a text file is stored under: everything `text/*`, plus the
 * structured text formats browsers label as `application/*`. These are the
 * MIME types the "New text file" templates create, and the ones the text tab
 * edits.
 */
const TEXT_APPLICATION_CONTENT_TYPES = [
  "application/json",
  "application/xml",
  "application/javascript",
  "application/typescript",
  "application/x-yaml",
  "application/yaml"
];

/**
 * A text file the user keeps in the project. Assets a workflow run wrote carry
 * the run's `job_id` and are run output, not notes, so they stay in the
 * Library only.
 */
function textFileCondition(): SQL<unknown> {
  const condition = and(
    isNull(assets.job_id),
    or(
      like(assets.content_type, "text/%"),
      inArray(assets.content_type, TEXT_APPLICATION_CONTENT_TYPES)
    )
  );
  if (!condition) {
    throw new Error("Expected SQL condition");
  }
  return condition;
}

/** The named rows of one table, newest first, up to `limit`. */
export async function listNamed(
  table: DocumentTable,
  userId: string,
  projectId: string,
  limit: number,
  extra?: SQL<unknown>
): Promise<NamedRow[]> {
  const db = getPortableDb();
  return db
    .select({
      id: table.id,
      name: table.name,
      updated_at: table.updated_at
    })
    .from(table)
    .where(
      and(
        eq(table.user_id, userId),
        eq(table.project_id, projectId),
        ...(extra ? [extra] : [])
      )
    )
    .orderBy(desc(table.updated_at))
    .limit(limit);
}

/**
 * The project's workflows as the navigator lists them: the same run modes, the
 * three columns a card draws, newest first. The project overview reads these
 * so a saved workflow counts as one of the project's documents there too.
 */
export async function listProjectWorkflows(
  userId: string,
  projectId: string,
  limit: number
): Promise<NamedRow[]> {
  return listNamed(workflows, userId, projectId, limit, listedRunModes());
}

/** The project's text files, newest first: the `text` documents. */
export async function listProjectTextFiles(
  userId: string,
  projectId: string,
  limit: number
): Promise<NamedRow[]> {
  return listNamed(assets, userId, projectId, limit, textFileCondition());
}

/** One kind of project document, and the read that lists its rows. */
export interface ProjectDocumentKindRead {
  type: ProjectDocumentKind;
  read: () => Promise<NamedRow[]>;
}

/**
 * Every kind of project document with the read that lists it, newest first,
 * up to `limit` rows each. The one definition of what a document is: the
 * navigator's index and the home strip's pages both read through it.
 */
export function projectDocumentKinds(
  userId: string,
  projectId: string,
  limit: number
): ProjectDocumentKindRead[] {
  const named = (
    type: ProjectDocumentKind,
    table: DocumentTable,
    extra?: SQL<unknown>
  ): ProjectDocumentKindRead => ({
    type,
    read: () => listNamed(table, userId, projectId, limit, extra)
  });
  // Rows are sorted newest first after the reads, and the sort is stable, so
  // this order breaks ties. It matches the project overview's, so a page of
  // the home strip lists the same cards in the same order.
  return [
    named("storyboard", storyboards),
    named("script", scripts),
    named("timeline", timelineSequences),
    named("sketch", imageDocuments),
    named("application", applications),
    named("jsscript", jsScripts),
    named("game", games),
    named("workflow", workflows, listedRunModes()),
    named("text", assets, textFileCondition())
  ];
}

/**
 * The project's entities. Only the project's own assets are read — the
 * `(user_id, project_id)` index — and the marker lives inside the metadata
 * JSON, stored as text in both dialects, so the predicate is a substring match
 * rather than a per-dialect JSON path. A row whose metadata merely mentions the
 * key without carrying a valid marker reads as `null` and is dropped here.
 */
async function listEntities(
  userId: string,
  projectId: string,
  limit: number
): Promise<{ entries: DocumentIndexEntry[]; rowCount: number }> {
  const db = getPortableDb();
  const rows = await db
    .select({
      id: assets.id,
      name: assets.name,
      content_type: assets.content_type,
      metadata: assets.metadata,
      project_id: assets.project_id,
      created_at: assets.created_at,
      updated_at: assets.updated_at
    })
    .from(assets)
    .where(
      and(
        eq(assets.user_id, userId),
        eq(assets.project_id, projectId),
        like(assets.metadata, `%${ENTITY_MARKER_KEY}%`)
      )
    )
    .orderBy(desc(assets.updated_at))
    .limit(limit);

  const entries: DocumentIndexEntry[] = [];
  for (const row of rows) {
    const entity = entityFromAsset(row);
    if (!entity) continue;
    entries.push({
      id: row.id,
      type: "entity",
      name: entity.name,
      updatedAt: row.updated_at,
      entity
    });
  }
  // The row count, not the entry count, decides overflow: rows the marker read
  // rejected still consumed the cap.
  return { entries, rowCount: rows.length };
}

const toEntries = (
  type: DocumentIndexType,
  rows: NamedRow[]
): DocumentIndexEntry[] =>
  rows.map((row) => ({
    id: row.id,
    type,
    name: row.name,
    updatedAt: row.updated_at
  }));

/** What one kind's read produced. */
interface KindRead {
  entries: DocumentIndexEntry[];
  /**
   * Rows the read consumed from its cap. Not `entries.length`: an entity row
   * the marker read rejected took its place in the cap all the same.
   */
  rowCount: number;
}

/** One kind of document, and the read that lists it. */
interface Kind {
  type: DocumentIndexType;
  read: () => Promise<KindRead>;
}

/**
 * An error's message followed by its causes.
 *
 * A database error arrives wrapped: Drizzle's `DrizzleQueryError` says only
 * `Failed query: <sql> params: <params>`, and the reason the database gave —
 * the relation that does not exist, the statement that timed out — hangs off
 * `cause`. Logging the outer message alone is how the navigator came to quote
 * SQL at somebody with no way to tell what was wrong with it.
 */
function describeError(error: unknown): string {
  const messages: string[] = [];
  let current: unknown = error;
  // Bounded rather than exhaustive: a `cause` chain can be cyclic.
  for (let depth = 0; depth < 8 && current instanceof Error; depth += 1) {
    if (current.message) messages.push(current.message);
    current = current.cause;
  }
  return messages.length > 0 ? messages.join(": ") : String(error);
}

/** The kinds the index gathers, each with the read that lists it. */
function documentKinds(userId: string, projectId: string, cap: number): Kind[] {
  return [
    ...projectDocumentKinds(userId, projectId, cap).map(
      (kind): Kind => ({
        type: kind.type,
        read: async () => {
          const rows = await kind.read();
          return { entries: toEntries(kind.type, rows), rowCount: rows.length };
        }
      })
    ),
    { type: "entity", read: () => listEntities(userId, projectId, cap) }
  ];
}

/**
 * Every document in a project, newest first, read in one pass per kind.
 *
 * @param documentsPerType - rows kept per kind. Injectable so a test can drive
 * the overflow branch without writing 501 documents.
 */
export async function listDocumentIndex(
  userId: string,
  projectId: string,
  documentsPerType = DOCUMENT_INDEX_PER_TYPE
): Promise<DocumentIndex> {
  // One row over the cap, so a kind that ran out of room says so rather than
  // looking complete.
  const cap = documentsPerType + 1;
  const kinds = documentKinds(userId, projectId, cap);
  const results = await Promise.allSettled(kinds.map((kind) => kind.read()));

  const documents: DocumentIndexEntry[] = [];
  const failures: Array<{ type: DocumentIndexType; error: unknown }> = [];
  let partial = false;

  results.forEach((result, index) => {
    const { type } = kinds[index]!;
    if (result.status === "rejected") {
      // A kind the database could not answer for is a kind missing from the
      // index, which is what `partial` says.
      failures.push({ type, error: result.reason });
      partial = true;
      return;
    }
    if (result.value.rowCount > documentsPerType) {
      partial = true;
    }
    documents.push(...result.value.entries.slice(0, documentsPerType));
  });

  if (failures.length === kinds.length) {
    // Nothing was read, so there is no partial index to draw. The reason the
    // database gave travels with the error rather than only the failed SQL.
    const first = failures[0]!;
    throw new Error(
      `The document index could not be read: ${describeError(first.error)}`,
      { cause: first.error }
    );
  }
  for (const failure of failures) {
    log.error(`Document index: the ${failure.type} read failed`, {
      userId,
      projectId,
      error: describeError(failure.error)
    });
  }

  documents.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { documents, partial };
}

/*
 * Which workflows reference a document (document editor PRD R15). A workflow
 * references a document through a node property that holds a `document`
 * value naming the document's asset, as `nodetool.constant.Document`,
 * `nodetool.input.DocumentInput` and the target of `SaveDocument` do. The
 * reverse index is derived from the stored graphs when it is read, so it
 * cannot go stale when a workflow is edited, copied or deleted.
 */

/** One property in a graph that names a document. */
export interface DocumentReference {
  nodeId: string;
  nodeType: string;
  property: string;
  assetId: string;
}

/** A workflow and the nodes in it that reference a document. */
export interface DocumentReferencingWorkflow {
  workflowId: string;
  name: string;
  nodes: Array<{ nodeId: string; nodeType: string; property: string }>;
}

/** Graphs scanned per page. */
const PAGE_SIZE = 200;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The asset id a `document` value names, or null. */
export function documentAssetIdOf(value: unknown): string | null {
  if (!isRecord(value) || value["type"] !== "document") return null;
  const assetId = value["asset_id"];
  if (typeof assetId === "string" && assetId !== "") return assetId;
  const uri = value["uri"];
  if (typeof uri === "string" && uri.startsWith("asset://")) {
    return uri.slice("asset://".length) || null;
  }
  return null;
}

/** Every node property in `graph` that names a document. */
export function documentReferencesInGraph(
  graph: Pick<WorkflowGraph, "nodes"> | null | undefined
): DocumentReference[] {
  const references: DocumentReference[] = [];
  for (const node of graph?.nodes ?? []) {
    const nodeId = typeof node["id"] === "string" ? node["id"] : "";
    const nodeType = typeof node["type"] === "string" ? node["type"] : "";
    // A stored graph keeps properties in `data`, an authored one in `properties`.
    for (const bag of [node["data"], node["properties"]]) {
      if (!isRecord(bag)) continue;
      for (const [property, value] of Object.entries(bag)) {
        const assetId = documentAssetIdOf(value);
        if (assetId) references.push({ nodeId, nodeType, property, assetId });
      }
    }
  }
  return references;
}

/** The user's workflows that reference document `assetId`. */
export async function workflowsReferencingDocument(
  userId: string,
  assetId: string
): Promise<DocumentReferencingWorkflow[]> {
  const found: DocumentReferencingWorkflow[] = [];
  let startKey: string | undefined;
  do {
    const [page, next] = await Workflow.paginate(userId, { limit: PAGE_SIZE, startKey });
    for (const workflow of page) {
      const nodes = documentReferencesInGraph(workflow.getGraph())
        .filter((reference) => reference.assetId === assetId)
        .map(({ nodeId, nodeType, property }) => ({ nodeId, nodeType, property }));
      if (nodes.length > 0) {
        found.push({ workflowId: workflow.id, name: workflow.name, nodes });
      }
    }
    startKey = next || undefined;
  } while (startKey);
  return found;
}
