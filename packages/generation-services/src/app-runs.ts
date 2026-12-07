/**
 * Mini-app runs record which generations a run produced and what the run
 * cost. That bookkeeping is a feature of the full server, so the full server
 * supplies it as hooks and the sidecar leaves them out. A generation names
 * its run in `metadata.app_run_id`.
 */
import type {
  AppRunContext,
  GenerationOutputRecord,
  GenerationRecord
} from "@nodetool-ai/runtime";

export interface GenerationAppRunHooks {
  /**
   * Associate the ready outputs of a generation with the run its metadata
   * names, then refresh the run's cost. A generation with no run is ignored.
   */
  attachOutputs(
    generation: GenerationRecord,
    outputs: readonly GenerationOutputRecord[]
  ): Promise<void>;
  /**
   * A ledger row the durable lifecycle does not own: add an output reference
   * for each of its assets to its run.
   */
  attachLegacy(generation: GenerationRecord): Promise<void>;
  /** Refresh the cost total of one run. */
  refreshCost(userId: string, runId: string): Promise<void>;
}

/** The metadata that names the run of a generation. */
export function appRunGenerationMetadata(
  context?: AppRunContext
): Record<string, unknown> {
  return context
    ? {
        app_run_id: context.appRunId,
        app_instance_id: context.instanceId,
        app_run_user_id: context.userId
      }
    : {};
}

/** The run id a generation's metadata names, or null. */
export function appRunIdOf(generation: GenerationRecord | null): string | null {
  const runId = generation?.metadata?.app_run_id;
  return typeof runId === "string" ? runId : null;
}
