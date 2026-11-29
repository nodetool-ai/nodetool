/**
 * Example retrieval for graph authoring: rank the shipped example workflows
 * against a free-text query and hand back the best few as sandbox DSL programs.
 *
 * `list_workflows({workflow_type: "example", query})` matches a substring of
 * the name, description or tags, and `get_example_workflow` returns a graph as
 * JSON. Neither helps an agent that writes graphs as code: the substring filter
 * misses "turn a recording into notes" when the example says "transcribe", and
 * a JSON graph has to be translated back into the DSL before it teaches
 * anything. This index scores every example with BM25 over its name, tags,
 * description, its Comment-node notes and the node types it uses, and the
 * capability renders a hit with the same exporter `export_workflow_digraph`
 * uses, in the dialect the agent writes.
 *
 * The index holds no DSL. Converting all examples up front costs seconds and
 * megabytes for programs nobody reads; a search converts its two or three hits.
 */

import type { ExampleWorkflowCatalog } from "../tools/mcp-tool-support.js";
import type { WorkflowDslExporter } from "../tools/mcp-tools.js";
import { isObjectLike, isString } from "../utils/type-guards.js";

/** Node types that annotate a canvas and carry no data. */
const ANNOTATION_NODE_TYPES = new Set([
  "nodetool.workflows.base_node.Comment"
]);

/** One example, reduced to what search scores and what a hit renders. */
export interface ExampleDocument {
  packageName: string;
  name: string;
  description: string;
  tags: string[];
  /** Node types the graph uses, annotation nodes excluded, sorted. */
  nodeTypes: string[];
  /** Text of the graph's Comment nodes, which explain how the example works. */
  notes: string;
  /** The graph with annotation nodes removed — what a hit is rendered from. */
  graph: { nodes: Record<string, unknown>[]; edges: Record<string, unknown>[] };
}

export interface ExampleSearchHit {
  doc: ExampleDocument;
  score: number;
}

export interface ExampleSearchOptions {
  limit?: number;
  /** `<package>/<name>` keys to leave out (evals hide a case's reference). */
  exclude?: ReadonlySet<string>;
}

/** `<package>/<name>`: how a hit names its example. */
export function exampleKey(packageName: string, name: string): string {
  return `${packageName}/${name}`;
}

/**
 * Reduce a full example workflow (graph included) to a document, or null when
 * it has no usable graph.
 */
export function exampleDocumentFromWorkflow(
  workflow: unknown,
  fallbackPackage = "nodetool-base"
): ExampleDocument | null {
  if (!isObjectLike(workflow)) return null;
  const wf = workflow as Record<string, unknown>;
  const name = isString(wf["name"]) ? wf["name"] : "";
  const graph = wf["graph"];
  if (!name || !isObjectLike(graph)) return null;
  const rawNodes = (graph as Record<string, unknown>)["nodes"];
  const rawEdges = (graph as Record<string, unknown>)["edges"];
  if (!Array.isArray(rawNodes) || !Array.isArray(rawEdges)) return null;

  const nodes: Record<string, unknown>[] = [];
  const notes: string[] = [];
  const dropped = new Set<string>();
  for (const raw of rawNodes) {
    if (!isObjectLike(raw)) continue;
    const node = raw as Record<string, unknown>;
    const type = isString(node["type"]) ? node["type"] : "";
    if (ANNOTATION_NODE_TYPES.has(type)) {
      const text = commentText(node);
      if (text) notes.push(text);
      if (isString(node["id"])) dropped.add(node["id"]);
      continue;
    }
    nodes.push(node);
  }
  const edges = rawEdges.filter(
    (e): e is Record<string, unknown> =>
      isObjectLike(e) &&
      !dropped.has(String((e as Record<string, unknown>)["source"])) &&
      !dropped.has(String((e as Record<string, unknown>)["target"]))
  );
  const nodeTypes = [
    ...new Set(
      nodes.map((n) => (isString(n["type"]) ? n["type"] : "")).filter(Boolean)
    )
  ].sort();
  return {
    packageName: isString(wf["package_name"]) && wf["package_name"]
      ? wf["package_name"]
      : fallbackPackage,
    name,
    description: isString(wf["description"]) ? wf["description"] : "",
    tags: Array.isArray(wf["tags"])
      ? (wf["tags"] as unknown[]).filter(isString)
      : [],
    nodeTypes,
    notes: notes.join("\n\n"),
    graph: { nodes, edges }
  };
}

/** A Comment node's text: a string, or the editor's rich-text JSON. */
function commentText(node: Record<string, unknown>): string {
  const props = isObjectLike(node["properties"])
    ? (node["properties"] as Record<string, unknown>)
    : isObjectLike(node["data"])
      ? (node["data"] as Record<string, unknown>)
      : {};
  const value = props["comment"];
  if (isString(value)) return value;
  const parts: string[] = [];
  const walk = (v: unknown): void => {
    if (isString(v)) return;
    if (Array.isArray(v)) {
      v.forEach(walk);
      return;
    }
    if (!isObjectLike(v)) return;
    const rec = v as Record<string, unknown>;
    if (isString(rec["text"])) parts.push(rec["text"]);
    if (rec["children"] !== undefined) walk(rec["children"]);
  };
  walk(value);
  return parts.join(" ");
}

// ── Tokenizing ─────────────────────────────────────────────────────────────

const STOPWORDS = new Set(
  (
    "a an and are as at be by for from has have in into is it its of on or " +
    "that the this to with without each one two then than so via your you " +
    "runs run no any key model workflow graph node nodes example"
  ).split(" ")
);

/**
 * Lower-case word tokens with camelCase and dotted names split, a light plural
 * strip, and stop words dropped. `nodetool.image.Resize` → `image`, `resize`.
 */
export function tokenize(text: string): string[] {
  const spaced = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase();
  const out: string[] = [];
  for (const raw of spaced.split(/[^a-z0-9]+/)) {
    if (raw.length < 2 || STOPWORDS.has(raw)) continue;
    if (raw === "nodetool" || raw === "lib") continue;
    out.push(stem(raw));
  }
  return out;
}

function stem(word: string): string {
  let w = word;
  if (w.length > 4 && w.endsWith("ies")) w = `${w.slice(0, -3)}y`;
  else if (w.length > 3 && /(sh|ch|x|ss)es$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
  // "recording" and "record" are one term; "string" is not "str".
  if (w.length >= 7 && w.endsWith("ing")) w = w.slice(0, -3);
  return w;
}

// ── BM25 ───────────────────────────────────────────────────────────────────

/** How much a term in each field counts, relative to the description. */
const FIELD_WEIGHTS = {
  name: 3,
  tags: 2,
  description: 2,
  nodeTypes: 1.5,
  notes: 1
} as const;

type Field = keyof typeof FIELD_WEIGHTS;

const K1 = 1.2;
const B = 0.75;

interface IndexedDoc {
  doc: ExampleDocument;
  /** Weighted term frequency over all fields. */
  tf: Map<string, number>;
  length: number;
  /** Fraction of the graph's node types that are `comfy.*`. */
  comfyShare: number;
}

export class ExampleSearchIndex {
  private readonly docs: IndexedDoc[];
  private readonly df = new Map<string, number>();
  private readonly avgLength: number;

  constructor(documents: readonly ExampleDocument[]) {
    this.docs = documents.map((doc) => indexDocument(doc));
    for (const d of this.docs) {
      for (const term of d.tf.keys()) {
        this.df.set(term, (this.df.get(term) ?? 0) + 1);
      }
    }
    this.avgLength =
      this.docs.length > 0
        ? this.docs.reduce((a, d) => a + d.length, 0) / this.docs.length
        : 0;
  }

  get size(): number {
    return this.docs.length;
  }

  search(query: string, options: ExampleSearchOptions = {}): ExampleSearchHit[] {
    const limit = Math.max(1, options.limit ?? 3);
    const terms = [...new Set(tokenize(query))];
    if (terms.length === 0) return [];
    const n = this.docs.length;
    const hits: ExampleSearchHit[] = [];
    for (const d of this.docs) {
      if (options.exclude?.has(exampleKey(d.doc.packageName, d.doc.name))) {
        continue;
      }
      let score = 0;
      for (const term of terms) {
        const tf = d.tf.get(term);
        if (!tf) continue;
        const df = this.df.get(term) ?? 0;
        const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
        const norm = 1 - B + (B * d.length) / (this.avgLength || 1);
        score += idf * ((tf * (K1 + 1)) / (tf + K1 * norm));
      }
      if (score <= 0) continue;
      // A ComfyUI graph runs only against a Comfy server and renders as
      // dozens of untyped createNode calls: a poor first thing to read.
      if (d.comfyShare > 0.5) score *= 0.5;
      hits.push({ doc: d.doc, score });
    }
    // Ties go to the smaller graph: it is the cheaper one to read.
    hits.sort(
      (a, b) =>
        b.score - a.score ||
        a.doc.graph.nodes.length - b.doc.graph.nodes.length ||
        a.doc.name.localeCompare(b.doc.name)
    );
    return hits.slice(0, limit);
  }
}

function indexDocument(doc: ExampleDocument): IndexedDoc {
  const tf = new Map<string, number>();
  let length = 0;
  const add = (field: Field, text: string): void => {
    const weight = FIELD_WEIGHTS[field];
    for (const token of tokenize(text)) {
      tf.set(token, (tf.get(token) ?? 0) + weight);
      length += weight;
    }
  };
  add("name", doc.name);
  add("tags", doc.tags.join(" "));
  add("description", doc.description);
  add("nodeTypes", doc.nodeTypes.join(" "));
  add("notes", doc.notes);
  const comfy = doc.nodeTypes.filter((t) => t.startsWith("comfy.")).length;
  return {
    doc,
    tf,
    length,
    comfyShare: doc.nodeTypes.length > 0 ? comfy / doc.nodeTypes.length : 0
  };
}

// ── Building from a catalog ────────────────────────────────────────────────

/**
 * Read every example in `catalog` (graphs included) into documents. The list
 * entries are light, so each graph is one `get`.
 */
export async function loadExampleDocuments(
  catalog: ExampleWorkflowCatalog
): Promise<ExampleDocument[]> {
  const entries = await catalog.list({});
  const docs: ExampleDocument[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!isObjectLike(entry)) continue;
    const rec = entry as Record<string, unknown>;
    const name = isString(rec["name"]) ? rec["name"] : "";
    if (!name) continue;
    const pkg = isString(rec["package_name"]) ? rec["package_name"] : "";
    // A host that reads both the examples directory and the installed
    // packages lists an example once per source.
    const key = exampleKey(pkg || "nodetool-base", name);
    if (seen.has(key)) continue;
    seen.add(key);
    const full = await catalog.get(pkg, name);
    const doc = exampleDocumentFromWorkflow(full, pkg || "nodetool-base");
    if (doc) docs.push(doc);
  }
  return docs;
}

const indexCache = new WeakMap<ExampleWorkflowCatalog, Promise<ExampleSearchIndex>>();

/** The index for `catalog`, built once per catalog object and kept. */
export function exampleIndexFor(
  catalog: ExampleWorkflowCatalog
): Promise<ExampleSearchIndex> {
  let pending = indexCache.get(catalog);
  if (!pending) {
    pending = loadExampleDocuments(catalog).then(
      (docs) => new ExampleSearchIndex(docs)
    );
    // A failed build is not cached: the next search tries again.
    pending.catch(() => indexCache.delete(catalog));
    indexCache.set(catalog, pending);
  }
  return pending;
}

// ── Rendering a hit ────────────────────────────────────────────────────────

/** Programs longer than this are cut at a line boundary. */
export const MAX_EXAMPLE_DSL_CHARS = 6000;

export interface RenderedExample {
  name: string;
  package: string;
  description: string;
  node_types: string[];
  score: number;
  /** A `@nodetool-ai/sandbox-dsl` program that rebuilds the example graph. */
  dsl?: string;
  /** Set when the program was cut to {@link MAX_EXAMPLE_DSL_CHARS}. */
  truncated?: boolean;
  /** Why no program could be rendered; the graph is still one `example()` away. */
  dsl_error?: string;
}

export function renderExampleHit(
  hit: ExampleSearchHit,
  exportDsl: WorkflowDslExporter | undefined,
  maxChars = MAX_EXAMPLE_DSL_CHARS
): RenderedExample {
  const { doc } = hit;
  const rendered: RenderedExample = {
    name: doc.name,
    package: doc.packageName,
    description: doc.description,
    node_types: doc.nodeTypes,
    score: Math.round(hit.score * 100) / 100
  };
  if (!exportDsl) {
    rendered.dsl_error =
      "No DSL exporter in this process; read the graph with nodetool.workflows.example().";
    return rendered;
  }
  try {
    const source = exportDsl(doc.graph, {
      workflowName: doc.name,
      target: "sandbox",
      includeIds: false,
      omitDefaults: true
    });
    const cut = truncateProgram(source, maxChars);
    rendered.dsl = cut.text;
    if (cut.truncated) rendered.truncated = true;
  } catch (error) {
    rendered.dsl_error = error instanceof Error ? error.message : String(error);
  }
  return rendered;
}

function truncateProgram(
  source: string,
  maxChars: number
): { text: string; truncated: boolean } {
  if (source.length <= maxChars) return { text: source, truncated: false };
  const cutAt = source.lastIndexOf("\n", maxChars);
  const head = source.slice(0, cutAt > 0 ? cutAt : maxChars);
  const rest = source.slice(head.length).split("\n").length;
  return {
    text:
      `${head}\n// … ${rest} more lines cut. nodetool.workflows.example(name) ` +
      "returns the whole graph.",
    truncated: true
  };
}

/**
 * `catalog` with some examples hidden from both `list` and `get`. Evals use it
 * so an agent asked to rebuild an example cannot retrieve that example.
 */
export function catalogWithout(
  catalog: ExampleWorkflowCatalog,
  hidden: ReadonlySet<string>
): ExampleWorkflowCatalog {
  if (hidden.size === 0) return catalog;
  const visible = (entry: unknown): boolean => {
    if (!isObjectLike(entry)) return true;
    const rec = entry as Record<string, unknown>;
    const pkg = isString(rec["package_name"]) ? rec["package_name"] : "nodetool-base";
    return !hidden.has(exampleKey(pkg, String(rec["name"] ?? "")));
  };
  return {
    list: async (opts) => {
      const all = await catalog.list({ ...opts, limit: undefined });
      const kept = all.filter(visible);
      return opts.limit === undefined ? kept : kept.slice(0, opts.limit);
    },
    get: async (packageName, exampleName) =>
      hidden.has(exampleKey(packageName || "nodetool-base", exampleName))
        ? null
        : catalog.get(packageName, exampleName)
  };
}
