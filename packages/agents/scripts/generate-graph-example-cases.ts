/**
 * Generate the `graph-examples` eval cases from the shipped nodetool-base
 * examples: `npm run generate:graph-example-cases --workspace=packages/agents`.
 *
 * Each case asks the author to build what one example does, from the
 * example's description and its input/output contract, and is scored like any
 * `graph-e2e` case: the graph must validate, run, and satisfy the judge. The
 * example graph is the case's reference, never its answer key: nothing scores
 * similarity to it, and retrieval hides it (and every held-out reference)
 * while the case runs.
 *
 * Selection is deterministic: native graphs (no ComfyUI nodes) with at least
 * one output node, no control edges, at most MAX_NODES nodes, and input values
 * small enough to carry in a case. The split is a stable hash of the name.
 * Pass `--check` to fail when the checked-in file is out of date.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { scanExampleNeeds } from "@nodetool-ai/protocol";
import { exampleDocumentFromWorkflow } from "../src/examples/example-search.js";
import type { GraphExampleEvalCase } from "../src/evals/graph-examples-cases-types.js";

const PACKAGE_DIR = resolve(import.meta.dirname, "..");
const EXAMPLES_DIR = resolve(
  PACKAGE_DIR,
  "../base-nodes/nodetool/examples/nodetool-base"
);
const OUT_FILE = join(PACKAGE_DIR, "src/evals/graph-examples-cases.ts");
const MAX_NODES = 20;
const NON_TERMINATING_TRIGGERS = new Set([
  "nodetool.triggers.IntervalTrigger",
  "nodetool.triggers.FileWatchTrigger"
]);
const MAX_CASES = 100;
const MAX_INPUT_CHARS = 2000;
/** Of every ten cases, this many are dev; the rest are held out. */
const DEV_PER_TEN = 6;

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

function slug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function props(node: Record<string, unknown>): Record<string, unknown> {
  const p = node["properties"] ?? node["data"];
  return p && typeof p === "object" ? (p as Record<string, unknown>) : {};
}

/** True for a constant node whose library document reference is unset. */
function needsLibraryDocument(node: Record<string, unknown>): boolean {
  if (!String(node["type"]).startsWith("nodetool.constant.")) return false;
  const value = props(node)["value"];
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const ref = value as Record<string, unknown>;
  return "id" in ref && !ref["id"] && !ref["uri"] && !ref["data"];
}

function inputTypeLabel(type: string): string {
  return type
    .replace(/^nodetool\.input\./, "")
    .replace(/Input$/, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase();
}

/**
 * The event a manual-trigger case is fired with: a payload and the caller
 * that sent it, as a script or another workflow would push it.
 */
const SAMPLE_MANUAL_EVENT = {
  data: { job: "render-batch", items: 3 },
  source: "release-script",
  timestamp: "2026-01-15T09:30:00.000Z"
};

/**
 * The event a webhook case is woken with. Without one the trigger never
 * fires, the run completes with no outputs, and a correct graph fails.
 */
const SAMPLE_WEBHOOK_EVENT = {
  method: "POST",
  headers: { "content-type": "application/json" },
  query: {},
  body: {
    event: "payment.failed",
    order_id: "A-1042",
    customer: "dana@example.com",
    amount: 129.0,
    reason: "card declined"
  }
};

/**
 * A shipped file for a media input the example leaves empty. The example asks
 * its user for the file; a case has no user, so without one the graph reads
 * nothing and a correct design fails. `--fake-media` replaces these with fake
 * files of the same kind, and `npm run media:pull` fetches the real ones.
 */
const SAMPLE_MEDIA: Readonly<Record<string, { type: string; uri: string }>> = {
  "nodetool.input.ImageInput": {
    type: "image",
    uri: "package://nodetool-base/recipe-inputs/coffee.jpg"
  },
  "nodetool.input.VideoInput": {
    type: "video",
    uri: "package://nodetool-base/recipe-inputs/latte.mp4"
  },
  "nodetool.input.AudioInput": {
    type: "audio",
    uri: "package://nodetool-base/recipe-inputs/voice.wav"
  }
};

function sampleMediaFor(
  nodeType: string,
  value: unknown
): { type: string; uri: string } | undefined {
  const sample = SAMPLE_MEDIA[nodeType];
  if (!sample) return undefined;
  const uri = value && typeof value === "object" ? (value as Record<string, unknown>)["uri"] : undefined;
  return typeof uri === "string" && uri.length > 0 ? undefined : { ...sample };
}

/**
 * Output nodes fed straight from an `if_true` / `if_false` handle, grouped by
 * the branching node. A run takes one branch, so requiring every output of a
 * group fails a correct graph whichever way the branch goes.
 */
function exclusiveBranchOutputs(
  nodes: ReadonlyArray<Record<string, unknown>>,
  edges: ReadonlyArray<Record<string, unknown>>
): { branchGroups: string[][]; branchOutputs: Set<string> } {
  const nameOf = new Map<string, string>();
  for (const node of nodes) {
    const name = props(node)["name"];
    if (String(node["type"]).startsWith("nodetool.output.") && typeof name === "string") {
      nameOf.set(String(node["id"]), name);
    }
  }
  const groups = new Map<string, Set<string>>();
  for (const edge of edges) {
    const handle = edge["sourceHandle"];
    if (handle !== "if_true" && handle !== "if_false") continue;
    const name = nameOf.get(String(edge["target"]));
    if (!name) continue;
    const source = String(edge["source"]);
    const group = groups.get(source) ?? new Set<string>();
    group.add(name);
    groups.set(source, group);
  }
  const branchGroups = [...groups.values()]
    .filter((group) => group.size > 1)
    .map((group) => [...group].sort());
  return { branchGroups, branchOutputs: new Set(branchGroups.flat()) };
}

function buildCase(file: string): GraphExampleEvalCase | null {
  const workflow = JSON.parse(readFileSync(join(EXAMPLES_DIR, file), "utf8")) as Record<string, unknown>;
  const doc = exampleDocumentFromWorkflow(workflow);
  if (!doc || !doc.description.trim()) return null;
  const { nodes, edges } = doc.graph;
  if (nodes.length === 0 || nodes.length > MAX_NODES) return null;
  if (doc.nodeTypes.some((t) => t.startsWith("comfy."))) return null;
  // A trigger that keeps emitting never lets the run complete, so the case
  // could only end on the eval's timeout.
  if (doc.nodeTypes.some((t) => NON_TERMINATING_TRIGGERS.has(t))) return null;
  if (edges.some((e) => e["edge_type"] === "control")) return null;
  // A constant that points at a library document (a storyboard, timeline or
  // entity) ships unset because its user picks one. The eval's database has
  // none to pick, so no graph could pass the case.
  if (nodes.some(needsLibraryDocument)) return null;

  const inputNodes = nodes.filter((n) => String(n["type"]).startsWith("nodetool.input."));
  const outputNodes = nodes.filter((n) => String(n["type"]).startsWith("nodetool.output."));
  const outputNames = [
    ...new Set(outputNodes.map((n) => props(n)["name"]).filter((v): v is string => typeof v === "string" && v.length > 0))
  ];
  if (outputNames.length === 0) return null;

  const inputs: Record<string, unknown> = {};
  const inputLines: string[] = [];
  for (const node of inputNodes) {
    const p = props(node);
    const name = p["name"];
    if (typeof name !== "string" || !name) continue;
    inputs[name] = sampleMediaFor(String(node["type"]), p["value"]) ?? p["value"] ?? null;
    const description = typeof p["description"] === "string" && p["description"] ? ` — ${p["description"]}` : "";
    inputLines.push(`- ${name} (${inputTypeLabel(String(node["type"]))})${description}`);
  }
  if (JSON.stringify(inputs).length > MAX_INPUT_CHARS) return null;

  const contract = [
    inputLines.length > 0
      ? `The workflow takes these inputs, each read by a nodetool.input node with that exact name:\n${inputLines.join("\n")}`
      : "The workflow takes no inputs.",
    `It ends in output nodes named exactly: ${outputNames.join(", ")}.`
  ].join("\n\n");

  const needs = scanExampleNeeds(doc.graph);
  const key = `${doc.packageName}/${doc.name}`;
  const referenceNodeTypes = [...new Set(doc.nodeTypes)]
    .filter((t) => t !== "nodetool.workflows.base_node.Comment")
    .sort();
  const mediaInputs = Object.entries(inputs)
    .filter(([, value]) => {
      if (!value || typeof value !== "object") return false;
      const uri = (value as Record<string, unknown>)["uri"];
      return typeof uri === "string" && uri.length > 0;
    })
    .map(([name]) => name);
  const { branchGroups, branchOutputs } = exclusiveBranchOutputs(nodes, edges);
  const triggerPayload = doc.nodeTypes.includes("nodetool.triggers.WebhookTrigger")
    ? SAMPLE_WEBHOOK_EVENT
    : doc.nodeTypes.includes("nodetool.triggers.ManualTrigger")
      ? SAMPLE_MANUAL_EVENT
      : undefined;
  return {
    id: `ex-${slug(doc.name)}`,
    description: doc.name,
    split: fnv1a(key) % 10 < DEV_PER_TEN ? "dev" : "held-out",
    referenceExample: key,
    objective: `${doc.description.trim()}\n\n${contract}`,
    goal:
      `${doc.description.trim()} Every named output (${outputNames.join(", ")}) ` +
      "holds the result the description promises for the given inputs.",
    inputs,
    ...(needs.modelKinds.length > 0 ? { needsModelProviders: true } : {}),
    ...(needs.modelKinds.length > 0 ? { modelKinds: needs.modelKinds } : {}),
    ...(mediaInputs.length > 0 ? { mediaInputs } : {}),
    ...(triggerPayload ? { triggerPayload } : {}),
    referenceNodeTypes,
    expectGraph: {
      ...(inputLines.length > 0 ? { requiredInputNames: Object.keys(inputs) } : {}),
      minOutputNodes: outputNames.length,
      requireWired: true
    },
    expect: {
      requiredOutputNames: outputNames.filter((name) => !branchOutputs.has(name)),
      ...(branchGroups.length > 0 ? { oneOfOutputNames: branchGroups } : {}),
      requireNonEmptyOutputs: true
    }
  };
}

function render(cases: GraphExampleEvalCase[]): string {
  return `// GENERATED by scripts/generate-graph-example-cases.ts — do not edit.
// Regenerate with: npm run generate:graph-example-cases --workspace=packages/agents

import type { GraphExampleEvalCase } from "./graph-examples-cases-types.js";

export const GRAPH_EXAMPLE_EVAL_CASES: readonly GraphExampleEvalCase[] = ${JSON.stringify(cases, null, 2)};
`;
}

const files = readdirSync(EXAMPLES_DIR)
  .filter((f) => f.endsWith(".json"))
  .sort((a, b) => a.localeCompare(b));
const eligible: GraphExampleEvalCase[] = [];
const seen = new Set<string>();
for (const file of files) {
  const c = buildCase(file);
  if (!c || seen.has(c.id)) continue;
  seen.add(c.id);
  eligible.push(c);
}
// More eligible examples than cases: keep a hash-ordered sample, so the cut
// does not fall on the end of the alphabet.
const cases = [...eligible]
  .sort((a, b) => fnv1a(`sample:${a.id}`) - fnv1a(`sample:${b.id}`))
  .slice(0, MAX_CASES)
  .sort((a, b) => a.id.localeCompare(b.id));
process.stdout.write(`${eligible.length} eligible examples\n`);
const source = render(cases);
if (process.argv.includes("--check")) {
  const current = readFileSync(OUT_FILE, "utf8");
  if (current !== source) {
    process.stderr.write(`${OUT_FILE} is out of date. Run npm run generate:graph-example-cases --workspace=packages/agents\n`);
    process.exit(1);
  }
  process.stdout.write(`graph-examples cases up to date (${cases.length})\n`);
} else {
  writeFileSync(OUT_FILE, source);
  const dev = cases.filter((c) => c.split === "dev").length;
  process.stdout.write(`wrote ${cases.length} cases (${dev} dev, ${cases.length - dev} held-out) to ${OUT_FILE}\n`);
}
