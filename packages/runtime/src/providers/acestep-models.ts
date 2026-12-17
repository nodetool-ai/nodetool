/**
 * The ACE-Step 1.5 GGUF files the acestep provider asks `ace-server` for.
 *
 * `ace-server` names every model by its file name in the `--models` folder
 * (acestep.cpp `src/model-registry.h:33`), and a request selects one through
 * `synth_model` and `lm_model`. A model id here is therefore the file name.
 * The files come from the Hugging Face repository below, as acestep.cpp
 * `models.sh` and `docs/ARCHITECTURE.md:61-86` list them.
 */
import { ACESTEP_MODELS_REPO, aceStepDitModel, aceStepModelFile } from "@nodetool-ai/config";

/**
 * The model catalog (repository, file names, first-run set) lives in
 * `@nodetool-ai/config` (`acestep-models.ts`), where the installer reads it.
 * This file keeps the provider's routing only.
 */
export const ACESTEP_REPO_ID = ACESTEP_MODELS_REPO;

export const ACESTEP_TURBO_DIT = aceStepModelFile("ditTurbo").file;
export const ACESTEP_BASE_DIT = aceStepModelFile("ditBase").file;
export const ACESTEP_XL_BASE_DIT = "acestep-v15-xl-base-Q8_0.gguf";

/**
 * Tasks a turbo DiT cannot run (`ARCHITECTURE.md:395-405`): lego, extract
 * and complete need a base or SFT DiT.
 */
const BASE_ONLY_TASKS: ReadonlySet<string> = new Set(["lego", "extract", "complete"]);

/** Whether a DiT file is a turbo variant (turbo, turbo-shift1, xl-turbo, ...). */
function isTurboDit(file: string): boolean {
  return /turbo/i.test(file);
}

/** The base DiT of the same size as a turbo DiT: XL turbo variants pair with the XL base. */
function baseDitFor(turbo: string): string {
  return aceStepDitModel(turbo)?.size === "XL" || /-xl-/i.test(turbo) ? ACESTEP_XL_BASE_DIT : ACESTEP_BASE_DIT;
}

/**
 * The DiT for a task (BE-3): the turbo DiT for Generate and Regenerate, the
 * base DiT for Add instrument. A requested DiT is kept when it can run the
 * task. A turbo DiT asked to run a base-only task is replaced by the base DiT
 * of its size, because `ace-server` would otherwise load a model that cannot
 * do the job. When `available` names the files on disk and the XL base is not
 * among them, the 2B base runs the task instead.
 */
export function aceStepDitFor(task: string, requested?: string, available?: ReadonlySet<string>): string {
  const wanted = requested?.trim();
  const baseOnly = BASE_ONLY_TASKS.has(task);
  if (wanted && !(baseOnly && isTurboDit(wanted))) {
    return wanted;
  }
  if (!baseOnly) {
    return ACESTEP_TURBO_DIT;
  }
  const base = wanted ? baseDitFor(wanted) : ACESTEP_BASE_DIT;
  return available && !available.has(base) ? ACESTEP_BASE_DIT : base;
}
