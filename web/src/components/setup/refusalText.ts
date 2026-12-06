/**
 * A flow's refusal reason in the creator's language.
 *
 * The hooks behind the guided flows state why they refused or failed in
 * English. The same sentence is returned to the agent's tools, stored on the
 * document and compared in code, so it stays the reason's identity. This maps
 * it to its catalog entry where a person reads it. A reason with no entry,
 * such as a provider's own message, is shown as it came.
 */

import type { TFunction } from "i18next";

const EXACT: Record<string, string> = {
  "Write a brief before directing.": "director.briefFirst",
  "Pick a model before directing.": "director.pickModel",
  "The Director is already writing this storyboard. Wait for it to finish, or cancel it.":
    "director.inProgress",
  "The write was canceled.": "script.writeCanceled",
  "This script is not open.": "script.notOpen",
  "Write a brief before writing the script.": "script.briefFirst",
  "Pick a model before writing the script.": "script.pickModel",
  "This script is already being written.": "script.alreadyWriting",
  "This script is being voiced. Write it again once voicing finishes.":
    "script.beingVoiced",
  "The brief, category or step changed while the plan was being written. Plan the steps again.":
    "plan.setAside",
  "Describe the task before planning.": "plan.describeFirst",
  "Planning was canceled.": "plan.canceled",
  "The planner did not return a plan. Try again, or edit the steps by hand.":
    "plan.noPlan",
  "Connect a provider to plan this, or start from one of the examples.":
    "plan.connectProvider",
  "Write what the video is before planning the beats.": "beats.describeFirst",
  "The video setup changed while the beats were being planned. Plan the beats again.":
    "beats.inputsChanged",
  "The beats are already being planned. Wait for that plan, or cancel it.":
    "beats.inProgress",
  "The plan was canceled before it was written.": "beats.canceled",
  "Choose a format before planning the beats.": "beats.chooseFormat",
  "Describe the image before refining the brief.": "refine.describeFirst",
  "The model did not return a brief. Try again.": "refine.noBrief",
  "The test run completed without producing output.": "build.noOutput",
  "The test run failed.": "build.runFailed",
  "The build was canceled.": "build.canceled",
  "No node reported an error.": "build.noNodeError",
  "The test run did not return a job id.": "build.noJobId",
  "That file could not be read as an image.": "upload.notImage",
  "This document has no layer to place the image on.": "upload.noLayer",
  "Plan the beats before generating the video.": "generate.planFirst",
  "The prepared video no longer matches the reviewed plan. Prepare it again before submitting.":
    "generate.mismatch",
  "Could not save the prepared video. No generation requests were submitted.":
    "generate.notSaved",
  "This subtitle file holds no cues.": "imports.noCues"
};

/** Reasons that carry a detail: the sentence's shape, its entry, the detail's name. */
const PATTERNS: readonly (readonly [RegExp, string, string])[] = [
  [
    /^The imported source for beat (\d+) is no longer on the timeline\.$/,
    "generate.sourceMissing",
    "beat"
  ],
  [
    /^This CSV is missing the (.+) columns?\. Add (?:it|them) and import again\.$/,
    "imports.csvMissingColumns",
    "columns"
  ]
];

const PREFIX = "flowShell.refusals.";

export function refusalText(reason: string, t: TFunction): string;
export function refusalText(
  reason: string | null | undefined,
  t: TFunction
): string | null;
export function refusalText(
  reason: string | null | undefined,
  t: TFunction
): string | null {
  if (reason === null || reason === undefined) {
    return null;
  }
  const key = EXACT[reason];
  if (key !== undefined) {
    return t(PREFIX + key);
  }
  for (const [shape, entry, name] of PATTERNS) {
    const match = shape.exec(reason);
    if (match) {
      return t(PREFIX + entry, { [name]: match[1] });
    }
  }
  return reason;
}

/** Every reason with an entry, for the test that reads each from its hook. */
export const REFUSAL_REASONS: readonly string[] = Object.keys(EXACT);

export default refusalText;
