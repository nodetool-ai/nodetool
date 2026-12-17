/**
 * The `rowsWrite` service module: the workflow and entity row writes of the
 * daemon's `rows.write.v1` capability (docs/plans/native-apps/daemon.md, 7.6).
 * The Host's write instance bundles it beside `documents`, `settings` and
 * `chat`. A workflow create and delete run the document lifecycle of this
 * package. An entity write is the metadata write of `entityModelInterfaces`,
 * the path the server's `entities` capability takes.
 */

import { z } from "zod";
import { Asset, Workflow } from "@nodetool-ai/models/documents";
import {
  createInput as workflowCreateInput,
  type CreateInput as WorkflowCreateInput
} from "@nodetool-ai/protocol/api-schemas/workflows.js";
import type { Entity } from "@nodetool-ai/protocol";
import { defineModule, type NodeClient } from "@nodetool-ai/service-module";
import { createDocument, removeDocument } from "./lifecycle.js";
import { entityModelInterfaces } from "./index.js";
import type { SaveHost } from "./save.js";
import { ScopeDenied, scopeField, writeScope, type WriteScope } from "./write-scope.js";

/** A write that names no row of the caller. */
export class RowWriteRefusal extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 = 404
  ) {
    super(message);
  }
}

/** A workflow create with no graph, or with a graph that lacks its arrays. */
function requireGraph(input: WorkflowCreateInput): NonNullable<WorkflowCreateInput["graph"]> {
  const graph = input.graph;
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    throw new RowWriteRefusal("graph is required and must have nodes and edges arrays", 400);
  }
  return graph;
}

export const rowDeleteInput = z.object({ ...scopeField, id: z.string().min(1) });

/** A workflow create of the server's router with the `scope` of a limited session. */
export const scopedWorkflowCreateInput = workflowCreateInput.extend(scopeField);
type ScopedWorkflowCreateInput = z.infer<typeof scopedWorkflowCreateInput>;

/** What a delete answers: the row's id and project, which the change event names. */
interface RemovedRow {
  ok: true;
  id: string;
  project_id: string;
}

/** The caller's image asset of an entity write, inside the scope. */
async function entityAsset(userId: string, id: string, scope: WriteScope): Promise<Asset> {
  const asset = await Asset.find(userId, id);
  if (!asset) throw new RowWriteRefusal("Entity not found");
  scope.require(asset.project_id, "the entity");
  return asset;
}

const entityKind = z.enum(["character", "location", "style", "prop"]);

const entitySource = z.object({
  workflow_id: z.string().optional(),
  key: z.string().optional()
});

export const entityUpsertInput = z.object({
  ...scopeField,
  projectId: z.string().optional(),
  kind: entityKind,
  name: z.string().min(1),
  descriptor: z.string(),
  imageAssetId: z.string().min(1),
  description: z.string().optional(),
  tags: z.array(z.string()).optional(),
  voiceId: z.string().nullable().optional(),
  source: entitySource.optional()
});
export type EntityUpsertInput = z.infer<typeof entityUpsertInput>;

export const entityUpdateInput = entityUpsertInput
  .partial()
  .extend({ id: z.string().min(1) });
export type EntityUpdateInput = z.infer<typeof entityUpdateInput>;

/** The entity writes, which every build of this package has. */
function entityWrites(): Required<
  Pick<ReturnType<typeof entityModelInterfaces>, "upsertEntity" | "updateEntity" | "deleteEntity">
> {
  const { upsertEntity, updateEntity, deleteEntity } = entityModelInterfaces();
  if (!upsertEntity || !updateEntity || !deleteEntity) {
    throw new Error("The entity writes are not available");
  }
  return { upsertEntity, updateEntity, deleteEntity };
}

export const rowsWrite = defineModule({
  name: "rowsWrite",
  version: 1,
  hostApi: 1,
  concurrency: "serial",
  needs: { db: "write", folders: "write" },
  procedures: {
    "workflows.create": {
      shape: "call",
      effect: "write",
      input: scopedWorkflowCreateInput,
      output: { trusted: true },
      run(input: ScopedWorkflowCreateInput, ctx, env?: SaveHost): Promise<Workflow> {
        writeScope(ctx.caller.userId, input.scope).require(input.project_id, "the new workflow");
        // The fields the server's workflow service passes to the lifecycle.
        return createDocument({
          kind: "workflow",
          userId: ctx.caller.userId,
          body: {
            name: input.name,
            tool_name: input.tool_name,
            package_name: input.package_name,
            path: input.path,
            tags: input.tags ?? undefined,
            description: input.description ?? undefined,
            thumbnail: input.thumbnail,
            thumbnail_url: input.thumbnail_url,
            access: input.access === "public" ? "public" : "private",
            graph: requireGraph(input),
            settings: input.settings,
            run_mode: input.run_mode,
            workspace_id: input.workspace_id,
            project_id: input.project_id,
            html_app: input.html_app,
            app_doc: input.app_doc
          },
          host: env
        });
      }
    },
    "workflows.delete": {
      shape: "call",
      effect: "write",
      input: rowDeleteInput,
      output: { trusted: true },
      async run(input: z.infer<typeof rowDeleteInput>, ctx, env?: SaveHost): Promise<RemovedRow> {
        const userId = ctx.caller.userId;
        const scope = writeScope(userId, input.scope);
        const workflow = await Workflow.find(userId, input.id);
        if (!workflow) throw new RowWriteRefusal("Workflow not found");
        scope.require(workflow.project_id, "the workflow");
        await removeDocument({ kind: "workflow", id: workflow.id, userId, host: env });
        return { ok: true, id: workflow.id, project_id: scope.projectOf(workflow.project_id) };
      }
    },
    "entities.upsert": {
      shape: "call",
      effect: "write",
      input: entityUpsertInput,
      output: { trusted: true },
      async run(input: EntityUpsertInput, ctx): Promise<{ entity: Entity; created: boolean }> {
        const { scope: scopeInput, ...fields } = input;
        const userId = ctx.caller.userId;
        const scope = writeScope(userId, scopeInput);
        await entityAsset(userId, fields.imageAssetId, scope);
        if (fields.projectId !== undefined) scope.require(fields.projectId, "the target project");
        // With no project the search for the row to overwrite reads every project of the caller.
        else if (scope.limited) throw new RowWriteRefusal("projectId is required under a limited scope", 400);
        return entityWrites().upsertEntity({ ...fields, userId });
      }
    },
    "entities.update": {
      shape: "call",
      effect: "write",
      input: entityUpdateInput,
      output: { trusted: true },
      async run(input: EntityUpdateInput, ctx): Promise<Entity> {
        const { scope: scopeInput, ...fields } = input;
        const userId = ctx.caller.userId;
        const scope = writeScope(userId, scopeInput);
        await entityAsset(userId, fields.id, scope);
        if (fields.projectId !== undefined) scope.require(fields.projectId, "the target project");
        if (fields.imageAssetId !== undefined) {
          // A missing picture is the refusal of updateEntity, which names it.
          const picture = await Asset.find(userId, fields.imageAssetId);
          if (picture) scope.require(picture.project_id, "the entity picture");
        }
        const entity = await entityWrites().updateEntity({ ...fields, userId });
        if (!entity) throw new RowWriteRefusal("Entity not found");
        return entity;
      }
    },
    /** Removes the entity marker. The image asset stays. */
    "entities.delete": {
      shape: "call",
      effect: "write",
      input: rowDeleteInput,
      output: { trusted: true },
      async run(input: z.infer<typeof rowDeleteInput>, ctx): Promise<RemovedRow> {
        const userId = ctx.caller.userId;
        const scope = writeScope(userId, input.scope);
        const asset = await entityAsset(userId, input.id, scope);
        const removed = await entityWrites().deleteEntity({ userId, id: asset.id });
        if (!removed) throw new RowWriteRefusal("Entity not found");
        return { ok: true, id: asset.id, project_id: scope.projectOf(asset.project_id) };
      }
    }
  },
  errorOf(error) {
    if (error instanceof ScopeDenied) return { code: "NotGranted", message: error.message };
    if (error instanceof RowWriteRefusal) {
      return {
        code: error.status === 404 ? "NotFound" : "Invalid",
        message: error.message,
        status: error.status
      };
    }
    // A refusal of the document lifecycle is not matched here: the host's
    // documents.errorOf answers it with its data and API code.
    return undefined;
  }
});

export type RowsWriteClient = NodeClient<typeof rowsWrite.procedures>;
