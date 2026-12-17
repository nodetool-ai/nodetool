/**
 * `nodetool agent` — run one CodeAct turn over the default toolbelt, with full
 * trace output.
 *
 * The loop is the chat's loop: the belt is assembled by `buildCliAgentBelt`
 * and the turn by `createCliCodeActTurn`, both shared with `--stdin` chat, so
 * the provider is offered `execute_code` and the toolbelt lives in the sandbox.
 * `create_plan` and `execute_plan` are on the belt, so an objective that wants
 * a plan gets one and the `planning_update` / `task_update` events stream.
 *
 * Subcommands:
 *   nodetool agent run --objective "..."   # objective may also come from stdin
 *   nodetool agent diagnose <job_id>       # aggregate a failed run into a report
 */

import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { Command } from "commander";
import chalk from "chalk";

import type { BaseProvider, Message } from "@nodetool-ai/runtime";
import { RUN_BUDGET_CONTEXT_KEY } from "@nodetool-ai/runtime";
import { PERMISSION_GATE_CONTEXT_KEY } from "@nodetool-ai/agents";
import { processChat } from "@nodetool-ai/chat";
import { setupLocalDb, closeLocalDb } from "@nodetool-ai/cli-local/local-db";
import { configureLogging } from "@nodetool-ai/config";
import { type ProcessingMessage } from "@nodetool-ai/protocol";
import { createProvider, buildConfiguredProviders, resolveDefaultModel, sessionDefaultProvider } from "@nodetool-ai/cli-providers";
import { buildFullRegistry } from "@nodetool-ai/cli-execution/node-registry";
import { buildCliToolbelt } from "../agent-toolbelt.js";
import {
  applySystemPrompt,
  buildCliAgentBelt,
  createCliCodeActTurn,
  loadCliSkillCatalog
} from "../chat-codeact.js";
import { createChatContext } from "../chat-context.js";
import {
  budgetStopReason,
  budgetSummaryLine,
  createCliRunBudget
} from "@nodetool-ai/cli-execution/run-budget";
import {
  createCliPermissionGate,
  parsePermissionMode,
  PERMISSION_MODE_NAMES
} from "../permission-gate.js";
import {
  diagnoseRun,
  renderDiagnosis,
  type DiagnoseInputs,
  type DiagnoseJob,
  type TraceSpanLite
} from "../diagnose.js";
import { isRecord, isString } from "@nodetool-ai/cli-common/predicates";
import { parseNumericOption } from "@nodetool-ai/cli-common/numeric-options";

const PROVIDER_ALIASES: Record<string, string> = {
  google: "gemini",
  googleai: "gemini",
  "google-ai": "gemini"
};

function normalizeProvider(name: string): string {
  const lower = name.toLowerCase();
  return PROVIDER_ALIASES[lower] ?? lower;
}

function expandTilde(p: string): string {
  if (p.startsWith("~/") || p === "~") {
    return path.join(process.env["HOME"] ?? "", p.slice(1));
  }
  return p;
}

// ---------------------------------------------------------------------------
// Tracer — pretty-print every ProcessingMessage to stderr
// ---------------------------------------------------------------------------

interface TraceOptions {
  json: boolean;
  verbose: boolean;
}

function shorten(s: string, n = 200): string {
  const oneLine = s.replace(/\s+/g, " ").trim();
  return oneLine.length > n ? oneLine.slice(0, n) + "…" : oneLine;
}

function ts(): string {
  const d = new Date();
  return d.toISOString().slice(11, 23);
}

function traceEvent(msg: ProcessingMessage, opts: TraceOptions): void {
  if (opts.json) {
    process.stderr.write(JSON.stringify(msg) + "\n");
    return;
  }
  const t = chalk.gray(ts());
  switch (msg.type) {
    case "log_update":
      process.stderr.write(
        `${t} ${chalk.cyan("log")}      ${shorten(msg.content ?? "")}\n`
      );
      break;
    case "planning_update":
      process.stderr.write(
        `${t} ${chalk.magenta("plan")}     [${msg.phase}/${msg.status}] ${shorten(msg.content ?? "")}\n`
      );
      break;
    case "task_update":
      process.stderr.write(
        `${t} ${chalk.blue("task")}     ${msg.event}${msg.task?.title ? ` — ${shorten(msg.task.title, 80)}` : ""}${msg.step?.id ? ` (step ${msg.step.id.slice(0, 8)})` : ""}\n`
      );
      break;
    case "tool_call_update": {
      const args =
        msg.args && Object.keys(msg.args).length
          ? shorten(JSON.stringify(msg.args), 160)
          : "";
      process.stderr.write(
        `${t} ${chalk.yellow("tool→")}    ${msg.name}${args ? `(${args})` : "()"}\n`
      );
      break;
    }
    case "tool_result_update": {
      const preview = shorten(JSON.stringify(msg.result ?? {}), 160);
      process.stderr.write(`${t} ${chalk.yellow("tool←")}    ${preview}\n`);
      break;
    }
    case "step_result": {
      const tag = msg.is_task_result
        ? chalk.green("result★")
        : chalk.green("step✓ ");
      const preview =
        isString(msg.result)
          ? shorten(msg.result, 200)
          : shorten(JSON.stringify(msg.result ?? null), 200);
      process.stderr.write(`${t} ${tag}  ${preview}\n`);
      if (msg.error)
        process.stderr.write(`${t} ${chalk.red("error")}    ${msg.error}\n`);
      break;
    }
    case "chunk":
      if (opts.verbose && isString(msg.content)) {
        process.stderr.write(
          `${t} ${chalk.gray("chunk")}    ${shorten(msg.content, 80)}\n`
        );
      }
      break;
    case "error":
      process.stderr.write(`${t} ${chalk.red("error")}    ${msg.message}\n`);
      break;
    default:
      if (opts.verbose) {
        process.stderr.write(`${t} ${chalk.gray(msg.type)}\n`);
      }
  }
}

// ---------------------------------------------------------------------------
// run subcommand
// ---------------------------------------------------------------------------

async function readObjectiveFromStdin(): Promise<string | null> {
  if (process.stdin.isTTY) return null;
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf-8").trim();
  return text || null;
}

export interface RunOptions {
  objective?: string;
  provider?: string;
  model?: string;
  workspace?: string;
  maxIterations?: string;
  permissionMode?: string;
  /** `--cost-cap <usd>`; `0` lifts the cap. Defaults to the agent settings. */
  costCap?: string;
  /** `--timeout <s>`; `0` leaves the run no time. Defaults to the settings. */
  timeout?: string;
  json?: boolean;
  verbose?: boolean;
}

/** The text the run answers with: the last assistant message that carries any. */
function finalAssistantText(messages: Message[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== "assistant") continue;
    if (isString(message.content) && message.content.trim()) {
      return message.content;
    }
  }
  return null;
}

/**
 * What the run was started with, as rules the agent applies to the workflows
 * and tools it chooses. Without them it picked other language-model
 * providers and the most expensive media model, and kept workflows only in
 * the database.
 */
export function runPreferences(providerId: string, modelId: string, workspaceDir: string): string {
  return [
    "## Run preferences",
    `- This run uses the ${providerId} provider with model ${modelId}. When a workflow node or tool needs a language model, use {"type":"language_model","provider":"${providerId}","id":"${modelId}"} unless the objective names another one.`,
    "- Use only the providers the objective names. If it names none for media, ask find_model for the options and pick the cheapest model that does the job.",
    `- When you create a workflow, also write it as a JSON file in the workspace (${workspaceDir}), so the user can run it with \`nodetool run <file>\`.`
  ].join("\n");
}

/** The requested model, else the provider's default model. */
export async function resolveAgentModel(providerId: string, model: string | undefined): Promise<string> {
  const modelId = model ?? (await resolveDefaultModel(providerId));
  if (!modelId) {
    throw new Error(
      `No model specified and ${providerId} has no default model. Use --model <id>. ` +
        `List its models with \`nodetool models list --provider ${providerId}\`.`
    );
  }
  return modelId;
}

/** Exit code for the process: 0 when the turn finished without an error. */
export async function runAgentCommand(opts: RunOptions): Promise<number> {
  // Quiet the runtime's INFO logger so it doesn't interleave the trace.
  // Users who want raw logs can set NODETOOL_LOG_LEVEL=info before running.
  if (!process.env["NODETOOL_LOG_LEVEL"]) {
    process.env["NODETOOL_LOG_LEVEL"] = "error";
  }
  configureLogging();

  // DB for secrets — route through setupLocalDb so writer.lock is acquired;
  // if lock acquisition or DB init fails, leave the DB unopened and fall back
  // to environment-provided API keys (`A1R5-2`).
  let localDbOpened = false;
  try {
    await setupLocalDb({ unlockSecrets: false });
    localDbOpened = true;
  } catch {
    /* fallback to env vars with DB left unopened */
  }

  try {
  // Started from Claude Code, the run uses the session's own login.
  const requestedProvider = opts.provider ?? sessionDefaultProvider();
  if (!requestedProvider) {
    throw new Error("No provider specified. Use --provider <id>.");
  }
  const providerId = normalizeProvider(requestedProvider);
  if (!opts.provider) {
    process.stderr.write(`Using ${providerId}, the Claude Code session's login (pass --provider to change it).\n`);
  }
  const modelId = await resolveAgentModel(providerId, opts.model);
  if (!opts.model) {
    process.stderr.write(`Using default model ${modelId} for ${providerId} (pass --model to change it).\n`);
  }

  // `Number("ten")` is NaN, and a NaN round limit runs no rounds at all: the
  // run then failed as if the model had answered nothing.
  const maxIterations =
    opts.maxIterations === undefined
      ? undefined
      : parseNumericOption(opts.maxIterations, "--max-iterations", {
          integer: true,
          min: 1
        });

  const objective = opts.objective ?? (await readObjectiveFromStdin());
  if (!objective) {
    throw new Error(
      'No objective provided. Use --objective "..." or pipe it via stdin.'
    );
  }

  // Configured providers (for find_model + media tool dispatch)
  const configuredProviders = await buildConfiguredProviders();

  const workspaceDir = expandTilde(opts.workspace ?? process.cwd());
  try {
    fs.mkdirSync(workspaceDir, { recursive: true });
  } catch {
    /* ignore — an existing dir is the common case */
  }

  const provider = await createProvider(providerId);
  const context = await createChatContext({ workspaceDir });
  // Hand the context the instances already configured above, so a tool that
  // dispatches by provider id gets this run's provider rather than resolving a
  // second one of its own.
  for (const [id, configured] of Object.entries(configuredProviders)) {
    context.registerProvider(id, configured);
  }

  const traceOpts: TraceOptions = {
    json: !!opts.json,
    verbose: !!opts.verbose
  };
  const emit = (message: ProcessingMessage): void => {
    traceEvent(message, traceOpts);
  };

  // The run's gate, built once. `readObjectiveFromStdin` already returned null
  // on a TTY, so the same test says whether anyone is there to answer a
  // prompt: an objective that arrived down a pipe leaves nobody at the
  // keyboard, and the run gates headless with the notice below.
  const gate = createCliPermissionGate({
    hostName: "nodetool agent run",
    mode: parsePermissionMode(opts.permissionMode),
    interactive: process.stdin.isTTY === true,
    // In `--json` the notice and any prompt ride the event stream, so it stays
    // one JSON object per line.
    write: (text) => {
      if (opts.json) {
        emit({
          type: "log_update",
          node_id: "agent",
          node_name: "permissions",
          content: text,
          severity: "info"
        });
      } else {
        process.stderr.write(chalk.gray(`${text}\n`));
      }
    }
  });
  // Loops this command never constructs — an `AgentNode` reached through
  // `run_node`, a JS script — read the gate off the context rather than
  // building an ungated run of their own (`gateFromContext`, invariant I-1).
  context.set(PERMISSION_GATE_CONTEXT_KEY, gate);

  // The bounds this run shares downward, created once (invariant I-2). The
  // same channel the gate takes: a loop this command never constructs reads
  // the budget off the context instead of opening an allowance of its own.
  const budget = await createCliRunBudget({
    ...(opts.costCap !== undefined && { costCap: opts.costCap }),
    ...(opts.timeout !== undefined && { timeout: opts.timeout })
  });
  context.set(RUN_BUDGET_CONTEXT_KEY, budget);

  // Generations the agent starts — directly or from an `execute_code` action —
  // emit prediction messages on this context. The ledger turns them into the
  // rows `costs list` and `generations list` read, as `tools call` does.
  const { attachRunCostLedger } = await import("@nodetool-ai/execution");
  const ledger = attachRunCostLedger(context, {
    userId: context.userId,
    workflowId: null
  });

  // One belt, every run. A narrowing flag made each invocation its own
  // configuration — the thing YAML configs were removed for — and an agent
  // run that behaves differently from the last one is not reproducible.
  const belt = buildCliAgentBelt({
    baseTools: buildCliToolbelt(configuredProviders, await buildFullRegistry()),
    provider,
    model: modelId,
    forwardMessage: emit,
    gate,
    // An objective is a job, not a conversation: the two plan capabilities are
    // on the belt so the model can decompose one and run the DAG itself.
    planning: true,
    budget
  });

  if (!opts.json) {
    process.stderr.write(
      chalk.bold(`\n▸ agent\n`) +
        chalk.gray(
          `  provider=${providerId} model=${modelId} tools=${belt.length}\n`
        ) +
        chalk.gray(`  objective: ${shorten(objective, 200)}\n\n`)
    );
  }

  const turn = createCliCodeActTurn({
    tools: belt,
    context,
    skillCatalog: await loadCliSkillCatalog(context.userId),
    // Calls the sandbox makes have no provider tool-call id of their own.
    onToolCall: ({ name, args }) => {
      emit({ type: "tool_call_update", name, args });
    }
  });
  const messages: Message[] = [];
  applySystemPrompt(messages, `${turn.systemPrompt}\n\n${runPreferences(providerId, modelId, workspaceDir)}`);

  let errored = false;
  try {
    await processChat({
      userInput: objective,
      messages,
      model: modelId,
      provider,
      context,
      tools: turn.tools,
      turnBudget: budget,
      maxIterations,
      callbacks: {
        onChunk: (content) => {
          emit({ type: "chunk", content, done: false });
        },
        onToolCall: (call) => {
          emit({
            type: "tool_call_update",
            name: call.name,
            args: call.args,
            tool_call_id: call.id
          });
        },
        onToolResult: (call, result) => {
          emit({
            type: "tool_result_update",
            node_id: "agent",
            name: call.name,
            tool_call_id: call.id,
            result: isRecord(result) ? result : { value: result }
          });
        }
      }
    });
  } catch (e) {
    errored = true;
    const message = e instanceof Error ? e.message : String(e);
    emit({ type: "error", message });
    if (!opts.json) {
      process.stderr.write(chalk.red(`\nagent failed: ${message}\n`));
    }
  } finally {
    await ledger.settled();
    ledger();
  }

  const finalText = finalAssistantText(messages);

  if (!opts.json) process.stderr.write(chalk.bold("\n— result —\n"));
  if (finalText) process.stdout.write(finalText + "\n");

  // What the whole run — this loop plus every sub-agent and node it started —
  // committed against the shared cap.
  const summary = budgetSummaryLine(budget);
  if (opts.json) {
    emit({
      type: "log_update",
      node_id: "agent",
      node_name: "budget",
      content: summary,
      severity: "info"
    });
  } else {
    process.stderr.write(chalk.gray(`\n${summary}\n`));
  }

  // A ceiling ended the run, not the model finishing its answer. Said nowhere,
  // the two are indistinguishable from an empty transcript (invariant I-3), so
  // the reason is reported before anything else about how the run ended.
  const stopReason = budgetStopReason(budget);
  if (!errored && stopReason) {
    emit({ type: "error", message: stopReason });
    if (!opts.json) {
      process.stderr.write(chalk.red(`\nagent stopped: ${stopReason}\n`));
    }
    return 1;
  }

  // A run that ended on a tool call or a contentless assistant turn produced
  // no answer. Writing nothing and exiting 0 is indistinguishable from an
  // empty-but-successful result, so it fails instead (invariant I-3).
  if (!errored && !finalText) {
    const message =
      "agent produced no answer: the turn ended without a final assistant message";
    emit({ type: "error", message });
    if (!opts.json) {
      process.stderr.write(chalk.red(`\nagent failed: ${message}\n`));
    }
    return 1;
  }

  return errored ? 1 : 0;
  } finally {
    if (localDbOpened) {
      await closeLocalDb().catch(() => undefined);
    }
  }
}

// ---------------------------------------------------------------------------
// diagnose subcommand — aggregate a failed run into one report
// ---------------------------------------------------------------------------

interface DiagnoseOptions {
  json?: boolean;
  traceFile?: string;
  apiUrl?: string;
}

/** Parse a JSONL file into one parsed object per non-blank line. */
async function readJsonl<Line extends object = Record<string, unknown>>(
  file: string
): Promise<Line[]> {
  const text = await fsp.readFile(file, "utf-8");
  const out: Line[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      // SAFETY: each caller names the record shape its own bundle file was
      // written with — this reader only splits lines and parses JSON.
      out.push(JSON.parse(trimmed) as Line);
    } catch {
      // Skip partial/corrupt lines (e.g. a crash mid-write).
    }
  }
  return out;
}

/** First existing path among the candidates, or null. */
function firstExisting(candidates: string[]): string | null {
  for (const p of candidates) {
    try {
      if (fs.statSync(p).isFile()) return p;
    } catch {
      // Not a readable file — try the next candidate.
    }
  }
  return null;
}

/**
 * Locate a debug bundle directory for a job id. The `debug` command writes
 * bundles to `nodetool-debug/<id>-<timestamp>/`; we pick the most recent dir
 * whose name starts with the id, relative to cwd.
 */
function findDebugBundle(jobId: string): string | null {
  const root = path.join(process.cwd(), "nodetool-debug");
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return null;
  }
  const matches = entries
    .filter((e) => e.isDirectory() && e.name.startsWith(`${jobId}-`))
    .map((e) => path.join(root, e.name))
    .sort();
  return matches.length > 0 ? matches[matches.length - 1]! : null;
}

/** Fetch a job record over the tRPC API; null when unreachable/not found. */
async function fetchJob(
  apiUrl: string,
  jobId: string
): Promise<DiagnoseJob | null> {
  try {
    const { createRpcClient } = await import("@nodetool-ai/cli-common/rpc-client");
    const client = createRpcClient(apiUrl);
    const data = await client.query("jobs.get", { id: jobId });
    if (!isRecord(data)) return null;
    return {
      id: isString(data["id"]) ? data["id"] : jobId,
      status: isString(data["status"]) ? data["status"] : undefined,
      error: isString(data["error"]) ? data["error"] : null,
      workflowId: isString(data["workflow_id"]) ? data["workflow_id"] : null
    };
  } catch {
    // Server unreachable or job missing — diagnose degrades on a null job.
    return null;
  }
}

async function diagnoseCommand(
  jobId: string,
  opts: DiagnoseOptions
): Promise<void> {
  const apiUrl =
    opts.apiUrl ?? process.env["NODETOOL_API_URL"] ?? "http://localhost:7777";

  const inputs: DiagnoseInputs = {};

  // Job record (best-effort over the API).
  const job = await fetchJob(apiUrl, jobId);
  if (job) inputs.job = job;
  else inputs.job = { id: jobId };

  // Messages + trace from a debug bundle (when one exists for this job).
  const bundle = findDebugBundle(jobId);
  if (bundle) {
    const messagesPath = firstExisting([
      path.join(bundle, "server", "messages.jsonl")
    ]);
    if (messagesPath) {
      try {
        inputs.messages = await readJsonl(messagesPath);
      } catch {
        // Unreadable — leave messages unset so the report flags it missing.
      }
    }
  }

  // Trace spans: --trace-file > NODETOOL_TRACE_FILE > the bundle's trace.jsonl.
  const tracePath = firstExisting(
    [
      opts.traceFile,
      process.env["NODETOOL_TRACE_FILE"],
      bundle ? path.join(bundle, "server", "trace.jsonl") : undefined
    ].filter((p): p is string => p != null)
  );
  if (tracePath) {
    try {
      inputs.spans = await readJsonl<TraceSpanLite>(tracePath);
    } catch {
      // Unreadable — report flags trace as missing.
    }
  }

  const report = diagnoseRun(inputs);

  if (opts.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } else {
    process.stdout.write(renderDiagnosis(report) + "\n");
  }
  process.exit(report.ok ? 0 : 1);
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerAgentCommands(program: Command): void {
  const agent = program
    .command("agent")
    .description("Run the agent loop from the command line");

  agent
    .command("run")
    .description(
      "Run an agent over the default toolbelt (objective via --objective or stdin)"
    )
    .option("-o, --objective <text>", "Objective for the agent")
    .option("-p, --provider <id>", "Provider id (default when started from Claude Code: claude_agent_sdk)")
    .option("-m, --model <id>", "Model id")
    .option("-w, --workspace <path>", "Workspace dir (default: cwd)")
    .option(
      "--max-iterations <n>",
      "Tool-calling rounds in the turn (default 25)"
    )
    .option(
      "--permission-mode <mode>",
      `Permission mode (${PERMISSION_MODE_NAMES.join(" | ")}); on a TTY the ` +
        "default asks before each write, execute or external call"
    )
    .option(
      "--cost-cap <usd>",
      "Ceiling on provider spend for the whole run, shared by every loop it " +
        "starts; 0 lifts it (default: NODETOOL_AGENT_TURN_COST_CAP_USD)"
    )
    .option(
      "--timeout <s>",
      "Wall-clock bound on the run in seconds; 0 leaves it no time at all " +
        "(default: NODETOOL_AGENT_TURN_DEADLINE_MS)"
    )
    .option("--json", "Emit each event as a JSON line on stderr")
    .option("-v, --verbose", "Include chunk/other low-level events in trace")
    .action(async (opts: RunOptions) => {
      try {
        process.exit(await runAgentCommand(opts));
      } catch (e) {
        process.stderr.write(chalk.red(`error: ${String(e)}\n`));
        process.exit(1);
      }
    });

  agent
    .command("diagnose <job_id>")
    .description(
      "Aggregate a failed run (failing node/step, error, last LLM call, memory) into one report"
    )
    .option("--json", "Emit the DiagnosisReport as JSON")
    .option(
      "--trace-file <path>",
      "Trace JSONL to read the last llm.chat span from (else NODETOOL_TRACE_FILE or the debug bundle)"
    )
    .option("--api-url <url>", "API base URL for the job lookup")
    .action(async (jobId: string, opts: DiagnoseOptions) => {
      try {
        await diagnoseCommand(jobId, opts);
      } catch (e) {
        process.stderr.write(chalk.red(`error: ${String(e)}\n`));
        process.exit(1);
      }
    });
}
