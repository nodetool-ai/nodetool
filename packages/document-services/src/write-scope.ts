/**
 * The `scope` input of a row write (daemon.md 5.4). The native daemon passes
 * the projects of a limited session, and the write refuses a row of another
 * project with `ScopeDenied`. A caller that passes no scope is not limited.
 */

import { z } from "zod";
import { answeredProjectId } from "@nodetool-ai/models/reads";
import {
  ScopeDenied,
  isLimited,
  parseProjectScope,
  requireInScope,
  type ProjectScope
} from "./reads/scope.js";

/** The `scope` field, as an operation input carries it before the check. */
export const scopeField = {
  scope: z
    .looseObject({ projects: z.union([z.string(), z.array(z.string())]).nullish() })
    .optional()
};

type ScopeFieldInput = z.infer<z.ZodObject<typeof scopeField>>["scope"];

/** The check of one write: the caller, and the projects the write may touch. */
export interface WriteScope {
  /** Whether the scope names a set of projects. */
  limited: boolean;
  /** Throws `ScopeDenied` when the project is outside the scope. */
  require(projectId: string | null | undefined, what: string): void;
  /** The project id a read answers for `projectId`. */
  projectOf(projectId: string | null | undefined): string;
}

export function writeScope(userId: string, input: ScopeFieldInput): WriteScope {
  const scope: ProjectScope | undefined = parseProjectScope(input);
  const projectOf = (projectId: string | null | undefined): string =>
    answeredProjectId(userId, projectId);
  return {
    limited: isLimited(scope),
    require: (projectId, what) => requireInScope(scope, userId, projectId, what),
    projectOf
  };
}

export { ScopeDenied };
