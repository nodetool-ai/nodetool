# nodetool_runs

Workflow runs for native NodeTool apps (`native/runs`). One abstract C++20 `Runs` interface starts, cancels and updates runs and delivers their messages as JSON. Three backends implement it: scripted in-memory (`nodetool_runs_fake`), in-process on the graph runner (`nodetool_runs_local`), and the server's `/ws` run socket (`nodetool_runs_server`).

The design is section 6 of the [node editor migration plan](../../docs/plans/native-apps/node-editor-migration.md#6-nativeruns). The node editor's `RunController` is the first consumer (steps A5a to A5c). Every target is Qt-free (`CMAKE_AUTOMOC/AUTOUIC/AUTORCC OFF`).

## Targets

CMake project `NodeToolRuns` requires C++20 and compiles with `-Wall -Wextra` on non-MSVC. Options `NODETOOL_RUNS_BUILD_LOCAL` and `NODETOOL_RUNS_BUILD_SERVER` (both `ON`) gate the backends. Standalone builds pull in `../core`, `../graph-runner` and `../server-session`, and fetch `nlohmann_json` 3.11.3 when it is not installed.

| Target | Dependencies | Purpose |
| --- | --- | --- |
| `nodetool_runs` | `PUBLIC`: `nodetool_core`<br>`PRIVATE`: `nlohmann_json` | `Runs` interface and types, `runGraph`, `isPersonalProject`, `newJobId`, the MsgPack codec (`src/runs.cpp`, `src/msgpack.cpp`) |
| `nodetool_runs_fake` | `PUBLIC`: `nodetool_runs` | Scripted `RunServer` and `fake::make` (`src/fake.cpp`) |
| `nodetool_runs_local` | `PUBLIC`: `nodetool_runs`, `nodetool_graph_runner`<br>`PRIVATE`: `nlohmann_json` | `local::Engine`, the `gr::GraphRunner` adapter, guest bundle lookup, `startRunner`, `finishHostJobs` (`src/local.cpp`) |
| `nodetool_runs_server` | `PUBLIC`: `nodetool_runs`, `nodetool_server_session`<br>`PRIVATE`: `nlohmann_json` | Run socket over `nodetool::net::WebSocket` with `ReconnectPolicy` (`src/server.cpp`) |
| `tst_runs` | the targets above | CTest cases `runs_*`: the contract suite on each backend and the server's wire format against a loopback run socket |

Set `NODETOOL_RUNS_GUEST_BUNDLE` to a built `guest.bin` or `guest.js` (`node native/graph-runner/guest/build.mjs`) to add `runs_local_runner`, a run on a real graph runner.

## Interface

`include/nodetool/runs/runs.h`, namespace `nodetool::runs`:

- `start(RunRequest)` returns the job ID, 32 lowercase hexadecimal characters: `RunRequest::jobId` when the caller set one, so it can track the run before `start` completes, otherwise a new one. `RunRequest::graph` is a workflow snapshot with `graph`, `name` and `settings`, or a bare `{nodes, edges}`. `runGraph` drops bypassed nodes and their edges, as the editor does.
- `cancel(jobId)` and `updateNode(jobId, nodeId, properties)` fail with `NotFound` for an unknown or finished job, and `updateNode` with `Invalid` for an empty node ID or properties.
- `watch` delivers `RunEvent{jobId, message}` on the caller's `Receiver`. Both backends deliver JSON. A message that belongs to no run, such as `prediction`, `system_stats` or `resource_change`, has an empty `jobId`.
- `watchLink` delivers the current `LinkState` and attempt at once, then each change.
- `admits(request)`: the local backend admits a Personal run of a graph the runner supports whose assets are in the local store. The server backend admits while its socket is open.
- `cancel(jobId)` of a job the backend tracks completes on the calling thread, so a `start()` on the lane does not delay it. A cancel of a job the backend does not know yet queues behind its `start()`. A cancel of a job that `start()` tracks but has not yet handed to the engine or the socket succeeds, and `start()` sends the cancel right after it hands the job over.
- `shutdown(deadline)` stops admission, so later calls fail with `Cancelled`. Concurrent calls run one at a time, and a later call returns the first outcome.

`include/nodetool/runs/msgpack.h` holds the run socket codec, a copy of the editor's `MsgPack.cpp` with the same limits: depth 64, at most 4 million values, UTF-8 strings, unique string keys, finite floats, and no `bin` or `ext` types. `include/nodetool/runs/reconnect_policy.h` is the web socket manager's reconnect schedule.

### Local backend

`local::make(LocalOptions)` takes an `Engine`. `graphRunnerEngine(runner)` adapts a `gr::GraphRunner` that the embedder shares between windows. `startRunner` starts one with the editor's host options. Its `imageSink` takes the pixels of image outputs and returns the URI that run messages carry, so the editor passes `LocalMediaStore`. `findGuestBundle` follows the editor's lookup: an explicit path, `NODETOOL_GUEST_BUNDLE`, then `guest.bin` or `guest.js` next to the executable. `NODETOOL_LOCAL_RUNNER=0` turns it off.

The backend stamps `job_id` and `workflow_id` on runner messages that lack them. Its link is always `Ready`. `shutdown` cancels every active job and waits for each job's last message until the deadline, and reports `TimedOut` otherwise. The editor passes `now + 2 s`. After every backend and runner is gone, `finishHostJobs(deadline)` gives the graph runner's process lanes until the deadline and returns how many threads still run a job. When it is above zero, the caller ends with `std::quick_exit`.

### Server backend

`server::open(ServerOptions)` opens `<baseUrl>/ws` at once. It sends a bearer token only over `wss://` or to a loopback host. Each open sends `set_open_project` and `reconnect_job` with `last_seq` for every run still in flight. Each reopen also tells the session's change feed to resync, because changes were missed while the socket was closed. Frames are MsgPack `{type, command, data}`, as the editor sends them. `run_job` carries the editor's `run_job_request`, with `project_id` only for a project other than Personal. `run_job` carries `auth_token` only where the handshake sends the bearer token. A text frame that nests deeper than 64 levels is dropped. A server `ping` gets a `pong`. The reconnect policy's jitter function runs without the state lock held. A settled job keeps its record for the 256 most recent settled jobs and takes no cancel. A `start()` with a job ID that is already settled replaces the record and drops its settled entry. A `run_job` the socket refuses to queue (`Busy`, `Offline`, `Cancelled`) never left, so `start()` forgets the job and returns that error. `shutdown` waits for the supervisor thread only until the deadline, and a socket the supervisor replaces gets at most that deadline to close.

The backend decodes MsgPack to JSON on the socket thread. It drops a job's frame whose `job_seq` is not above the last one, and marks a run finished on a settled `job_update` or `job_resumed`, on `job_resumed` with status `unknown`, and on a run-level `error`. With a shared `ServerSession`, the run socket becomes the change feed's external source: `resource_change` and `resource_resync` frames go to `ResourceChangeFeed::deliver` and `deliverResync`.

A close that the caller did not ask for schedules a retry by `ReconnectPolicy` and reports `Reconnecting` with the attempt number. A terminal close code of an open socket, or the policy's attempt limit, reports `Down`. `server::reconnectNow` retries at once. `server::resumeRuns` sends `reconnect_job` for every run in flight on the open socket. `server::setOpenProject` records the tab's project and sends it while the socket is open.

## Ownership and threads

| Object | Owner | Threads | Destruction |
| --- | --- | --- | --- |
| `FakeRuns`, `LocalRuns`, `ServerRuns` facades | The embedder, by `std::unique_ptr<Runs>` | Any thread | The destructor calls `shutdown` (fake: now, local: 2 s, server: 500 ms) |
| Work `Lane(1)` | Shared by the facade and lane jobs, or passed in `options.work` so an owner can retry shutdown | Lane thread runs start, cancel and updateNode | `shutdown` shuts it down |
| Local `Shared` state | The facade and lane jobs; runner callbacks hold it weakly | Runner worker thread publishes events | Last reference; it holds no engine, so a callback never destroys the runner on the runner's thread |
| Local `Engine` and `gr::GraphRunner` | The facade and lane jobs by `std::shared_ptr`; the runner is also shared with its lanes and other windows | Lane thread and the runner's worker | Released by the facade on the owning thread |
| Server `State` | The facade, lane jobs and the supervisor thread; socket handlers hold it weakly | `mutex` guards the socket, jobs, link state and project. The supervisor thread opens sockets. The socket thread decodes and publishes | `shutdown` stops the supervisor, shuts down the socket and the lane. A supervisor still closing a stalled socket at the deadline is detached and reports `TimedOut` |
| `net::WebSocket` | `State`, by `std::shared_ptr`, so senders can use it outside the mutex while a reconnect replaces it | Its own worker thread | Shut down on replace and on `shutdown` |

`Subscription` owns a lifetime token. Queued deliveries check it, so a dropped subscription receives nothing more.

## Verification

```sh
cmake -S native/runs -B native/runs/build-asan -G Ninja -DCMAKE_BUILD_TYPE=Debug \
  -DCMAKE_CXX_FLAGS="-fsanitize=address,undefined -fno-omit-frame-pointer"
ninja -C native/runs/build-asan tst_runs
ctest --test-dir native/runs/build-asan --output-on-failure
```

`npm run test:affected:native` selects these tests for changes under `native/runs`.
