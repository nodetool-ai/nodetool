/**
 * `nodetool dsl push <file.ts>`: save a TypeScript DSL workflow to the local
 * library, so the editor, chat and every other surface can open and run it.
 *
 * The file is validated first, with the same checks `nodetool validate` runs.
 * The graph is then prepared with the passes `create_workflow` uses (dynamic
 * outputs, stored shape, layout, unknown types, models), and saved: a new
 * workflow, or the existing one with the same name in the project. An update
 * keeps the replaced graph as a version.
 */
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, extname, relative, resolve, sep } from "node:path";
import type { Command } from "commander";
import { z } from "zod";
import type { GraphValidationReport } from "@nodetool-ai/node-sdk";
import { printCommandError } from "@nodetool-ai/pack-manager/command-errors";
import { asJson } from "@nodetool-ai/cli-common/commands/output";
import { renderValidation } from "./validate.js";

/** The name of the version that keeps a workflow as it was before a push. */
export const DSL_PUSH_VERSION_NAME = "Before dsl push";

export interface DslPushOptions {
  /**
   * The workflow name. Defaults to the name the project's package.json gives
   * the file, else the matched workflow's name with `id`, else the file's
   * base name.
   */
  name?: string;
  /** Update this workflow instead of matching by name. */
  id?: string;
  /** The project to save into. Defaults to Personal. */
  projectId?: string;
  description?: string;
  tags?: string[];
  /** Save even when validation reports errors. */
  force?: boolean;
  userId?: string;
}

export type DslPushResult =
  | {
      ok: true;
      id: string;
      name: string;
      project_id: string;
      created: boolean;
      node_count: number;
      edge_count: number;
      report: GraphValidationReport;
    }
  | {
      ok: false;
      reason: "invalid" | "refused";
      report: GraphValidationReport;
      error?: Record<string, unknown>;
    };

/** "./caption-images.ts" → "caption-images". */
export function defaultWorkflowName(file: string): string {
  return basename(file, extname(file));
}

const projectManifest = z.object({
  nodetool: z.object({ workflows: z.record(z.string(), z.string()) }).optional()
});

/**
 * The name the nearest package.json gives a workflow file under
 * `nodetool.workflows`, keyed by the file's path relative to that package
 * (`nodetool workflows init` writes it). Null when none does.
 */
export function projectWorkflowName(file: string): string | null {
  const absolute = resolve(file);
  let directory = dirname(absolute);
  while (true) {
    const manifestPath = resolve(directory, "package.json");
    if (existsSync(manifestPath)) {
      let raw: unknown;
      try {
        raw = JSON.parse(readFileSync(manifestPath, "utf8"));
      } catch {
        return null;
      }
      const manifest = projectManifest.safeParse(raw);
      const key = relative(directory, absolute).split(sep).join("/");
      return manifest.success ? (manifest.data.nodetool?.workflows[key] ?? null) : null;
    }
    const parent = dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

/**
 * Validate a DSL file and save its workflow. The database must be open.
 * Returns the refusal instead of throwing when the graph does not pass.
 */
export async function pushDslWorkflow(
  file: string,
  options: DslPushOptions = {}
): Promise<DslPushResult> {
  const userId = options.userId ?? "1";
  const { runValidate } = await import("@nodetool-ai/cli-execution/validate/index");
  const { readFileTarget } = await import("@nodetool-ai/cli-execution/debug/target");
  const { toKernelGraph } = await import("@nodetool-ai/dsl");
  const { prepareWorkflowGraphForSave } = await import("@nodetool-ai/agents");
  const { Project, Workflow, WorkflowVersion } = await import("@nodetool-ai/models");
  const { ensurePersonalProject } = await import("@nodetool-ai/execution/service");
  const { NodeRegistry } = await import("@nodetool-ai/node-sdk");
  const { registerCliPacks } = await import("@nodetool-ai/cli-execution/packs/host");
  const { CLI_LOCAL_BUILTIN_PACK_POLICY } = await import("@nodetool-ai/cli-execution/node-registry");

  const { report } = await runValidate(file, { loadFromDb: async () => null });
  if (!report.ok && options.force !== true) {
    return { ok: false, reason: "invalid", report };
  }

  const { raw } = await readFileTarget(file);
  const envelope = raw as { graph?: unknown; nodes?: unknown; edges?: unknown };
  const authored = (envelope.graph ?? envelope) as Parameters<typeof toKernelGraph>[0];
  const registry = new NodeRegistry();
  await registerCliPacks(registry, CLI_LOCAL_BUILTIN_PACK_POLICY);

  let projectId: string;
  if (options.projectId) {
    const project = await Project.findOwned(userId, options.projectId);
    if (!project) {
      throw new Error(`Project ${options.projectId} was not found.`);
    }
    projectId = project.id;
  } else {
    projectId = (await ensurePersonalProject(userId)).id;
  }

  const byId = options.id ? await ownedWorkflow(Workflow, userId, options.id) : null;
  // With --id and no other name, the workflow keeps its own name.
  const name =
    options.name ?? projectWorkflowName(file) ?? byId?.name ?? defaultWorkflowName(file);
  const existing =
    byId ??
    ((await Workflow.paginate(userId, { projectId, limit: 1000 }))[0].find(
      (row) => row.name === name
    ) ?? null);

  const saveOptions: Parameters<typeof prepareWorkflowGraphForSave>[1] = {
    nodeRegistry: registry
  };
  if (existing) saveOptions.stored = existing.graph;
  const prepared = await prepareWorkflowGraphForSave(toKernelGraph(authored), saveOptions);
  if (!prepared.ok) {
    return { ok: false, reason: "refused", report, error: prepared.error };
  }
  const graph = prepared.graph as InstanceType<typeof Workflow>["graph"];
  const counts = { node_count: graph.nodes.length, edge_count: graph.edges.length };

  if (!existing) {
    const created = await Workflow.create<InstanceType<typeof Workflow>>({
      user_id: userId,
      name,
      description: options.description ?? "",
      tags: options.tags ?? [],
      access: "private",
      graph,
      run_mode: "workflow",
      project_id: projectId
    });
    return { ok: true, id: created.id, name, project_id: projectId, created: true, ...counts, report };
  }

  await WorkflowVersion.create({
    workflow_id: existing.id,
    user_id: userId,
    name: DSL_PUSH_VERSION_NAME,
    description: "The workflow as it was before `nodetool dsl push` replaced its graph",
    graph: existing.graph,
    version: await WorkflowVersion.nextVersion(existing.id),
    save_type: "checkpoint"
  });
  const fields: Parameters<typeof Workflow.updateFieldsIfUnchanged>[2] = { graph, name };
  if (options.description !== undefined) fields.description = options.description;
  if (options.tags !== undefined) fields.tags = options.tags;
  const updated = await Workflow.updateFieldsIfUnchanged(
    existing.id,
    existing.updated_at,
    fields,
    { ops: [{ tool: "update_graph", input: {} }] }
  );
  if (!updated) {
    throw new Error(`Workflow ${existing.id} changed while pushing. Push again.`);
  }
  return {
    ok: true,
    id: existing.id,
    name,
    project_id: existing.project_id ?? projectId,
    created: false,
    ...counts,
    report
  };
}

async function ownedWorkflow(
  workflows: typeof import("@nodetool-ai/models").Workflow,
  userId: string,
  id: string
) {
  const found = await workflows.find(userId, id);
  if (!found || found.user_id !== userId) {
    throw new Error(`Workflow ${id} was not found, or it is not yours.`);
  }
  return found;
}

interface DslPushCliOptions {
  name?: string;
  id?: string;
  project?: string;
  description?: string;
  tag?: string[];
  force?: boolean;
  json?: boolean;
}

export function registerDslCommands(program: Command): void {
  const dsl = program
    .command("dsl")
    .description("Work with TypeScript DSL workflow files (see `nodetool workflows init`)");

  dsl
    .command("push <file>")
    .description(
      "Validate a TypeScript DSL workflow file and save it to the local library. " +
        "Pushing again updates the workflow with the same name in the project."
    )
    .option(
      "--name <name>",
      "Workflow name (default: the name package.json gives the file under nodetool.workflows, " +
        "else the --id workflow's name, else the file name without extension)"
    )
    .option("--id <workflow_id>", "Update this workflow instead of matching by name")
    .option("--project <project_id>", "Project to save into (default: Personal)")
    .option("--description <text>", "Workflow description")
    .option("--tag <tag...>", "Workflow tags")
    .option("--force", "Save even when validation reports errors")
    .option("--json", "Print the result as JSON")
    .action(async (file: string, opts: DslPushCliOptions) => {
      try {
        const { setupLocalDb, LOCAL_USER_ID } = await import("@nodetool-ai/cli-local/local-db");
        await setupLocalDb();
        const pushOptions: DslPushOptions = { userId: LOCAL_USER_ID };
        if (opts.name !== undefined) pushOptions.name = opts.name;
        if (opts.id !== undefined) pushOptions.id = opts.id;
        if (opts.project !== undefined) pushOptions.projectId = opts.project;
        if (opts.description !== undefined) pushOptions.description = opts.description;
        if (opts.tag !== undefined) pushOptions.tags = opts.tag;
        if (opts.force !== undefined) pushOptions.force = opts.force;
        const result = await pushDslWorkflow(file, pushOptions);
        if (opts.json) {
          asJson(result);
        } else if (result.ok) {
          process.stdout.write(
            `${result.created ? "Created" : "Updated"} workflow "${result.name}" ` +
              `(${result.node_count} nodes, ${result.edge_count} edges)\n${result.id}\n`
          );
        } else if (result.reason === "invalid") {
          process.stderr.write(
            `${renderValidation(result.report).join("\n")}\n\nNot saved. Fix the errors, or pass --force.\n`
          );
        } else {
          process.stderr.write(`Not saved: ${JSON.stringify(result.error, null, 2)}\n`);
        }
        process.exit(result.ok ? 0 : 1);
      } catch (e) {
        process.exit(printCommandError(e, opts.json));
      }
    });
}
