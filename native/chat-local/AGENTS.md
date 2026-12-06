# Native local chat

**Navigation:** [Root AGENTS.md](../../AGENTS.md) → [Native](../AGENTS.md) → Native local chat

`nodetool_chat_local` is the chat of an app with no server. It holds
`HostProviderChatBackend`, which runs turns through the Host provider guest and
stores threads and messages as rows of the local database, and
`openLocalChatBackend`, which builds that backend for an `AppHost`. The
timeline links it. The node editor and the game editor link the same library
when they get local chat. The `nodetool-chat-test` app and its tests live here
too. See [README.md](README.md) for the targets and the commands.

The [native chat rules](../chat/AGENTS.md) apply. Keep these boundaries:

- `native/chat` keeps the UI, `ChatSession`, `ChatClient`, the `ChatBackend`
  interface and the CLI backends. It builds with no providers, secrets,
  settings, datastore, documents, rows or app host. Code that needs any of
  them goes here. `check_isolated_build.py` builds `native/chat` alone, and
  `check_dependencies.py` holds the policy of each module.
- One owner stores the chat: nodetool-daemon when it owns the database, the
  datastore of the process otherwise. Neither stands in for the other
  (Q24 of the [Host design](../../docs/plans/native-apps/host-interface-native.md)).
- The backend shares the row reads, the settings and the secrets of the host.
  It answers each call with an error after the host shuts down.
- Run the tests offscreen. `tst_localchat` starts the daemon of the build
  through `NODETOOL_DAEMON_PATH`, with `SECRETS_MASTER_KEY` set so that no
  keychain opens.
