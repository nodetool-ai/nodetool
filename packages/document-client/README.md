# Document client

`@nodetool-ai/document-client` exports the live `DocumentBackend` contract,
typed errors and `OptimisticDocumentSession`. An editor supplies a backend
and its own optimistic handle. Each session has a distinct editing instance.
Dispose the session when its view closes.

The [server backend](../document-services/README.md) extends this contract
with `saveLegacy` and persistence hooks. Server and browser imports share
the same error constructors.

Import `runDocumentBackendConformanceSuite` from
`@nodetool-ai/document-client/testing` to test an adapter. Pass the suite
label, a fixture factory and the runner's `{ describe, it, expect }`.
The [memory host tests](../editor-host-memory/tests/documents.test.ts)
show how to supply documents, a clock and cleanup.
