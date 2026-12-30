# Document services

Canonical storyboard, entity, script and timeline model interfaces shared by
HTTP and local execution hosts. This optional package depends on the full
persistence models and runtime contracts, without the HTTP application.

Import `documentModelInterfaces` from `@nodetool-ai/document-services`.

The server `/backend` entry extends the [live client](../document-client/README.md)
with `saveLegacy`. The `/optimistic` entry re-exports the client's session
and errors for existing callers.

`saveDocument` (`/save`) and `createDocument` and `removeDocument`
(`/lifecycle`) write workflows, timelines, storyboards, scripts, sketches,
applications and JS scripts. The tRPC routers call them. A save that names a
mutation id can be delivered twice and is written once. `/contract` exports
the cases that every host of `saveDocument` must pass.

`/reads/<kind>` holds the get, getMany and list reads of assets, workflows,
jobs, threads, messages, scripts, storyboards, image documents, timelines and
projects. The tRPC routers call them, and the native Host's read guest will
bundle them. A read never writes. It does not claim loose rows (project id
null, empty or `default`) and does not create the Personal project. A read
scoped to Personal also answers the loose rows and names Personal as their
project. `tests/reads-query-only.test.ts` runs every read on a SQLite
connection with `PRAGMA query_only = ON`.
