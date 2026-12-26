/**
 * Field-failure evals: replay recorded failing actions, or hand the user's own
 * requests to a real model, through the real product chat turn
 * (see src/field-evals/).
 *
 *   npx tsx packages/websocket/scripts/field-evals.ts --mode replay
 *   npx tsx packages/websocket/scripts/field-evals.ts --mode live -p gemini -m gemini-3.8-flash
 *   npx tsx packages/websocket/scripts/field-evals.ts --mode live -p gemini -m gemini-3.8-flash \
 *     --cases live-render-existing-board --fake-media --out nodetool-debug/field/gemini.json
 *   npx tsx packages/websocket/scripts/field-evals.ts --dump-context nodetool-debug/field/context
 *
 * Replay needs no key and no network. Live needs the provider's key in the
 * environment. `--fake-media` serves image, video and speech from the no-cost
 * `eval_media` provider so a render step costs nothing.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { initTestDb } from "@nodetool-ai/models";
import { getProvider, ScriptedProvider } from "@nodetool-ai/runtime";
import { listCapabilitySpecs } from "@nodetool-ai/agents";
import { runChatJob } from "../src/chat-jtbd.js";
import {
  FIELD_CASES,
  FIELD_EVAL_USER_ID,
  runLiveCase,
  runReplayCase,
  type FieldCase,
  type LiveReport,
  type ReplayReport
} from "../src/field-evals/index.js";

const { values } = parseArgs({
  options: {
    mode: { type: "string", default: "replay" },
    provider: { type: "string", short: "p" },
    model: { type: "string", short: "m" },
    cases: { type: "string" },
    out: { type: "string" },
    "fake-media": { type: "boolean", default: false },
    "dump-context": { type: "string" }
  }
});

initTestDb();

const wanted = values.cases ? new Set(values.cases.split(",")) : null;
const selected = (has: (c: FieldCase) => boolean): FieldCase[] =>
  FIELD_CASES.filter((c) => has(c) && (wanted === null || wanted.has(c.id)));

if (values["dump-context"]) {
  await dumpContext(values["dump-context"]);
  process.exit(0);
}

const replays: ReplayReport[] = [];
const lives: LiveReport[] = [];

if (values.mode === "replay" || values.mode === "both") {
  for (const fieldCase of selected((c) => c.replay !== undefined)) {
    const report = await runReplayCase(fieldCase);
    replays.push(report);
    const detail = report.error ? `  ${report.error.split("\n")[0]?.slice(0, 160)}` : "";
    console.log(`${report.verdict.toUpperCase().padEnd(6)} ${report.failure} ${fieldCase.id}${detail}`);
  }
  const score = replays.reduce((sum, r) => sum + r.score, 0);
  console.log(`replay score ${score}/${replays.length} (${pct(score, replays.length)})  pass ${count(replays, "pass")}  guided ${count(replays, "guided")}  fail ${count(replays, "fail")}  error ${count(replays, "error")}`);
}

if (values.mode === "live" || values.mode === "both") {
  if (!values.provider || !values.model) {
    throw new Error("live mode needs -p <provider> -m <model>");
  }
  const provider = await getProvider(values.provider, async (key) => process.env[key]);
  if (values["fake-media"]) {
    const { createFakeMediaProvider } = await import("@nodetool-ai/cli-harness/evals/fake-media-provider");
    createFakeMediaProvider({ provider, model: values.model });
  }
  for (const fieldCase of selected((c) => c.live !== undefined)) {
    const report = await runLiveCase(fieldCase, provider, values.model);
    lives.push(report);
    const checks = report.checks.map((c) => `${c.name}:${c.passed ? "ok" : "x"}`).join(" ");
    const friction = Object.entries(report.friction).map(([k, n]) => `${k}=${n}`).join(" ");
    console.log(`${report.score.toFixed(2)} ${fieldCase.id} ${Math.round(report.durationMs / 1000)}s actions=${report.actions} failed=${report.failedActions} ${friction} ${checks}${report.error ? ` error=${report.error}` : ""}`);
  }
  const score = lives.reduce((sum, r) => sum + r.score, 0);
  const failed = lives.reduce((sum, r) => sum + r.failedActions, 0);
  const actions = lives.reduce((sum, r) => sum + r.actions, 0);
  console.log(`live score ${score.toFixed(2)}/${lives.length} (${pct(score, lives.length)})  failed actions ${failed}/${actions}`);
}

if (values.out) {
  await mkdir(dirname(values.out), { recursive: true });
  await writeFile(
    values.out,
    JSON.stringify({ provider: values.provider, model: values.model, replays, lives }, null, 1)
  );
}
process.exit(0);

function count(reports: readonly ReplayReport[], verdict: ReplayReport["verdict"]): number {
  return reports.filter((r) => r.verdict === verdict).length;
}

function pct(score: number, total: number): string {
  return total === 0 ? "n/a" : `${Math.round((score / total) * 100)}%`;
}

/**
 * Write what a model sees on the first request of a chat turn: the system
 * prompt (product knowledge, skill catalog, CodeAct contract) and the tool
 * list. Read it beside a failing transcript to find the line to change.
 */
async function dumpContext(dir: string): Promise<void> {
  const provider = new ScriptedProvider([
    () => [{ type: "chunk", content: "Done.", done: true }]
  ]);
  const job = {
    id: "dump-context",
    statement: "dump",
    surfaces: [],
    difficulty: "smoke",
    objective: "hello",
    outcomes: [],
    start: async () => ({ tools: [], grade: () => [], userId: FIELD_EVAL_USER_ID })
  } as unknown as Parameters<typeof runChatJob>[0];
  await runChatJob(job, {
    provider,
    model: "scripted",
    serverToolNames: new Set(listCapabilitySpecs().map((s) => s.name))
  });
  const first = provider.callLog[0];
  if (!first) throw new Error("the session made no model request");
  await mkdir(dir, { recursive: true });
  const system = first.messages
    .filter((m) => m.role === "system")
    .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
    .join("\n\n---\n\n");
  await writeFile(join(dir, "system-prompt.md"), system);
  await writeFile(join(dir, "tools.json"), JSON.stringify(first.tools, null, 1));
  console.log(`wrote ${join(dir, "system-prompt.md")} (${system.length} chars) and tools.json (${first.tools.length} tools)`);
}
