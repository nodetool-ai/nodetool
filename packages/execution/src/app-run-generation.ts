/**
 * The app-run bookkeeping of a full host: which generations a mini-app run
 * produced and what the run cost, over the models. The generation services
 * call it through {@link GenerationAppRunHooks}.
 */
import {
  GenerationAttempt,
  GenerationOutput,
  attachGenerationToAppRun,
  reconcileAppRunCost
} from "@nodetool-ai/models";
import type { GenerationAppRunHooks } from "@nodetool-ai/generation-services";

export { appRunGenerationMetadata } from "@nodetool-ai/generation-services";

/** The generation fields the bookkeeping reads. */
interface AppRunGeneration {
  readonly id: string;
  readonly user_id: string;
  readonly provider: string;
  readonly metadata: Record<string, unknown> | null;
  readonly asset_ids?: string[] | null;
}

/** The output fields the bookkeeping reads. */
interface AppRunOutput {
  readonly id: string;
  readonly status: string;
}

/** Recovery uses the accepted association, never a process-local context. */
export async function attachAppRunGenerationOutputs(
  generation: AppRunGeneration | null,
  outputs: readonly AppRunOutput[]
): Promise<void> {
  if (!generation) {
    return;
  }
  const runId = generation.metadata?.app_run_id;
  const ownerId = generation.metadata?.app_run_user_id;
  if (typeof runId !== "string" || ownerId !== generation.user_id) {
    return;
  }
  for (const output of outputs) {
    if (output.status !== "ready") {
      continue;
    }
    await attachGenerationToAppRun(
      generation.user_id,
      runId,
      generation.id,
      output.id
    );
  }
  await reconcileAppRunCost(generation.user_id, runId);
}

/** Legacy provider calls already own a prediction row. Add output references only. */
export async function attachLegacyAppRunGeneration(
  generation: AppRunGeneration
): Promise<void> {
  if (typeof generation.metadata?.app_run_id !== "string") {
    return;
  }
  const assets = generation.asset_ids ?? [];
  if (!assets.length) {
    return;
  }
  const { attempt } = await GenerationAttempt.ensureForGeneration({
    generation_id: generation.id,
    provider: generation.provider
  });
  const outputs: GenerationOutput[] = [];
  for (const [index, assetId] of assets.entries()) {
    const output = await GenerationOutput.upsertOutput({
      generation_id: generation.id,
      attempt_id: attempt.id,
      output_key: `app-run:${assetId}`,
      output_index: index,
      output_type: "media"
    });
    const ready = await GenerationOutput.transition(output.id, {
      status: "ready",
      asset_id: assetId
    });
    if (ready) {
      outputs.push(ready);
    }
  }
  await attachAppRunGenerationOutputs(generation, outputs);
}

/** The app-run hooks a full host passes to the generation services. */
export const modelsAppRunHooks: GenerationAppRunHooks = {
  attachOutputs: attachAppRunGenerationOutputs,
  attachLegacy: attachLegacyAppRunGeneration,
  refreshCost: async (userId, runId) => {
    await reconcileAppRunCost(userId, runId);
  }
};
