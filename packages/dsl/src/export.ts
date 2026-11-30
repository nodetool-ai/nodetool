import { readCatalogNodes } from "@nodetool-ai/node-catalog";
import type { NodeMetadata } from "@nodetool-ai/node-sdk";
import type { Edge } from "@nodetool-ai/protocol";
import * as generatedNamespaces from "./generated/index.js";

interface WorkflowLike {
  nodes: Array<Record<string, unknown>>;
  edges: Array<Record<string, unknown>>;
}

interface NormalizedNode {
  id: string;
  type: string;
  name?: string;
  properties: Record<string, unknown>;
  outputs: string[];
  dynamicOutputs: string[];
  streaming: boolean;
  hasStreamingFlag?: boolean;
  streamingInput?: boolean;
  inputMode?: unknown;
  dynamicOutputTypes?: Record<string, unknown>;
  outputCorrelation?: Record<string, unknown>;
}

interface NormalizedEdge extends Edge {}

interface FactoryRef {
  namespaceImport: string;
  factoryName: string;
  metadata: NodeMetadata;
}

/** The guest pack a `target: "sandbox"` program imports from. */
const SANDBOX_DSL_PACKAGE = "@nodetool-ai/sandbox-dsl";

export interface WorkflowToDslOptions {
  workflowName?: string | null;
  /**
   * Which dialect to emit. `"typescript"` (the default) is a module for
   * `@nodetool-ai/dsl` that exports the workflow. `"sandbox"` is a program for
   * the `@nodetool-ai/sandbox-dsl` guest pack in the form its guide teaches:
   * `workflow` from the pack root, each factory from its namespace module
   * (`@nodetool-ai/sandbox-dsl/nodetool.image`), no type arguments, and a
   * `return workflow(...)` an `execute_code` action can run as written.
   */
  target?: "typescript" | "sandbox";
  /**
   * Pin every node's id with `{ id }`. Defaults to true for the TypeScript
   * target and false for the sandbox target, whose pack assigns ids from the
   * node type.
   */
  includeIds?: boolean;
  /**
   * Leave out unwired properties whose value equals the node's declared
   * default. Defaults to false, which keeps the program a faithful copy of
   * every stored value. A program meant for reading is shorter without them.
   */
  omitDefaults?: boolean;
}

const JS_RESERVED = new Set([
  "break",
  "case",
  "catch",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "finally",
  "for",
  "function",
  "if",
  "in",
  "instanceof",
  "new",
  "return",
  "switch",
  "this",
  "throw",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "class",
  "const",
  "enum",
  "export",
  "extends",
  "import",
  "super",
  "implements",
  "interface",
  "let",
  "package",
  "private",
  "protected",
  "public",
  "static",
  "yield",
  "await",
  "async"
]);

const BUILTIN_NAMES = new Set([
  "toString",
  "valueOf",
  "constructor",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString"
]);

const TS_TYPE_KEYWORDS = new Set([
  "string",
  "number",
  "boolean",
  "any",
  "void",
  "never",
  "unknown",
  "object",
  "symbol",
  "bigint"
]);

let cachedFactoryRefs: Map<string, FactoryRef> | null = null;

function getFactoryRefs(): Map<string, FactoryRef> {
  if (cachedFactoryRefs == null) {
    cachedFactoryRefs = buildFactoryRefs();
  }
  return cachedFactoryRefs;
}

function buildFactoryRefs(): Map<string, FactoryRef> {
  const refs = new Map<string, FactoryRef>();
  const byNamespace = new Map<
    string,
    Array<{ metadata: NodeMetadata; factoryName: string }>
  >();
  const availableNamespaces = new Set(Object.keys(generatedNamespaces));
  for (const { metadata } of readCatalogNodes()) {
    const namespace = metadata.namespace;
    if (!availableNamespaces.has(barrelName(namespace))) {
      continue;
    }
    const factoryName = toCamelCase(extractClassName(metadata.node_type));
    const list = byNamespace.get(namespace) ?? [];
    list.push({ metadata, factoryName });
    byNamespace.set(namespace, list);
  }

  for (const [namespace, nodes] of byNamespace) {
    const counts = new Map<string, number>();
    const seen = new Map<string, number>();

    for (const node of nodes) {
      counts.set(node.factoryName, (counts.get(node.factoryName) ?? 0) + 1);
    }

    for (const node of nodes) {
      let factoryName = node.factoryName;
      if ((counts.get(factoryName) ?? 0) > 1) {
        const index = seen.get(factoryName) ?? 0;
        seen.set(factoryName, index + 1);
        if (index > 0) {
          factoryName = factoryName + "_".repeat(index);
        }
      }
      if (JS_RESERVED.has(factoryName) || BUILTIN_NAMES.has(factoryName)) {
        factoryName = `${factoryName}_`;
      }
      refs.set(node.metadata.node_type, {
        namespaceImport: barrelName(namespace),
        factoryName,
        metadata: node.metadata
      });
    }
  }

  return refs;
}

function extractClassName(nodeType: string): string {
  const parts = nodeType.split(".");
  return parts[parts.length - 1] ?? nodeType;
}

function toCamelCase(value: string): string {
  if (value.length === 0) {
    return value;
  }

  let i = 0;
  while (
    i < value.length &&
    value[i] === value[i].toUpperCase() &&
    value[i] !== value[i].toLowerCase()
  ) {
    i++;
  }

  if (i === 0) {
    return value;
  }
  if (i === value.length) {
    return value.toLowerCase();
  }
  if (i === 1) {
    return value[0]!.toLowerCase() + value.slice(1);
  }
  return value.slice(0, i - 1).toLowerCase() + value.slice(i - 1);
}

function barrelName(namespace: string): string {
  let normalized = namespace;
  if (normalized.startsWith("nodetool.")) {
    normalized = normalized.slice("nodetool.".length);
  }
  let name = normalized
    .split(".")
    .map((part, index) =>
      index === 0 ? part : part[0]!.toUpperCase() + part.slice(1)
    )
    .join("");
  if (TS_TYPE_KEYWORDS.has(name)) {
    name = `${name}_`;
  }
  return name;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function isValidIdentifier(name: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name);
}

function formatKey(name: string): string {
  return isValidIdentifier(name) ? name : JSON.stringify(name);
}

function formatLiteral(value: unknown, indentLevel = 0): string {
  if (value === null) {
    return "null";
  }
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (typeof value === "undefined") {
    return "undefined";
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return "[]";
    }
    const indent = "  ".repeat(indentLevel);
    const childIndent = "  ".repeat(indentLevel + 1);
    const items = value.map(
      (item) => `${childIndent}${formatLiteral(item, indentLevel + 1)}`
    );
    return `[\n${items.join(",\n")}\n${indent}]`;
  }

  const record = asRecord(value);
  if (!record) {
    return JSON.stringify(value);
  }

  const entries = Object.entries(record);
  if (entries.length === 0) {
    return "{}";
  }

  const indent = "  ".repeat(indentLevel);
  const childIndent = "  ".repeat(indentLevel + 1);
  const lines = entries.map(
    ([key, entryValue]) =>
      `${childIndent}${formatKey(key)}: ${formatLiteral(entryValue, indentLevel + 1)}`
  );
  return `{\n${lines.join(",\n")}\n${indent}}`;
}

function normalizeGraph(graph: WorkflowLike) {
  if (!Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    throw new Error("Workflow graph must contain node and edge arrays");
  }

  const nodes = graph.nodes.map((rawNode, index) => {
    const id = typeof rawNode.id === "string" ? rawNode.id : "";
    const type = typeof rawNode.type === "string" ? rawNode.type : "";
    if (!id) {
      throw new Error(`Workflow node at index ${index} is missing an id`);
    }
    if (!type) {
      throw new Error(`Workflow node '${id}' is missing a type`);
    }
    return {
      id,
      type,
      name: typeof rawNode.name === "string" ? rawNode.name : undefined,
      properties: asRecord(rawNode.properties) ?? asRecord(rawNode.data) ?? {},
      outputs: Object.keys(asRecord(rawNode.outputs) ?? {}),
      dynamicOutputs: Object.keys(asRecord(rawNode.dynamic_outputs) ?? {}),
      hasStreamingFlag:
        "streaming" in rawNode || "is_streaming_output" in rawNode,
      streamingInput:
        "streamingInput" in rawNode || "is_streaming_input" in rawNode
          ? rawNode.streamingInput === true ||
            rawNode.is_streaming_input === true
          : undefined,
      inputMode: rawNode.input_mode,
      dynamicOutputTypes: asRecord(rawNode.dynamic_outputs) ?? undefined,
      outputCorrelation: asRecord(rawNode.output_correlation) ?? undefined,
      streaming:
        rawNode.streaming === true || rawNode.is_streaming_output === true
    } satisfies NormalizedNode;
  });

  const edges = graph.edges.map((rawEdge, index) => {
    if (rawEdge.edge_type === "control") {
      throw new Error(
        "Workflow contains control edges, which the TypeScript DSL does not support"
      );
    }

    const source = typeof rawEdge.source === "string" ? rawEdge.source : "";
    const sourceHandle =
      typeof rawEdge.sourceHandle === "string" ? rawEdge.sourceHandle : "";
    const target = typeof rawEdge.target === "string" ? rawEdge.target : "";
    const targetHandle =
      typeof rawEdge.targetHandle === "string" ? rawEdge.targetHandle : "";
    if (!source || !sourceHandle || !target || !targetHandle) {
      throw new Error(
        `Workflow edge at index ${index} is missing required fields`
      );
    }

    return {
      source,
      sourceHandle,
      target,
      targetHandle,
      edge_type: "data"
    } satisfies NormalizedEdge;
  });

  return { nodes, edges };
}

function makeIdentifier(
  raw: string,
  fallback: string,
  used: Set<string>
): string {
  const parts = raw
    .split(/[^A-Za-z0-9_$]+/)
    .filter(Boolean)
    .map((part, index) => {
      const normalized = toCamelCase(part);
      if (index === 0) {
        return normalized;
      }
      return normalized[0]!.toUpperCase() + normalized.slice(1);
    });

  let identifier = parts.join("");
  if (!identifier) {
    identifier = fallback;
  }
  if (!/^[A-Za-z_$]/.test(identifier)) {
    identifier = `node${identifier}`;
  }
  if (JS_RESERVED.has(identifier) || BUILTIN_NAMES.has(identifier)) {
    identifier = `${identifier}Node`;
  }

  let uniqueIdentifier = identifier;
  if (used.has(uniqueIdentifier)) {
    uniqueIdentifier = `${identifier}Node`;
  }
  let suffix = 2;
  while (used.has(uniqueIdentifier)) {
    uniqueIdentifier = `${identifier}Node${suffix}`;
    suffix++;
  }
  used.add(uniqueIdentifier);
  return uniqueIdentifier;
}

function workflowConstName(workflowName?: string | null): string {
  const used = new Set<string>();
  const base =
    workflowName && workflowName.trim() ? workflowName : "exported workflow";
  let identifier = makeIdentifier(base, "exportedWorkflow", used);
  if (!identifier.toLowerCase().endsWith("workflow")) {
    identifier = `${identifier}Workflow`;
  }
  return identifier;
}

function topologicalSort(
  nodes: NormalizedNode[],
  edges: NormalizedEdge[]
): NormalizedNode[] {
  const byId = new Map(nodes.map((node, index) => [node.id, { node, index }]));
  const inDegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();

  for (const node of nodes) {
    inDegree.set(node.id, 0);
    outgoing.set(node.id, []);
  }

  for (const edge of edges) {
    if (!byId.has(edge.source)) {
      throw new Error(
        `Workflow edge references missing source node '${edge.source}'`
      );
    }
    if (!byId.has(edge.target)) {
      throw new Error(
        `Workflow edge references missing target node '${edge.target}'`
      );
    }
    outgoing.get(edge.source)!.push(edge.target);
    inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
  }

  const queue = nodes
    .filter((node) => (inDegree.get(node.id) ?? 0) === 0)
    .sort(
      (left, right) => byId.get(left.id)!.index - byId.get(right.id)!.index
    );
  const ordered: NormalizedNode[] = [];

  while (queue.length > 0) {
    const current = queue.shift()!;
    ordered.push(current);

    for (const targetId of outgoing.get(current.id) ?? []) {
      const next = (inDegree.get(targetId) ?? 0) - 1;
      inDegree.set(targetId, next);
      if (next === 0) {
        queue.push(byId.get(targetId)!.node);
        queue.sort(
          (left, right) => byId.get(left.id)!.index - byId.get(right.id)!.index
        );
      }
    }
  }

  if (ordered.length !== nodes.length) {
    throw new Error("Workflow contains a cycle and cannot be exported to DSL");
  }

  return ordered;
}

function formatInputs(
  node: NormalizedNode,
  incoming: NormalizedEdge[],
  variableNames: Map<string, string>,
  outputNameByNode: Map<
    string,
    { outputNames: string[]; defaultOutput?: string }
  >,
  defaults?: ReadonlyMap<string, unknown>
): string {
  const keys = new Set<string>([
    ...Object.keys(node.properties),
    ...incoming.map((edge) => edge.targetHandle)
  ]);
  const entries: string[] = [];

  for (const key of keys) {
    const edgesToKey = incoming.filter((edge) => edge.targetHandle === key);
    if (
      edgesToKey.length === 0 &&
      defaults?.has(key) &&
      sameValue(node.properties[key], defaults.get(key))
    ) {
      continue;
    }
    const handles = edgesToKey.map((edge) =>
      formatHandleExpression(
        edge.source,
        edge.sourceHandle,
        variableNames,
        outputNameByNode
      )
    );
    // Several edges into one handle are a list input fed element by element;
    // the DSL wires one edge per handle in an array.
    const expression =
      handles.length > 1
        ? `[${handles.join(", ")}]`
        : handles.length === 1
          ? handles[0]!
          : formatLiteral(node.properties[key], 1);
    entries.push(`  ${formatKey(key)}: ${expression}`);
  }

  if (entries.length === 0) {
    return "{}";
  }

  return `{\n${entries.join(",\n")}\n}`;
}

/** Structural equality for JSON-like property values. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    return false;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => sameValue(item, b[i]));
  }
  const ar = a as Record<string, unknown>;
  const br = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(ar), ...Object.keys(br)]);
  for (const key of keys) {
    if (!sameValue(ar[key], br[key])) return false;
  }
  return true;
}

function propertyDefaults(metadata: NodeMetadata): Map<string, unknown> {
  const defaults = new Map<string, unknown>();
  for (const property of metadata.properties ?? []) {
    if (property && "default" in property) {
      defaults.set(property.name, property.default);
    }
  }
  return defaults;
}

function formatHandleExpression(
  sourceNodeId: string,
  sourceHandle: string,
  variableNames: Map<string, string>,
  outputNameByNode: Map<
    string,
    { outputNames: string[]; defaultOutput?: string }
  >
): string {
  const variableName = variableNames.get(sourceNodeId);
  if (!variableName) {
    throw new Error(`Missing variable name for source node '${sourceNodeId}'`);
  }

  const outputInfo = outputNameByNode.get(sourceNodeId);
  if (outputInfo?.defaultOutput === sourceHandle) {
    return `${variableName}.output()`;
  }
  return `${variableName}.output(${JSON.stringify(sourceHandle)})`;
}

function buildCreateNodeOptions(
  node: NormalizedNode,
  outputNames: string[],
  includeId = true
): string {
  const options: string[] = includeId ? [`id: ${JSON.stringify(node.id)}`] : [];
  if (outputNames.length > 0) {
    options.push(
      `outputNames: [${outputNames.map((name) => JSON.stringify(name)).join(", ")}]`
    );
  }
  if (outputNames.length === 1) {
    options.push(`defaultOutput: ${JSON.stringify(outputNames[0])}`);
  }
  if (node.streaming) {
    options.push("streaming: true");
  }
  if (node.streamingInput) options.push("streamingInput: true");
  if (node.inputMode)
    options.push(`inputMode: ${JSON.stringify(node.inputMode)}`);
  if (node.dynamicOutputTypes)
    options.push(`dynamicOutputs: ${JSON.stringify(node.dynamicOutputTypes)}`);
  if (node.outputCorrelation)
    options.push(
      `outputCorrelation: ${JSON.stringify(node.outputCorrelation)}`
    );
  return options.length > 0 ? `, { ${options.join(", ")} }` : "";
}

/** @internal Exported for unit testing only. */
export const _testing = {
  toCamelCase,
  barrelName,
  extractClassName,
  isValidIdentifier,
  formatKey,
  formatLiteral,
  asRecord,
  normalizeGraph,
  makeIdentifier,
  topologicalSort,
  workflowConstName,
  formatHandleExpression,
  buildCreateNodeOptions
};

export function workflowToDsl(
  graph: WorkflowLike,
  options: WorkflowToDslOptions = {}
): string {
  const sandbox = options.target === "sandbox";
  // A guest program has no use for editor ids: the pack assigns its own.
  const includeIds = options.includeIds ?? !sandbox;
  const { nodes, edges } = normalizeGraph(graph);
  const orderedNodes = topologicalSort(nodes, edges);
  const outgoingBySource = new Map<string, NormalizedEdge[]>();
  const incomingByTarget = new Map<string, NormalizedEdge[]>();

  for (const edge of edges) {
    const outgoing = outgoingBySource.get(edge.source) ?? [];
    outgoing.push(edge);
    outgoingBySource.set(edge.source, outgoing);

    const incoming = incomingByTarget.get(edge.target) ?? [];
    incoming.push(edge);
    incomingByTarget.set(edge.target, incoming);
  }

  // Decide per node whether a generated factory can build it, before any
  // variable is named: the sandbox form imports factories by name, and those
  // names must be reserved first.
  const plans = new Map<
    string,
    { ref: FactoryRef | undefined; outputNames: string[]; canUseFactory: boolean }
  >();
  for (const node of orderedNodes) {
    const ref = getFactoryRefs().get(node.type);
    const outgoingHandles = [
      ...new Set(
        (outgoingBySource.get(node.id) ?? []).map((edge) => edge.sourceHandle)
      )
    ];
    const outputNames = [
      ...new Set([
        ...(ref?.metadata.outputs.map((output) => output.name) ?? []),
        ...node.outputs,
        ...node.dynamicOutputs,
        ...outgoingHandles
      ])
    ];
    const hasDynamicOutputs = node.dynamicOutputs.length > 0;
    const hasUnknownOutgoingHandle = ref
      ? outgoingHandles.some(
          (handle) =>
            !ref.metadata.outputs.some((output) => output.name === handle)
        )
      : false;
    const canUseFactory =
      !!ref &&
      !hasDynamicOutputs &&
      !hasUnknownOutgoingHandle &&
      (!node.hasStreamingFlag ||
        node.streaming === !!ref.metadata.is_streaming_output) &&
      (node.streamingInput === undefined ||
        node.streamingInput === !!ref.metadata.is_streaming_input) &&
      (node.inputMode === undefined ||
        JSON.stringify(node.inputMode) ===
          JSON.stringify(ref.metadata.input_mode)) &&
      (node.outputCorrelation === undefined ||
        JSON.stringify(node.outputCorrelation) ===
          JSON.stringify(ref.metadata.output_correlation));
    plans.set(node.id, { ref, outputNames, canUseFactory });
  }

  const helperImports = new Set<string>(["workflow"]);
  const namespaceImports = new Set<string>();
  // Sandbox form: one import per namespace module, factories by name. Two
  // namespaces may export the same name (`text.concat`, `data.concat`), so a
  // clash imports each under its namespace-qualified alias.
  const sandboxLocals = new Map<string, string>();
  const sandboxImports = new Map<string, Map<string, string>>();
  if (sandbox) {
    const namespacesByFactory = new Map<string, Set<string>>();
    for (const plan of plans.values()) {
      if (!plan.canUseFactory || !plan.ref) continue;
      const set = namespacesByFactory.get(plan.ref.factoryName) ?? new Set();
      set.add(plan.ref.metadata.namespace);
      namespacesByFactory.set(plan.ref.factoryName, set);
    }
    for (const plan of plans.values()) {
      if (!plan.canUseFactory || !plan.ref) continue;
      const { factoryName, namespaceImport, metadata } = plan.ref;
      const clash =
        (namespacesByFactory.get(factoryName)?.size ?? 0) > 1 ||
        factoryName === "workflow" ||
        factoryName === "createNode";
      const local = clash
        ? `${namespaceImport}${factoryName[0]!.toUpperCase()}${factoryName.slice(1)}`
        : factoryName;
      sandboxLocals.set(metadata.node_type, local);
      const imports = sandboxImports.get(metadata.namespace) ?? new Map();
      imports.set(factoryName, local);
      sandboxImports.set(metadata.namespace, imports);
    }
  }

  const usedIdentifiers = new Set<string>([
    ...helperImports,
    "createNode",
    ...(sandbox
      ? sandboxLocals.values()
      : new Set(
          [...getFactoryRefs().values()].map((ref) => ref.namespaceImport)
        ))
  ]);
  const variableNames = new Map<string, string>();
  const outputNameByNode = new Map<
    string,
    { outputNames: string[]; defaultOutput?: string }
  >();
  const nodeStatementByVar = new Map<string, string>();

  for (const node of orderedNodes) {
    const { ref, outputNames, canUseFactory } = plans.get(node.id)!;

    // An input or output node is known by the name a run addresses it with,
    // which reads better than `stringInput_2` in a program meant for reading.
    const ioName =
      sandbox &&
      /^nodetool\.(input|output)\./.test(node.type) &&
      typeof node.properties["name"] === "string" &&
      node.properties["name"]
        ? `${node.properties["name"]} ${node.type.startsWith("nodetool.input.") ? "input" : "output"}`
        : undefined;
    const preferredName = node.name ?? ioName ?? extractClassName(node.type);
    const fallbackName = `${toCamelCase(extractClassName(node.type)) || "node"}Node`;
    const variableName = makeIdentifier(
      preferredName,
      fallbackName,
      usedIdentifiers
    );
    variableNames.set(node.id, variableName);

    const inputs = formatInputs(
      node,
      incomingByTarget.get(node.id) ?? [],
      variableNames,
      outputNameByNode,
      options.omitDefaults && ref ? propertyDefaults(ref.metadata) : undefined
    );
    const defaultOutput = outputNames.length === 1 ? outputNames[0] : undefined;
    outputNameByNode.set(node.id, { outputNames, defaultOutput });

    let statement: string;
    if (canUseFactory && ref) {
      const idOption = includeIds ? `, { id: ${JSON.stringify(node.id)} }` : "";
      let callee: string;
      if (sandbox) {
        callee = sandboxLocals.get(ref.metadata.node_type)!;
      } else {
        namespaceImports.add(ref.namespaceImport);
        callee = `${ref.namespaceImport}.${ref.factoryName}`;
      }
      statement = `const ${variableName} = ${callee}(${inputs}${idOption});`;
    } else {
      helperImports.add("createNode");
      const optionsCode = buildCreateNodeOptions(node, outputNames, includeIds);
      const typeArgs = sandbox ? "" : "<Record<string, unknown>>";
      statement = `const ${variableName} = createNode${typeArgs}(${JSON.stringify(node.type)}, ${inputs}${optionsCode});`;
    }
    nodeStatementByVar.set(variableName, statement);
  }

  const terminalNodes = orderedNodes.filter(
    (node) => (outgoingBySource.get(node.id)?.length ?? 0) === 0
  );
  if (terminalNodes.length === 0) {
    throw new Error("Workflow has no terminal nodes to export");
  }

  const terminalRefs = terminalNodes.map((node) => variableNames.get(node.id)!);
  const lines: string[] = [];
  if (sandbox) {
    lines.push(
      `import { ${[...helperImports].sort().join(", ")} } from "${SANDBOX_DSL_PACKAGE}";`
    );
    for (const namespace of [...sandboxImports.keys()].sort()) {
      const names = [...sandboxImports.get(namespace)!.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, local]) => (name === local ? name : `${name} as ${local}`));
      lines.push(
        `import { ${names.join(", ")} } from "${SANDBOX_DSL_PACKAGE}/${namespace}";`
      );
    }
  } else {
    const imports = [...helperImports, ...namespaceImports].sort();
    lines.push(`import { ${imports.join(", ")} } from "@nodetool-ai/dsl";`);
  }
  lines.push("");

  for (const node of orderedNodes) {
    const variableName = variableNames.get(node.id)!;
    const statement = nodeStatementByVar.get(variableName);
    if (!statement)
      throw new Error(
        `Internal error: no statement for variable '${variableName}'`
      );
    lines.push(includeIds ? `// ${node.id} — ${node.type}` : `// ${node.type}`);
    lines.push(statement);
    lines.push("");
  }

  lines.push(
    sandbox
      ? `return workflow(${terminalRefs.join(", ")});`
      : `export const ${workflowConstName(options.workflowName)} = workflow(${terminalRefs.join(", ")});`
  );
  lines.push("");
  return lines.join("\n");
}
