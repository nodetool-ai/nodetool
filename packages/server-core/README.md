# Execution host

Authenticated HTTP and MsgPack WebSocket routes for workflow execution. Compose
`createServerCore` with an authentication provider, tenant-scoped repository,
executor, asset directory and explicit capabilities. The host does not install
features or decode media. Its caller owns repository shutdown.

The standalone composition lives in `@nodetool-ai/server-minimal`.

The routes, `/ws` commands, limits and errors are listed in the
[API Reference](../../docs/api-reference.md#lean-execution-server-nodetool-serve).
