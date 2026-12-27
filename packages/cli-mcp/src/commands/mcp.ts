/**
 * `nodetool mcp install | uninstall | status | config` — register NodeTool as
 * an MCP server in local agent harnesses. `nodetool mcp serve` stays in
 * nodetool.ts, beside the node registry setup it needs.
 */
import type { Command } from "commander";
import { homedir } from "node:os";
import type {
  McpClientId,
  McpLaunch
} from "@nodetool-ai/websocket/mcp-client-config";
import { printTable } from "@nodetool-ai/cli-common/commands/output";
import {
  NATIVE_RELAY_TARGETS,
  type NativeRelayTargetId,
  readNativeRelayEntry,
  relayLaunch,
  removeNativeRelayEntry,
  resolveRelay,
  writeNativeRelayEntry
} from "./timeline-relay.js";

const DEFAULT_HTTP_URL = "http://127.0.0.1:7777/mcp";

interface LaunchOptions {
  http?: boolean;
  url?: string;
  npx?: boolean;
}

interface TargetOptions {
  claude?: boolean;
  codex?: boolean;
  opencode?: boolean;
  antigravity?: boolean;
}

interface NativeRelayOptions {
  timeline?: boolean;
  nodeEditor?: boolean;
  relay?: string;
}

type InstallOptions = LaunchOptions &
  TargetOptions &
  NativeRelayOptions & { verify: boolean };

const loadConfig = () => import("@nodetool-ai/websocket/mcp-client-config");

/**
 * `--http` or `--url` selects the HTTP transport. Otherwise the client starts
 * `nodetool-mcp serve` itself: through the installed CLI when it is on PATH,
 * or through `npx` when it is not.
 */
export async function resolveLaunch(opts: LaunchOptions): Promise<McpLaunch> {
  if (opts.http || opts.url) {
    return { transport: "http", url: opts.url ?? DEFAULT_HTTP_URL };
  }
  const { hasNodetoolCli, stdioLaunch } = await loadConfig();
  return stdioLaunch({ npx: opts.npx === true || !hasNodetoolCli() });
}

function selectedTargets(opts: TargetOptions): McpClientId[] {
  return (["claude", "codex", "opencode", "antigravity"] as const).filter((id) => opts[id]);
}

function addTargetOptions(command: Command, verb: string): Command {
  return command
    .option("--claude", `${verb} Claude Code`)
    .option("--codex", `${verb} Codex`)
    .option("--opencode", `${verb} OpenCode`)
    .option("--antigravity", `${verb} Antigravity`);
}

function addLaunchOptions(command: Command): Command {
  return command
    .option(
      "--npx",
      "Launch through npx even when nodetool-mcp is on PATH"
    )
    .option(
      "--http",
      `Connect to a running NodeTool server over HTTP (${DEFAULT_HTTP_URL})`
    )
    .option("--url <url>", "Connect over HTTP to this MCP URL");
}

const TIMELINE_HELP =
  "Register the native timeline app's MCP relay (entry nodetool-timeline) instead of the NodeTool server";
const NODE_EDITOR_HELP =
  "Register the native node editor's MCP relay (entry nodetool-node-editor) instead of the NodeTool server";

function addNativeRelayOptions(command: Command, verb: string): Command {
  return command
    .option("--timeline", `${TIMELINE_HELP}. ${verb}`)
    .option("--node-editor", `${NODE_EDITOR_HELP}. ${verb}`);
}

function selectedNativeTarget(
  opts: Pick<NativeRelayOptions, "timeline" | "nodeEditor">
): NativeRelayTargetId | null | "conflict" {
  if (opts.timeline && opts.nodeEditor) {
    return "conflict";
  }
  if (opts.timeline) {
    return "timeline";
  }
  if (opts.nodeEditor) {
    return "node-editor";
  }
  return null;
}

async function installNativeRelay(
  targetId: NativeRelayTargetId,
  opts: InstallOptions
): Promise<void> {
  const {
    MCP_CLIENT_IDS,
    MCP_CLIENT_LABELS,
    describeLaunch,
    isMcpClientPresent,
    probeMcpLaunch
  } = await loadConfig();
  const target = NATIVE_RELAY_TARGETS[targetId];
  const home = homedir();
  let relay: string;
  let relaySource: string;
  let launch: McpLaunch;
  try {
    const resolved = resolveRelay({
      target: targetId,
      explicit: opts.relay,
      invocationDir: process.cwd(),
      home
    });
    relay = resolved.path;
    relaySource = resolved.source;
    launch = relayLaunch(relay, targetId);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return;
  }
  let targets = selectedTargets(opts);
  if (targets.length === 0) {
    targets = MCP_CLIENT_IDS.filter((id) => isMcpClientPresent(id, home));
  }
  if (targets.length === 0) {
    console.error(
      "No claude CLI, Codex, OpenCode, or Antigravity installation found.\n" +
        "Pick one with --claude, --codex, --opencode, or --antigravity."
    );
    process.exitCode = 1;
    return;
  }
  console.log(`\n${target.appTitle} MCP relay (${relaySource}): ${describeLaunch(launch)}`);
  if (opts.verify) {
    console.log("Starting the relay to check it…");
    try {
      const probe = await probeMcpLaunch(launch);
      console.log(
        `Verified: ${probe.tools.length} tools in ${(probe.elapsedMs / 1000).toFixed(1)}s`
      );
    } catch (error) {
      console.error(
        `\nThe relay did not start: ${error instanceof Error ? error.message : String(error)}\n` +
          "Check the path given with --relay or NODETOOL_MCP_RELAY_PATH, or skip this check with --no-verify."
      );
      process.exitCode = 1;
      return;
    }
  }
  const results = targets.map((id) => {
    try {
      const path = writeNativeRelayEntry(targetId, id, relay, home);
      return { target: MCP_CLIENT_LABELS[id], status: `Installed → ${path}` };
    } catch (error) {
      process.exitCode = 1;
      return { target: MCP_CLIENT_LABELS[id], status: `Error: ${String(error)}` };
    }
  });
  console.log();
  printTable(results);
  console.log(
    `\nNext:\n  1. Restart ${targets.map((id) => MCP_CLIENT_LABELS[id]).join(", ")} to load the relay.\n` +
      `  2. Open ${target.appTitle}. The relay forwards tool calls to the running app.\n`
  );
}

function printNextSteps(labels: string[], launch: McpLaunch): void {
  console.log("\nNext:");
  console.log(`  1. Restart ${labels.join(", ")} to load the server.`);
  console.log('  2. Ask the agent: "Use NodeTool to list my workflows."');
  console.log(
    "  3. Add provider keys to ~/.nodetool/.env, one per line: OPENAI_API_KEY=sk-…"
  );
  if (launch.transport === "http") {
    console.log(
      "\nAn HTTP entry works only while NodeTool runs (Studio or nodetool serve)."
    );
  }
  console.log();
}

export function registerMcpClientCommands(mcp: Command): void {
  addLaunchOptions(
    addTargetOptions(
      mcp
        .command("install")
        .description(
          "Register NodeTool with Claude Code, Codex, OpenCode, and Antigravity. " +
            "Without a target flag, installs for every client found on this machine."
        ),
      "Install for"
    )
  )
    .option("--timeline", TIMELINE_HELP)
    .option("--node-editor", NODE_EDITOR_HELP)
    .option("--no-verify", "Write the config without starting the server first")
    .option(
      "--relay <path>",
      "Path to nodetool-mcp-relay, with --timeline or --node-editor. " +
        "Default: NODETOOL_MCP_RELAY_PATH, installed app, bundled @nodetool-ai/daemon-<target>, or dev checkout build"
    )
    .action(async (opts: InstallOptions) => {
      const nativeTarget = selectedNativeTarget(opts);
      if (nativeTarget === "conflict") {
        console.error("Choose either --timeline or --node-editor, not both.");
        process.exitCode = 1;
        return;
      }
      if (nativeTarget !== null) {
        await installNativeRelay(nativeTarget, opts);
        return;
      }
      const {
        MCP_CLIENT_IDS,
        MCP_CLIENT_LABELS,
        describeLaunch,
        isMcpClientPresent,
        probeMcpLaunch,
        writeMcpClientEntry
      } = await loadConfig();
      const home = homedir();
      const launch = await resolveLaunch(opts);

      let targets = selectedTargets(opts);
      if (targets.length === 0) {
        targets = MCP_CLIENT_IDS.filter((id) => isMcpClientPresent(id, home));
      }
      if (targets.length === 0) {
        console.error(
          "No Claude Code, Codex, OpenCode, or Antigravity installation found.\n" +
            "Pick one with --claude, --codex, --opencode, or --antigravity, or print a config " +
            "for another client with: nodetool mcp config"
        );
        process.exitCode = 1;
        return;
      }

      console.log(`\nNodeTool MCP server: ${describeLaunch(launch)}`);
      if (opts.verify) {
        console.log("Starting the server to check it…");
        try {
          const probe = await probeMcpLaunch(launch);
          console.log(
            `Verified: ${probe.tools.length} tools in ${(probe.elapsedMs / 1000).toFixed(1)}s`
          );
        } catch (error) {
          console.error(
            `\nThe server did not start: ${error instanceof Error ? error.message : String(error)}\n` +
              (launch.transport === "http"
                ? "Start NodeTool (Studio or nodetool serve), or install the stdio server without --http."
                : "Fix the error above, or skip this check with --no-verify.")
          );
          process.exitCode = 1;
          return;
        }
      }

      const results = targets.map((id) => {
        try {
          const path = writeMcpClientEntry(id, launch, home);
          return { target: MCP_CLIENT_LABELS[id], status: `Installed → ${path}` };
        } catch (error) {
          process.exitCode = 1;
          return { target: MCP_CLIENT_LABELS[id], status: `Error: ${String(error)}` };
        }
      });
      console.log();
      printTable(results);
      printNextSteps(
        targets.map((id) => MCP_CLIENT_LABELS[id]),
        launch
      );
    });

  addNativeRelayOptions(
    addTargetOptions(
      mcp
        .command("uninstall")
        .description("Remove the NodeTool MCP server from agent harness configs"),
      "Uninstall from"
    ),
    "Removes only that entry."
  ).action(async (opts: TargetOptions & NativeRelayOptions) => {
    const nativeTarget = selectedNativeTarget(opts);
    if (nativeTarget === "conflict") {
      console.error("Choose either --timeline or --node-editor, not both.");
      process.exitCode = 1;
      return;
    }
    const { MCP_CLIENT_IDS, MCP_CLIENT_LABELS, removeMcpClientEntry } =
      await loadConfig();
    const remove =
      nativeTarget !== null
        ? (id: McpClientId, home: string) => removeNativeRelayEntry(nativeTarget, id, home)
        : removeMcpClientEntry;
    const home = homedir();
    const selected = selectedTargets(opts);
    const targets = selected.length > 0 ? selected : [...MCP_CLIENT_IDS];
    const results = targets.map((id) => {
      try {
        const removed = remove(id, home);
        return {
          target: MCP_CLIENT_LABELS[id],
          status: removed ? "Removed" : "Not installed"
        };
      } catch (error) {
        process.exitCode = 1;
        return { target: MCP_CLIENT_LABELS[id], status: `Error: ${String(error)}` };
      }
    });
    console.log();
    printTable(results);
    console.log();
  });

  mcp
    .command("status")
    .description("Show where NodeTool is registered as an MCP server")
    .option("--check", "Start each registered server and list its tools")
    .option("--timeline", "List the nodetool-timeline relay entries instead")
    .option("--node-editor", "List the nodetool-node-editor relay entries instead")
    .action(async (opts: { check?: boolean; timeline?: boolean; nodeEditor?: boolean }) => {
      const nativeTarget = selectedNativeTarget(opts);
      if (nativeTarget === "conflict") {
        console.error("Choose either --timeline or --node-editor, not both.");
        process.exitCode = 1;
        return;
      }
      const {
        MCP_CLIENT_IDS,
        MCP_CLIENT_LABELS,
        describeLaunch,
        isMcpClientPresent,
        probeMcpLaunch,
        readMcpClientEntry
      } = await loadConfig();
      const home = homedir();
      const rows: { target: string; status: string; launch: string }[] = [];
      for (const id of MCP_CLIENT_IDS) {
        let launch: McpLaunch | null = null;
        let status: string;
        try {
          launch =
            nativeTarget !== null
              ? readNativeRelayEntry(nativeTarget, id, home)
              : readMcpClientEntry(id, home);
          status = launch
            ? "Installed"
            : isMcpClientPresent(id, home)
              ? "Not installed"
              : "Client not found";
        } catch {
          status = "Unreadable config";
          if (opts.check) {
            process.exitCode = 1;
          }
        }
        if (launch && opts.check) {
          try {
            const probe = await probeMcpLaunch(launch);
            status = `OK: ${probe.tools.length} tools`;
          } catch (error) {
            process.exitCode = 1;
            status = `Failed: ${(error instanceof Error ? error.message : String(error)).split("\n")[0]}`;
          }
        }
        rows.push({
          target: MCP_CLIENT_LABELS[id],
          status,
          launch: launch ? describeLaunch(launch) : ""
        });
      }
      const heading =
        nativeTarget !== null
          ? `\n${NATIVE_RELAY_TARGETS[nativeTarget].appTitle} MCP status\n`
          : "\nNodeTool MCP status\n";
      console.log(heading);
      printTable(rows);
      console.log();
    });

  addLaunchOptions(
    mcp
      .command("config")
      .description(
        "Print an mcpServers JSON block for any MCP client (Cursor, Claude Desktop, Windsurf, …)"
      )
  ).action(async (opts: LaunchOptions) => {
    const { mcpServersSnippet } = await loadConfig();
    console.log(mcpServersSnippet(await resolveLaunch(opts)));
  });
}
