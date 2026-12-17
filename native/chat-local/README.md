# Native local chat

`nodetool_chat_local` is the chat of a NodeTool app with no server. It
builds on the [native chat](../chat/README.md) UI module and the host stack.
The timeline links it in local mode. See [AGENTS.md](AGENTS.md) for the rules.

## Targets and dependencies

| Target | Kind | Purpose |
| --- | --- | --- |
| `nodetool_chat_local` | Static library | `HostProviderChatBackend`, which runs turns through the provider sidecar and stores threads and messages as rows, and `openLocalChatBackend`, which builds it for an `AppHost`. |
| `nodetool-chat-test` | Plain executable | The chat UI against in-process `scripted`, `host`, `claude-agent`, `codex`, or `antigravity` backends with no server. `TestAppHost` opens its local database. |
| `tests/` (`BUILD_TESTING=ON`) | CTest targets | `tst_chat_host_backend`, the test app self-test, and `tst_localchat`: one turn that calls a host tool, read back by a second process, with the datastore of the process and with nodetool-daemon as the owner. |

| Dependency | Role |
| --- | --- |
| [`nodetool_chat`](../chat/README.md) | `ChatSession`, the `ChatBackend` interface, the UI and the CLI backends. |
| [`nodetool_app_host`](../app-host/README.md) | The host of `openLocalChatBackend`, and the daemon client. |
| [`nodetool_providers`](../providers/README.md), [`nodetool_secrets`](../secrets/README.md), [`nodetool_settings`](../settings/README.md) | Provider guest execution, provider keys, and tool rules. |
| [`nodetool_datastore`](../datastore/README.md), [`nodetool_documents_local`](../documents/README.md), [`nodetool_rows_local`](../rows/README.md) | The local database, the write service module and the row reads. |

The timeline build compiles this project and runs its tests:

```bash
cmake --build native/timeline/build --target nodetool_chat_local tst_localchat tst_chat_host_backend
ctest --test-dir native/timeline/build -R 'tst_localchat|tst_chat_host_backend|nodetool-chat-test-self-test' --output-on-failure
```

The provider sidecar and the JavaScript bundles of the service modules need
the repository's Node dependencies. The tests run the sidecar with `node` from
`PATH`, or the binary that `NODETOOL_NODE` names.

## Test app

`nodetool-chat-test` runs the same chat UI against an in-process backend. It
needs no server and is a plain executable, not an app bundle.

```bash
cmake -S native/chat-local -B native/chat-local/build -G Ninja
cmake --build native/chat-local/build --target nodetool-chat-test
native/chat-local/build/nodetool-chat-test
native/chat-local/build/nodetool-chat-test --script native/chat/fixtures/local-backend-script.json --tick 50
QT_QPA_PLATFORM=offscreen native/chat-local/build/nodetool-chat-test --self-test
```

The default `--backend scripted` mode opens no network connection and streams a
reply one token at a time. A prompt that contains "tool" shows a tool call, and
one that contains "error" ends in a failed turn. Escape stops a reply.
`--script` loads replies from a JSON file with a `turns` array. A turn has an
optional `match` and a list of `text`, `tool_call`, and `error` steps. `--tick`
sets the milliseconds between streamed events (default `30`). `--self-test`
sends one prompt offscreen, prints the state, and exits.

The model picker lists the script's `providers` array. A provider has a
`provider` id, a `display_name`, and `models` with `id`, `name`, and
`supports_tools`. The backend answers `models.providers` and
`models.llmByProvider` in the server's shapes. The chat picker hides a model
with `"supports_tools": false`, as it does for a server. Without a `providers`
key the default list applies. An empty or invalid list shows the picker's "No
models available" state. Each `chat_message` carries the chosen `provider` and
`model`. A turn with a `model` plays only for that model, before the turns for
every model. The picker stores its choice under a separate local identity.

`--backend host` runs turns through the provider sidecar
(`HostProviderChatBackend`) for granted providers `openai`, `anthropic`,
`gemini`, and `groq`. Provider API keys (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`,
`GEMINI_API_KEY`, `GROQ_API_KEY`) live in the OS keychain via `nodetool_secrets`
(service `ai.nodetool.provider`, falling back to in-memory storage when no OS
credential store is available) and are added through the Settings / API key
dialog (`settings.secrets.upsert`). Local tool rules and settings live in
`nodetool.sqlite3` under the app's data folder via `nodetool_datastore`,
`nodetool_documents_local`, and `nodetool_settings`. The sidecar runs
`web_fetch` and the host tools. Each `web_fetch` call prompts via
`tool_approval_request`, and "Always allow" persists a tool rule across
restarts. `--base-url provider=url` (repeatable) overrides a provider's origin,
such as a loopback fake vendor. `--sidecar <file>` overrides the
`provider-sidecar.mjs` path, and `NODETOOL_NODE` the Node binary.

```bash
native/chat-local/build/nodetool-chat-test --backend host
```

`--backend claude-agent` runs each turn through the installed `claude` CLI
(`ClaudeAgentChatBackend`), or `CLAUDE_CLI_PATH` when set. The CLI uses its
own login and the default permission mode. It may use only Read, Grep, Glob,
WebSearch, and WebFetch, in a temporary working folder. Later turns in a
thread resume the CLI session. The picker offers sonnet, opus, and haiku.

```bash
native/chat-local/build/nodetool-chat-test --backend claude-agent
```

`--backend codex` runs each turn as `codex exec --json --sandbox read-only
--skip-git-repo-check -` (`CodexChatBackend`), and later turns in a thread add
`resume <session-id>`. `--backend antigravity` runs each turn as
`agy --input-format stream-json --output-format stream-json`
(`AntigravityChatBackend`), and later turns add `--conversation <id>`. It never
passes `--dangerously-skip-permissions`. Both CLIs use their own login and a
temporary working folder. `CODEX_CLI_PATH` and `AGY_CLI_PATH` override the
lookup on PATH, `~/.local/bin`, `/opt/homebrew/bin`, and `/usr/local/bin`. The
Codex picker lists the models in `$CODEX_HOME/models_cache.json`. The
Antigravity picker runs `agy models`.

The test app keeps its settings apart from `nodetool-chat`. Its model choice,
composer preferences, and appearance live under `<config>/nodetool-chat-test/`.

The backends implement `ChatBackend` ([`ChatBackend.h`](../chat/src/backend/ChatBackend.h)).
`HostProviderChatBackend` with a `ChatStore` stores threads and messages as
rows of the local database, through the `chat` write procedures
(`threads.create`, `threads.update`, `threads.delete`, `messages.create`) and
the row reads. It stores what a server stores: the user message at the start
of a turn, each assistant and tool message when it is complete, and an error
message for a failed turn. The tools of the session's manifest reach the model,
and the session runs each call. The timeline uses this backend in local mode.
The other backends keep threads and history in memory for the life of the
process, as the Host backend does with no store. Uploads
and media previews need a server and report an error.
`ChatSession::connectToBackend` attaches a backend; a server connection
replaces it.
