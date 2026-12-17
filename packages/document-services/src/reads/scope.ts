/**
 * The Personal rule every shared read applies. A read never writes: it does
 * not claim loose rows and does not create the Personal project. The model
 * list queries already match loose rows when a read is scoped to Personal
 * (`projectScopeCondition` in `@nodetool-ai/models`). This answers each loose
 * row under the Personal id of its owner, as it reads after
 * `Project.migrateToPersonal`.
 */

import { z } from "zod";
import { answeredProjectId, isLooseProjectId } from "@nodetool-ai/models/reads";

/** A row with an owner and a project. */
export interface ProjectRow {
  user_id: string;
  project_id?: string | null;
}

/**
 * `row` as a read answers it: a copy that names its owner's Personal project
 * when the row is loose, else the row itself. A row that carries no project
 * field comes back as it is. The copy keeps the model class, so its response
 * methods still work. The stored row is not changed.
 */
export function underPersonal<T extends ProjectRow>(row: T): T {
  if (row.project_id === undefined || !isLooseProjectId(row.project_id)) return row;
  // SAFETY: the copy has the prototype and every own field of `row`, so it is a T.
  const copy = Object.assign(Object.create(Object.getPrototypeOf(row) as object), row) as T;
  copy.project_id = answeredProjectId(row.user_id, row.project_id);
  return copy;
}

/** `ids` in input order, without repeats, as a getMany answers them. */
export function inIdOrder<T extends { id: string }>(
  ids: readonly string[],
  rows: readonly T[]
): T[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const out: T[] = [];
  for (const id of new Set(ids)) {
    const row = byId.get(id);
    if (row) out.push(row);
  }
  return out;
}

/**
 * The projects one request may touch. The native daemon builds it from the
 * app manifest and passes it as the `scope` input of an operation (daemon.md
 * 5.4). A caller that passes none is not limited: the server's routers
 * authorize by owner and role alone.
 */
export interface ProjectScope {
  /** Every project of the owner, or these project ids. */
  projects: "*" | readonly string[];
}

/** The `scope` field as an operation input carries it, before the check. */
export interface ProjectScopeInput {
  projects?: string | readonly string[] | null;
}

/** An operation outside the request's {@link ProjectScope}. */
export class ScopeDenied extends Error {
  readonly code = "NotGranted";
  constructor(message: string) {
    super(message);
    this.name = "ScopeDenied";
  }
}

const projectScopeShape = z.object({
  projects: z.union([z.literal("*"), z.array(z.string())])
});

/** The error of a `scope` input that has another shape. */
class ScopeInvalid extends Error {
  readonly code = "Invalid";
  readonly status = 400;
}

/**
 * The `scope` field of an operation input. A missing field is no limit. A
 * field of another shape is refused, so a malformed scope never widens a
 * request.
 */
export function parseProjectScope(
  value: ProjectScopeInput | null | undefined
): ProjectScope | undefined {
  if (value === undefined) return undefined;
  const parsed = projectScopeShape.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new ScopeInvalid('scope.projects must be "*" or an array of project ids');
}

/** Whether `scope` limits a request to a set of projects. */
export function isLimited(
  scope: ProjectScope | undefined
): scope is { projects: readonly string[] } {
  return scope !== undefined && scope.projects !== "*";
}

/**
 * Whether `scope` covers the project of a row, by the id a read answers: a
 * loose row is in its owner's Personal project.
 */
export function scopeCovers(
  scope: ProjectScope | undefined,
  ownerId: string,
  projectId: string | null | undefined
): boolean {
  if (!isLimited(scope)) return true;
  return scope.projects.includes(answeredProjectId(ownerId, projectId));
}

/** Throws {@link ScopeDenied} when `scope` does not cover the row's project. */
export function requireInScope(
  scope: ProjectScope | undefined,
  ownerId: string,
  projectId: string | null | undefined,
  what: string
): void {
  if (!scopeCovers(scope, ownerId, projectId)) {
    throw new ScopeDenied(`${what} is in a project outside the granted scope`);
  }
}
