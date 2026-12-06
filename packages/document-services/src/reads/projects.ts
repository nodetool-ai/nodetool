/**
 * Project reads shared by the tRPC router and the read guest. They answer
 * model rows: the response describes the project folder and a running asset
 * move, which are the host's state. A read does not create the Personal
 * project, so without its row Personal is not listed.
 */

import { Project } from "@nodetool-ai/models/reads";
import { inIdOrder } from "./scope.js";

/** Most projects one list answers, as the router has always listed. */
const PROJECT_LIST_LIMIT = 100;

/** One of the caller's live projects, by full id or 12-character prefix. */
export function getProject(userId: string, id: string): Promise<Project | null> {
  return Project.findOwned(userId, id);
}

/** The caller's live projects with these full ids. */
export async function getProjects(
  userId: string,
  ids: readonly string[]
): Promise<Project[]> {
  const rows = (await Project.getMany<Project>(ids)).filter(
    (project) => project.user_id === userId && !project.deleted_at
  );
  return inIdOrder(ids, rows);
}

/** The caller's live projects, newest first: the open ones, or the archived ones. */
export function listProjects(
  userId: string,
  input: { archived?: boolean } = {}
): Promise<Project[]> {
  return Project.listByUser(userId, PROJECT_LIST_LIMIT, input.archived === true);
}
