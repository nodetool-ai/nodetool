# Native chat

A C++20 and Qt Quick chat component, exported as `NodeTool.Chat`, with a
standalone development app and a native timeline host. The server owns
agent execution and stored conversations. The UI follows the
[Qt chat tutorial](https://doc.qt.io/qt-6/qtquickcontrols-chattutorial-example.html)
with a C++ model and server-backed threads in place of local SQL contacts.

See the [contract](docs/CONTRACT.md), [parity checklist](docs/PARITY.md), and
[implementation plan](docs/PLAN.md) for supported interactions and limits.
Measured results and remaining acceptance work are in
[verification evidence](docs/VERIFICATION.md).

## Build and verify

Requires Qt 6.12 with Quick Controls, Network, WebSockets, Test and QuickTest,
CMake, Ninja, and the repository's Node dependencies. Chat uses public Qt APIs
and does not depend on FFmpeg or timeline internals. When Qt Multimedia is
installed, chat also plays audio and video inside messages. Without it, media
opens in the system viewer.

```bash
node native/chat/scripts/check.mjs
```

The check locates Qt under `~/qt/6.12.*` or uses `CMAKE_PREFIX_PATH`, configures
and builds with two jobs, runs CTest offscreen, then runs TypeScript fixture
conformance. Missing dependencies fail the check. Set `NODETOOL_CHAT_BUILD_DIR`
to use another build directory.

```bash
cmake -S native/chat -B native/chat/build -G Ninja -DCMAKE_PREFIX_PATH="$HOME/qt/6.12.0/gcc_64"
cmake --build native/chat/build --parallel 2
QT_QPA_PLATFORM=offscreen QT_QUICK_BACKEND=software ctest --test-dir native/chat/build --output-on-failure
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

The composer follows the web composer's keys. Enter and Ctrl+Enter send,
Shift+Enter inserts a line, and keys during IME composition stay with the input
method. Escape stops a reply in flight. Up from the start of the field and Down
from its end step through the prompts sent from this composer. Below 520 pixels
the mode, reasoning and permission chips show their icons only. A host that
calls `ChatSession::usePreferences` keeps the reasoning level, the permission
modes and the media settings across sessions. The model button opens the
shared model picker. Server default clears the provider and model together. The
picker loads models from the connected server when the app connects, and the
composer starts on the first usable model, a cloud provider's before a local
one. A send with no usable model keeps the question and opens the model menu,
or the API key dialog when the server lists no model. The standalone app's
Settings dialog adds a provider key through `settings.secrets.upsert`, and the
picker's setup entries open it. A host without that dialog opens the server's
provider settings page. Each conversation row has a "⋯" menu and a right-click
menu with Rename and Delete, and F2 and Delete work on a focused row. In a narrow dock, chat opens
the conversation first. The Chats button opens the thread list.

## Test app without a server

`nodetool-chat-test` runs the same chat UI against a scripted backend inside
the process. It needs no server and opens no network connection. It is a
plain executable, not an app bundle.

```bash
cmake --build native/chat/build --target nodetool-chat-test
native/chat/build/nodetool-chat-test
native/chat/build/nodetool-chat-test --script native/chat/fixtures/local-backend-script.json --tick 50
QT_QPA_PLATFORM=offscreen native/chat/build/nodetool-chat-test --self-test
```

The default script streams a reply one token at a time. A prompt that
contains "tool" shows a tool call, and one that contains "error" ends in a
failed turn. Escape stops a reply. `--script` loads replies from a JSON file
with a `turns` array. A turn has an optional `match` and a list of `text`,
`tool_call` and `error` steps. `--tick` sets the milliseconds between
streamed events. `--self-test` sends one prompt offscreen, prints the state
and exits.

The model picker lists the script's `providers` array. A provider has a
`provider` id, a `display_name` and `models` with `id`, `name` and
`supports_tools`. The backend answers `models.providers` and
`models.llmByProvider` in the server's shapes. The chat picker hides a model
with `"supports_tools": false`, as it does for a server. Without a
`providers` key the default list applies. An empty or invalid list shows the
picker's "No models available" state. Each `chat_message` carries the chosen
`provider` and `model`. A turn with a `model` plays only for that model, before
the turns for every model. The picker stores its choice under a separate
local identity.

`--backend host` runs turns through the Host provider guest
(`HostProviderChatBackend`) in place of the script. Keys come from the
environment, such as `OPENAI_API_KEY`. `--base-url provider=url` sets a
provider's origin, for example a loopback fake vendor. The picker lists the
configured providers and their models. No tool runs in this backend, so a tool
call shows as a row with an error result.

```bash
OPENAI_API_KEY=... native/chat/build/nodetool-chat-test --backend host
```

`--backend claude-agent` runs each turn through the installed `claude` CLI
(`ClaudeAgentChatBackend`), or `CLAUDE_CLI_PATH` when set. The CLI uses its
own login and the default permission mode. It may use only Read, Grep, Glob,
WebSearch and WebFetch, in a temporary working folder. Later turns in a
thread resume the CLI session. The picker offers sonnet, opus and haiku.

```bash
native/chat/build/nodetool-chat-test --backend claude-agent
```

The test app keeps its settings apart from `nodetool-chat`. Its model choice,
composer preferences and appearance live under
`<config>/nodetool-chat-test/`.

The backends implement `ChatBackend` (`src/backend/ChatBackend.h`). They keep
threads and history in memory for the life of the process. Uploads and media
previews need a server and report an error. `ChatSession::connectToBackend`
attaches a backend. A server connection replaces it.

## State and media bounds

Each loaded thread retains at most 10,000 messages. The session accepts at most
500 thread states and releases inactive idle histories after eight visited
histories, while keeping drafts. Selected and running histories stay loaded.
Drafts are limited to 64 KiB. `unloadThread` releases an inactive history.
Message text is shown in selectable 4,096-character sections so very large
messages do not block layout. Previous and Next expose the remaining sections,
and Copy message copies the complete text.

Uploads are limited to 32 MiB and can be canceled. Image previews use the
authenticated same-origin boundary, reject SVG, and limit decoded dimensions
to 16 million pixels. At most four image fetches run together and projected
preview data has a 32 MiB budget. Other media remains readable as structured
content. Account changes clear protected state and abort outstanding requests.

Reconnect is manual. Uncertain replay text is withheld until an authoritative
assistant message arrives, rather than appended to a possibly complete reply.
Completed host-tool results are retained for the session, with a 1,024-call
limit, to prevent repeated editor mutations on replay. Calls beyond that limit
fail visibly.

## Timeline integration

The timeline Assistant embeds ChatPanel and connects through the server and
in-memory token of the open server timeline. Its host uses existing undoable
timeline commands and reviewed generation actions. Standalone chat returns an
explicit unsupported result for editor tools.

## Packaging and platform acceptance

```bash
cmake --install native/chat/build --prefix native/chat/install
```

Qt's deployment script installs the app, QML imports and Qt runtime plugins on
supported host platforms. Distribution must include the relevant Qt and font
licenses. Inspect the installed artifact's platform plugin and TLS backend on
the target machine. A successful local build does not establish macOS or
Windows support. Installed-app smoke tests, real IME, screen-reader checks, and
input-to-paint measurements are required before declaring a platform supported.
