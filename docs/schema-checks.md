# Compiled schema checks

The server checks documents and rows with compiled functions, not with a Zod
parse. Because generated modules import no `zod` and use no `eval` or
`Function`, QuickJS guests can run them as well. Zod stays the language the
schemas are written in. A generator turns each listed Zod schema into plain
TypeScript with the same result as Zod: the same output (defaults, stripped
unknown keys, transforms) and, on failure, the same issues (path, code,
message).

## Files

| Path | Content |
|---|---|
| `packages/protocol/scripts/generate-schema-checks.ts` | The generator and the list of compiled schemas (`COMPILED_SCHEMAS`) |
| `packages/protocol/src/schema-checks/<module>.ts` | Generated. One module per `src/api-schemas/` module |
| `packages/protocol/src/schema-checks/runtime.ts` | Issue messages, abort rules, intersections and the parse surface |
| `packages/protocol/src/schema-rules/` | Refinements and transforms that both Zod and the generated code call |
| `packages/protocol/tests/schema-checks/` | The contract test against Zod |

The generator lives next to the schemas it reads, in the protocol package, as
the timeline C++ generator does. It imports the Zod schemas, so it runs at
build time only. A generated module has no run-time import of `zod`, and it
uses no `eval` or `Function`, which the guests remove.

## Commands

```bash
npm run generate:schema-checks        # write the modules
npm run generate:schema-checks:check  # fail when a module differs from the schemas
```

Run the generator after a change to a compiled schema, and commit the result.

## Callers

Each compiled schema has a facade with the name of the Zod schema. It has
`parse`, `safeParse`, `parseAsync`, `safeParseAsync` and the Standard Schema
`~standard` property, so a tRPC `.input` or `.output` and a `parse` call site
change only the import:

```ts
import { timelineDocument } from "@nodetool-ai/protocol/schema-checks/timeline.js";
```

A failed `parse` throws `SchemaCheckError`. Its `issues`, `message` and
`flatten()` match `ZodError`. The tRPC error formatter reads both.

A facade has no Zod methods such as `.extend` or `.optional`. To build a new
schema from a compiled one, compose the Zod schema in `src/api-schemas/` and
add the result to `COMPILED_SCHEMAS`.

## Supported constructs

Types: `string`, `number`, `int` and the other number formats, `boolean`,
`null`, `never`, `unknown`, `any`, `enum`, `literal`, `optional`, `nullable`,
`default` with a constant value, `array`, `object` (strip, strict, passthrough
and a catchall schema), `record` with a key schema without fixed values,
`tuple`, `union`, `discriminatedUnion`, `intersection`, `lazy`, `pipe`,
`preprocess` and `transform`.

Checks: `min`, `max`, `length`, `gt`, `gte`, `lt`, `lte`, `regex`, `trim`,
`toLowerCase`, `toUpperCase`, `refine` and `superRefine`.

The generator fails on any other construct and names the schema path and the
construct, for example `Unsupported construct "date" at timeline.timelineDocument.createdAt`.
There is no fallback to Zod at run time.

## Refinements and transforms

The generated code cannot copy a closure. A refinement, a transform or a
message function must come from a factory in `src/schema-rules/` and be made
with `rule()`. The generator imports the same factory and calls it with the
same arguments, which must be JSON values:

```ts
.refine(rule(hasAnyField), { message: "At least one field must be provided" })
.check(superRefineRule(controllerLaneShape))
z.preprocess(rule(withRawDocument), patchTimelineInput.and(...))
```

A constant message (`{ message: "..." }` or a string) needs no rule.

## Contract test

`tests/schema-checks/compiled-contract.test.ts` compares every compiled schema
with Zod: verdict, output, issues and the error message, which holds the
issues as JSON in key order. The
values are the shipped examples, samples made from the schema, seeded
mutations of both, and every field path set to each bad value. Each document
kind gets more than 2000 values. The test also checks that the listed schemas
and the generated modules agree, that an unknown construct fails the
generator, and that no generated module imports Zod at run time.
