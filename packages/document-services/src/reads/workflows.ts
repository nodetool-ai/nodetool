/**
 * Workflow reads shared by the tRPC router and the read guest. They answer
 * model rows with the caller's role. The router maps a row to its response.
 */

import { Workflow, WorkflowCollaborator } from "@nodetool-ai/models/reads";
import {
  graph as graphSchema,
  type ListInput
} from "@nodetool-ai/protocol/api-schemas/workflows.js";
import { inIdOrder, underPersonal } from "./scope.js";

/**
 * The caller's effective role on a workflow: the owner, a collaborator's
 * granted role, viewer on a public workflow, else none.
 */
export type WorkflowRole = "owner" | "editor" | "viewer";

const ROLE_RANK = { viewer: 1, editor: 2, owner: 3 } satisfies Record<WorkflowRole, number>;

export async function workflowRole(
  workflow: Workflow,
  userId: string
): Promise<WorkflowRole | null> {
  if (workflow.user_id === userId) return "owner";
  const grant = await WorkflowCollaborator.findFor(workflow.id, userId);
  if (grant) return grant.role;
  if (workflow.access === "public") return "viewer";
  return null;
}

/**
 * A workflow the caller holds at least `minimum` on, with that role. Null for
 * a missing workflow and for one the caller may not see, so a private id
 * cannot be probed.
 */
export async function getWorkflow(
  userId: string,
  id: string,
  minimum: WorkflowRole = "viewer"
): Promise<{ workflow: Workflow; role: WorkflowRole } | null> {
  const workflow =
    minimum === "owner"
      ? await Workflow.getForUser<Workflow>(userId, id)
      : minimum === "editor"
        ? await Workflow.findForEdit(userId, id)
        : await Workflow.find(userId, id);
  if (!workflow) return null;
  const role = await workflowRole(workflow, userId);
  if (!role || ROLE_RANK[role] < ROLE_RANK[minimum]) return null;
  return { workflow: underPersonal(workflow), role };
}

/** The workflows with these full ids that the caller may read. */
export async function getWorkflows(
  userId: string,
  ids: readonly string[]
): Promise<Workflow[]> {
  const rows = await Workflow.findMany(userId, [...ids]);
  return inIdOrder(ids, rows).map(underPersonal);
}

const OUTPUT_NODE_TYPES = new Set([
  "nodetool.output.ImageOutput",
  "nodetool.output.VideoOutput",
  "nodetool.output.AudioOutput"
]);

/** A graph node as {@link terminalMediaOutputNodes} answers it. */
export interface MediaOutputNode {
  id: string;
  type: string;
  data?: { name?: string };
}

/**
 * The image, video and audio output nodes of the graph that feed nothing.
 * An invalid graph has none.
 */
export function terminalMediaOutputNodes(
  workflow: Workflow
): MediaOutputNode[] {
  const parsed = workflow.graph == null ? null : graphSchema.safeParse(workflow.graph);
  if (!parsed?.success) return [];
  // SAFETY: graphSchema parsed each node's id and type. Callers read only the
  // optional `data.name`, and treat a missing one as empty.
  const nodes = parsed.data.nodes as MediaOutputNode[];
  const terminal = new Set(
    nodes.filter((node) => OUTPUT_NODE_TYPES.has(node.type)).map((node) => node.id)
  );
  for (const edge of parsed.data.edges) {
    if (edge.source) terminal.delete(edge.source);
  }
  return nodes.filter((node) => terminal.has(node.id));
}

/**
 * One page of the caller's own workflows. `mediaOutput` filters the page after
 * the query, so that mode answers no cursor.
 */
export async function listWorkflows(
  userId: string,
  input: ListInput
): Promise<{ workflows: Workflow[]; next: string | null }> {
  const [workflows, cursor] = await Workflow.paginate(userId, {
    limit: input.limit,
    runMode: input.run_mode,
    tag: input.tag,
    projectId: input.project_id,
    startKey: input.cursor
  });
  const rows = input.mediaOutput ? workflows.filter((workflow) => terminalMediaOutputNodes(workflow).length > 0) : workflows;
  return {
    workflows: rows.map(underPersonal),
    next: input.mediaOutput ? null : cursor || null
  };
}
