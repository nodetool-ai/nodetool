/**
 * LLM review of an authored graph against its objective, before anything runs.
 *
 * The goal judge (`goal-judge.ts`) reads what a run produced. That says
 * nothing when the run could not happen — no key for the image provider, no
 * media on disk, no GPU — and little when the output is a media ref the judge
 * cannot look at. Most of the `graph-examples` benchmark is generative media,
 * so without this review the suite measures which providers the machine has,
 * not whether the agent built the right graph.
 *
 * This judge reads the graph itself: the node types, the properties that
 * carry intent (prompts, templates, names) and the edges. It answers whether
 * the graph would do what the objective asks once the providers exist, and
 * tags each problem with one {@link GraphIssueCategory}, so a report can count
 * failure categories across a suite. A reference graph's node types, when the
 * case has one, are shown as one known-good design, not as an answer key.
 */

import type { BaseProvider, Message } from "@nodetool-ai/runtime";
import type { GraphData } from "@nodetool-ai/protocol";
import { parseJudgeVerdict } from "./goal-judge.js";
import { isObjectLike, isString } from "../utils/type-guards.js";

/** Problem categories the judge may tag. Kept short so reports can tally them. */
export const GRAPH_ISSUE_CATEGORIES = [
  "wrong-node",
  "missing-step",
  "wrong-wiring",
  "unused-input",
  "hardcoded-input",
  "missing-output",
  "prompt-loses-intent",
  "placeholder-value",
  "overbuilt"
] as const;
export type GraphIssueCategory = (typeof GRAPH_ISSUE_CATEGORIES)[number];

export interface GraphJudgeVerdict {
  /** The graph would achieve the objective given working providers. */
  sound: boolean;
  /** Partial credit, 0..1. */
  score: number;
  reasoning: string;
  issues: GraphIssueCategory[];
  /** Set when the judge could not be reached or answered unparseably. */
  error?: string;
}

export interface JudgeGraphOptions {
  provider: BaseProvider;
  model: string;
  objective: string;
  graph: GraphData;
  /** Node types of a known-good graph for the same objective, when one exists. */
  referenceNodeTypes?: readonly string[];
  signal?: AbortSignal;
}

const JUDGE_MAX_TOKENS = 900;
const MAX_PROP_CHARS = 300;
const MAX_GRAPH_CHARS = 14_000;

const SYSTEM_PROMPT = `You review a NodeTool workflow graph that an agent authored for an objective.

A NodeTool graph is a dataflow DAG. Each node has a type (for example
nodetool.input.StringInput, nodetool.agents.Agent, nodetool.image.TextToImage,
nodetool.code.Code, nodetool.output.Output) and properties. An edge carries one
output handle of a node into one input property of another. Input nodes receive
the caller's runtime parameters by their "name"; output nodes publish results
by their "name". Models are picked at run time, so an empty model field is not
a problem. A list-typed property (such as "reference_images" or an
ImageToImage "image") accepts several edges, and each edge adds one item. A
single value wired into a list property becomes a one-item list. Neither is a
wiring fault.

Decide whether the graph, run with working providers and the declared inputs,
would do what the objective asks. Judge the design: the right kinds of nodes,
each declared input actually used, data flowing into the steps that need it,
prompts that carry the objective's intent, and every required output fed by the
step that produces it. Several designs can be right. A reference design, when
given, is one known-good answer, not the only one.

Answer with a single JSON object and nothing else:
{"achieved": true|false, "score": 0.0-1.0, "reasoning": "one or two sentences", "issues": [...]}

"achieved" is true when the graph is a sound implementation of the objective.
"issues" lists zero or more of these tags, each at most once:
- wrong-node: a step uses a node that cannot do the job (e.g. text model for an image)
- missing-step: a step the objective needs is absent
- wrong-wiring: an edge connects the wrong data, or a step's needed input is not connected
- unused-input: a declared workflow input is not used by any step
- hardcoded-input: a value the caller supplies is typed into a property instead of wired from its input node
- missing-output: a required output is absent or fed by the wrong step
- prompt-loses-intent: a prompt or template drops what the objective asks for
- placeholder-value: a property holds a placeholder or dummy value that breaks the result
- overbuilt: needless steps that add cost or failure points`;

/** A compact text rendering of a graph for the judge. */
export function renderGraphForJudge(graph: GraphData): string {
  const lines: string[] = ["NODES:"];
  for (const node of graph.nodes) {
    const record = node as unknown as Record<string, unknown>;
    const props = (record["properties"] ?? record["data"] ?? {}) as unknown;
    const rendered: string[] = [];
    if (isObjectLike(props)) {
      for (const [key, value] of Object.entries(props as Record<string, unknown>)) {
        const text = renderProp(value);
        if (text !== null) rendered.push(`${key}=${text}`);
      }
    }
    lines.push(
      `- ${String(record["id"])} ${String(record["type"])}` +
        (rendered.length > 0 ? ` { ${rendered.join(", ")} }` : "")
    );
  }
  lines.push("EDGES:");
  for (const edge of graph.edges) {
    const e = edge as unknown as Record<string, unknown>;
    lines.push(
      `- ${String(e["source"])}.${String(e["sourceHandle"])} -> ${String(e["target"])}.${String(e["targetHandle"])}`
    );
  }
  const text = lines.join("\n");
  return text.length > MAX_GRAPH_CHARS
    ? `${text.slice(0, MAX_GRAPH_CHARS)}\n…[graph truncated]`
    : text;
}

/** Skip empty values; shorten the rest. Model refs render as provider/id. */
function renderProp(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (Array.isArray(value) && value.length === 0) return null;
  if (isObjectLike(value)) {
    const record = value as Record<string, unknown>;
    const type = record["type"];
    if (isString(type) && type.endsWith("_model")) {
      const id = record["id"];
      return isString(id) && id ? `${type}(${String(record["provider"] ?? "")}/${id})` : null;
    }
    if (isString(type) && ["image", "audio", "video", "document"].includes(type)) {
      const uri = record["uri"];
      return isString(uri) && uri ? `${type}(${uri})` : null;
    }
  }
  let text: string;
  try {
    text = isString(value) ? JSON.stringify(value) : (JSON.stringify(value) ?? String(value));
  } catch {
    text = String(value);
  }
  return text.length > MAX_PROP_CHARS ? `${text.slice(0, MAX_PROP_CHARS)}…` : text;
}

function extractText(content: Message["content"]): string {
  if (isString(content)) return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (isObjectLike(part) && "text" in part ? String(part.text ?? "") : ""))
    .join("");
}

/** Pull the issue tags out of a judge answer; unknown tags are dropped. */
export function parseGraphIssues(text: string): GraphIssueCategory[] {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return [];
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as unknown;
    if (!isObjectLike(parsed)) return [];
    const issues = (parsed as Record<string, unknown>)["issues"];
    if (!Array.isArray(issues)) return [];
    const known = new Set<string>(GRAPH_ISSUE_CATEGORIES);
    return [...new Set(issues.filter((i): i is GraphIssueCategory => isString(i) && known.has(i)))];
  } catch {
    return [];
  }
}

/**
 * Ask the judge whether a graph is a sound implementation of its objective.
 * Never throws: a provider failure or an unparseable answer comes back as
 * `sound: false` with `error` set.
 */
export async function judgeGraph(opts: JudgeGraphOptions): Promise<GraphJudgeVerdict> {
  const parts = [
    `OBJECTIVE:\n${opts.objective}`,
    `AUTHORED GRAPH:\n${renderGraphForJudge(opts.graph)}`
  ];
  if (opts.referenceNodeTypes && opts.referenceNodeTypes.length > 0) {
    parts.push(
      `REFERENCE DESIGN (node types of one known-good graph):\n${opts.referenceNodeTypes.join(", ")}`
    );
  }
  const messages: Message[] = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: parts.join("\n\n") }
  ];
  let reply: Message;
  try {
    reply = await opts.provider.generateMessageTraced({
      messages,
      model: opts.model,
      tools: [],
      maxTokens: JUDGE_MAX_TOKENS,
      temperature: 0,
      signal: opts.signal
    });
  } catch (err) {
    return {
      sound: false,
      score: 0,
      reasoning: "",
      issues: [],
      error: `graph judge call failed: ${err instanceof Error ? err.message : String(err)}`
    };
  }
  const text = extractText(reply.content);
  const verdict = parseJudgeVerdict(text);
  if (!verdict) {
    return {
      sound: false,
      score: 0,
      reasoning: "",
      issues: [],
      error: "graph judge answer was not parseable JSON"
    };
  }
  return {
    sound: verdict.achieved,
    score: verdict.score,
    reasoning: verdict.reasoning,
    issues: parseGraphIssues(text)
  };
}
