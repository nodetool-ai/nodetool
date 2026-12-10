# MCP commands

Register NodeTool with detected MCP clients—including Gemini CLI and Antigravity—in one command. ChatGPT Desktop uses the same MCP registry file as Codex:

```bash
npx -y @nodetool-ai/cli-mcp install
```

This needs Node.js and npm only, so it also sets up a headless server or
agent machine without the desktop app. Run through `npx`, `install` writes an
`npx -y @nodetool-ai/cli-mcp serve` entry. Put provider keys in
`~/.nodetool/.env`, one `NAME=value` per line, which `nodetool-mcp` reads at
startup. It also reads `~/.env` and the file named by `NODETOOL_ENV_FILE`. It
does not read `.env` or `.env.local` in the working directory, because an
agent client can start it inside a repository you do not trust.

This independent command feature supplies the standalone `nodetool-mcp`
executable. To use it through the default CLI instead:

```bash
nodetool packs add cli-mcp --yes
nodetool mcp --help
```

Commands do not install missing features automatically. See the
[command reference](../../docs/cli.md#install-command-features) and
[MCP setup guide](../../docs/mcp-server.md).

Verify npm executable selection after building, from the repository root:

```bash
node scripts/mcp-npx-packed-smoke.mjs
```

The smoke test uses an isolated consumer, npm cache, and temporary client home.
A local registry serves the packed workspace artifacts.
