# @nodetool-ai/service-module

Defines typed service modules that execute identically in Node.js and inside
the native QuickJS host. Each module declares typed inputs, outputs, and
streaming or transactional operations over a common contract.

## Exports

- `@nodetool-ai/service-module` (`./index`) — public types, `createNodeClient`,
  and call runner types.
- `@nodetool-ai/service-module/guest` — guest-side module registration and
  dispatch for QuickJS bundles.
- `@nodetool-ai/service-module/node-client` — Node.js client wrapper
  (`createNodeClient`).
- `@nodetool-ai/service-module/run-call` — shared call execution, logging, and
  transaction runner helpers.
- `@nodetool-ai/service-module/types` — shared request, response, stream, and
  error types.

## Build and test

```bash
npm run build --workspace=packages/service-module
npm run lint --workspace=packages/service-module
npm run test --workspace=packages/service-module
```
