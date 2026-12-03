# Graph authoring

**Navigation**: [Agents package rules](../AGENTS.md) → **Graph authoring**

Paths are relative to `packages/agents/` unless they name another package.

## Authoring a graph (`src/author-graph.ts`)

`authorGraph(objective, opts)` is how a graph gets written. The app-build plan
stage calls it once per operation (`app-build/build.ts`), and the
`graph-planner` and `graph-e2e` eval suites drive it directly. It streams
`ProcessingMessage`s and returns the graph.

It runs no loop of its own. `runSubAgent` drives one CodeAct child whose
allowlist carries `@nodetool-ai/sandbox-dsl`, so the child authors with the
typed pack — one generated function per node type — instead of the untyped
`node(type, props)` program the retired one-shot planner took. The belt is
discovery
(`search_nodes`, `get_node_info`, `list_nodes`), `validate_workflow`, the
Code-body harness (`validate_code`, `run_code`, `test_code`) and `find_model`
when providers are configured. With an `examples` catalog the belt also
carries `search_examples`, and the preamble tells the child to start from the
closest shipped example (`nodetool.workflows.searchExamples`). Each hit comes
back as a sandbox program from `workflowToDsl(graph, { target: "sandbox" })`:
subpath imports from `@nodetool-ai/sandbox-dsl`, no editor ids, default values
left out, ending in `return workflow(...)`. The graph comes back through `finish()` against
a `{nodes, edges}` output schema: the object is already in the sandbox, so
handing it over costs no tokens.

The prompt is assembled once. `renderWorkflowAuthoringKnowledge()`
(`prompts/workflow-authoring-knowledge.ts`) is the preamble — which node to
reach for, how `agent` steps and `if_` behave, what a Code node is — and the
DSL mechanics are NOT repeated there: `CodeActExecutor` renders
`GRAPH_DSL_PROMPT_SECTION` itself once the pack is on the allowlist.

There is no post-hoc Code-node refinement pass. A whole-graph one-shot had no
way to iterate on a Code body it wrote as a string literal, which is what such
a pass existed to fix; a CodeAct child validates and re-runs a body inside the
same loop. Without a catalog serving the pack the run fails immediately, naming the
pack, rather than spending a provider turn on an import that cannot resolve.

Tests: `tests/author-graph.test.ts` (brief, preamble, belt, plus one scripted
provider driving a real sandbox action over the real shipped pack).

## Graph programs (`src/graph-dsl.ts`)

There is one authoring form: a program that imports node factories from
`@nodetool-ai/sandbox-dsl` and ends with `return workflow(...terminals);`.
`validate_workflow({code})` takes it through `evaluateGraphProgram`, which
routes any program importing the pack to `evaluateDslProgram`. That runs it in
the QuickJS sandbox with only the pack mounted, with no fetch and no
capability modules, and returns `{nodes, edges}` plus each node's source
line. A program that throws comes back as `code_error` with its stack rewound
to the program's own lines (`codeact/action-diagnostics.ts`).

The older free-form program, `node(type, properties)` with `ref.output(slot?)`
and `return graph();`, is deprecated. `evaluateGraphDsl` still evaluates it,
and `validate_workflow` returns its report with a `deprecated_program`
warning that names the replacement. The wiring core behind it
(`src/graph-dsl-core.ts`) stays because `nodetool.workflows` uses its graph
normalizer. `GraphBuilder` (`src/graph-builder.ts`) loads either shape into a
graph and validates it structurally, alongside node-sdk's `validateGraph`.

## Source lines (`src/graph-dsl-source-lines.ts`)

Every issue about a node a program built carries `line`, the line of that
node's factory call, and its message starts with `line N: `. The pack's
`createNode` calls `globalThis.__nodetoolDslNodeCreated(nodeId, nodeType)`
when the host installed it. `DSL_SOURCE_LINES_PRELUDE` installs it and reads
the call site from the stack:

- Frames point into the guest's `user-code` module. The host passes the
  prelude-and-wrapper line count as `__dslLineOffset`, computed by
  `actionLineOffset(prelude, code)`. Without it nothing is recorded.
- QuickJS reports a call at its closing parenthesis. `callStartLines(code)`
  maps that position to the line a multi-line call starts on.
- Nodes built inside `withBuildScope` (a `map`/`choose` body or a
  `defineWorkflow()` graph) belong to a nested graph and are not recorded.
  The outer nodes `map(...)` adds carry the line of the `map` call.
- Ids restart after each `workflow()`, so the latest node with an id wins.

Three places attach the lines: `validate_workflow({code})` host-side
(`annotateNodeLines`), the `nodetool.workflows.*` methods in a CodeAct action
(`__dslAnnotateNodeLines` over the result of validate, create, update, run,
debug and resolve), and the same verbs imported from
`@nodetool-ai/sandbox-nodetool/workflows`, through the capability bridge's
result hook (`SANDBOX_CAPABILITY_RESULT_HOOK_GLOBAL`). Both CodeAct executors
mount the prelude through the virtual modules of `prepareNodetoolModules`
(`src/codeact/nodetool-api-modules.ts`) and pass the offset globals per action.

Tests: `tests/graph-dsl.test.ts`, `tests/capabilities-workflow-source-lines.test.ts`,
`tests/dsl-handle-interpolation.test.ts`, `tests/dsl-workflow-authoring.test.ts`.
