---
name: nodetool-troubleshooting
description: Diagnose NodeTool MCP registration, connection, authentication, and failed workflow jobs. Use when a client cannot discover tools or a configured operation fails.
---

# Troubleshoot NodeTool MCP

Test the failing layer before changing configuration.

| Symptom | Check |
|---|---|
| Local client cannot start the MCP server | Run `npx -y @nodetool-ai/cli-mcp status --check` on the actual client machine. Check the Node.js version and registered launch command. |
| HTTP connection fails | Check that the intended server is running, its URL ends in `/mcp`, and the client can reach that address. A remote client cannot use the creator's loopback address. |
| HTTP 401 or 403 | Check the configured OAuth flow or access token and account permissions. Redact token values. |
| Tools are missing or outdated | Reconnect the client or start a new conversation to refresh tool discovery. |
| Provider operation fails | Check the provider's availability and configured model or key. Do not expose credentials. |
| Workflow run failed | Inspect the original job's status and logs. Validate the graph before any new run. |

Use the [MCP setup guide](https://github.com/nodetool-ai/nodetool/blob/main/docs/mcp-server.md)
and [MCP tool reference](https://github.com/nodetool-ai/nodetool/blob/main/docs/developer/mcp-tools.md)
for the documented commands, permissions, and tool surfaces.

Run the smallest read-only check that distinguishes a registration problem from
a connection or authorization problem. For Codex registration, inspect
`codex mcp list`; for its separate account login, inspect `codex login status`.
Do not treat a successful CLI registration as a successful MCP handshake.

After a failed job, use its logs and outputs before considering
`debug_workflow`, which executes the workflow again and can repeat charges.
Retry only after identifying the cause and confirming any additional cost
or side effects. Report what was configured, what connected, and what
was tested.
