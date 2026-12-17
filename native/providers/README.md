# native/providers (`nodetool_providers`)

The provider host of native NodeTool apps with no server. It runs the
TypeScript provider classes (`OpenAIProvider`, `AnthropicProvider`,
`GeminiProvider`, `GroqProvider`) and agent turns with `web_fetch` and host
tools in the provider sidecar: one Node child process per host, started at the
first call that needs it. The design is O5 of the
[sidecar plan](../../docs/plans/native-apps/sidecar.md). The library is Qt-free
C++20. The build needs `node` and the workspace `esbuild` to bundle the
sidecar.

## Targets

| Target | Kind | Contents |
|---|---|---|
| `nodetool_providers` | `STATIC` library | `src/providers.cpp`. Public: `nodetool_core`, `nodetool_media_store`. Private: `nlohmann_json`, `Threads`. Sets the target property `NODETOOL_PROVIDER_SIDECAR_SCRIPT` to `${CMAKE_CURRENT_BINARY_DIR}/provider-sidecar.mjs`. |
| `provider_sidecar_bundle` | Custom target | Runs `sidecar/build.mjs`, which bundles `sidecar/main.mjs` and the provider and chat sources into one ES module for Node 22. Native addons resolve to a module that throws when used. |
| `tst_providers` | Executable (`BUILD_TESTING` or `NODETOOL_PROVIDERS_TESTS`) | Loopback tests against `tests/fake_vendor_server.h`, one CTest case for each name in `CMakeLists.txt` (`providers_<case>`). |

The tests also register `providers_public_fetch` and `providers_sidecar_lines`,
which run `node --test` on the sidecar modules and on the built bundle. A
standalone build adds `../core` and `../media-store` when their targets are
absent. A parent that adds this project with `BUILD_TESTING` off, as
`native/chat-local` does, registers the tests with
`-DNODETOOL_PROVIDERS_TESTS=ON`.

## The sidecar protocol

The app and the sidecar exchange JSON lines on the child's stdin and stdout.
The sidecar writes its console output to stderr.

| Direction | Line |
|---|---|
| App to sidecar | `{"op":"configure","baseUrls":{...},"publicFetch":"safe"\|"any"}`, once after the start |
| App to sidecar | `{"op":"call","method":"chat"\|"turn"\|"listModels"\|"checkKey"\|"approve"\|"toolResult"\|"cancel","id":N,"arg":"<json>","keys":{...}}` |
| Sidecar to app | `{"op":"emit","id":N,"data":"<json>"}` for each chunk of a call |
| Sidecar to app | `{"op":"end","id":N,"data":"<json>"}` once, at the end of a call |

- A Work lane reads each key from the `SecretSource` and sends it with the
  call that needs it. The sidecar makes a new provider object for each call
  and keeps no key between calls. It cuts the keys of the running calls out of
  every error text and stderr line.
- `baseUrls` replaces the first origin of a provider, as for tests against a
  fake vendor. An ungranted provider gets no base URL and no key. Provider
  calls and the key check never follow a redirect, so a key never reaches
  another origin.
- `web_fetch` uses `safeFetch` from `@nodetool-ai/runtime` with a fetch of its
  own, never the provider fetch with its base URLs. It checks each address a
  name resolves to when the socket connects, and reads at most 100,000
  characters of a body. `ProviderPublicPolicy::anyUrlForTests` alone sets
  `publicFetch` to `any`, which tests use to reach loopback servers.
- An error in `approve`, `toolResult` or `cancel` never ends the call it
  names. The app sends these only to a running child.
- A line of the wrong shape for a call ends that call with an error. When the
  child exits or closes its stdout, every open call ends with an error. The
  next call starts a new child.

## Threads and ownership

- `ProviderHostImpl` is thread-safe. It owns the Work lane and the `Sidecar`.
- `Sidecar` is thread-safe. Its mutex guards the child process, the queue of
  lines to it, the open handlers and the threads. No thread holds it while it
  writes, reads or runs a handler.
- Each child has a writer thread, which owns the write end of its stdin and
  writes the queued lines, and a reader thread, which owns the read end of its
  stdout and runs the handlers. A failed write kills the child. The next start
  joins the threads of children that ended.
- The child inherits its stdin, stdout and stderr and no other handle: a
  handle list on Windows, `POSIX_SPAWN_CLOEXEC_DEFAULT` on macOS and
  `posix_spawn_file_actions_addclosefrom_np` on glibc 2.34 and later.
- The `Sidecar` destructor makes the writer close the child's stdin, waits 2 s
  for the child to exit, kills it if it does not, and joins the threads. A
  handler that closes the host on a reader thread detaches that thread, which
  ends on its own.
- The Work lane queues a call under the stream's mutex. `ChatStream::cancel`
  sets the end under that mutex first, then drops the handler and queues
  `cancel`, so a cancel never reaches the sidecar before its call.

## Usage

```cmake
add_subdirectory(${NODETOOL_NATIVE}/providers providers EXCLUDE_FROM_ALL)
get_target_property(SIDECAR nodetool_providers NODETOOL_PROVIDER_SIDECAR_SCRIPT)
target_link_libraries(my_target PRIVATE nodetool_providers)
add_dependencies(my_target provider_sidecar_bundle)
```

```cpp
nodetool::ProviderOptions options;
options.sidecarScript = sidecarPath;   // required
options.node = nodePath;               // empty: "node" on PATH
options.secrets = mySecretSource;
nodetool::ProviderGrants grants;
grants.providerIds = {"openai", "anthropic"};
grants.providerChat = true;
auto host = nodetool::providers::open(std::move(options), std::move(grants));
```

A package ships the script in its `modules` folder and runs it with the Node
binary of `backend/runtime`. See
[native/chat-local](../chat-local/README.md) for
`nodetool_chat_local_ship_sidecar`.

## Build and test

`tst_providers` runs `node` from `PATH`, or the binary that `NODETOOL_NODE`
names.

```bash
cmake -S native/providers -B native/providers/build -DCMAKE_BUILD_TYPE=Release
cmake --build native/providers/build
ctest --test-dir native/providers/build --output-on-failure
```

## Related

- [native/AGENTS.md](../AGENTS.md): ownership, thread, sanitizer and lint rules
- [native/core](../core/README.md): `Result`, `Op`, `Task`, `Receiver` and `Lane`
- [native/chat-local](../chat-local/README.md): `HostProviderChatBackend`, the consumer of this library
- [Sidecar plan](../../docs/plans/native-apps/sidecar.md)
