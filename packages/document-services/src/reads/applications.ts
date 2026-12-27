/**
 * Application (mini app) reads shared by the read guest and the native
 * daemon's oracle. They answer as the `applications` router of the server:
 * the stored project, and a list of one project or all, newest first.
 */

import { Application } from "@nodetool-ai/models/reads";
import {
  applicationResponse,
  type ApplicationListItem
} from "@nodetool-ai/protocol/api-schemas/applications.js";
import { hasDocumentRole, loadSharedDocument } from "../access.js";
import { inIdOrder } from "./scope.js";

type ApplicationResponse = ReturnType<typeof applicationResponse.parse>;

/** The list reads every app when it filters by workflow, as the server's list does. */
const ALL_APPS_LIMIT = 10_000;

export function toApplicationListItem(app: Application): ApplicationListItem {
  const document = app.toDocument();
  return {
    id: app.id,
    projectId: app.project_id,
    name: app.name,
    description: app.description,
    operationCount: document.operations.length,
    isRecipe: document.recipe !== undefined,
    recipeSlug: document.recipe?.slug ?? null,
    recipeCategory: document.recipe?.category ?? null,
    updatedAt: app.updated_at
  };
}

/** An application the caller may view: the owner's, or one shared with them. */
export async function getApplication(
  userId: string,
  id: string
): Promise<ApplicationResponse | null> {
  const app = await loadSharedDocument("application", id, userId);
  if (!app || !(await hasDocumentRole("application", app, userId, "viewer"))) return null;
  return applicationResponse.parse(app.toResponse());
}

/** The applications with these full ids that the caller may view. */
export async function getApplications(
  userId: string,
  ids: readonly string[]
): Promise<ApplicationResponse[]> {
  const out: ApplicationResponse[] = [];
  for (const app of inIdOrder(ids, await Application.getMany<Application>(ids))) {
    if (await hasDocumentRole("application", app, userId, "viewer")) {
      out.push(applicationResponse.parse(app.toResponse()));
    }
  }
  return out;
}

/**
 * The caller's applications as list items, of one project or all. With
 * `workflowId`, only the apps with an operation that runs that workflow.
 */
export async function listApplications(
  userId: string,
  input: { projectId?: string; workflowId?: string }
): Promise<ApplicationListItem[]> {
  const limit = input.workflowId ? ALL_APPS_LIMIT : undefined;
  const apps = input.projectId
    ? await Application.listByProject(input.projectId, userId, limit)
    : await Application.listByUser(userId, limit);
  const matching = input.workflowId
    ? apps.filter((app) =>
        app.toDocument().operations.some((operation) => operation.workflowId === input.workflowId)
      )
    : apps;
  return matching.map(toApplicationListItem);
}
