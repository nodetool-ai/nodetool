/**
 * Request-body schemas for the REST routes in `http-api.ts`.
 *
 * The routes used to read their body through `parseJsonBody<T>`, which was a
 * cast: it handed back an unchecked `T`, so every read site re-asked what the
 * field really was (`typeof body.name === "string" ? … : …`). The schemas here
 * ask those questions once, at the boundary, and the read sites use the answer.
 *
 * They are deliberately **lenient**, field by field, because the routes were:
 *
 * - A field the route checked (`typeof x === "string"`) uses `lenientString` /
 *   `lenientNumber`, so a wrong-typed value reads as *absent* — the same thing
 *   the inline check did. It is not `z.string().optional()`, which would turn
 *   a wrong-typed field into a 400 the route never used to send.
 * - A field the route never checked keeps flowing through untouched
 *   (`unchecked`), because that is what the whole-body cast did for it.
 * - Unknown keys are dropped rather than rejected. No route forwards the raw
 *   body; each one reads named fields and hands those to the model layer.
 *
 * Every schema accepts any JSON object, so parsing cannot fail and cannot turn
 * a route's own 400 into a different one.
 */

import { z } from "zod";

import { isNumber, isString } from "./lib/wire-values.js";

/**
 * A field the route forwards without checking it. The cast that
 * `parseJsonBody<T>` applied to the whole body lives here instead, one field
 * at a time, so the leniency is visible where it is taken.
 */
function unchecked<T>() {
  // SAFETY: the value reaches the handler exactly as the client sent it, which
  // is what the route did before the body was parsed. Nothing narrows it later.
  return z
    .unknown()
    .transform((value) => value as T | undefined)
    .optional();
}

/** A field read as a string; a wrong-typed value reads as absent. */
function lenientString() {
  return z
    .unknown()
    .transform((value) => (isString(value) ? value : undefined))
    .optional();
}

/** A field read as a number; a wrong-typed value reads as absent. */
function lenientNumber() {
  return z
    .unknown()
    .transform((value) => (isNumber(value) ? value : undefined))
    .optional();
}

/** A list of ids: the strings are kept, anything else is dropped. */
function stringList() {
  return z
    .unknown()
    .transform((value) => (Array.isArray(value) ? value.filter(isString) : []))
    .optional();
}

/** The `{nodes, edges}` bag a client sends as a workflow graph. */
interface WorkflowGraphBody {
  nodes: Record<string, unknown>[];
  edges: Record<string, unknown>[];
}

/** `POST /api/workflows/:id/run|debug` */
export const workflowRunBodySchema = z.object({
  params: unchecked<Record<string, unknown>>(),
  background: unchecked<boolean>(),
  /**
   * Bubble node failures up to the caller instead of resolving them
   * server-side: the response returns as soon as a node invocation escalates,
   * and the run stays parked until a verdict arrives on
   * `POST /api/debug/sessions/:id/verdict`.
   */
  interactive: unchecked<boolean>(),
  max_decisions: lenientNumber(),
  max_retries_per_node: lenientNumber(),
  decision_timeout_ms: lenientNumber(),
  project_id: lenientString(),
  /**
   * Run only these nodes and what they need upstream. `node_ids` and
   * `reuse_results` are left unchecked so the route answers a malformed value
   * with a 400 instead of silently running (and billing) the whole graph.
   */
  node_ids: unchecked<unknown>(),
  reuse_results: unchecked<unknown>()
});

/** `POST /api/debug/sessions/:id/verdict` */
export const escalationVerdictBodySchema = z.object({
  escalation_id: lenientString(),
  /** Checked separately against `verdictSchema`, which owns its own 400. */
  verdict: z.unknown()
});

/** `POST /api/workflows/export-bundle` */
export const workflowsExportBundleBodySchema = z.object({
  workflow_ids: stringList()
});

/** `POST /api/workflows` and `PUT /api/workflows/:id` */
export const workflowRequestBodySchema = z.object({
  name: lenientString(),
  project_id: unchecked<string>(),
  tool_name: unchecked<string | null>(),
  package_name: unchecked<string | null>(),
  path: unchecked<string | null>(),
  tags: unchecked<string[] | null>(),
  description: unchecked<string | null>(),
  thumbnail: unchecked<string | null>(),
  thumbnail_url: unchecked<string | null>(),
  access: unchecked<string | null>(),
  graph: unchecked<WorkflowGraphBody | null>(),
  settings: unchecked<Record<string, unknown> | null>(),
  run_mode: unchecked<string | null>(),
  workspace_id: unchecked<string | null>(),
  html_app: unchecked<string | null>(),
  app_doc: unchecked<Record<string, unknown> | null>(),
  expected_updated_at: unchecked<string>()
});

const nullableOptionalString = z
  .preprocess(
    (value) => (value === null ? undefined : value),
    z.string().optional()
  )
  .optional();

/**
 * `POST /api/assets` and `POST /api/assets/replace` — strict validation of
 * JSON body or multipart `json`/`asset` field (`TS-16`, `CARBON-ASSET-TS-5`).
 *
 * Invalid replacement targets, optimistic concurrency revisions
 * (`expected_updated_at`), durations, sizes, provenance IDs, or metadata
 * objects fail validation with HTTP 400 rather than silently stripping guards.
 * Optional string metadata fields accept `null` (normalized to `undefined`)
 * to match frontend `AssetCreatePayload`.
 */
export const assetCreateBodySchema = z.object({
  replace_id: z.string().min(1).optional(),
  expected_updated_at: z.string().min(1).optional(),
  duration: z.number().finite().nonnegative().nullable().optional(),
  name: nullableOptionalString,
  content_type: nullableOptionalString,
  parent_id: nullableOptionalString,
  workflow_id: z.string().nullable().optional(),
  node_id: z.string().nullable().optional(),
  job_id: z.string().nullable().optional(),
  timeline_id: z.string().nullable().optional(),
  sketch_document_id: z.string().nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
  project_id: nullableOptionalString,
  /**
   * Directory in the project folder the file was dropped on, relative to the
   * folder. Unset, an upload goes to `Imported/`.
   */
  directory: nullableOptionalString,
  size: z.number().int().nonnegative().nullable().optional()
});

/** The asset body as the route reads it: every field may be absent. */
export type ParsedAssetCreateBody = z.output<typeof assetCreateBodySchema>;

// ── Integration routes (`/api/integrations/:provider/*`) ─────────────
//
// These are new surface rather than a parseJsonBody cast being tightened, so
// the fields are validated outright: a missing or wrong-typed field is a 400
// from the schema, not a field the handler reads as absent.

/** `POST /api/integrations/:provider/link/start|token`, `DELETE .../link` */
export const integrationExternalIdBodySchema = z.object({
  external_id: z.string().min(1)
});

/** `POST /api/integrations/:provider/link/complete` */
export const integrationLinkCompleteBodySchema = z.object({
  external_id: z.string().min(1),
  code: z.string().min(1),
  user_id: z.string().min(1)
});
