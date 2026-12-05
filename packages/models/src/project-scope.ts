/**
 * How a read scopes rows to a project without claiming loose rows.
 *
 * `Project.migrateToPersonal` moves loose rows into Personal with `UPDATE`
 * statements. A read must not write, so a read of the Personal project also
 * answers the rows that migration would claim, and names Personal as their
 * project. The project folder sync reads loose rows the same way.
 */

import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

/** The bucket documents land in when no project is active. */
export const LOOSE_PROJECT_ID = "default";

/** The id of a user's Personal project. Its row may not exist yet. */
export function personalProjectId(userId: string): string {
  return `personal:${userId}`;
}

/** Whether a row with this project id is in no project: null, empty or the loose bucket. */
export function isLooseProjectId(projectId: string | null | undefined): boolean {
  return projectId == null || projectId === "" || projectId === LOOSE_PROJECT_ID;
}

/**
 * The condition that scopes `column` to `projectId` for `userId`. The Personal
 * project also matches the loose rows that `migrateToPersonal` would claim.
 * Any other id, the loose bucket included, matches only itself.
 */
export function projectScopeCondition(
  column: SQLWrapper,
  userId: string,
  projectId: string
): SQL {
  if (projectId !== personalProjectId(userId)) {
    return sql`${column} = ${projectId}`;
  }
  return sql`(${column} = ${projectId} OR ${column} IS NULL OR ${column} = '' OR ${column} = ${LOOSE_PROJECT_ID})`;
}

/** The project a read names for a row of `userId`: Personal for a loose row. */
export function answeredProjectId(
  userId: string,
  projectId: string | null | undefined
): string {
  return isLooseProjectId(projectId) ? personalProjectId(userId) : (projectId as string);
}
