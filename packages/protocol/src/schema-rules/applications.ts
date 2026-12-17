/**
 * Refinements of the mini app document and its recipe manifest.
 * `api-schemas/applications.ts` attaches them to its schemas, and the compiled
 * checks call the same functions.
 */

import type { RuleContext } from "./registry.js";

interface RecipeGraphicElement {
  id: string;
  inputId?: string | undefined;
  kind: string;
  style?: { fill?: string | undefined; stroke?: string | undefined } | undefined;
  fallback?: unknown;
}

interface RecipeManifestShape {
  inputs: readonly { id: string; kind: string; required: boolean; choices?: readonly { value: string }[] | undefined }[];
  operations: readonly { id: string; bindingId: string }[];
  outputs: readonly { id: string; binding?: string | undefined }[];
  creativeStrategy?: { shots?: readonly { id: string; elements: readonly RecipeGraphicElement[] }[] | undefined } | undefined;
  preservationRules?: readonly { inputId: string }[] | undefined;
}

/** Recipe ids are unique, and graphics and preservation rules name declared inputs. */
export const recipeManifestReferences =
  () =>
  (manifest: RecipeManifestShape, context: RuleContext): void => {
    const inputIds = manifest.inputs.map((input) => input.id);
    const operationIds = manifest.operations.map((operation) => operation.id);
    const outputIds = manifest.outputs.map((output) => output.id);
    if (new Set(inputIds).size !== inputIds.length) context.addIssue({ code: "custom", path: ["inputs"], message: "Recipe input ids must be unique." });
    if (new Set(operationIds).size !== operationIds.length) context.addIssue({ code: "custom", path: ["operations"], message: "Recipe operation ids must be unique." });
    if (new Set(outputIds).size !== outputIds.length) context.addIssue({ code: "custom", path: ["outputs"], message: "Recipe output ids must be unique." });
    const preservationIds = manifest.preservationRules?.map((rule) => rule.inputId) ?? [];
    if (new Set(preservationIds).size !== preservationIds.length) context.addIssue({ code: "custom", path: ["preservationRules"], message: "Recipe preservation inputs must be unique." });
    const knownInputs = new Set(inputIds);
    manifest.inputs.forEach((input, index) => {
      if (input.choices && (input.kind !== "text" || new Set(input.choices.map((choice) => choice.value)).size !== input.choices.length)) context.addIssue({ code: "custom", path: ["inputs", index, "choices"], message: "Choices require a text input and unique values." });
    });
    const shots = manifest.creativeStrategy?.shots ?? [];
    if (new Set(shots.map((shot) => shot.id)).size !== shots.length) context.addIssue({ code: "custom", path: ["creativeStrategy", "shots"], message: "Recipe shot ids must be unique." });
    shots.forEach((shot, index) => {
      if (new Set(shot.elements.map((element) => element.id)).size !== shot.elements.length) context.addIssue({ code: "custom", path: ["creativeStrategy", "shots", index, "elements"], message: "Graphic element ids must be unique in a shot." });
      shot.elements.forEach((element, elementIndex) => {
        // A template-owned shape has no input: its style is its source.
        if (element.inputId === undefined) {
          if (element.kind !== "shape" || !(element.style?.fill || element.style?.stroke)) context.addIssue({ code: "custom", path: ["creativeStrategy", "shots", index, "elements", elementIndex, "inputId"], message: "Only a shape with a fill or stroke style may have no source input." });
          return;
        }
        if (!knownInputs.has(element.inputId)) context.addIssue({ code: "custom", path: ["creativeStrategy", "shots", index, "elements", elementIndex, "inputId"], message: "Graphic source must reference a Recipe input." });
        if (element.fallback && element.kind !== "asset") context.addIssue({ code: "custom", path: ["creativeStrategy", "shots", index, "elements", elementIndex, "fallback"], message: "Only an asset element can fall back to a generated image." });
      });
    });
    manifest.preservationRules?.forEach((rule, index) => {
      if (!knownInputs.has(rule.inputId)) context.addIssue({ code: "custom", path: ["preservationRules", index, "inputId"], message: "Preservation rule must reference a declared Recipe input." });
    });
  };

type InputMapping = { from: string; variableId?: string | undefined };
type OutputMapping = { to: string; variableId?: string | undefined };

interface ApplicationDocumentShape {
  schemaVersion: number;
  operations: readonly { id: string; inputs: Record<string, InputMapping>; outputs: Record<string, OutputMapping> }[];
  variables: readonly { id: string; type?: { type: string } | null | undefined }[];
  recipe?: Pick<RecipeManifestShape, "inputs" | "operations" | "outputs"> | undefined;
}

/** A recipe app's recipe names the operations, variables and outputs of its document. */
export const applicationRecipeReferences =
  () =>
  (document: ApplicationDocumentShape, context: RuleContext): void => {
    if (!document.recipe) return;
    if (document.schemaVersion < 5) context.addIssue({ code: "custom", path: ["schemaVersion"], message: "Recipe Applications require schemaVersion 5 or newer." });
    const operationIds = new Set(document.operations.map((operation) => operation.id));
    document.recipe.operations.forEach((operation, index) => {
      if (!operationIds.has(operation.bindingId)) context.addIssue({ code: "custom", path: ["recipe", "operations", index, "bindingId"], message: "Recipe operation must reference an Application operation." });
    });
    const variableIds = new Set(document.variables.map((variable) => variable.id));
    if (variableIds.size !== document.variables.length) context.addIssue({ code: "custom", path: ["variables"], message: "Recipe Application variable IDs must be unique." });
    if (operationIds.size !== document.operations.length) context.addIssue({ code: "custom", path: ["operations"], message: "Recipe Application operation IDs must be unique." });
    const recipeBindings = document.operations.filter((operation) => document.recipe?.operations.some((intent) => intent.bindingId === operation.id));
    document.recipe.inputs.forEach((input, index) => {
      const actualType = document.variables.find((variable) => variable.id === input.id)?.type?.type;
      const expectedType = input.kind === "text" || input.kind === "color" ? "str" : input.kind === "boolean" ? "bool" : input.kind === "number" ? "float" : input.kind;
      if (actualType && actualType !== expectedType && !(input.kind === "number" && actualType === "int")) context.addIssue({ code: "custom", path: ["recipe", "inputs", index], message: "Recipe input type is incompatible with its Application variable." });
      if (!variableIds.has(input.id)) context.addIssue({ code: "custom", path: ["recipe", "inputs", index, "id"], message: "Recipe input must reference an Application variable with the same ID." });
      if (input.required && !recipeBindings.some((operation) => Object.values(operation.inputs).some((mapping) => mapping.from === "variable" && mapping.variableId === input.id))) context.addIssue({ code: "custom", path: ["recipe", "inputs", index], message: "Required Recipe input must reach an Application operation." });
    });

    for (const operation of recipeBindings) {
      for (const mapping of Object.values(operation.inputs)) {
        if (mapping.from === "variable" && !variableIds.has(mapping.variableId ?? "")) context.addIssue({ code: "custom", path: ["operations"], message: "Recipe operation reads a missing Application variable." });
      }
      for (const mapping of Object.values(operation.outputs)) {
        if (mapping.to === "variable" && !variableIds.has(mapping.variableId ?? "")) context.addIssue({ code: "custom", path: ["operations"], message: "Recipe operation writes a missing Application variable." });
      }
    }
    document.recipe.outputs.forEach((output, index) => {
      const binding = output.binding ?? `var:${output.id}`;
      const match = /^op:([^/]+)\/out:(.+)$/.exec(binding);
      if (binding.startsWith("var:") && variableIds.has(binding.slice(4))) return;
      if (match && document.operations.some((operation) => operation.id === match[1] && Object.hasOwn(operation.outputs, match[2]))) return;
      context.addIssue({ code: "custom", path: ["recipe", "outputs", index], message: "Recipe output must resolve to a readable Application binding." });
    });
  };
