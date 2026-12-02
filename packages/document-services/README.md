# Document services

Canonical storyboard, entity, script and timeline model interfaces shared by
HTTP and local execution hosts. This optional package depends on the full
persistence models and runtime contracts, without the HTTP application.

Import `documentModelInterfaces` from `@nodetool-ai/document-services`.

`saveDocument` (`/save`) and `createDocument` and `removeDocument`
(`/lifecycle`) write workflows, timelines, storyboards, scripts, sketches,
applications and JS scripts. The tRPC routers call them. A save that names a
mutation id can be delivered twice and is written once. `/contract` exports
the cases that every host of `saveDocument` must pass.
