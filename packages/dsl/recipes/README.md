# DSL recipes

Each file is a complete workflow for one construct that is easy to get wrong.
`tests/recipes.test.ts` type-checks every recipe with the compiler options a
`nodetool workflows init` project uses, and runs it.

| Construct | Recipe |
|---|---|
| Streaming outputs: collect, take, count, last item | [streaming.ts](streaming.ts) |
| Map over a list | [map.ts](map.ts) |
| Branch at run time | [choose.ts](choose.ts) |
| Code node and Template node dynamic handles | [dynamic-handles.ts](dynamic-handles.ts) |
| Model refs on AI nodes | [model-refs.ts](model-refs.ts) |

The package ships this folder, so a project that depends on
`@nodetool-ai/dsl` has it in `node_modules/@nodetool-ai/dsl/recipes/`.

Run one with `nodetool run recipes/<file>.ts`. `model-refs.ts` needs an
OpenAI key. Its test serves the model from a `ScriptedProvider` through
`RunOptions.providerResolver`.
