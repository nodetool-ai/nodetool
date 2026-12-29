# native/mcp

Qt-free C++ Model Context Protocol (MCP) server, QuickJS `execute_code` runner,
and stdio relay (`nodetool-mcp-relay`) for native NodeTool applications.

## Targets

- `nodetool_mcp` (`src/server.cpp`, `src/commands.cpp`) — JSON-RPC session
  handling, `tools/list`, `tools/call`, resources, and the command catalog.
- `nodetool_mcp_code` (`src/code.cpp`) — sandboxed QuickJS runner on `gr_js`
  that executes `execute_code` scripts on a worker thread.
- `nodetool_mcp_local` (`src/local.cpp`, `src/relay.cpp`, `src/sidecar.cpp`) —
  same-user endpoint discovery, tool-list caching, stdio relay loop, and
  sidecar fallback (`SidecarTools`) so provider tools stay available when no
  desktop app is running.
- `nodetool-mcp-relay` (`src/relay_main.cpp`) — internal dev/CI stdio relay
  helper (`NODETOOL_MCP_BUILD_RELAY`, default `${BUILD_TESTING}`) for
  `NT_UI_CONTROL=1` GUI QA harnesses (`TimelineMcpUiServer`, `ui-drive.mjs`,
  `tst_timeline_mcp_ui`). Not shipped in release packages or user MCP configs.

## Build and test

`native/mcp` is built as part of a host app such as `native/timeline`:

```bash
cmake --build native/timeline/build --target nodetool-mcp-relay tst_mcp_core tst_mcp_code tst_mcp_relay
ctest --test-dir native/timeline/build -R '^tst_mcp_' --output-on-failure
```
