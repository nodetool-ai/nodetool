/**
 * The Personal rule every shared read applies. A read never writes: it does
 * not claim loose rows and does not create the Personal project. The model
 * list queries already match loose rows when a read is scoped to Personal
 * (`projectScopeCondition` in `@nodetool-ai/models`). This answers each loose
 * row under the Personal id of its owner, as it reads after
 * `Project.migrateToPersonal`.
 */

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
