import { importPack } from "@nodetool-ai/node-catalog";
/**
 * The `workflows` capability module — the pilot namespace.
 *
 * Ten capabilities that used to be ten `Tool` subclasses in
 * `../tools/mcp-tools.ts`: the nine the guest reaches as `nodetool.workflows.*`
 * (`NODETOOL_API_NAMESPACE_TOOLS.workflows`) plus `export_workflow_digraph`,
 * which the design's mapping table folds in here rather than leaving it beside
 * the file tools.
 *
 * Wire names, descriptions and schemas are unchanged: `getAllMcpTools` builds
 * these through `toolFromCapability`, so every consumer — runner, MCP, CLI,
 * evals — sees the surface it saw before.
 *
 * What was a constructor argument is now a field on the run: the example
 * catalog, the node registry, the run environment, the DSL exporter, and the
 * model catalogs. Every heavy dependency (`@nodetool-ai/models`, the execution
 * service, the graph validators, the DSL sandbox) is imported inside the
 * implementation that needs it, so loading this module costs nothing.
 *
 * Design: docs/tool-class-retirement-design.md § "Worked example:
 * `nodetool.workflows`".
 */

import { libraryMatchIds, ownedRowsInOrder } from "./library-matches.js";
import { randomUUID } from "node:crypto";
import type {
  GraphValidationIssue,
  GraphValidationReport
} from "@nodetool-ai/node-sdk";
import type { Workflow as WorkflowRow } from "@nodetool-ai/models";
import {
  NO_EXAMPLES,
  RUNTIME_MODEL_CATALOGS,
  annotateEscalatedRun,
  jobRecord,
  lightWorkflowList,
  noRegistryError,
  outcomeResult,
  resolveRunEnvironment,
  summarizeWorkflowGraph,
  unsetModelSelectionWarning,
  userIdOf,
  workflowRecord
} from "../tools/mcp-tool-support.js";
import {
  addGraphLink,
  removeGraphLink,
  PLAN_CORE_NODE_TYPES,
  checkWorkflowPlan,
  planInputSample,
  planNodeShape,
  planToPlacement,
  parseWorkflowPlan,
  refineWorkflowPlan,
  resolveWorkflowPlan,
  readEntityMarker,
  GAME_DESIGNER_SYSTEM_PROMPT,
  GAME_DESIGN_TOOL_DESCRIPTION,
  GAME_DESIGN_TOOL_NAME,
  NATIVE_GAME_INSPIRATION_CHIPS,
  pinnedGameInspirationChip,
  WORKFLOW_PLANNER_SYSTEM_PROMPT,
  WORKFLOW_PLAN_TOOL_DESCRIPTION,
  WORKFLOW_PLAN_TOOL_NAME,
  buildGameDesignSchema,
  buildWorkflowPlanSchema,
  designSourceOf,
  gameAudioChoice,
  gameGraphPlacement,
  parseGameDesign,
  type GameGraphChoices,
  type PlanNodeLookup,
  type WorkflowPlacement
} from "@nodetool-ai/protocol";
import {
  gameDesign,
  readGameSetup,
  readWorkflowSetup,
  workflowSetupPlan,
  writeGameSetup,
  writeWorkflowSetup,
  type GameDesign,
  type GameSetup,
  type WorkflowPlanStep,
  type WorkflowSetup,
  type WorkflowSetupPlan
} from "@nodetool-ai/protocol/api-schemas/workflows.js";
import type { NodeRegistry } from "@nodetool-ai/node-sdk";
import { declareDynamicOutputsInGraph } from "../dynamic-slots.js";
import {
  annotateNodeLines,
  type NodeSourceLines
} from "../graph-dsl-source-lines.js";
import {
  graphNodeIds,
  prepareWorkflowGraphForSave
} from "../workflow-graph-save.js";
import { findCapability } from "./registry.js";
import { REQUEST_SECRET_TOOL_NAME } from "./settings.specs.js";
import type {
  CapabilityExport,
  CapabilityModule,
  CapabilityRun
} from "./types.js";
import {
  listWorkflowsSpec,
  getWorkflowSpec,
  createWorkflowSpec,
  updateWorkflowSpec,
  addWorkflowLinkSpec,
  removeWorkflowLinkSpec,
  deleteWorkflowSpec,
  listWorkflowVersionsSpec,
  getWorkflowVersionSpec,
  createWorkflowVersionSpec,
  restoreWorkflowVersionSpec,
  deleteWorkflowVersionSpec,
  setWorkflowAccessSpec,
  runWorkflowCapabilitySpec,
  debugWorkflowSpec,
  resolveWorkflowEscalationSpec,
  validateWorkflowSpec,
  startBackgroundJobSpec,
  getExampleWorkflowSpec,
  searchExamplesSpec,
  exportWorkflowDigraphSpec,
  setWorkflowSetupSpec,
  planWorkflowSpec,
  updateWorkflowPlanStepSpec,
  buildWorkflowFromPlanSpec,
  setGameSetupSpec,
  designGameSpec,
  updateGameDesignSpec,
  buildGameSpec,
  DEFAULT_VERSION_LIMIT,
  MAX_VERSION_LIMIT
} from "./workflows.specs.js";
import {
  isBoolean,
  isNumber,
  isObjectLike,
  isString
} from "../utils/type-guards.js";
import { resolveProjectId } from "./project-scope.js";
import { parseRename } from "./rename.js";
import { requireCapabilityMethod } from "./store-port.js";

/** The run environment this run can execute a workflow in, or null. */
function runEnvironmentOf(run: CapabilityRun) {
  return resolveRunEnvironment(run.workflowEnvironment, run.nodeRegistry);
}

async function listUserWorkflows(
  run: CapabilityRun,
  limit: number,
  query?: string
): Promise<unknown> {
  if (run.store !== undefined) {
    const userId = userIdOf(run.context);
    const listWorkflowsFn = await requireCapabilityMethod(run, "listWorkflows");
    const page = await listWorkflowsFn({
      userId,
      projectId: run.projectId ?? null,
      query: { limit }
    });
    let rows = page.rows;
    if (query) {
      const needle = query.toLowerCase();
      rows = rows.filter(
        (row) =>
          row.name.toLowerCase().includes(needle) ||
          (row.description ?? "").toLowerCase().includes(needle) ||
          (row.tags ?? []).some((tag) => tag.toLowerCase().includes(needle))
      );
    }
    return lightWorkflowList({
      workflows: rows.map((w) => workflowRecord(w)),
      next: query ? null : page.next
    });
  }
  const { Workflow } = await import("@nodetool-ai/models");
  if (query) {
    // The library index matches the name, description, tags and the text in
    // the graph's nodes.
    const userId = userIdOf(run.context);
    const options: { limit: number; projectId?: string } = { limit };
    if (run.projectId) options.projectId = run.projectId;
    const matches = await ownedRowsInOrder(
      await libraryMatchIds(userId, "workflow", query, options),
      userId,
      (id) => Workflow.find(userId, id)
    );
    return lightWorkflowList({
      workflows: matches.map((w) => workflowRecord(w)),
      next: null
    });
  }
  const [workflows, next] = await Workflow.paginate(userIdOf(run.context), {
    limit,
    projectId: run.projectId
  });
  return lightWorkflowList({
    workflows: workflows.map((w) => workflowRecord(w)),
    next: next || null
  });
}

/** The example-catalog query; `query` only when the caller narrowed it. */
interface ExampleListOptions {
  query?: string;
  limit: number;
}

/** A graph program that would not evaluate, with whatever it logged first. */
interface CodeErrorReport {
  status: string;
  error: string;
  stack?: string;
  logs?: string[];
  /** Type errors found in the program before it was evaluated. */
  issues?: GraphValidationIssue[];
}

async function listExampleWorkflows(
  run: CapabilityRun,
  query: string | undefined,
  limit: number
): Promise<unknown> {
  if (!run.examples) return NO_EXAMPLES;
  const listOptions: ExampleListOptions = { limit };
  if (query) listOptions.query = query;
  return lightWorkflowList({
    workflows: await run.examples.list(listOptions),
    next: null
  });
}

const listWorkflows: CapabilityExport = {
  spec: listWorkflowsSpec,
  impl: async (run, params) => {
    const workflowType = String(params["workflow_type"] ?? "user");
    const query =
      isString(params["query"]) && params["query"].trim()
        ? params["query"].trim()
        : undefined;
    const limit = Number(params["limit"] ?? 100);

    if (workflowType === "example") {
      return listExampleWorkflows(run, query, limit);
    }
    if (workflowType === "all") {
      return {
        examples: await listExampleWorkflows(run, query, limit),
        user: await listUserWorkflows(run, limit, query)
      };
    }
    return listUserWorkflows(run, limit, query);
  }
};

// ---------------------------------------------------------------------------
// get_workflow
// ---------------------------------------------------------------------------

const getWorkflow: CapabilityExport = {
  spec: getWorkflowSpec,
  impl: async (run, params) => {
    const workflowId = String(params["workflow_id"]);
    if (run.store !== undefined) {
      const getWorkflowFn = await requireCapabilityMethod(run, "getWorkflow");
      const workflow = await getWorkflowFn({
        userId: userIdOf(run.context),
        id: workflowId
      });
      if (!workflow) return { error: `Workflow ${workflowId} was not found.` };
      if (run.projectId !== undefined && workflow.project_id !== run.projectId) {
        return { error: `Workflow ${workflowId} was not found.` };
      }
      return workflowRecord(workflow);
    }
    const { Workflow } = await import("@nodetool-ai/models");
    const workflow = await Workflow.find(userIdOf(run.context), workflowId);
    if (!workflow) return { error: `Workflow ${workflowId} was not found.` };
    if (run.projectId !== undefined && workflow.project_id !== run.projectId) {
      return { error: `Workflow ${workflowId} was not found.` };
    }
    return workflowRecord(workflow);
  }
};

const createWorkflow: CapabilityExport = {
  spec: createWorkflowSpec,
  impl: async (run, params) => {
    const projectId = resolveProjectId(run, params);
    if (run.store !== undefined) {
      const userId = userIdOf(run.context);
      if (projectId !== "default") {
        const getProjectFn = await requireCapabilityMethod(run, "getProject");
        if (!(await getProjectFn({ userId, id: projectId }))) {
          return { error: "Project not found." };
        }
      }
      const prepared = await prepareWorkflowGraphForSave(params["graph"], {
        nodeRegistry: run.nodeRegistry,
        modelCatalogs: run.modelCatalogs
      });
      if (!prepared.ok) return prepared.error;
      const graph = prepared.graph;
      const unselected = run.nodeRegistry
        ? unsetModelSelectionWarning(graph, run.nodeRegistry)
        : null;
      const createWorkflowFn = await requireCapabilityMethod(
        run,
        "createWorkflow"
      );
      const created = await createWorkflowFn({
        userId,
        projectId,
        input: {
          name: String(params["name"]),
          description: isString(params["description"])
            ? params["description"]
            : "",
          tags: Array.isArray(params["tags"])
            ? (params["tags"] as string[])
            : [],
          access: params["access"] === "public" ? "public" : "private",
          graph: graph as unknown as Parameters<
            typeof createWorkflowFn
          >[0]["input"]["graph"],
          run_mode: "workflow"
        }
      });
      return { ...workflowRecord(created), ...unselected };
    }
    const { Project, Workflow } = await import("@nodetool-ai/models");
    if (
      projectId !== "default" &&
      !(await Project.findOwned(userIdOf(run.context), projectId))
    ) {
      return { error: "Project not found." };
    }
    // Dynamic outputs are declared before the graph is normalized, so the
    // handle is on the node the editor, the validator and every later run
    // read. Without a registry the graph is stored as it arrived.
    const prepared = await prepareWorkflowGraphForSave(params["graph"], {
      nodeRegistry: run.nodeRegistry,
      modelCatalogs: run.modelCatalogs
    });
    if (!prepared.ok) return prepared.error;
    const graph = prepared.graph;
    const unselected = run.nodeRegistry
      ? unsetModelSelectionWarning(graph, run.nodeRegistry)
      : null;

    const created = (await Workflow.create({
      user_id: userIdOf(run.context),
      name: String(params["name"]),
      description: isString(params["description"]) ? params["description"] : "",
      tags: Array.isArray(params["tags"]) ? (params["tags"] as string[]) : [],
      access: params["access"] === "public" ? "public" : "private",
      graph: graph as WorkflowRow["graph"],
      run_mode: "workflow",
      project_id: projectId
    })) as WorkflowRow;
    return { ...workflowRecord(created), ...unselected };
  }
};

/**
 * The one ownership test the three lifecycle capabilities share.
 *
 * `Workflow.find` is deliberately not it: that answers for a public workflow
 * and for one shared with the caller as well, so writing a mutation on top of
 * it would let a run rewrite or publish a workflow it can merely read. Missing
 * and not-yours are one answer, so a caller cannot probe for ids.
 */
async function findOwnedWorkflow(
  run: CapabilityRun,
  id: string
): Promise<WorkflowRow | null> {
  const { Workflow } = await import("@nodetool-ai/models");
  const wf = (await Workflow.get(id)) as WorkflowRow | null;
  if (!wf || wf.user_id !== userIdOf(run.context)) return null;
  if (run.projectId !== undefined && wf.project_id !== run.projectId) {
    return null;
  }
  return wf;
}

function notYours(id: string): { error: string } {
  return { error: `Workflow ${id} was not found, or it is not yours.` };
}

const updateWorkflow: CapabilityExport = {
  spec: updateWorkflowSpec,
  impl: async (run, params) => {
    const { Workflow } = await import("@nodetool-ai/models");
    const requested = String(params["workflow_id"]);
    const existing = await findOwnedWorkflow(run, requested);
    if (!existing) return notYours(requested);
    // The row may have been found by its 12-character prefix: every write and
    // version row below keys on the full id.
    const id = existing.id;

    const fields: Record<string, unknown> = {};
    let unselected: Record<string, unknown> | null = null;
    if (params["graph"] !== undefined) {
      // The same passes create_workflow runs, in the same order: an update
      // that skipped them could store a graph the create path would have
      // refused. A workflow file edited in the project folder is imported
      // through them too.
      const prepared = await prepareWorkflowGraphForSave(params["graph"], {
        nodeRegistry: run.nodeRegistry,
        modelCatalogs: run.modelCatalogs,
        stored: existing.graph
      });
      if (!prepared.ok) return prepared.error;
      const graph = prepared.graph;
      if (run.nodeRegistry) {
        unselected = unsetModelSelectionWarning(graph, run.nodeRegistry);
      }
      fields.graph = graph;
    }
    const name = parseRename(params["name"]);
    if (name !== undefined && typeof name !== "string") return name;
    if (name !== undefined) fields.name = name;
    if (isString(params["description"])) {
      fields.description = params["description"];
    }
    if (Array.isArray(params["tags"])) fields.tags = params["tags"];
    if (Object.keys(fields).length === 0) {
      return {
        error: "Nothing to update — pass graph, name, description or tags."
      };
    }

    // `access` is not in the field set on purpose. Publishing is its own
    // capability because it is its own permission class.
    const expected = isString(params["expected_updated_at"])
      ? params["expected_updated_at"]
      : existing.updated_at;
    const updated = await Workflow.updateFieldsIfUnchanged(
      id,
      expected,
      fields as Parameters<typeof Workflow.updateFieldsIfUnchanged>[2],
      // A whole-graph write names no units, so an open editor falls back to
      // diff-based touching instead of treating the graph as replaced.
      "graph" in fields
        ? { ops: [{ tool: "update_graph", input: {} }] }
        : undefined
    );
    if (!updated) {
      return {
        error: `Workflow ${id} changed since you read it — read it again and retry.`
      };
    }
    return { ...workflowRecord(updated as WorkflowRow), ...unselected };
  }
};

const addWorkflowLink: CapabilityExport = {
  spec: addWorkflowLinkSpec,
  impl: async (run, params) => {
    const { Workflow } = await import("@nodetool-ai/models");
    const requested = String(params["workflow_id"]);
    const existing = await findOwnedWorkflow(run, requested);
    if (!existing) return notYours(requested);
    // The row may have been found by its 12-character prefix: every write and
    // version row below keys on the full id.
    const id = existing.id;
    const graph = existing.graph;
    const added = addGraphLink(
      graphNodeIds(graph),
      graph.links ?? [],
      {
        source: String(params["source"]),
        target: String(params["target"]),
        label: isString(params["label"]) ? params["label"] : null,
        kind: isString(params["kind"]) ? params["kind"] : null
      },
      () => randomUUID().replace(/-/g, "")
    );
    if (!added.ok) return { error: added.error };
    const updated = await Workflow.updateFieldsIfUnchanged(
      id,
      existing.updated_at,
      { graph: { ...graph, links: added.value.links } },
      // With ops, an open editor with unsaved edits merges the link in
      // instead of reporting the whole document as replaced.
      { ops: [{ tool: "add_workflow_link", input: params }] }
    );
    if (!updated) {
      return {
        error: `Workflow ${id} changed since you read it — read it again and retry.`
      };
    }
    return { workflow_id: id, link: added.value.link };
  }
};

const removeWorkflowLink: CapabilityExport = {
  spec: removeWorkflowLinkSpec,
  impl: async (run, params) => {
    const { Workflow } = await import("@nodetool-ai/models");
    const requested = String(params["workflow_id"]);
    const existing = await findOwnedWorkflow(run, requested);
    if (!existing) return notYours(requested);
    // The row may have been found by its 12-character prefix: every write and
    // version row below keys on the full id.
    const id = existing.id;
    const graph = existing.graph;
    const linkId = String(params["link_id"]);
    const removed = removeGraphLink(graph.links ?? [], linkId);
    if (!removed.ok) return { error: removed.error };
    const { links: _old, ...rest } = graph;
    const updated = await Workflow.updateFieldsIfUnchanged(
      id,
      existing.updated_at,
      {
        graph:
          removed.value.length > 0 ? { ...rest, links: removed.value } : rest
      },
      { ops: [{ tool: "remove_workflow_link", input: params }] }
    );
    if (!updated) {
      return {
        error: `Workflow ${id} changed since you read it — read it again and retry.`
      };
    }
    return { workflow_id: id, link_id: linkId, removed: true };
  }
};

const deleteWorkflow: CapabilityExport = {
  spec: deleteWorkflowSpec,
  impl: async (run, params) => {
    const id = String(params["workflow_id"]);
    if (run.store !== undefined) {
      const deleteWorkflowFn = await requireCapabilityMethod(
        run,
        "deleteWorkflow"
      );
      const deleted = await deleteWorkflowFn({
        userId: userIdOf(run.context),
        id
      });
      return deleted ? { workflow_id: id, deleted: true } : notYours(id);
    }
    const { Workflow } = await import("@nodetool-ai/models");
    const deleted = await Workflow.deleteOwned(userIdOf(run.context), id);
    return deleted ? { workflow_id: id, deleted: true } : notYours(id);
  }
};

function versionNumber(value: unknown): number | { error: string } {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) {
    return {
      error:
        "version must be a positive integer (use list_workflow_versions to see the available ones)."
    };
  }
  return n;
}

function toVersionListItem(version: {
  id: string;
  version: number;
  name: string | null;
  description: string | null;
  save_type: string;
  created_at: string;
}) {
  return {
    id: version.id,
    version: version.version,
    name: version.name,
    description: version.description,
    save_type: version.save_type,
    created_at: version.created_at
  };
}

const listWorkflowVersions: CapabilityExport = {
  spec: listWorkflowVersionsSpec,
  impl: async (run, params) => {
    const requested = String(params["workflow_id"]);
    const existing = await findOwnedWorkflow(run, requested);
    if (!existing) return notYours(requested);
    // The row may have been found by its 12-character prefix: every write and
    // version row below keys on the full id.
    const id = existing.id;

    const { WorkflowVersion } = await import("@nodetool-ai/models");
    const limit = Math.max(
      1,
      Math.min(
        Number(params["limit"]) || DEFAULT_VERSION_LIMIT,
        MAX_VERSION_LIMIT
      )
    );
    const versions = await WorkflowVersion.listForWorkflow(id, { limit });
    return {
      workflow_id: id,
      name: existing.name,
      versions: versions.map(toVersionListItem)
    };
  }
};

const getWorkflowVersion: CapabilityExport = {
  spec: getWorkflowVersionSpec,
  impl: async (run, params) => {
    const requested = String(params["workflow_id"]);
    const existing = await findOwnedWorkflow(run, requested);
    if (!existing) return notYours(requested);
    // The row may have been found by its 12-character prefix: every write and
    // version row below keys on the full id.
    const id = existing.id;

    const number = versionNumber(params["version"]);
    if (typeof number !== "number") return number;

    const { WorkflowVersion } = await import("@nodetool-ai/models");
    const version = await WorkflowVersion.findByVersion(id, number);
    if (!version) {
      return {
        error: `Workflow ${id} has no version ${number}. Call list_workflow_versions to see the available ones.`
      };
    }
    return {
      workflow_id: id,
      ...toVersionListItem(version),
      graph: version.graph
    };
  }
};

const createWorkflowVersion: CapabilityExport = {
  spec: createWorkflowVersionSpec,
  impl: async (run, params) => {
    const requested = String(params["workflow_id"]);
    const existing = await findOwnedWorkflow(run, requested);
    if (!existing) return notYours(requested);
    // The row may have been found by its 12-character prefix: every write and
    // version row below keys on the full id.
    const id = existing.id;

    const { WorkflowVersion } = await import("@nodetool-ai/models");
    const nextVer = await WorkflowVersion.nextVersion(id);
    const version = (await WorkflowVersion.create({
      workflow_id: id,
      user_id: userIdOf(run.context),
      name: isString(params["name"]) ? params["name"] : null,
      description: isString(params["description"])
        ? params["description"]
        : null,
      graph: existing.graph,
      version: nextVer,
      save_type: "manual"
    })) as InstanceType<typeof WorkflowVersion>;
    return {
      ok: true,
      workflow_id: id,
      ...toVersionListItem(version)
    };
  }
};

const restoreWorkflowVersion: CapabilityExport = {
  spec: restoreWorkflowVersionSpec,
  impl: async (run, params) => {
    const requested = String(params["workflow_id"]);
    const existing = await findOwnedWorkflow(run, requested);
    if (!existing) return notYours(requested);
    // The row may have been found by its 12-character prefix: every write and
    // version row below keys on the full id.
    const id = existing.id;

    const number = versionNumber(params["version"]);
    if (typeof number !== "number") return number;

    const { Workflow, WorkflowVersion } = await import("@nodetool-ai/models");
    const version = await WorkflowVersion.findByVersion(id, number);
    if (!version) {
      return {
        error: `Workflow ${id} has no version ${number}. Call list_workflow_versions to see the available ones.`
      };
    }

    const undoVer = await WorkflowVersion.nextVersion(id);
    const undo = (await WorkflowVersion.create({
      workflow_id: id,
      user_id: userIdOf(run.context),
      name: `Before restore to v${number}`,
      description: null,
      graph: existing.graph,
      version: undoVer,
      save_type: "restore"
    })) as InstanceType<typeof WorkflowVersion>;

    const updated = await Workflow.updateFieldsIfUnchanged(
      id,
      existing.updated_at,
      { graph: version.graph },
      // Whole-graph restore: no unit attribution, diff-based touching.
      { ops: [{ tool: "restore_version", input: {} }] }
    );
    if (!updated) {
      return {
        error: `Workflow ${id} changed since you read it — read it again and retry.`,
        undo_version: undo.version
      };
    }
    return {
      ok: true,
      workflow_id: id,
      restored_version: number,
      undo_version: undo.version,
      ...workflowRecord(updated as WorkflowRow)
    };
  }
};

const deleteWorkflowVersion: CapabilityExport = {
  spec: deleteWorkflowVersionSpec,
  impl: async (run, params) => {
    const requested = String(params["workflow_id"]);
    const existing = await findOwnedWorkflow(run, requested);
    if (!existing) return notYours(requested);
    // The row may have been found by its 12-character prefix: every write and
    // version row below keys on the full id.
    const id = existing.id;

    const number = versionNumber(params["version"]);
    if (typeof number !== "number") return number;

    const { WorkflowVersion } = await import("@nodetool-ai/models");
    const version = await WorkflowVersion.findByVersion(id, number);
    if (!version) {
      return {
        error: `Workflow ${id} has no version ${number}. Call list_workflow_versions to see the available ones.`
      };
    }
    await version.delete();
    return {
      ok: true,
      workflow_id: id,
      deleted_version: number
    };
  }
};

const setWorkflowAccess: CapabilityExport = {
  spec: setWorkflowAccessSpec,
  impl: async (run, params) => {
    const { Workflow } = await import("@nodetool-ai/models");
    const requested = String(params["workflow_id"]);
    const access = params["access"] === "public" ? "public" : "private";
    const existing = await findOwnedWorkflow(run, requested);
    if (!existing) return notYours(requested);
    // The row may have been found by its 12-character prefix: every write and
    // version row below keys on the full id.
    const id = existing.id;
    const updated = await Workflow.updateFieldsIfUnchanged(
      id,
      existing.updated_at,
      { access } as Parameters<typeof Workflow.updateFieldsIfUnchanged>[2],
      { ops: [{ tool: "set_link", input: { access } }] }
    );
    if (!updated) {
      return {
        error: `Workflow ${id} changed since it was read — retry.`
      };
    }
    return { workflow_id: id, access };
  }
};

/**
 * `node_ids` and `reuse_results` as the execution service takes them, or the
 * error for a malformed value. A bad selection must not fall back to running
 * (and billing) the whole workflow.
 */
function partialRunOptions(
  params: Record<string, unknown>
):
  | { options: { nodeIds?: string[]; reuseResults?: boolean } }
  | { error: string } {
  const options: { nodeIds?: string[]; reuseResults?: boolean } = {};
  const nodeIds = params["node_ids"];
  if (nodeIds !== undefined && nodeIds !== null) {
    if (
      !Array.isArray(nodeIds) ||
      nodeIds.length === 0 ||
      !nodeIds.every(isString)
    ) {
      return { error: "node_ids must be a non-empty array of node id strings" };
    }
    options.nodeIds = nodeIds;
  }
  const reuse = params["reuse_results"];
  if (reuse !== undefined && reuse !== null) {
    if (!isBoolean(reuse)) {
      return { error: "reuse_results must be a boolean" };
    }
    options.reuseResults = reuse;
  }
  return { options };
}

const runWorkflowCapability: CapabilityExport = {
  spec: runWorkflowCapabilitySpec,
  impl: async (run, params) => {
    const partial = partialRunOptions(params);
    if ("error" in partial) return partial;
    const env = await runEnvironmentOf(run);
    if (!env) return noRegistryError("run a workflow");
    const { runWorkflow } = await import("@nodetool-ai/execution/service");
    const outcome = await runWorkflow({
      workflowId: String(params["workflow_id"]),
      userId: userIdOf(run.context),
      environment: env,
      params: (params["params"] as Record<string, unknown>) ?? {},
      ...partial.options,
      interactive: params["interactive"] === true,
      // A run started from a project's agent thread is that project's spend.
      projectId: run.projectId ?? null
    });
    return annotateEscalatedRun(outcomeResult(outcome));
  }
};

const debugWorkflow: CapabilityExport = {
  spec: debugWorkflowSpec,
  impl: async (run, params) => {
    const partial = partialRunOptions(params);
    if ("error" in partial) return partial;
    const env = await runEnvironmentOf(run);
    if (!env) return noRegistryError("debug a workflow");
    const { Job, Workflow } = await import("@nodetool-ai/models");
    const { runWorkflow } = await import("@nodetool-ai/execution/service");
    const workflowId = String(params["workflow_id"]);
    const userId = userIdOf(run.context);
    const includeGraph = params["include_graph"] !== false;

    const outcome = await runWorkflow({
      workflowId,
      userId,
      debug: true,
      environment: env,
      params: (params["params"] as Record<string, unknown>) ?? {},
      ...partial.options,
      interactive: params["interactive"] === true,
      projectId: run.projectId ?? null
    });
    // A run the service refused never started, so there is no report to nest.
    // Nesting it under `run` put the failure where nothing looks: the caller
    // reads a `{workflow_id, run}` record, and the sandbox dispatcher — which
    // throws on a top-level `{error}` so a guest cannot compute with a
    // failure — sees an ordinary object. A 404 came back as a value the guest
    // logged as `Status: 404` and carried on from. `run_workflow` and
    // `start_background_job` already return this at the top level.
    if (outcome.kind !== "payload") {
      return outcomeResult(outcome);
    }
    const result = outcomeResult(outcome);

    // An escalated run has produced no report yet — the job is parked on the
    // failing node. Hand the escalation back for a verdict; the final report
    // arrives from resolve_workflow_escalation once the run settles.
    if (
      isObjectLike(result) &&
      (result as Record<string, unknown>)["status"] === "escalated"
    ) {
      return { workflow_id: workflowId, run: annotateEscalatedRun(result) };
    }

    const report: Record<string, unknown> = {
      workflow_id: workflowId,
      run: result
    };

    const jobId = (result as Record<string, unknown>)?.["job_id"];
    if (isString(jobId)) {
      const job = await Job.find(userId, jobId);
      if (job) {
        const logLimit = Number(params["log_limit"] ?? 200);
        const logs = job.logs ?? [];
        report["job"] = {
          ...jobRecord(job),
          logs: logs.slice(Math.max(0, logs.length - logLimit))
        };
      }
    }
    if (includeGraph) {
      const workflow = await Workflow.find(userId, workflowId);
      if (workflow) {
        report["workflow"] = summarizeWorkflowGraph(workflowRecord(workflow));
      }
    }
    return report;
  }
};

const resolveWorkflowEscalation: CapabilityExport = {
  spec: resolveWorkflowEscalationSpec,
  impl: async (run, params) => {
    const { submitEscalationVerdict } =
      await import("@nodetool-ai/execution/service");
    const action = String(params["action"]);
    const verdict: Record<string, unknown> = { action };
    if (action === "substitute" && params["outputs"] !== undefined) {
      verdict["outputs"] = params["outputs"];
    }
    if (action === "fail" && isString(params["reason"])) {
      verdict["reason"] = params["reason"];
    }
    if (
      (action === "skip" || action === "fail") &&
      isString(params["apply_to"])
    ) {
      verdict["applyTo"] = params["apply_to"];
    }
    const outcome = await submitEscalationVerdict(
      String(params["session_id"]),
      userIdOf(run.context),
      String(params["escalation_id"]),
      verdict as Parameters<typeof submitEscalationVerdict>[3]
    );
    return annotateEscalatedRun(outcomeResult(outcome));
  }
};

const validateWorkflow: CapabilityExport = {
  spec: validateWorkflowSpec,
  impl: (run, params) => validateWorkflowImpl(run, params, {})
};

interface ValidateWorkflowOptions {
  /**
   * Severity of `unknown_property`. Unset, a graph the caller authored (a
   * program or an inline graph) gets an error and a saved workflow a warning.
   */
  unknownPropertySeverity?: "warning" | "error";
}

async function validateWorkflowImpl(
  run: CapabilityRun,
  params: Record<string, unknown>,
  options: ValidateWorkflowOptions
): Promise<unknown> {
  let graph = params["graph"] as
    | { nodes?: unknown[]; edges?: unknown[] }
    | undefined;
  const workflowId = params["workflow_id"] as string | undefined;
  const code = isString(params["code"]) ? params["code"] : "";

  // A graph program is checked in the form it was authored in rather than
  // hand-translated to JSON first. A sandbox-dsl program also records each
  // node's factory line, which the issues below carry.
  let sourceLines: NodeSourceLines = {};
  let deprecatedProgram = false;
  let typeIssues: GraphValidationIssue[] = [];
  if (code.trim()) {
    typeIssues = await dslTypeIssues(code);
    const { evaluateGraphProgram } = await import("../graph-dsl.js");
    const { getProcessSandboxModuleCatalog } =
      await import("@nodetool-ai/runtime");
    const evaluated = await evaluateGraphProgram(code, {
      catalog:
        run.context?.sandboxModuleCatalog ?? getProcessSandboxModuleCatalog()
    });
    if (!evaluated.graph) {
      const failure: CodeErrorReport = {
        status: "code_error",
        error: evaluated.error ?? "Program produced no graph."
      };
      if (evaluated.stack) failure.stack = evaluated.stack;
      if (typeIssues.length > 0) failure.issues = typeIssues;
      if (evaluated.logs?.length) failure.logs = evaluated.logs;
      return failure;
    }
    graph = evaluated.graph;
    sourceLines = evaluated.lines ?? {};
    deprecatedProgram = evaluated.deprecated === true;
  }

  if (!graph && workflowId) {
    const { Workflow } = await import("@nodetool-ai/models");
    const workflow = await Workflow.find(userIdOf(run.context), workflowId);
    if (!workflow) return { error: `Workflow ${workflowId} was not found.` };
    graph = workflow.getGraph();
  }

  if (!graph || !Array.isArray(graph.nodes)) {
    return {
      error:
        "No graph to validate — pass a graph program as `code`, an inline `graph` ({nodes, edges}), or a valid `workflow_id`."
    };
  }

  // `edges` reaches `.map()` inside validateGraph — a non-array would throw a
  // raw TypeError past the tool's structured error shape.
  if (graph.edges !== undefined && !Array.isArray(graph.edges)) {
    return {
      error:
        "`graph.edges` must be an array of edges ({source, sourceHandle, target, targetHandle})."
    };
  }

  const registry = run.nodeRegistry;
  if (!registry) {
    // Returning the graph with a note read as a pass to every caller that
    // checks for issues rather than for prose. A validator with no registry
    // cannot validate; say so as an error.
    return {
      error:
        "Cannot validate: no node registry is available in this process. Run `nodetool validate` from the CLI, or call this tool from a server-side context with a registry.",
      validated: false
    };
  }

  // The provider and model catalogs are supplied by the run rather than
  // living on NodeRegistry: the registry also runs in the browser, which has
  // neither to reach. Without them `validateGraph` skips the
  // `unknown_provider` and `unknown_model` checks entirely, so a model
  // naming a provider the runtime cannot construct — or an id that provider
  // does not offer — would pass silently on the agent surface, which is
  // exactly where hallucinated ids come from. This capability always runs
  // server-side, so the runtime's own catalogs are the right default.
  const catalogs = run.modelCatalogs ?? RUNTIME_MODEL_CATALOGS;
  // An outgoing edge declares the source's dynamic output handle. The tool
  // path does this in `GraphBuilder`; a graph the DSL pack authors arrives
  // here as data and has never seen one, so the same rule runs on the JSON.
  const declared = declareDynamicOutputsInGraph(graph, registry) as {
    nodes?: unknown[];
    edges?: unknown[];
  };
  const { collectSecretRequirementSites, validateGraph } =
    await import("@nodetool-ai/node-sdk");
  const registryView = {
    has: (type: string) => registry.has(type),
    availability: (type: string) => registry.availability(type),
    catalogEntry: (type: string) => registry.catalogEntry(type),
    catalogPack: (type: string) => registry.catalogPack(type),
    getMetadata: (type: string) => registry.getMetadata(type),
    validateNode: (
      descriptor: Parameters<typeof registry.validateNode>[0],
      connectedHandles: Parameters<typeof registry.validateNode>[1]
    ) => registry.validateNode(descriptor, connectedHandles),
    listProviderIds: () => catalogs.listProviderIds(),
    listModelIds: (provider: string, modelType: string) =>
      catalogs.listModelIds(provider, modelType),
    listRequiredTextInputs: (
      provider: string,
      modelType: string,
      modelId: string
    ) => catalogs.listRequiredTextInputs?.(provider, modelType, modelId)
  };
  const checked = {
    nodes: declared.nodes as never[],
    edges: (declared.edges ?? []) as never[]
  };

  // The credentials the graph's nodes declare are collected first so the
  // host resolves exactly those names — one store round trip per
  // requirement, not one per key it holds. A run with no reachable store
  // carries no resolver and the check is skipped: reporting every declared
  // key as missing because nothing could answer is the false alarm this
  // whole path fails toward silence to avoid.
  let availableSecrets: ReadonlySet<string> | undefined;
  if (run.availableSecrets) {
    const sites = collectSecretRequirementSites(checked, registryView);
    if (sites.length > 0) {
      availableSecrets = await run.availableSecrets(
        sites.map((site) => site.key)
      );
    }
  }

  // A graph the agent is authoring (a program or an inline graph) treats a
  // property the node does not have as an error: it is a misspelled input
  // that would run on its default. A saved workflow keeps the warning, since
  // a person may have built it.
  const authored = code.trim().length > 0 || params["graph"] !== undefined;
  const report = validateGraph(checked, registryView, {
    availableSecrets,
    unknownPropertySeverity:
      options.unknownPropertySeverity ?? (authored ? "error" : "warning")
  });
  await reportMissingDocuments(run, checked, report);
  annotateNodeLines(report.issues, sourceLines);
  if (typeIssues.length > 0) {
    report.issues.unshift(...typeIssues);
    report.counts.warnings += typeIssues.length;
  }
  if (deprecatedProgram) {
    const { LEGACY_GRAPH_PROGRAM_WARNING } = await import("../graph-dsl.js");
    report.issues.push({
      severity: "warning",
      code: "deprecated_program",
      message: LEGACY_GRAPH_PROGRAM_WARNING
    });
    report.counts.warnings += 1;
  }
  return await withSecretRemediation(run, report);
}

/**
 * One `type_error` warning per compiler error in a `@nodetool-ai/sandbox-dsl`
 * program, with the program's own line and column. None when the program
 * type-checks, imports no DSL module, or the host cannot check it. Warnings,
 * not errors, while the check is new: they do not set `ok` false.
 */
async function dslTypeIssues(code: string): Promise<GraphValidationIssue[]> {
  const { parseCodeBody, staticImportSpecifiers } =
    await import("@nodetool-ai/node-sdk");
  const parsed = parseCodeBody(code);
  if ("error" in parsed) return [];
  const { importsGraphDsl, typecheckDslProgram } =
    await import("../codeact/typecheck-dsl.js");
  if (!importsGraphDsl(staticImportSpecifiers(parsed.statements))) return [];
  const typed = typecheckDslProgram(code);
  if (typed.status !== "errors") return [];
  return typed.diagnostics.map((diagnostic) => {
    const issue: GraphValidationIssue & { line: number; column: number } = {
      severity: "warning",
      code: "type_error",
      line: diagnostic.line,
      column: diagnostic.column,
      message: `line ${diagnostic.line}:${diagnostic.column} ${diagnostic.message} (TS${diagnostic.code})`
    };
    return issue;
  });
}

/**
 * Add a `missing_document` error for each node property that names a
 * document the user no longer has (document editor PRD R15). Stops when the
 * database cannot be reached: an unanswerable lookup is not a finding.
 */
async function reportMissingDocuments(
  run: CapabilityRun,
  graph: { nodes: readonly unknown[] },
  report: GraphValidationReport
): Promise<void> {
  const { Asset, documentReferencesInGraph } =
    await import("@nodetool-ai/models");
  const references = documentReferencesInGraph({
    nodes: graph.nodes as Record<string, unknown>[]
  });
  if (references.length === 0) return;
  const userId = userIdOf(run.context);
  const known = new Map<string, boolean>();
  for (const reference of references) {
    let exists = known.get(reference.assetId);
    if (exists === undefined) {
      try {
        exists = (await Asset.find(userId, reference.assetId)) !== null;
      } catch {
        return;
      }
      known.set(reference.assetId, exists);
    }
    if (exists) continue;
    report.issues.push({
      severity: "error",
      code: "missing_document",
      nodeId: reference.nodeId,
      nodeType: reference.nodeType,
      message: `Property "${reference.property}" names document ${reference.assetId}, which was deleted or is not yours. Pick another document.`
    });
    report.counts.errors += 1;
    report.ok = false;
  }
}

/**
 * Tell the agent what to do about a `missing_secret` warning.
 *
 * The validator says a key is missing; only the run knows how this agent can
 * get one set. Settings → Credentials is always the answer a person can act
 * on; `request_secret` is added only where this run can actually serve it —
 * it needs the capability *and* a host that can raise the dialog, and a
 * headless run has neither, so naming it there sends the agent at a call that
 * fails closed.
 */
async function withSecretRemediation(
  run: CapabilityRun,
  report: GraphValidationReport
): Promise<GraphValidationReport> {
  if (!report.issues.some((issue) => issue.code === "missing_secret")) {
    return report;
  }
  const canAsk =
    run.secretPrompt !== undefined &&
    (await findCapability(REQUEST_SECRET_TOOL_NAME)) !== undefined;
  const remediation = canAsk
    ? "Ask the user to set it in Settings → Credentials, or call " +
      `\`${REQUEST_SECRET_TOOL_NAME}\` to have them enter it now.`
    : "Ask the user to set it in Settings → Credentials.";
  return {
    ...report,
    issues: report.issues.map((issue) =>
      issue.code === "missing_secret"
        ? { ...issue, message: `${issue.message} ${remediation}` }
        : issue
    )
  };
}

// ---------------------------------------------------------------------------
// start_background_job
// ---------------------------------------------------------------------------

const startBackgroundJob: CapabilityExport = {
  spec: startBackgroundJobSpec,
  impl: async (run, params) => {
    const partial = partialRunOptions(params);
    if ("error" in partial) return partial;
    const env = await runEnvironmentOf(run);
    if (!env) return noRegistryError("start a background job");
    const { runWorkflow } = await import("@nodetool-ai/execution/service");
    const outcome = await runWorkflow({
      workflowId: String(params["workflow_id"]),
      userId: userIdOf(run.context),
      environment: env,
      params: (params["params"] as Record<string, unknown>) ?? {},
      ...partial.options,
      background: true,
      projectId: run.projectId ?? null
    });
    return outcomeResult(outcome);
  }
};

// ---------------------------------------------------------------------------
// get_example_workflow
// ---------------------------------------------------------------------------

const getExampleWorkflow: CapabilityExport = {
  spec: getExampleWorkflowSpec,
  impl: async (run, params) => {
    if (!run.examples) return NO_EXAMPLES;
    const packageName = String(params["package_name"]);
    const exampleName = String(params["example_name"]);
    const example = await run.examples.get(packageName, exampleName);
    return (
      example ?? {
        error: `No example named "${exampleName}" in package "${packageName}".`
      }
    );
  }
};

// ---------------------------------------------------------------------------
// search_examples
// ---------------------------------------------------------------------------

const searchExamples: CapabilityExport = {
  spec: searchExamplesSpec,
  impl: async (run, params) => {
    if (!run.examples) return NO_EXAMPLES;
    const query = isString(params["query"]) ? params["query"].trim() : "";
    if (!query) {
      return { error: "search_examples needs a query: say what the workflow should do." };
    }
    const requested = Number(params["limit"] ?? 3);
    const limit = Number.isFinite(requested)
      ? Math.min(5, Math.max(1, Math.floor(requested)))
      : 3;
    const { exampleIndexFor, renderExampleHit } = await import(
      "../examples/example-search.js"
    );
    const index = await exampleIndexFor(run.examples);
    const hits = index.search(query, { limit });
    const result: Record<string, unknown> = {
      query,
      indexed: index.size,
      examples: hits.map((hit) => renderExampleHit(hit, run.exportDsl))
    };
    if (hits.length === 0) {
      result["note"] =
        "No example matched. Try the task in other words, or search_nodes for the nodes it needs.";
    }
    return result;
  }
};

// ---------------------------------------------------------------------------
// export_workflow_digraph
// ---------------------------------------------------------------------------

const exportWorkflowDigraph: CapabilityExport = {
  spec: exportWorkflowDigraphSpec,
  // `workflowToDsl` lives in `@nodetool-ai/dsl`, which sits above this package
  // in the dependency order, so the exporter rides on the run rather than
  // being imported.
  impl: async (run, params) => {
    const exportDsl = run.exportDsl;
    if (!exportDsl) {
      return {
        error:
          "Cannot export: no DSL exporter is available in this process. Run " +
          "`nodetool workflows export-dsl` from the CLI instead."
      };
    }
    const { Workflow } = await import("@nodetool-ai/models");
    const workflowId = String(params["workflow_id"]);
    const workflow = await Workflow.find(userIdOf(run.context), workflowId);
    if (!workflow) return { error: `Workflow ${workflowId} was not found.` };
    if (!workflow.graph) return { error: "Workflow has no graph to export." };
    try {
      return {
        workflow_id: workflowId,
        format: "typescript",
        source: exportDsl(workflow.graph, { workflowName: workflow.name })
      };
    } catch (error) {
      return {
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }
};

// ── Guided setup (PRD § 11.6) ────────────────────────────────────────────────
//
// The headless half of the Workflow creation flow: write the setup answers,
// plan the steps, edit one step, build the graph from the plan. The browser
// drives the same four through `ui_workflow_set_setup`, `ui_workflow_plan`,
// `ui_workflow_update_plan_step` and `ui_workflow_build_from_plan`, and both
// halves share the planner contract and the plan→graph builder in
// `@nodetool-ai/protocol`, so a plan built here places the nodes the editor
// would have placed.
//
// Two rules carry the phase and both are asserted:
//
//  - `plan_workflow` places no node (criterion 3). It writes text and nothing
//    else.
//  - `build_workflow_from_plan` refuses a plan that still names an unknown node
//    type or an unavailable model role (D23), and reports the wiring it could
//    not do rather than reporting a graph that validates and produces nothing
//    (R6).

/** How many candidate node types the planner prompt lists. */
const CANDIDATE_LIMIT = 60;

/**
 * Which model role each provider capability answers. Read to decide whether a
 * step's role is covered — the same question the review step's amber marker
 * asks in the browser (D23).
 */
const ROLE_CAPABILITY: Readonly<Record<string, string>> = {
  language: "generate_message",
  image: "text_to_image",
  video: "text_to_video",
  audio: "text_to_speech"
};

interface OwnedSetup {
  row: WorkflowRow;
  setup: WorkflowSetup | null;
}

async function loadOwned(
  run: CapabilityRun,
  id: string
): Promise<OwnedSetup | { error: string }> {
  const { Workflow } = await import("@nodetool-ai/models");
  const row = (await Workflow.get(id)) as WorkflowRow | null;
  if (!row || row.user_id !== userIdOf(run.context)) {
    return { error: `Workflow ${id} was not found, or it is not yours.` };
  }
  return { row, setup: readWorkflowSetup(row.settings) };
}

const isError = (value: unknown): value is { error: string } =>
  isObjectLike(value) && isString((value as { error?: unknown }).error);

/** Write a setup patch back onto the row, leaving the rest of `settings` alone. */
async function persistSetup(
  row: WorkflowRow,
  patch: Partial<WorkflowSetup>,
  extra: { graph?: WorkflowRow["graph"] } = {}
): Promise<WorkflowRow | { error: string }> {
  const { Workflow } = await import("@nodetool-ai/models");
  const fields: Parameters<typeof Workflow.updateFieldsIfUnchanged>[2] = {
    settings: writeWorkflowSetup(row.settings, patch)
  };
  if (extra.graph !== undefined) {
    fields.graph = extra.graph;
  }
  const updated = await Workflow.updateFieldsIfUnchanged(
    row.id,
    row.updated_at,
    fields
  );
  if (!updated) {
    return {
      error: `Workflow ${row.id} changed since you read it — read it again and retry.`
    };
  }
  return updated as WorkflowRow;
}

/** The plan on the row, or the reason there is none to act on. */
function requirePlan(
  setup: WorkflowSetup | null
): WorkflowSetupPlan | { error: string } {
  const plan = setup?.plan;
  if (!plan) {
    return {
      error:
        "This workflow has no plan yet. Run plan_workflow first, or store one with plan_workflow's `plan` argument."
    };
  }
  return plan;
}

/** Grade a plan against the live registry and this install's providers. */
async function reviewPlan(
  run: CapabilityRun,
  plan: WorkflowSetupPlan
): Promise<ReturnType<typeof resolveWorkflowPlan>> {
  const registry = run.nodeRegistry;
  const providers = run.providers ?? {};
  const capabilities = new Set<string>();
  for (const provider of Object.values(providers)) {
    for (const capability of provider.getCapabilities()) {
      capabilities.add(capability);
    }
  }
  return resolveWorkflowPlan(plan, {
    // With no registry nothing can be confirmed, so every step reads unknown
    // and the build is blocked — the same answer validate_workflow gives.
    knownNodeType: (type) => registry?.has(type) === true,
    providerConfigured: (role) => {
      const capability = ROLE_CAPABILITY[role];
      // A role nothing maps to is not a provider question; do not block on it.
      if (capability === undefined) return true;
      return capabilities.size === 0 ? false : capabilities.has(capability);
    }
  });
}

/** Shape the review into the marker list the caller renders (D23). */
function reviewReport(resolved: ReturnType<typeof resolveWorkflowPlan>) {
  return {
    can_continue: resolved.canContinue,
    missing_roles: resolved.missingRoles,
    steps: resolved.steps.map((entry) => ({
      id: entry.step.id,
      title: entry.step.title,
      summary: entry.step.summary,
      node_type: entry.step.node_type,
      model_role: entry.step.model_role ?? null,
      unknown_node_type: entry.unknownNodeType,
      missing_provider: entry.missingProvider,
      block: entry.block
    }))
  };
}

/** The registry lookup the builder wires from. */
function registryLookup(registry: NodeRegistry): PlanNodeLookup {
  return (nodeType) => {
    const meta = registry.getMetadata(nodeType);
    return meta ? planNodeShape(meta) : null;
  };
}

/**
 * A placement as a workflow graph. The Workflow flow's build and the Game
 * flow's build write the same node shape, so one function answers both — a
 * second copy is how `setup_step_id` or `dynamic_properties` goes missing on
 * one of them.
 */
function placementToGraph(placement: WorkflowPlacement): {
  nodes: unknown[];
  edges: unknown[];
} {
  return {
    nodes: placement.nodes.map((node) => ({
      id: node.id,
      type: node.type,
      data: node.properties,
      ui_properties: {
        position: node.position,
        setup_step_id: node.setupStepId
      },
      dynamic_properties: node.dynamicProperties ?? {},
      dynamic_outputs: node.dynamicOutputs ?? {}
    })),
    edges: placement.edges.map((edge, index) => ({
      id: `e${index + 1}`,
      source: edge.source,
      sourceHandle: edge.sourceHandle,
      target: edge.target,
      targetHandle: edge.targetHandle
    }))
  };
}

// ── set_workflow_setup ──────────────────────────────────────────────────────

const setWorkflowSetup: CapabilityExport = {
  spec: setWorkflowSetupSpec,
  impl: async (run, params) => {
    const id = String(params["workflow_id"]);
    const owned = await loadOwned(run, id);
    if (isError(owned)) return owned;

    const patch: Partial<WorkflowSetup> = {};
    if (isString(params["brief"])) patch.brief = params["brief"];
    if (isString(params["category"])) patch.category = params["category"];
    if (isString(params["run_mode"])) {
      patch.run_mode = params["run_mode"] as WorkflowSetup["run_mode"];
    }
    if (isString(params["stage"])) {
      patch.stage = params["stage"] as WorkflowSetup["stage"];
    }
    if (Object.keys(patch).length === 0) {
      return {
        error: "Nothing to set — pass brief, category, run_mode or stage."
      };
    }

    const saved = await persistSetup(owned.row, patch);
    if (isError(saved)) return saved;
    return { workflow_id: id, setup: readWorkflowSetup(saved.settings) };
  }
};

// ── plan_workflow ───────────────────────────────────────────────────────────

/**
 * The step ids a plan repeats. The id names the step for every later edit and
 * is carried onto the node the build places, so two steps sharing one cannot
 * be told apart.
 */
function repeatedStepIds(steps: readonly { id: string }[]): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const step of steps) {
    if (seen.has(step.id)) repeated.add(step.id);
    seen.add(step.id);
  }
  return [...repeated];
}

/** The first `step-N` id the plan does not use yet. */
function freeStepId(steps: readonly { id: string }[]): string {
  const taken = new Set(steps.map((step) => step.id));
  let n = steps.length + 1;
  while (taken.has(`step-${n}`)) n += 1;
  return `step-${n}`;
}

/**
 * Candidate node types for the planner prompt: the general-purpose nodes
 * first, then the registry's ranking against the brief.
 */
function candidateLines(registry: NodeRegistry, terms: string[]): string[] {
  const core = PLAN_CORE_NODE_TYPES.flatMap((nodeType) => {
    const meta = registry.getMetadata(nodeType);
    return meta ? [meta] : [];
  });
  const seen = new Set(core.map((meta) => meta.node_type));
  const ranked = registry
    .searchMetadata(terms)
    .map((entry) => entry.meta)
    .filter((meta) => !seen.has(meta.node_type));
  return [...core, ...ranked]
    .slice(0, CANDIDATE_LIMIT)
    .map(
      (meta) =>
        `- ${meta.node_type}: ${meta.title} — ${meta.description.split("\n")[0]}`
    );
}

const planWorkflow: CapabilityExport = {
  spec: planWorkflowSpec,
  impl: async (run, params) => {
    const id = String(params["workflow_id"]);
    const owned = await loadOwned(run, id);
    if (isError(owned)) return owned;

    const brief = owned.setup?.brief?.trim() ?? "";
    const supplied = params["plan"];

    let plan: WorkflowSetupPlan | null = null;
    let planProblems: string[] = [];
    if (supplied !== undefined) {
      // A plan handed in replaces the model call outright: it is how a harness
      // case and a replay reach the builder with no provider at all.
      const parsed = workflowSetupPlan.safeParse(
        parseWorkflowPlan(supplied) ?? supplied
      );
      if (!parsed.success) {
        return { error: "`plan` is not a plan ({inputs, steps, outputs})." };
      }
      const repeated = repeatedStepIds(parsed.data.steps);
      if (repeated.length > 0) {
        return {
          error: `Every plan step needs its own id. Repeated: ${repeated.join(", ")}.`
        };
      }
      plan = parsed.data;
    } else {
      if (brief.length === 0) {
        return {
          error:
            "This workflow has no brief, so there is nothing to plan. Write one with set_workflow_setup first."
        };
      }
      const registry = run.nodeRegistry;
      if (!registry) {
        return {
          error:
            "Cannot plan: no node registry is available in this process, so no step could name a node type that exists."
        };
      }
      const provider = isString(params["provider"]) ? params["provider"] : "";
      const model = isString(params["model"]) ? params["model"] : "";
      if (provider.length === 0 || model.length === 0) {
        return {
          error:
            "Pass provider and model to plan, or pass a `plan` to store without calling one."
        };
      }
      const { generateStructured } = await import("@nodetool-ai/runtime");
      const { plannedCodeStepProblems } =
        await import("@nodetool-ai/node-sdk/code-analysis");
      const category = owned.setup?.category ?? "";
      const terms = brief
        .split(/\s+/)
        .filter((term: string) => term.length > 2);
      const candidates = candidateLines(registry, terms);
      const planner = await run.context.getProvider(provider);
      // The same check-and-repair loop the browser flow runs: a plan reaches
      // review only after it builds, or after the round limit with its
      // remaining problems reported.
      const refined = await refineWorkflowPlan({
        messages: [
          { role: "system", content: WORKFLOW_PLANNER_SYSTEM_PROMPT },
          {
            role: "user",
            content: [
              `Task: ${brief}`,
              category ? `Kind of workflow: ${category}` : "",
              "",
              "Candidate node types:",
              ...candidates
            ]
              .filter((line) => line !== "")
              .join("\n")
          }
        ],
        generate: (messages) =>
          generateStructured(planner, {
            model,
            maxTokens: 4096,
            messages: [...messages],
            toolName: WORKFLOW_PLAN_TOOL_NAME,
            toolDescription: WORKFLOW_PLAN_TOOL_DESCRIPTION,
            schema: buildWorkflowPlanSchema()
          }),
        check: (draft) =>
          checkWorkflowPlan(draft, {
            lookup: registryLookup(registry),
            checkCode: plannedCodeStepProblems
          })
      });
      plan = refined.plan;
      planProblems = refined.problems;
      if (!plan) {
        return { error: "The planner did not return a plan." };
      }
    }

    // Nothing below places a node — criterion 3. The plan is text on the row.
    const saved = await persistSetup(owned.row, { plan, stage: "review" });
    if (isError(saved)) return saved;
    const resolved = await reviewPlan(run, plan);
    return {
      workflow_id: id,
      stage: "review",
      plan,
      review: reviewReport(resolved),
      plan_problems: planProblems,
      nodes_placed: 0
    };
  }
};

// ── update_workflow_plan_step ───────────────────────────────────────────────

const updateWorkflowPlanStep: CapabilityExport = {
  spec: updateWorkflowPlanStepSpec,
  impl: async (run, params) => {
    const id = String(params["workflow_id"]);
    const owned = await loadOwned(run, id);
    if (isError(owned)) return owned;
    const plan = requirePlan(owned.setup);
    if (isError(plan)) return plan;

    const op = isString(params["op"]) ? params["op"] : "update";
    const stepId = isString(params["step_id"]) ? params["step_id"] : null;
    const steps = [...plan.steps];
    const at = stepId === null ? -1 : steps.findIndex((s) => s.id === stepId);
    if (op !== "add" && at === -1) {
      return {
        error: `No plan step "${stepId ?? ""}". The step ids are: ${steps
          .map((step) => step.id)
          .join(", ")}.`
      };
    }

    const fields: Partial<WorkflowPlanStep> = {};
    if (isString(params["title"])) fields.title = params["title"];
    if (isString(params["summary"])) fields.summary = params["summary"];
    if (params["node_type"] !== undefined) {
      fields.node_type = isString(params["node_type"])
        ? params["node_type"]
        : null;
    }
    if (isString(params["model_role"])) {
      fields.model_role = params["model_role"];
    }

    if (op === "remove") {
      steps.splice(at, 1);
    } else if (op === "move") {
      if (!isNumber(params["index"])) {
        return { error: "op 'move' needs an `index`." };
      }
      const [moved] = steps.splice(at, 1);
      steps.splice(
        Math.max(0, Math.min(steps.length, params["index"])),
        0,
        moved
      );
    } else if (op === "add") {
      if (at !== -1) {
        return {
          error: `The plan already has a step "${stepId ?? ""}". Pick another id, or omit step_id to get a free one.`
        };
      }
      const added: WorkflowPlanStep = {
        id: stepId ?? freeStepId(steps),
        title: fields.title ?? "New step",
        summary: fields.summary ?? "",
        node_type: fields.node_type ?? null
      };
      if (fields.model_role !== undefined) {
        added.model_role = fields.model_role;
      }
      steps.splice(
        isNumber(params["index"])
          ? Math.max(0, Math.min(steps.length, params["index"]))
          : steps.length,
        0,
        added
      );
    } else {
      steps[at] = { ...steps[at], ...fields };
    }

    const next = workflowSetupPlan.parse({ ...plan, steps });
    const saved = await persistSetup(owned.row, { plan: next });
    if (isError(saved)) return saved;
    const resolved = await reviewPlan(run, next);
    return { workflow_id: id, plan: next, review: reviewReport(resolved) };
  }
};

// ── build_workflow_from_plan ────────────────────────────────────────────────

const buildWorkflowFromPlan: CapabilityExport = {
  spec: buildWorkflowFromPlanSpec,
  impl: async (run, params) => {
    const id = String(params["workflow_id"]);
    const owned = await loadOwned(run, id);
    if (isError(owned)) return owned;
    const plan = requirePlan(owned.setup);
    if (isError(plan)) return plan;

    const registry = run.nodeRegistry;
    if (!registry) {
      return {
        built: false,
        submitted: false,
        verified_result: false,
        error:
          "Cannot build: no node registry is available in this process, so no node type could be resolved."
      };
    }

    // D23: an unknown type blocks the build, and names itself.
    const resolved = await reviewPlan(run, plan);
    const unknown = resolved.steps.filter((entry) => entry.unknownNodeType);
    if (unknown.length > 0) {
      return {
        built: false,
        submitted: false,
        verified_result: false,
        error:
          "Every step must name a node type the registry has before the graph is built. " +
          `Unresolved: ${unknown
            .map(
              (entry) =>
                `${entry.step.id} (${entry.step.node_type ?? "no type"})`
            )
            .join(", ")}. Fix them with update_workflow_plan_step.`,
        review: reviewReport(resolved)
      };
    }

    if (resolved.missingRoles.length > 0) {
      return {
        built: false,
        submitted: false,
        verified_result: false,
        error:
          "Cannot build until every model role is available in this install. " +
          `Missing provider roles: ${resolved.missingRoles.join(", ")}. ` +
          "Configure a provider or choose a different model role.",
        review: reviewReport(resolved)
      };
    }

    const models = isObjectLike(params["models"])
      ? (params["models"] as Record<string, unknown>)
      : undefined;
    const placement = planToPlacement(
      plan,
      registryLookup(registry),
      models === undefined ? {} : { models }
    );
    const graph = placementToGraph(placement);

    const validation = await validateBuiltGraph(run, graph);
    const save = params["save"] !== false;
    let savedRow: WorkflowRow | null = null;
    if (save) {
      const written = await persistSetup(
        owned.row,
        { stage: "done" },
        { graph: graph as unknown as WorkflowRow["graph"] }
      );
      if (isError(written)) return written;
      savedRow = written;
      // One version row per build, as the browser's build save adds. The
      // setup answers change no graph, so they add none.
      const { WorkflowVersion } = await import("@nodetool-ai/models");
      await WorkflowVersion.create({
        workflow_id: id,
        user_id: userIdOf(run.context),
        name: written.name,
        description: "Built from the plan",
        graph: written.graph,
        version: await WorkflowVersion.nextVersion(id),
        save_type: "manual"
      });
    }

    return {
      workflow_id: id,
      built: true,
      submitted: savedRow !== null,
      verified_result: false,
      saved: savedRow !== null,
      stage: save ? "done" : (owned.setup?.stage ?? "setup"),
      graph,
      /**
       * Plan input name → the sample a test run should send, converted to the
       * input's type. A media input, or a sample that does not convert, sends
       * nothing.
       */
      sample_inputs: Object.fromEntries(
        plan.inputs.flatMap((input: WorkflowSetupPlan["inputs"][number]) => {
          const sample = planInputSample(input);
          return sample === undefined ? [] : [[input.name, sample]];
        })
      ),
      /**
       * What the builder could not wire. Empty is the only value that means the
       * graph does what the plan described — a validated graph with issues here
       * is exactly the R6 failure: it runs and produces nothing.
       */
      issues: placement.issues,
      validation
    };
  }
};

/**
 * Run the same static checks `validate_workflow` runs, on a built graph. The
 * placement wrote this graph, not the agent, so an unknown property stays a
 * warning here.
 */
async function validateBuiltGraph(
  run: CapabilityRun,
  graph: { nodes: unknown[]; edges: unknown[] }
): Promise<unknown> {
  return validateWorkflowImpl(
    run,
    { graph },
    { unknownPropertySeverity: "warning" }
  );
}

// ── Guided game setup (game-prd § 5.7) ──────────────────────────────────────
//
// The headless half of the Game creation flow, beside the Workflow flow's four
// above: write the setup answers, design the game, edit the design, build the
// slot-filling graph. The browser drives the same four through
// `ui_game_set_setup`, `ui_game_design`, `ui_game_update_design` and
// `ui_game_build`, and both halves share the designer contract and the pure
// graph builder in `@nodetool-ai/protocol`, so a game built here places the
// nodes the editor would have placed.
//
// Two rules carry the phase and both are asserted:
//
//  - `design_game` places no node. It writes text and nothing else, and with no
//    model it falls back to the shipped chip whose brief this is — the way
//    `plan_workflow` takes a pinned plan — so a keyless install walks the flow.
//  - `build_game` refuses a design with an unnamed cast member or an empty slot
//    prompt (criterion 4), and reports the chains it could not place rather
//    than a graph that validates and generates nothing (D23).

interface OwnedGame {
  row: WorkflowRow;
  game: GameSetup | null;
}

async function loadOwnedGame(
  run: CapabilityRun,
  id: string
): Promise<OwnedGame | { error: string }> {
  const { Workflow } = await import("@nodetool-ai/models");
  const row = (await Workflow.get(id)) as WorkflowRow | null;
  if (!row || row.user_id !== userIdOf(run.context)) {
    return { error: `Workflow ${id} was not found, or it is not yours.` };
  }
  return { row, game: readGameSetup(row.settings) };
}

/** Write a game patch back onto the row, leaving the rest of `settings` alone. */
async function persistGame(
  row: WorkflowRow,
  patch: Partial<GameSetup>,
  extra: { graph?: WorkflowRow["graph"]; workspaceId?: string } = {}
): Promise<WorkflowRow | { error: string }> {
  const { Workflow } = await import("@nodetool-ai/models");
  const fields: Parameters<typeof Workflow.updateFieldsIfUnchanged>[2] = {
    settings: writeGameSetup(row.settings, patch)
  };
  if (extra.graph !== undefined) {
    fields.graph = extra.graph;
  }
  if (extra.workspaceId !== undefined) {
    fields.workspace_id = extra.workspaceId;
  }
  const updated = await Workflow.updateFieldsIfUnchanged(
    row.id,
    row.updated_at,
    fields
  );
  if (!updated) {
    return {
      error: `Workflow ${row.id} changed since you read it — read it again and retry.`
    };
  }
  return updated as WorkflowRow;
}

/** The template's manifest, or the reason there is none to work from. */
async function requireGameTemplate(game: GameSetup | null) {
  const id = game?.template?.trim() ?? "";
  if (id === "") {
    return {
      error:
        "This workflow has no native game template yet. Pick topdown with set_game_setup."
    };
  }
  const { getNativeTemplate, listNativeTemplates } = await importPack<
    typeof import("@nodetool-ai/game-nodes")
  >("game", "@nodetool-ai/game-nodes");
  try {
    return getNativeTemplate(id);
  } catch {
    return {
      error: `Unknown template ${id}. Templates: ${listNativeTemplates()
        .map((t) => t.id)
        .join(", ")}.`
    };
  }
}

/** `provider:model_id` as the model value a node's model prop takes. */
function modelValue(
  tileId: string,
  type: "image_model" | "music_model"
): Record<string, unknown> | null {
  const at = tileId.indexOf(":");
  if (at <= 0 || at === tileId.length - 1) return null;
  const provider = tileId.slice(0, at);
  const id = tileId.slice(at + 1);
  return { type, provider, id, name: id, path: null };
}

/** The style entity's name and descriptor, read off the library row. */
async function loadStyle(
  run: CapabilityRun,
  entityId: string | undefined
): Promise<{
  name: string;
  descriptor: string;
  referenceAssetId?: string;
} | null> {
  if (!entityId) return null;
  const { Asset } = await import("@nodetool-ai/models");
  const asset = await Asset.find(userIdOf(run.context), entityId);
  const marker = readEntityMarker(asset?.metadata ?? null);
  if (!marker || marker.kind !== "style") return null;
  const style: { name: string; descriptor: string; referenceAssetId?: string } =
    { name: marker.name, descriptor: marker.descriptor };
  const referenceAssetId =
    marker.reference_asset_id ??
    (asset?.content_type.startsWith("image/") ? asset.id : undefined);
  if (referenceAssetId) style.referenceAssetId = referenceAssetId;
  return style;
}

/**
 * What the Look step's `Continue` is blocked on (criterion 4): every cast
 * entry named and described, every slot prompt written.
 */
function designGaps(design: GameDesign): string[] {
  const gaps: string[] = [];
  for (const member of design.cast) {
    if (member.name.trim() === "") {
      gaps.push(`cast "${member.slot_id}" has no name`);
    }
    if (member.descriptor.trim() === "") {
      gaps.push(`cast "${member.slot_id}" has no descriptor`);
    }
  }
  for (const entry of design.slot_prompts) {
    if (entry.prompt.trim() === "") {
      gaps.push(`slot "${entry.slot_id}" has no prompt`);
    }
  }
  return gaps;
}

// ── set_game_setup ──────────────────────────────────────────────────────────

const SET_GAME_STRING_FIELDS = [
  "brief",
  "template",
  "style_entity_id",
  "image_model",
  "sfx_node_type",
  "music_model",
  "project_name",
  "game_id",
  "stage"
] as const;

const setGameSetup: CapabilityExport = {
  spec: setGameSetupSpec,
  impl: async (run, params) => {
    const id = String(params["workflow_id"]);
    const owned = await loadOwnedGame(run, id);
    if (isError(owned)) return owned;

    const patch: Record<string, unknown> = {};
    for (const field of SET_GAME_STRING_FIELDS) {
      if (isString(params[field])) patch[field] = params[field];
    }
    if (Object.keys(patch).length === 0) {
      return {
        error:
          "Nothing to set — pass brief, template, style_entity_id, image_model, sfx_node_type, music_model, project_name or stage."
      };
    }

    const saved = await persistGame(owned.row, patch as Partial<GameSetup>);
    if (isError(saved)) return saved;
    return { workflow_id: id, game: readGameSetup(saved.settings) };
  }
};

// ── design_game ─────────────────────────────────────────────────────────────

const designGame: CapabilityExport = {
  spec: designGameSpec,
  impl: async (run, params) => {
    const id = String(params["workflow_id"]);
    const owned = await loadOwnedGame(run, id);
    if (isError(owned)) return owned;
    const template = await requireGameTemplate(owned.game);
    if (isError(template)) return template;

    const brief = owned.game?.brief?.trim() ?? "";
    const supplied = params["design"];
    const provider = isString(params["provider"]) ? params["provider"] : "";
    const model = isString(params["model"]) ? params["model"] : "";

    let raw: unknown;
    if (supplied !== undefined) {
      raw = supplied;
    } else if (provider.length > 0 && model.length > 0) {
      if (brief.length === 0) {
        return {
          error:
            "This workflow has no game brief, so there is nothing to design. Write one with set_game_setup first."
        };
      }
      const { generateStructured } = await import("@nodetool-ai/runtime");
      raw = await generateStructured(await run.context.getProvider(provider), {
        model,
        maxTokens: 4096,
        messages: [
          { role: "system", content: GAME_DESIGNER_SYSTEM_PROMPT },
          {
            role: "user",
            content: [
              `Brief: ${brief}`,
              `Template: ${template.id}`,
              "",
              "Asset manifest:",
              JSON.stringify(template.manifest.slots, null, 2)
            ].join("\n")
          }
        ],
        toolName: GAME_DESIGN_TOOL_NAME,
        toolDescription: GAME_DESIGN_TOOL_DESCRIPTION,
        schema: buildGameDesignSchema(template.manifest)
      });
    } else {
      // No model: the shipped chip whose brief this is carries a pinned design,
      // so a keyless install still reaches the review step.
      const chip = pinnedGameInspirationChip(template.id, brief);
      if (!chip) {
        return {
          error:
            "Pass provider and model to design, or pass a `design` to store without calling one. " +
            `Without either, only a shipped inspiration chip's brief designs: ${NATIVE_GAME_INSPIRATION_CHIPS.filter(
              (entry) => entry.template === template.id
            )
              .map((entry) => `"${entry.brief}"`)
              .join(", ")}.`
        };
      }
      raw = chip.design;
    }

    const parsed = parseGameDesign(raw, template.manifest);
    if (!parsed) {
      return { error: "The designer did not return a design." };
    }

    // Nothing below places a node: the design is text on the row.
    const saved = await persistGame(owned.row, {
      design: parsed.design,
      design_source: designSourceOf(template.id, brief),
      stage: "review"
    });
    if (isError(saved)) return saved;
    return {
      workflow_id: id,
      stage: "review",
      design: parsed.design,
      /** Slots the designer skipped, filled from the template's own prompt. */
      filled_from_manifest: parsed.filled,
      gaps: designGaps(parsed.design),
      nodes_placed: 0
    };
  }
};

// ── update_game_design ──────────────────────────────────────────────────────

/** Merge `patch` entries into `current` by `slot_id`, keeping order. */
function mergeBySlot<T extends { slot_id: string }>(
  current: readonly T[],
  patch: unknown
): T[] {
  if (!Array.isArray(patch)) return [...current];
  const merged = [...current];
  for (const entry of patch) {
    if (!isObjectLike(entry) || !isString((entry as T).slot_id)) continue;
    const slotId = (entry as T).slot_id;
    const at = merged.findIndex((item) => item.slot_id === slotId);
    if (at === -1) {
      merged.push(entry as T);
    } else {
      merged[at] = { ...merged[at], ...(entry as object) } as T;
    }
  }
  return merged;
}

const GAME_DESIGN_TEXT_FIELDS = [
  "title",
  "premise",
  "core_loop",
  "level",
  "win",
  "lose"
] as const;

const updateGameDesign: CapabilityExport = {
  spec: updateGameDesignSpec,
  impl: async (run, params) => {
    const id = String(params["workflow_id"]);
    const owned = await loadOwnedGame(run, id);
    if (isError(owned)) return owned;
    const current = owned.game?.design;
    if (!current) {
      return {
        error:
          "This workflow has no game design yet. Run design_game first, or store one with design_game's `design` argument."
      };
    }

    const next: Record<string, unknown> = { ...current };
    for (const field of GAME_DESIGN_TEXT_FIELDS) {
      if (isString(params[field])) next[field] = params[field];
    }
    if (Array.isArray(params["player_verbs"])) {
      next["player_verbs"] = params["player_verbs"].filter(isString);
    }
    next["cast"] = mergeBySlot(current.cast, params["cast"]);
    next["enemies"] = mergeBySlot(current.enemies, params["enemies"]);
    next["slot_prompts"] = mergeBySlot(
      current.slot_prompts,
      params["slot_prompts"]
    );

    const parsed = gameDesign.safeParse(next);
    if (!parsed.success) {
      return {
        error: `The edited design is malformed: ${parsed.error.message}`
      };
    }
    const saved = await persistGame(owned.row, { design: parsed.data });
    if (isError(saved)) return saved;
    return {
      workflow_id: id,
      design: parsed.data,
      gaps: designGaps(parsed.data)
    };
  }
};

// ── build_game ──────────────────────────────────────────────────────────────

const buildGame: CapabilityExport = {
  spec: buildGameSpec,
  impl: async (run, params) => {
    const id = String(params["workflow_id"]);
    const owned = await loadOwnedGame(run, id);
    if (isError(owned)) return owned;
    const template = await requireGameTemplate(owned.game);
    if (isError(template)) return template;
    const design = owned.game?.design;
    if (!design) {
      return {
        error:
          "This workflow has no game design yet. Run design_game first, then build_game."
      };
    }
    const gaps = designGaps(design);
    if (gaps.length > 0) {
      return {
        error:
          "Every cast member needs a name and a descriptor and every slot needs a prompt before the graph is built. " +
          `Unfinished: ${gaps.join("; ")}. Fix them with update_game_design.`,
        gaps
      };
    }

    const registry = run.nodeRegistry;
    if (!registry) {
      return {
        error:
          "Cannot build: no node registry is available in this process, so no node type could be resolved."
      };
    }

    const imageTile = owned.game?.image_model ?? "";
    const imageModel = modelValue(imageTile, "image_model");
    if (!imageModel) {
      return {
        error:
          "No image model is chosen. Set image_model to `provider:model_id` with set_game_setup — find_model has the ids."
      };
    }
    // A setup saved in the browser keeps "the template's own audio" as the
    // placeholder sentinel, not as an absent field, so both audio answers are
    // normalized the way the flow normalizes them (D27). Handing the sentinel
    // on would fail this as an invalid model id and reach the registry as a
    // node type nothing answers for.
    const musicTile = gameAudioChoice(owned.game?.music_model);
    const musicModel =
      musicTile === null ? null : modelValue(musicTile, "music_model");
    if (musicTile !== null && !musicModel) {
      return {
        error: `music_model "${musicTile}" is not \`provider:model_id\`. Omit it to keep the template's placeholder music.`
      };
    }

    const projectName =
      owned.game?.project_name?.trim() || design.title.trim() || template.id;
    const { Game } = await import("@nodetool-ai/models");
    let nativeGame = owned.game?.game_id
      ? await Game.findOwned(userIdOf(run.context), owned.game.game_id)
      : null;
    if (nativeGame && nativeGame.project_id !== owned.row.project_id) {
      return { error: "The selected game belongs to another project" };
    }
    if (owned.game?.game_id && !nativeGame) {
      return { error: "The selected native game was not found" };
    }
    if (!nativeGame && params["save"] === false) {
      return {
        error:
          "Create or select a native game before previewing the asset graph"
      };
    }
    if (!nativeGame) {
      const { createNativeGame } = await import("./game.js");
      const created = await createNativeGame(
        userIdOf(run.context),
        owned.row.project_id,
        projectName
      );
      if ("error" in created) return created;
      nativeGame = created.game;
    }
    const choices: GameGraphChoices = {
      imageModel,
      sfxNodeType: gameAudioChoice(owned.game?.sfx_node_type),
      musicModel,
      style: await loadStyle(run, owned.game?.style_entity_id),
      projectName,
      gameId: nativeGame.id,
      directory: nativeGame.source_root,
      verify: true
    };

    const placement = gameGraphPlacement(
      template.manifest,
      design,
      choices,
      registryLookup(registry)
    );
    const graph = placementToGraph(placement);
    const validation = await validateBuiltGraph(run, graph);

    const save = params["save"] !== false;
    let savedRow: WorkflowRow | null = null;
    if (save) {
      const written = await persistGame(
        owned.row,
        { stage: "done", project_name: projectName, game_id: nativeGame.id },
        {
          graph: graph as unknown as WorkflowRow["graph"],
          workspaceId: nativeGame.workspace_id
        }
      );
      if (isError(written)) return written;
      savedRow = written;
    }

    return {
      workflow_id: id,
      game_id: nativeGame.id,
      saved: savedRow !== null,
      stage: save ? "done" : (owned.game?.stage ?? "look"),
      graph,
      node_count: placement.nodes.length,
      directory: choices.directory,
      /**
       * The slots the builder could not wire. Empty is the only value that
       * means the graph fills every slot the template needs — a validated graph
       * with issues here exports a project with holes in it.
       */
      issues: placement.issues,
      validation
    };
  }
};

/** Every workflow capability, in the order `getAllMcpTools` offered them. */
export const WORKFLOW_CAPABILITIES: readonly CapabilityExport[] = [
  listWorkflows,
  getWorkflow,
  createWorkflow,
  updateWorkflow,
  addWorkflowLink,
  removeWorkflowLink,
  deleteWorkflow,
  listWorkflowVersions,
  getWorkflowVersion,
  createWorkflowVersion,
  restoreWorkflowVersion,
  deleteWorkflowVersion,
  setWorkflowAccess,
  runWorkflowCapability,
  debugWorkflow,
  resolveWorkflowEscalation,
  validateWorkflow,
  getExampleWorkflow,
  searchExamples,
  exportWorkflowDigraph,
  startBackgroundJob,
  setWorkflowSetup,
  planWorkflow,
  updateWorkflowPlanStep,
  buildWorkflowFromPlan,
  setGameSetup,
  designGame,
  updateGameDesign,
  buildGame
];

export const module: CapabilityModule = {
  module: "workflows",
  exports: [...WORKFLOW_CAPABILITIES]
};

export {
  listWorkflows,
  getWorkflow,
  createWorkflow,
  updateWorkflow,
  addWorkflowLink,
  removeWorkflowLink,
  deleteWorkflow,
  listWorkflowVersions,
  getWorkflowVersion,
  createWorkflowVersion,
  restoreWorkflowVersion,
  deleteWorkflowVersion,
  setWorkflowAccess,
  runWorkflowCapability,
  debugWorkflow,
  resolveWorkflowEscalation,
  validateWorkflow,
  getExampleWorkflow,
  searchExamples,
  exportWorkflowDigraph,
  startBackgroundJob,
  setWorkflowSetup,
  planWorkflow,
  updateWorkflowPlanStep,
  buildWorkflowFromPlan,
  setGameSetup,
  designGame,
  updateGameDesign,
  buildGame,
  registryLookup
};
