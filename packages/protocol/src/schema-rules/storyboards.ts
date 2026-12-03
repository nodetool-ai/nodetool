/**
 * Refinements and transforms of the storyboard document.
 * `api-schemas/storyboards.ts` attaches them to its schemas, and the compiled
 * checks call the same functions.
 */

import { isString } from "../predicates.js";
import type { RuleContext } from "./registry.js";

/** Element ids are non-empty and unique, and each element names its content. */
export const shotGraphicsElements =
  () =>
  (
    graphics: {
      elements?:
        | readonly {
            id: string;
            kind?: string | undefined;
            text?: string | undefined;
            asset_id?: string | undefined;
            entity_id?: string | undefined;
            protected_input_id?: string | undefined;
          }[]
        | undefined;
    },
    context: RuleContext
  ): void => {
    const ids = graphics.elements?.map((element) => element.id) ?? [];
    if (ids.some((id) => id.trim().length === 0) || new Set(ids).size !== ids.length) {
      context.addIssue({ code: "custom", path: ["elements"], message: "Graphics element ids must be non-empty and unique within a shot." });
    }
    graphics.elements?.forEach((element, index) => {
      if (element.kind === "text" && element.text === undefined) {
        context.addIssue({ code: "custom", path: ["elements", index, "text"], message: "Text graphics need exact text." });
      }
      if (element.kind === "asset" && !element.asset_id && !element.entity_id && !element.protected_input_id) {
        context.addIssue({ code: "custom", path: ["elements", index], message: "Asset graphics need asset_id or entity_id." });
      }
    });
  };

/**
 * A one-sentence camera string, as agents and older imports write it, read as
 * the structured direction. Any other value passes through.
 */
export const cameraFromSentence = () => <T>(value: T): T | { movement: string } | undefined => {
  if (!isString(value)) return value;
  const text = value.trim();
  return text ? { movement: text } : undefined;
};

/** Transitions, scenes and continuities name shots and acts of this screenplay. */
export const screenplayReferences =
  () =>
  (
    screenplay: {
      shots: readonly { id: string }[];
      motion_design?:
        | {
            transitions?: readonly { from_shot_id: string; to_shot_id: string }[] | undefined;
            continuities?: readonly { id: string; shot_ids: readonly string[] }[] | undefined;
          }
        | undefined;
      acts?: readonly { id: string }[] | undefined;
      scenes?: readonly { act_id?: string | undefined }[] | undefined;
    },
    context: RuleContext
  ): void => {
    const shotIds = new Set(screenplay.shots.map((shot) => shot.id));
    screenplay.motion_design?.transitions?.forEach((transition, index) => {
      if (!shotIds.has(transition.from_shot_id) || !shotIds.has(transition.to_shot_id)) {
        context.addIssue({ code: "custom", path: ["motion_design", "transitions", index], message: "Transition references a shot that is not in this screenplay." });
      }
    });
    const actIds = new Set(screenplay.acts?.map((act) => act.id) ?? []);
    if (actIds.size !== (screenplay.acts?.length ?? 0)) {
      context.addIssue({ code: "custom", path: ["acts"], message: "Act ids must be unique." });
    }
    screenplay.scenes?.forEach((scene, index) => {
      if (scene.act_id !== undefined && !actIds.has(scene.act_id)) {
        context.addIssue({ code: "custom", path: ["scenes", index, "act_id"], message: "Scene references an act that is not in this screenplay." });
      }
    });
    screenplay.motion_design?.continuities?.forEach((continuity, index) => {
      if (continuity.id.trim().length === 0 || continuity.shot_ids.some((id) => !shotIds.has(id))) {
        context.addIssue({ code: "custom", path: ["motion_design", "continuities", index], message: "Continuity needs a non-empty id and only existing shot ids." });
      }
    });
  };
