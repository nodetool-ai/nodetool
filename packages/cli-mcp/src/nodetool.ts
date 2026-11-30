#!/usr/bin/env node
import { loadCliEnvironment } from "@nodetool-ai/config/env-files";
import { run } from "./index.js";
const args = process.argv.slice(2);
if (!args.length) { args.push("serve"); }
try {
  // The nodetool CLI loads env files before it dispatches to this feature.
  // Run on its own, the feature loads them itself, so provider keys and
  // SECRETS_MASTER_KEY in ~/.nodetool/.env reach a headless server. An agent
  // client starts this server in whatever directory it has open, so only the
  // home files and an explicit NODETOOL_ENV_FILE are read: a cloned
  // repository's .env must not redirect a provider base URL or NODE_OPTIONS.
  for (const file of loadCliEnvironment({ env: process.env, projectFiles: false }).files) {
    for (const warning of file.warnings) { process.stderr.write(`Warning: ${warning}\n`); }
  }
  await run(args[0] === "mcp" ? args : ["mcp", ...args]);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : "MCP command failed"}\n`);
  process.exitCode = 1;
}
