---
name: nodetool-workflows
description: Inspect and build NodeTool workflows, validate node schemas, manage assets, and track execution results. Use when creating, editing, or running workflow graphs.
---

# Build and manage workflows

Inspect the connected server before building a graph. Use the main
`nodetool` skill for the MCP tool discovery and execution loop. Read existing
workflows and assets before creating replacements.

1. Search the node registry and inspect the inputs, outputs, types, and
   defaults of each node. Use the schema returned by the connected server.
2. Build or edit the requested graph. Keep existing resource IDs and asset
   references intact. Do not replace or delete resources unless requested.
3. Validate the graph after every edit. Correct invalid node types, missing
   properties, incompatible edges, and missing models before any execution.
4. Use read-only checks first. Confirm before running paid generation or
   repeating an operation with side effects.
5. Start one requested run and keep its returned job or generation ID. Poll
   that same record and inspect its outputs and logs. Do not treat a run ID
   as proof of successful output.

## Workflows as TypeScript

When a local shell and the `cli-workflow` feature are available, use the
[TypeScript workflow guide](https://github.com/nodetool-ai/nodetool/blob/main/docs/mcp-server.md#workflows-as-typescript-files).
Scaffold with `npx nodetool workflows init "Workflow name"`, edit the
generated workflow, and run `npx tsc --noEmit` before execution.
Run it with `npx nodetool run workflow.ts` only when requested. Use
`npx nodetool dsl push workflow.ts` to save to the library when requested;
pushing again updates that workflow.

## Assets and results

Keep full resource IDs or the exact prefixes returned by the server.
Use the available asset tools for uploads, downloads, or image inspection.
Server file paths require a local connection. A remote connection uses
the supported asset references or upload bytes. Report the verified outputs,
job status, and actual errors.
