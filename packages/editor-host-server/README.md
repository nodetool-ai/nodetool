# NodeTool server editor host

Use one host per server and signed-in account. The host asks for the current
token before each HTTP request. The server decides who owns the request.

```ts
import { createServerHost } from "@nodetool-ai/editor-host-server";

const host = createServerHost({ baseUrl: "https://api.example", getToken });
const release = host.onNotification(showNotification);
// Pass host to the editor. After the last editor unmounts, release the host.
release();
host.dispose();
```

Set `baseUrl` to the server root, including the deployment prefix. The host
adds `/trpc` and `/api`. A custom `fetch` can add app-specific headers.
The host validates responses against protocol schemas. Its runtime and
declarations use no server router or SDK imports.

Web and Electron supply `liveClient: trpcClient.documents.live` and a keyed
`subscribe(kind, id, callback)` from their existing connection. An SDK client
can supply the same subset. Deliver `null` to request reconciliation after
a disconnect. Without a feed, the host requests catch-up every five seconds
while editors subscribe. This fallback observes persisted edits only.

Supply `generationConnection: { rpcRequest, estimate }` to enable direct
generation and model lookup. The connection must cancel the underlying request
when its signal aborts. The direct media RPC reports start and completion.
The host retains model choices for its lifetime. Apps can supply their own
ports for persistent choices, notifications, navigation and preferences.

Run `npm run test --workspace=packages/editor-host-server` for the HTTP,
feed and port tests. Run `npm run test --workspace=packages/websocket --
tests/document-backend-conformance.test.ts` to exercise the tRPC router,
document cores and SQLite together.
