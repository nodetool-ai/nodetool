/**
 * The Drizzle side of the run trace methods of the store port
 * (docs/plans/native-apps/sidecar.md, section 5). Each method's contract and
 * its daemon mapping are on the port, in `@nodetool-ai/runtime-core`.
 */
import {
  getRunTrace,
  registerRunTrace,
  registerRunTraceParents,
  setRunTraceRoot,
  settleRunTrace
} from "@nodetool-ai/models";
import type { ProcessingContextModelInterfaces } from "@nodetool-ai/runtime";

export type RunTraceModelInterfaces = Required<
  Pick<
    ProcessingContextModelInterfaces,
    | "registerRunTrace"
    | "getRunTrace"
    | "setRunTraceRoot"
    | "registerRunTraceParents"
    | "settleRunTrace"
  >
>;

export function runTraceModelInterfaces(): RunTraceModelInterfaces {
  return {
    registerRunTrace: ({ userId, run }) =>
      registerRunTrace(userId, { ...run, parents: [...run.parents] }),
    getRunTrace: ({ userId, runId }) => getRunTrace(userId, runId),
    setRunTraceRoot: ({ userId, runId, spanId }) =>
      setRunTraceRoot(userId, runId, spanId),
    registerRunTraceParents: ({ userId, runId, parents }) =>
      registerRunTraceParents(userId, runId, [...parents]),
    settleRunTrace: ({ userId, runId, outcome }) =>
      settleRunTrace(userId, runId, outcome)
  };
}
