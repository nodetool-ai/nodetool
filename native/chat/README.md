# Native chat

A C++20 and Qt Quick chat component, exported as `NodeTool.Chat`, with a
standalone development app (`nodetool-chat`), an in-process test app
(`nodetool-chat-test`), and a native timeline host. The server owns agent
execution and stored conversations. The UI follows the
[Qt chat tutorial](https://doc.qt.io/qt-6/qtquickcontrols-chattutorial-example.html)
with a C++ model and server-backed threads in place of local SQL contacts.

See [AGENTS.md](AGENTS.md) for engineering rules, the [contract](docs/CONTRACT.md),
[parity checklist](docs/PARITY.md), [web parity matrix](docs/WEB_PARITY.md), and
[implementation plan](docs/PLAN.md) for supported interactions and limits.
Measured results and remaining acceptance work are in
[verification evidence](docs/VERIFICATION.md).

## Targets and dependencies

| Target | Kind | Purpose |
| --- | --- | --- |
| `nodetool_chat` | Static library + QML module (`NodeTool.Chat`) | Models (`ThreadModel`, `MessageModel`, `Markdown`, `RichContent`, `PlanDocument`), runtime (`ChatSession`, `ComposerRules`, `CodeHighlighter`), `ChatClient`, `ChatBackend`, and `ScriptedChatBackend`. |
| `nodetool-chat` | App executable (`.app` bundle on macOS, `WIN32_EXECUTABLE` on Windows) | Standalone chat client connecting to a NodeTool server, plus `--replay` and `--screenshot` CLI modes. |
| `nodetool_chat_cli_backends` | Static library (QtCore only) | Backends that run each turn through an installed agent CLI: `CliChatBackend` and its `ClaudeAgentChatBackend`, `CodexChatBackend`, and `AntigravityChatBackend` subclasses. |
| `nodetool_chat_host_backend` | Static library | Test-app backend `HostProviderChatBackend` and `TestAppHost` local storage setup. |
| `nodetool-chat-test` | Plain executable | Chat UI running against in-process `scripted`, `host`, `claude-agent`, `codex`, or `antigravity` backends with no server. |
| `tests/` (`BUILD_TESTING=ON`) | CTest targets + Jest suite | Model, QuickTest, transport, client, UI benchmark, appearance, local/host/CLI backend tests, and TypeScript fixture conformance. |

Internal `native/` dependencies:

| Dependency | Used by | Role |
| --- | --- | --- |
| [`nodetool_net`](../net/README.md) | `nodetool_chat` | HTTP, upload, media fetch, and WebSocket transport with egress policy. |
| [`nodetool_qt_bridge`](../qt-bridge/README.md) | `nodetool_chat`, `nodetool_chat_host_backend` | Marshals worker-thread callbacks back to Qt `QObject` receivers. |
| [`nodetool_model_picker`](../model-picker/README.md) | `nodetool_chat` | Shared model catalog and picker UI (`ModelPickerCatalog`). |
| [`nodetool_ui_primitives`](../ui_primitives/README.md) | `nodetool_chat`, executables | Shared theme, typography, icons, and controls (`NodeTool.UiPrimitives`). |
| [`nodetool_media_player`](../media-player/README.md) | `nodetool_chat` (optional) | Inline audio/video playback (`NodeTool.MediaPlayer`) when `Qt6::Multimedia` is installed. |
| [`nodetool_providers`](../providers/README.md), [`nodetool_secrets`](../secrets/README.md), [`nodetool_settings`](../settings/README.md), [`nodetool_datastore`](../datastore/README.md), [`nodetool_documents_local`](../documents/README.md) | `nodetool_chat_host_backend` | Local provider guest execution, OS keychain secrets, SQLite settings/tool rules, and local document write service for `--backend host`. |

## Build and verify

Runtime builds require CMake 3.22+, Ninja, a C++20 compiler, and Qt 6.12
(`Core`, `Gui`, `Qml`, `Quick`, `QuickControls2`, `Svg`). `ChatClient` runs
HTTP and WebSocket I/O through `nodetool_net`, not Qt Network or Qt WebSockets.
Chat uses public Qt APIs and does not depend on FFmpeg or timeline internals.
When `Qt6::Multimedia` is installed, chat defines `NODETOOL_CHAT_MEDIA` and
plays audio and video inside messages via `NodeTool.MediaPlayer`. Without it,
media opens in the system viewer.

Building with `-DBUILD_TESTING=ON` additionally requires Qt `Test`,
`QuickTest`, `Network`, and `WebSockets` (for local mock servers in C++ tests)
and the repository's Node dependencies (for TypeScript fixture conformance and
the JS bundles used by `nodetool_chat_host_backend`).

```bash
node native/chat/scripts/check.mjs
```

The check locates Qt under `~/qt/6.12.*/{gcc_64,macos,msvc2022_64}` or uses
`CMAKE_PREFIX_PATH`, configures and builds in Release mode with two jobs, runs
CTest offscreen, then runs TypeScript fixture conformance. Missing dependencies
fail the check. Set `NODETOOL_CHAT_BUILD_DIR` to use another build directory.

```bash
cmake -S native/chat -B native/chat/build -G Ninja -DCMAKE_PREFIX_PATH="$HOME/qt/6.12.0/gcc_64"
cmake --build native/chat/build --parallel 2
QT_QPA_PLATFORM=offscreen QSG_RHI_BACKEND=software QT_QUICK_BACKEND=software ctest --test-dir native/chat/build --output-on-failure
native/chat/build/nodetool-chat --server http://127.0.0.1:7777
```

Use `NODETOOL_TOKEN` for an authenticated server. Tokens stay in memory and are
not written to settings. The app also offers a connection form. Provider keys
remain on the server. Use a TLS URL for remote connections.

The command line supports `--replay events.json` for a state dump and
`--screenshot output.png` for an offscreen screenshot. Run GUI checks with
`QT_QPA_PLATFORM=offscreen QT_QUICK_BACKEND=software`.
Replay accepts an event array or the shared fixture object. Combine the options
to capture the resulting conversation:

```bash
QT_QPA_PLATFORM=offscreen QT_QUICK_BACKEND=software native/chat/build/nodetool-chat \
  --replay native/chat/fixtures/streaming.json --screenshot native/chat/build/conversation.png
```

## Composer and thread UI

The composer follows the web composer's keys: Enter and Ctrl+Enter send,
Shift+Enter inserts a line, and keys during IME composition stay with the input
method. Escape stops a reply in flight. Up from the start of the field and Down
from its end step through the prompts sent from this composer. Below 520 pixels
(scaled by `Ui.Theme.uiScale`), the mode, reasoning, and permission chips show
their icons only. A host that calls `ChatSession::usePreferences` keeps the
reasoning level, permission modes, and media settings across sessions.

The model button opens the shared model picker. Server default clears the
provider and model together. The picker loads models from the connected server
when the app connects, and the composer starts on the first usable model (a
cloud provider's before a local one). A send with no usable model keeps the
question and opens the model menu, or the API key dialog when the server lists
no model. The standalone app's Settings dialog adds a provider key through
`settings.secrets.upsert`, and the picker's setup entries open it. A host
without that dialog opens the server's provider settings page.

Each conversation row has a "⋯" menu and a right-click menu with Rename and
Delete, and F2 and Delete work on a focused row. In a narrow dock, chat opens
the conversation first; the Chats button opens the thread list.

## Test app without a server

`nodetool-chat-test` runs the same chat UI against an in-process backend. It
needs no server and is a plain executable, not an app bundle.

```bash
cmake --build native/chat/build --target nodetool-chat-test
native/chat/build/nodetool-chat-test
native/chat/build/nodetool-chat-test --script native/chat/fixtures/local-backend-script.json --tick 50
QT_QPA_PLATFORM=offscreen native/chat/build/nodetool-chat-test --self-test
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

`--backend host` runs turns through the Host provider guest
(`HostProviderChatBackend`) for granted providers `openai`, `anthropic`,
`gemini`, and `groq`. Provider API keys (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`,
`GEMINI_API_KEY`, `GROQ_API_KEY`) live in the OS keychain via `nodetool_secrets`
(service `ai.nodetool.provider`, falling back to in-memory storage when no OS
credential store is available) and are added through the Settings / API key
dialog (`settings.secrets.upsert`). Local tool rules and settings live in
`nodetool.sqlite3` under the app's data folder via `nodetool_datastore`,
`nodetool_documents_local`, and `nodetool_settings`. The guest runs
`execute_code` (CodeAct) and `web_fetch`; each `web_fetch` call prompts via
`tool_approval_request`, and "Always allow" persists a tool rule across
restarts. `--base-url provider=url` (repeatable) overrides a provider's origin,
such as a loopback fake vendor, and `--guest-bundle <file>` overrides the
default `provider-guest.js` bundle path.

```bash
native/chat/build/nodetool-chat-test --backend host
```

`--backend claude-agent` runs each turn through the installed `claude` CLI
(`ClaudeAgentChatBackend`), or `CLAUDE_CLI_PATH` when set. The CLI uses its
own login and the default permission mode. It may use only Read, Grep, Glob,
WebSearch, and WebFetch, in a temporary working folder. Later turns in a
thread resume the CLI session. The picker offers sonnet, opus, and haiku.

```bash
native/chat/build/nodetool-chat-test --backend claude-agent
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

The backends implement `ChatBackend` ([`src/backend/ChatBackend.h`](src/backend/ChatBackend.h)).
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

## State and media bounds

Each loaded thread retains at most 10,000 messages. The session accepts at most
500 thread states and releases inactive idle histories after eight visited
histories, while keeping drafts. Selected and running histories stay loaded.
Drafts are limited to 64 KiB. `unloadThread` releases an inactive history.
Message text is shown in selectable 4,096-character sections so very large
messages do not block layout. Previous and Next expose the remaining sections,
and Copy message copies the complete text.

Uploads accept regular files up to 32 MiB and can be canceled. Inbound
WebSocket frames are capped at 8 MiB, and the per-connection GUI queue caps at
16 MiB or 8,192 messages. Image previews use the authenticated same-origin
boundary, reject SVG, and limit decoded dimensions to 16 million pixels. At
most four media fetches run together; projected preview data has a 32 MiB
budget and resolved media has a 64 MiB budget. Other media remains readable as
structured content. Account changes clear protected state and abort outstanding
requests.

Reconnect is manual. Uncertain replay text is withheld until an authoritative
assistant message arrives, rather than appended to a possibly complete reply.
Completed host-tool results are retained for the session, with a 1,024-call
limit, to prevent repeated editor mutations on replay. Calls beyond that limit
fail visibly.

## Timeline integration

The [Timeline](../timeline/README.md) Assistant embeds `ChatPanel`
([`TimelineAgentPanel.qml`](../timeline/qml/aiassist/TimelineAgentPanel.qml))
and connects through the server and in-memory token of the open server
timeline. Its host uses existing undoable timeline commands and reviewed
generation actions. Standalone chat returns an explicit unsupported result for
editor tools.

## Packaging and platform acceptance

```bash
cmake --install native/chat/build --prefix native/chat/install
```

Qt's deployment script installs the app, QML imports, and Qt runtime plugins on
supported host platforms. Distribution must include the relevant Qt and font
licenses. Inspect the installed artifact's platform plugin and TLS backend on
the target machine. A successful local build does not establish macOS or
Windows support. Installed-app smoke tests, real IME, screen-reader checks, and
input-to-paint measurements are required before declaring a platform supported.
