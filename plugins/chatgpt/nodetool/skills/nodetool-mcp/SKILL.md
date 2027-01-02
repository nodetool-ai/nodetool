---
name: nodetool-mcp
description: Install and verify NodeTool MCP connections in ChatGPT, Codex, and other local MCP clients. Use when configuring or changing a NodeTool server connection.
---

# Connect to NodeTool

## Choose the connection

- The bundled ChatGPT/Codex plugin connects to the HTTPS server in its
  `mcp.json` and authenticates with OAuth. For a self-hosted server, use its
  HTTPS MCP URL and the configured authentication flow.
- A local MCP client can launch NodeTool over stdio or connect over HTTP to a
  running Studio server. A hosted ChatGPT client cannot reach a creator's
  computer by using `127.0.0.1` in the hosted environment.
- Use the [MCP setup guide](https://github.com/nodetool-ai/nodetool/blob/main/docs/mcp-server.md)
  for the runtime requirements and supported clients.

## Install on the local machine

Run these commands on the machine that hosts the client, not in a remote
sandbox that happens to have a shell. Node.js 22 or later and npm are required.

For Codex:

```sh
npx -y @nodetool-ai/cli-mcp install --codex
npx -y @nodetool-ai/cli-mcp status --check
```

Omit `--codex` to register all detected supported clients, or select
`--claude`, `--opencode`, or `--antigravity`. Add `--http` to connect a
client to a running Studio server at `http://127.0.0.1:7777/mcp`, or use
`--url <MCP_URL>` for another endpoint.

If using the default CLI rather than the standalone MCP CLI, install its MCP
command feature first (`nodetool packs add cli-mcp --yes`), then run
`nodetool mcp install --codex`. The installation command registers the
server with the client. The server launch command is `serve`, not
`install`. Do not add a second registration if the intended client already
has a working one.

## Verify

1. Check registration and connectivity with the status command, then
   restart the local client if its configuration changed.
2. For the hosted plugin, complete authentication and check that the
   NodeTool tools are available in a new conversation.
3. List workflows or assets before making changes. Do not generate media
   just to test connectivity.

Never put access tokens or provider keys in plugin source or tool arguments
that will be logged. The desktop MCPB extension is a separate local
installation format, not the portable ChatGPT plugin package.
