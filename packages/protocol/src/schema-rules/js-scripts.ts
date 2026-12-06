/**
 * Message functions of the JS script document. `api-schemas/js-scripts.ts`
 * attaches them to its schemas, and the compiled checks call the same
 * functions.
 */

/** The message for a test case that carries keys the document does not declare. */
export const unrecognizedTestFieldsMessage =
  () =>
  (issue: { code?: string; keys?: readonly string[] }): string | undefined =>
    issue.code === "unrecognized_keys"
      ? `Unrecognized test field(s): ${(issue.keys ?? []).join(", ")}. Use expect for final outputs and expectedStreamed for ordered emitted values.`
      : undefined;
