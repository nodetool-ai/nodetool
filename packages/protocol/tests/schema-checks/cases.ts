/**
 * The values each compiled schema is compared with zod on: the examples,
 * samples made from the schema, and seeded mutations of both.
 */

import { leafProbes, mutations, sample } from "./corpus.js";
import { schemaOf, type Target } from "./targets.js";

/** Mutations per compiled schema. The main schemas of a document kind get more. */
const MAIN = new Set([
  "timelineDocument", "timelineUpdateInput", "graph", "updateInput", "scriptDocument", "scriptUpdateInput",
  "storyboardDocument", "storyboardUpdateInput", "imageDocumentData", "imageDocumentUpdateInput"
]);

export function* casesFor(target: Target): Generator<unknown> {
  const schema = schemaOf(target);
  const examples = target.examples();
  const bases: unknown[] = [...examples];
  for (let seed = 0; seed < 12; seed++) bases.push(sample(schema, seed, true));
  for (let seed = 0; seed < 6; seed++) bases.push(sample(schema, 100 + seed, false));
  const budget = MAIN.has(target.name) ? 3000 : 400;
  const per = Math.max(20, Math.ceil(budget / bases.length));
  yield* bases;
  // The examples pass zod, so their mutations reach the accepting path more often than the samples'.
  for (let i = 0; i < bases.length; i++) yield* mutations(bases[i], i + 1, i < examples.length ? per * 3 : per);
  // Every field path once with every bad value, on the smallest examples and on a sample.
  const probeLimit = MAIN.has(target.name) ? 300 : 60;
  const small = examples.filter((e) => JSON.stringify(e).length < 40_000).slice(0, 2);
  for (const base of [...small, bases[examples.length]]) yield* leafProbes(base, probeLimit);
}

/** A stable text of a safeParse result: verdict, then the output or the issues. */
export function resultText(result: { success: boolean; data?: unknown; error?: { issues: unknown[] } }): string {
  return result.success
    ? `ok ${JSON.stringify(result.data)}`
    : `fail ${JSON.stringify(result.error!.issues)}`;
}
