/**
 * Which project a newly created document belongs to.
 *
 * A create call may name one, and a run may be bound to one — a chat in a
 * project's own agent panel is. Without either, the document lands in the
 * loose `default` bucket. The run's project is a fallback, never an override:
 * a call that names a project means it.
 */

import { isNonBlankString, isString } from "../utils/type-guards.js";
import type { CapabilityRun } from "./types.js";
import { resolveCapabilityMethod } from "./store-port.js";

export const DEFAULT_PROJECT_ID = "default";

export function resolveProjectId(
  run: CapabilityRun,
  params: Record<string, unknown>
): string {
  const named = params["project_id"];
  if (isNonBlankString(named)) return named.trim();
  if (isNonBlankString(run.projectId)) return run.projectId.trim();
  return DEFAULT_PROJECT_ID;
}

/**
 * Normalize an optional `directory` parameter for project-folder asset writes.
 * `"."` and `"/"` name the project root (`""`). `undefined` leaves the caller's
 * default directory (`Generated/` or `Imported/`) intact.
 */
export function parseOptionalDirectoryParam(
  params: Record<string, unknown>
): { directory: string | undefined } | { error: string } {
  const raw = params["directory"];
  if (raw === undefined || raw === null) return { directory: undefined };
  if (!isString(raw)) {
    return { error: "directory must be a string." };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { directory: undefined };
  if (trimmed === "." || trimmed === "/") return { directory: "" };
  return { directory: trimmed };
}

/**
 * Resolve an explicit caller-supplied `project_id` parameter to its canonical
 * owned project id. Accepts full 32-char hex ids, `personal:<user_id>`, and
 * unique 12-char hex prefixes within the caller's owned projects; rejects
 * missing, unowned, deleted, or ambiguous ids before any write or generation.
 */
export async function resolveOwnedProjectIdParam(
  run: CapabilityRun,
  params: Record<string, unknown>
): Promise<{ projectId: string | undefined } | { error: string }> {
  const raw = params["project_id"];
  if (raw === undefined || raw === null) {
    return { projectId: undefined };
  }
  if (!isString(raw) || raw.trim() === "") {
    return { error: "project_id must be a non-empty string." };
  }
  const named = raw.trim();
  const userId = run.context.userId;
  if (!isNonBlankString(userId)) {
    return { error: "No user is bound to this session." };
  }
  const personalId = `personal:${userId}`;
  if (named === personalId) {
    const ownsProject = await resolveCapabilityMethod(run, "ownsProject");
    if (ownsProject) {
      await ownsProject({ userId, projectId: personalId });
    }
    return { projectId: personalId };
  }
  const getProject = await resolveCapabilityMethod(run, "getProject");
  if (!getProject) {
    return { error: "Project lookup is not available on this store." };
  }
  try {
    const project = await getProject({ userId, id: named });
    if (!project) {
      return { error: `Project ${named} was not found.` };
    }
    return { projectId: project.id };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

/**
 * Which project a run reads library rows from. The web app claims every loose
 * row for the user's Personal project (`Project.preparePersonal`), so a run
 * with no project that read `default` literally found nothing it had saved
 * once the app had refreshed. The loose scope reads Personal, the way the
 * resources router resolves it.
 */
export async function resolveReadProjectId(
  run: CapabilityRun,
  params: Record<string, unknown>
): Promise<string> {
  const projectId = resolveProjectId(run, params);
  const userId = run.context.userId;
  if (projectId !== DEFAULT_PROJECT_ID || !isNonBlankString(userId)) {
    return projectId;
  }
  const personalId = `personal:${userId}`;
  const ownsProject = await resolveCapabilityMethod(run, "ownsProject");
  if (ownsProject) {
    await ownsProject({ userId, projectId: personalId });
  }
  return personalId;
}
