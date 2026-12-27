# @nodetool-ai/daemon-client

The Node client of `nodetool-daemon`. It speaks wire version 1
([daemon.md section 4](../../docs/plans/native-apps/daemon.md)), finds the
daemon of a data folder, and starts one when none listens. It uses Node
built-ins only. The contract is
[sidecar.md section 4.3](../../docs/plans/native-apps/sidecar.md).

```ts
import { DaemonClient, DaemonError } from "@nodetool-ai/daemon-client";

const client = await DaemonClient.connect({
  dataDir: "/Users/me/.local/share/nodetool",
  identity: { kind: "trusted", name: "sidecar" },
  want: ["rows.read.v1"]
});
const page = await client.call("rows.list", { kind: "timeline", projectId, query: { projectId } });
const rows = JSON.parse(Buffer.from(page.payload ?? []).toString("utf8"));
await client.close();
```

## Behavior

- `connect` computes the endpoint from the identity of the data folder
  (`<runtime folder>/nodetool-daemon/<key>.sock`) and sends `hello`.
- Node cannot read the peer uid of a socket. In its place, `connect` refuses
  with `endpoint_dir` a runtime folder or endpoint folder that is not a 0700
  folder of this user, and a folder above the runtime folder, up to the first
  folder of root, that another user owns or can write.
- When nothing listens and `start` is not `false`, `connect` runs
  `nodetool-daemon serve --database <dataDir>/nodetool.sqlite3 --status 3` and
  reads its launch line, with the limits of the C++ client: a 10 s start
  deadline and 5 launches.
- When launching `nodetool-daemon`, `launchDaemon` checks for an optionally
  installed `@nodetool-ai/native-runtime` package (without declaring a
  dependency on it) and passes `NODETOOL_GRAPH_RUNNER_PATH` and
  `NODETOOL_GUEST_BUNDLE` in the child environment when not explicitly
  overridden, enabling `triggers.v1` automatically.
- The binary is `daemonPath`, then `NODETOOL_DAEMON_PATH`, then the folder of
  the Node executable, then the platform package, then an installed macOS
  `Nodetool.app`. In a sidecar that folder holds the Node runtime, so the
  sidecar passes `daemonPath` or sets `NODETOOL_DAEMON_PATH`.
- The daemon gets `/dev/null` as stdin, stdout and stderr, and its status pipe
  as descriptor 3. On macOS it gets no other descriptor. On Linux it also gets
  each descriptor that the Node process inherited without `FD_CLOEXEC`.
- `connect` rejects with `missing_capability` before any request when a
  `want` entry is not in the daemon's capabilities. A daemon that replaces it
  after a reconnect must also list every `want` entry. Otherwise each waiting
  call rejects with `missing_capability`.
- `call` waits for request and byte credit from `welcome.limits`.
  - The deadline is 30 s, and 60 s for `documents.save` and `assets.import`.
    A `timeoutMs` of 0 or less means the default.
  - The client copies the payload, so the caller can reuse its buffer.
  - An abort or a deadline sends `cancel` for the request.
- After a lost connection the client connects again with a 50 ms to 2 s
  backoff.
  - It sends reads and `documents.save` again.
  - It sends `assets.import` again once.
  - Other writes, also `rows.put`, `rows.patch` and `rows.batch`, reject with
    `offline` and `details.subject: "outcome_unknown"`.
  - A waiting payload above the limit of the new daemon rejects with
    `too_large`.
- A bad frame, a bad response header or an end of stream inside a frame from
  the daemon ends the connection. Each request that was sent rejects with
  `protocol` and is not sent again. The waiting requests go out on the next
  connection.
- `close` stops a reconnect that runs, so no daemon starts after it.
- On Windows the endpoint is the named pipe `\\.\pipe\nodetool-daemon-<key>`.
  A PowerShell helper opens it, checks that this user owns it, and carries the
  bytes.

## Platform packages

`@nodetool-ai/daemon-<platform>-<arch>` holds the daemon in `bin/`.
[`platforms.json`](platforms.json) lists the published platforms. A release
adds them to `optionalDependencies`, so npm installs the one that matches the
host. The checked-in manifest names none: a checkout uses the daemon it builds.

[`daemon-packages.yml`](../../.github/workflows/daemon-packages.yml) builds
each daemon, and
[`daemon-packages.mjs`](../../scripts/release/daemon-packages.mjs) writes the
packages. To add a platform, add it to `platforms.json` and to the runner table
of the workflow, then
[register the name on npm](../../.github/workflows/README.md#publish-a-new-package-name).

## Errors

Every failure is a `DaemonError`. `code` is the daemon's wire code unchanged,
such as `conflict` or `not_found`, or a client code from `ClientErrorCode`.
`details` holds the `data` object of the answer.

| Code | Meaning |
|---|---|
| `missing_capability` | The daemon lacks a `want` entry. `details.capability` names it. |
| `other_database`, `server_owns`, `writer_locked` | Another owner holds the database. |
| `schema_too_new`, `migration_failed` | The daemon cannot open the database. |
| `start_failed`, `daemon_not_found`, `no_daemon` | No daemon could be reached. |
| `endpoint_dir` | Another user could replace the runtime folder or the endpoint folder. |
| `offline` | The connection was lost while the request was open. |
| `timeout`, `cancelled` | The deadline passed or the caller aborted. |
| `protocol` | The daemon broke the wire protocol. |
| `too_large`, `validation` | The client refused the request before it sent it. |

## Tests

```bash
npm run test --workspace=packages/daemon-client
npm run test:loopback --workspace=packages/daemon-client
```

`test` needs no daemon. It decodes the frames of the C++ codec in
`native/daemon/tests/fixtures/wire/cpp-frames.json` and checks that
`ts-frames.json` holds the output of this codec, which `tst_daemon_wire`
decodes. Rewrite `ts-frames.json` with `NODETOOL_WRITE_WIRE_FIXTURES=1`, and
`cpp-frames.json` with `tst_daemon_wire write-fixtures`.

`test:loopback` runs the client against a real daemon in a temporary data
folder. Build it with
`cmake --build native/daemon/build --target nodetool-daemon`, or set
`NODETOOL_DAEMON_PATH`.
