import type { Edge, NodeDescriptor } from "@nodetool-ai/protocol";
import { compareNames, fail, hash } from "./CompilerSupport.js";
import type {
  BatchBoundary,
  BatchRegion,
  CompileInput,
  CompileReport,
  LiveDomain,
  LiveNodeReport,
  PendingPcmPlaceholder,
  RealtimePlan,
  Session,
  SlotWriteProperties,
  StoppedNodeReport,
  TextureContract
} from "./Types.js";

/** Internal finite-kernel node type that publishes a batch boundary value into a live slot (RT-D10, section 5.5). */
export const SLOT_WRITE_NODE_TYPE = "nodetool.realtime.SlotWrite" as const;

/** Default texture contract for pending batch boundaries before the first batch run completes. */
export const DEFAULT_PENDING_BATCH_TEXTURE: TextureContract = {
  format: "rgba8unorm",
  colorSpace: "encoded-sdr",
  alpha: "premultiplied",
  size: { kind: "session" }
};

/** Non-empty silent frame count required by `AudioExecutor::prepare` (`native/realtime/src/audio.cpp:231,290`). */
export const DEFAULT_PENDING_PCM_FRAMES = 1 as const;

/**
 * Builds a non-empty silent planar float32 placeholder buffer for a pending PCM boundary slot.
 * Matches `AudioExecutor::prepare` (`native/realtime/src/audio.cpp:231,290`), which requires
 * non-empty planar PCM at `session.sampleRate` and `session.channels`.
 */
export function createPendingPcmPlaceholder(
  slotId: string,
  session: Pick<Session, "sampleRate" | "channels">
): PendingPcmPlaceholder {
  const channelCount = session.channels === "stereo" ? 2 : 1;
  return {
    id: slotId,
    sampleRate: session.sampleRate,
    channels: session.channels,
    frames: DEFAULT_PENDING_PCM_FRAMES,
    samples: new Float32Array(channelCount * DEFAULT_PENDING_PCM_FRAMES)
  };
}

const MAX_JSON_DEPTH = 1024;
const MAX_JSON_VALUES = 500000;
const NODE_HASH_OMIT_KEYS: ReadonlySet<string> = new Set(["ui_properties"]);

/**
 * Normalizes an edge's effective kind identically to the C++ finite kernel
 * (`native/graph-runner/src/kernel/normalize.cpp:186-190`): `edge_type` when defined
 * and non-null, otherwise legacy `type`, defaulting to `"data"`.
 */
function effectiveEdgeKind(edge: Edge): "control" | "data" {
  const rawType = edge.edge_type ?? (Object.hasOwn(edge, "type") ? edge.type : undefined);
  return rawType === "control" ? "control" : "data";
}

function compareEdges(a: Edge, b: Edge): number {
  return (
    compareNames(a.source, b.source) ||
    compareNames(a.sourceHandle, b.sourceHandle) ||
    compareNames(a.target, b.target) ||
    compareNames(a.targetHandle, b.targetHandle) ||
    compareNames(effectiveEdgeKind(a), effectiveEdgeKind(b))
  );
}

type CanonicalJson =
  | string
  | number
  | boolean
  | null
  | CanonicalJson[]
  | { [key: string]: CanonicalJson };

type CanonicalBatchEdge = readonly [string, string, string, string, "control" | "data"];

function defineOwnProperty(
  target: NodeDescriptor | Edge | Record<string, CanonicalJson>,
  key: string,
  value: CanonicalJson
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true
  });
}

function isJsonSerializable(value: unknown): value is { toJSON(key: string): CanonicalJson } {
  return typeof value === "object" && value !== null && "toJSON" in value && typeof value.toJSON === "function";
}

function formatThrownError(error: unknown): string {
  try {
    if (error instanceof Error && typeof error.message === "string" && error.message.length > 0) {
      return error.message;
    }
    return String(error);
  } catch {
    return "unserializable error";
  }
}

function invokeToJson(value: unknown, propertyKey: string, nodeId: string): { readonly replaced: boolean; readonly value: CanonicalJson } {
  try {
    if (!isJsonSerializable(value)) {
      return { replaced: false, value: null };
    }
    return { replaced: true, value: value.toJSON(propertyKey) };
  } catch (error) {
    fail(nodeId, "batch_property", `Batch node metadata toJSON() failed: ${formatThrownError(error)}`);
  }
}

function cloneJsonValue(
  root: unknown,
  nodeId: string,
  rootKey: string,
  omitRootIfUndefined: boolean,
  reserveBudget: (count: number) => void
): { readonly present: boolean; readonly value: CanonicalJson } {
  type CloneTask =
    | { readonly kind: "leave"; readonly container: unknown }
    | {
      readonly kind: "assign";
      readonly value: unknown;
      readonly propertyKey: string;
      readonly depth: number;
      readonly omitIfUndefined: boolean;
      readonly write: (cloned: CanonicalJson) => void;
    };

  let present = false;
  let output: CanonicalJson = null;
  const active = new Set<unknown>();
  const stack: CloneTask[] = [{
    kind: "assign",
    value: root,
    propertyKey: rootKey,
    depth: 0,
    omitIfUndefined: omitRootIfUndefined,
    write: (cloned) => {
      present = true;
      output = cloned;
    }
  }];

  while (stack.length > 0) {
    const task = stack.pop();
    if (!task) {
      continue;
    }
    if (task.kind === "leave") {
      active.delete(task.container);
      continue;
    }
    const { value, propertyKey, depth, omitIfUndefined, write } = task;
    if (depth > MAX_JSON_DEPTH) {
      fail(nodeId, "limit", `Batch node metadata exceeds maximum nesting depth (${MAX_JSON_DEPTH})`);
    }
    let current = value;
    if ((typeof current === "object" && current !== null) || typeof current === "bigint") {
      const converted = invokeToJson(current, propertyKey, nodeId);
      if (converted.replaced) {
        current = converted.value;
      }
    }
    if (current === undefined) {
      if (!omitIfUndefined) {
        write(null);
      }
      continue;
    }
    if (current === null) {
      write(null);
      continue;
    }
    if (typeof current === "string" || typeof current === "boolean") {
      write(current);
      continue;
    }
    if (typeof current === "number") {
      write(Number.isFinite(current) ? current : null);
      continue;
    }
    if (typeof current === "bigint") {
      fail(nodeId, "batch_property", "Batch node metadata must be JSON-serializable plain values");
    }
    if (typeof current !== "object") {
      if (!omitIfUndefined) {
        write(null);
      }
      continue;
    }
    if (active.has(current)) {
      fail(nodeId, "batch_property", "Batch node metadata contains a circular reference");
    }
    active.add(current);
    stack.push({ kind: "leave", container: current });
    if (Array.isArray(current)) {
      reserveBudget(current.length);
      const copy: CanonicalJson[] = new Array<CanonicalJson>(current.length);
      write(copy);
      for (let index = current.length - 1; index >= 0; index--) {
        const slot = index;
        stack.push({
          kind: "assign",
          value: current[slot],
          propertyKey: String(slot),
          depth: depth + 1,
          omitIfUndefined: false,
          write: (cloned) => { copy[slot] = cloned; }
        });
      }
      continue;
    }
    const proto: unknown = Object.getPrototypeOf(current);
    if (proto !== Object.prototype && proto !== null) {
      fail(nodeId, "batch_property", "Batch node metadata must be JSON-serializable plain values");
    }
    reserveBudget(Object.keys(current).length);
    const copy: Record<string, CanonicalJson> = {};
    write(copy);
    const entries = Object.entries(current);
    for (let index = entries.length - 1; index >= 0; index--) {
      const [key, entry] = entries[index];
      if (entry === undefined) {
        continue;
      }
      stack.push({
        kind: "assign",
        value: entry,
        propertyKey: key,
        depth: depth + 1,
        omitIfUndefined: true,
        write: (cloned) => { defineOwnProperty(copy, key, cloned); }
      });
    }
  }
  return { present, value: output };
}

// Serializes an already-cloned, bounded, plain-JSON `NodeDescriptor` snapshot deterministically.
function canonicalJsonString(
  root: NodeDescriptor,
  omitTopLevelKeys: ReadonlySet<string>
): string {
  type SerializeFrame =
    | { readonly kind: "value"; readonly value: unknown; readonly topLevel: boolean }
    | { readonly kind: "token"; readonly token: string };

  const parts: string[] = [];
  const stack: SerializeFrame[] = [{ kind: "value", value: root, topLevel: true }];

  while (stack.length > 0) {
    const frame = stack.pop();
    if (!frame) {
      continue;
    }
    if (frame.kind === "token") {
      parts.push(frame.token);
      continue;
    }
    const { value, topLevel } = frame;
    if (value === null || value === undefined) {
      parts.push("null");
      continue;
    }
    if (typeof value === "string" || typeof value === "boolean") {
      parts.push(JSON.stringify(value));
      continue;
    }
    if (typeof value === "number") {
      parts.push(Number.isFinite(value) ? JSON.stringify(value) : "null");
      continue;
    }
    if (typeof value !== "object") {
      parts.push("null");
      continue;
    }
    if (Array.isArray(value)) {
      parts.push("[");
      stack.push({ kind: "token", token: "]" });
      for (let index = value.length - 1; index >= 0; index--) {
        stack.push({ kind: "value", value: value[index], topLevel: false });
        if (index > 0) {
          stack.push({ kind: "token", token: "," });
        }
      }
      continue;
    }
    const entries = Object.entries(value)
      .filter(([key, entry]) => (!topLevel || !omitTopLevelKeys.has(key)) && entry !== undefined)
      .sort(([a], [b]) => compareNames(a, b));
    parts.push("{");
    stack.push({ kind: "token", token: "}" });
    for (let index = entries.length - 1; index >= 0; index--) {
      const [key, entry] = entries[index];
      stack.push({ kind: "value", value: entry, topLevel: false });
      stack.push({ kind: "token", token: `${JSON.stringify(key)}:` });
      if (index > 0) {
        stack.push({ kind: "token", token: "," });
      }
    }
  }
  return parts.join("");
}

function createBudget(nodeId: string): (count: number) => void {
  let reserved = 1;
  return (count: number): void => {
    if (count > MAX_JSON_VALUES - reserved) {
      fail(nodeId, "limit", "Batch node metadata exceeds compiler size limits");
    }
    reserved += count;
  };
}

function unwrapTopLevelRecord(
  source: NodeDescriptor | Edge,
  nodeId: string,
  label: string
): NodeDescriptor | Edge | Record<string, CanonicalJson> {
  const converted = invokeToJson(source, "", nodeId);
  if (!converted.replaced) {
    return source;
  }
  const replaced = converted.value;
  if (typeof replaced !== "object" || replaced === null || Array.isArray(replaced)) {
    fail(nodeId, "batch_property", `${label} toJSON() must return a plain object`);
  }
  const proto: unknown = Object.getPrototypeOf(replaced);
  if (proto !== Object.prototype && proto !== null) {
    fail(nodeId, "batch_property", `${label} toJSON() must return a plain object`);
  }
  return replaced;
}

function cloneNode(node: NodeDescriptor): NodeDescriptor {
  const source = unwrapTopLevelRecord(node, node.id, "Batch node");
  const reserveBudget = createBudget(node.id);
  reserveBudget(Object.keys(source).length);
  const copy: NodeDescriptor = { id: node.id, type: node.type };
  for (const [key, entry] of Object.entries(source)) {
    if (entry === undefined) {
      continue;
    }
    const cloned = cloneJsonValue(entry, node.id, key, true, reserveBudget);
    if (cloned.present) {
      defineOwnProperty(copy, key, cloned.value);
    }
  }
  if (copy.id !== node.id || copy.type !== node.type) {
    fail(node.id, "batch_property", "Batch node toJSON() cannot alter structural node id or type");
  }
  return copy;
}

function cloneEdge(edge: Edge): Edge {
  const source = unwrapTopLevelRecord(edge, edge.target, "Batch edge");
  const reserveBudget = createBudget(edge.target);
  reserveBudget(Object.keys(source).length);
  const copy: Edge = {
    source: edge.source,
    sourceHandle: edge.sourceHandle,
    target: edge.target,
    targetHandle: edge.targetHandle
  };
  for (const [key, entry] of Object.entries(source)) {
    if (entry === undefined) {
      continue;
    }
    const cloned = cloneJsonValue(entry, edge.target, key, true, reserveBudget);
    if (cloned.present) {
      defineOwnProperty(copy, key, cloned.value);
    }
  }
  if (
    copy.source !== edge.source ||
    copy.target !== edge.target ||
    (copy.id ?? undefined) !== (edge.id ?? undefined) ||
    effectiveEdgeKey(copy) !== effectiveEdgeKey(edge) ||
    typeof copy.sourceHandle !== "string" ||
    !copy.sourceHandle ||
    typeof copy.targetHandle !== "string" ||
    !copy.targetHandle
  ) {
    fail(edge.target, "batch_property", "Batch edge toJSON() cannot alter structural edge identity or endpoints");
  }
  return copy;
}

// Excludes UI-only layout metadata (`ui_properties`) so moving a node on the canvas never
// marks a batch region dirty.
function canonicalBatchNode(clonedNode: NodeDescriptor): string {
  return canonicalJsonString(clonedNode, NODE_HASH_OMIT_KEYS);
}

function canonicalBatchEdge(edge: Edge): CanonicalBatchEdge {
  return [edge.source, edge.sourceHandle, edge.target, edge.targetHandle, effectiveEdgeKind(edge)];
}

function requireNode(nodes: ReadonlyMap<string, NodeDescriptor>, id: string): NodeDescriptor {
  const node = nodes.get(id);
  if (!node) {
    fail(id, "missing_node", id);
  }
  return node;
}

/**
 * Computes the single effective edge key matching `native/graph-runner/src/kernel/graph.h:61-64`
 * (`edge.id ?? syntheticEdgeId(...)`).
 */
function effectiveEdgeKey(edge: Edge): string {
  return typeof edge.id === "string"
    ? edge.id
    : `${edge.source}:${edge.sourceHandle}->${edge.target}:${edge.targetHandle}`;
}

function slotWriteId(node: string, output: string, reservedNodeIds: Set<string>): string {
  const id = `@slot-write:${encodeURIComponent(node)}:${encodeURIComponent(output)}`;
  if (reservedNodeIds.has(id)) {
    fail(node, "identity_collision", id);
  }
  reservedNodeIds.add(id);
  return id;
}

function slotWriteEdgeId(
  node: string,
  output: string,
  reservedEdgeKeys: Set<string>
): string {
  const id = `@slot-write-edge:${encodeURIComponent(node)}:${encodeURIComponent(output)}`;
  if (reservedEdgeKeys.has(id)) {
    fail(node, "identity_collision", id);
  }
  reservedEdgeKeys.add(id);
  return id;
}

function buildSlotWriteProperties(
  boundary: BatchBoundary,
  slot: RealtimePlan["slots"][number],
  sampleRate: CompileInput["session"]["sampleRate"]
): SlotWriteProperties {
  if (slot.kind === "texture") {
    return {
      slot: slot.id,
      kind: "texture",
      sourceNode: boundary.node,
      sourceOutput: boundary.output,
      format: slot.output.format,
      colorSpace: slot.output.colorSpace,
      alpha: slot.output.alpha,
      size: slot.output.size.kind === "session"
        ? { kind: "session" }
        : slot.output.size.kind === "fixed"
          ? { kind: "fixed", width: slot.output.size.width, height: slot.output.size.height }
          : { kind: "input", input: slot.output.size.input, scale: slot.output.size.scale }
    };
  }
  return {
    slot: slot.id,
    kind: "buffer",
    sourceNode: boundary.node,
    sourceOutput: boundary.output,
    channels: slot.channels,
    sampleRate
  };
}

/**
 * Computes deterministic, order-independent upstream hashes for all reachable batch nodes in O(V + E)
 * using iterative Tarjan strongly connected components so shared batch ancestors are hashed once
 * and cyclic batch subgraphs never recurse or loop.
 */
function computeUpstreamNodeHashes(
  sortedBatchNodes: readonly string[],
  nodes: ReadonlyMap<string, NodeDescriptor>,
  incomingAll: ReadonlyMap<string, readonly Edge[]>
): Map<string, string> {
  const indexMap = new Map<string, number>();
  const lowlinkMap = new Map<string, number>();
  const onStack = new Set<string>();
  const tarjanStack: string[] = [];
  const sccs: string[][] = [];
  let nextIndex = 0;

  interface DfsFrame {
    readonly node: string;
    readonly neighbors: readonly Edge[];
    cursor: number;
  }

  for (const start of sortedBatchNodes) {
    if (indexMap.has(start)) {
      continue;
    }
    const callStack: DfsFrame[] = [];
    const enter = (node: string): void => {
      indexMap.set(node, nextIndex);
      lowlinkMap.set(node, nextIndex);
      nextIndex++;
      tarjanStack.push(node);
      onStack.add(node);
      callStack.push({ node, neighbors: incomingAll.get(node) ?? [], cursor: 0 });
    };
    enter(start);
    while (callStack.length > 0) {
      const frame = callStack[callStack.length - 1];
      if (frame.cursor < frame.neighbors.length) {
        const neighbor = frame.neighbors[frame.cursor++].source;
        const neighborIndex = indexMap.get(neighbor);
        if (neighborIndex === undefined) {
          enter(neighbor);
        } else if (onStack.has(neighbor)) {
          const currentLow = lowlinkMap.get(frame.node) ?? 0;
          if (neighborIndex < currentLow) {
            lowlinkMap.set(frame.node, neighborIndex);
          }
        }
        continue;
      }
      callStack.pop();
      const nodeLow = lowlinkMap.get(frame.node) ?? 0;
      const nodeIndex = indexMap.get(frame.node) ?? 0;
      if (callStack.length > 0) {
        const parentFrame = callStack[callStack.length - 1];
        const parentLow = lowlinkMap.get(parentFrame.node) ?? 0;
        if (nodeLow < parentLow) {
          lowlinkMap.set(parentFrame.node, nodeLow);
        }
      }
      if (nodeLow === nodeIndex) {
        const scc: string[] = [];
        while (tarjanStack.length > 0) {
          const member = tarjanStack.pop();
          if (member === undefined) {
            break;
          }
          onStack.delete(member);
          scc.push(member);
          if (member === frame.node) {
            break;
          }
        }
        sccs.push(scc);
      }
    }
  }

  const upstreamHashes = new Map<string, string>();
  const requireUpstreamHash = (id: string): string => {
    const value = upstreamHashes.get(id);
    if (value === undefined) {
      fail(id, "batch_hash", `Missing upstream batch hash for ${id}`);
    }
    return value;
  };

  for (const scc of sccs) {
    if (scc.length === 1) {
      const id = scc[0];
      const edges = incomingAll.get(id) ?? [];
      const hasSelfLoop = edges.some((edge) => edge.source === id);
      if (!hasSelfLoop) {
        const canonical = canonicalBatchNode(requireNode(nodes, id));
        const deps = edges.map((edge) => [canonicalBatchEdge(edge), requireUpstreamHash(edge.source)]);
        upstreamHashes.set(id, hash(["batch-node-v1", canonical, deps]));
        continue;
      }
    }
    const sortedMembers = [...scc].sort(compareNames);
    const memberSet = new Set(sortedMembers);
    const canonicalMembers = sortedMembers.map((id) => canonicalBatchNode(requireNode(nodes, id)));
    const internalEdges: Edge[] = [];
    const externalEdges: Edge[] = [];
    for (const id of sortedMembers) {
      for (const edge of incomingAll.get(id) ?? []) {
        if (memberSet.has(edge.source)) {
          internalEdges.push(edge);
        } else {
          externalEdges.push(edge);
        }
      }
    }
    internalEdges.sort(compareEdges);
    externalEdges.sort(compareEdges);
    const sccHash = hash([
      "batch-scc-v1",
      canonicalMembers,
      internalEdges.map(canonicalBatchEdge),
      externalEdges.map((edge) => [canonicalBatchEdge(edge), requireUpstreamHash(edge.source)])
    ]);
    for (const id of sortedMembers) {
      upstreamHashes.set(id, hash(["batch-scc-member-v1", id, sccHash]));
    }
  }

  return upstreamHashes;
}

interface BoundaryRegionInfo {
  readonly boundary: BatchBoundary;
  readonly writeNodeId: string;
  readonly writeEdgeId: string;
  readonly writeProperties: SlotWriteProperties;
  readonly slotHash: string;
}

/**
 * Rewrites each connected batch region upstream of boundary slots so its boundary outputs
 * terminate in `SLOT_WRITE_NODE_TYPE` nodes (RT-D10, section 5.5), and builds the live/stopped
 * node report (section 5.3, 6.2).
 */
export function buildBatchRegionsAndReport(params: {
  readonly input: CompileInput;
  readonly nodes: ReadonlyMap<string, NodeDescriptor>;
  readonly plan: RealtimePlan;
  readonly boundaries: readonly BatchBoundary[];
  readonly renderLiveNodes: ReadonlySet<string>;
  readonly audioLiveNodes: ReadonlySet<string>;
}): { readonly batchRegions: readonly BatchRegion[]; readonly report: CompileReport } {
  const { input, nodes, plan, boundaries, renderLiveNodes, audioLiveNodes } = params;

  const liveNodeIds = new Set<string>([...renderLiveNodes, ...audioLiveNodes]);
  const liveNodes: LiveNodeReport[] = [...liveNodeIds].sort(compareNames).map((id) => {
    const node = nodes.get(id);
    const descriptor = node ? input.descriptors.get(node.type) : undefined;
    if (!node || !descriptor) {
      return fail(id, "descriptor", id);
    }
    const inRender = renderLiveNodes.has(id);
    const inAudio = audioLiveNodes.has(id);
    const domain: LiveDomain = inRender && inAudio ? "both" : inRender ? "render" : "audio";
    return { node: id, domain, kind: descriptor.kind };
  });

  const sortedBoundaries = [...boundaries].sort((a, b) => compareNames(a.slot, b.slot));
  const stoppedMap = new Map<string, { outputs: string[]; slots: string[] }>();
  for (const boundary of sortedBoundaries) {
    const entry = stoppedMap.get(boundary.node) ?? { outputs: [], slots: [] };
    entry.outputs.push(boundary.output);
    entry.slots.push(boundary.slot);
    stoppedMap.set(boundary.node, entry);
  }
  const stoppedNodes: StoppedNodeReport[] = [...stoppedMap.entries()]
    .sort(([a], [b]) => compareNames(a, b))
    .map(([nodeId, entry]) => {
      const outputs = [...entry.outputs].sort(compareNames);
      const slots = [...entry.slots].sort(compareNames);
      const nodeType = nodes.get(nodeId)?.type ?? "unknown";
      return {
        node: nodeId,
        reason: "no_live_descriptor",
        detail: `Node type "${nodeType}" has no live descriptor; output(s) ${outputs.join(", ")} lowered to batch slot(s)`,
        outputs,
        slots
      };
    });

  if (sortedBoundaries.length === 0) {
    const inactiveNodes = [...nodes.keys()]
      .filter((id) => !liveNodeIds.has(id))
      .sort(compareNames);
    return {
      batchRegions: [],
      report: { liveNodes, stoppedNodes, batchNodes: [], inactiveNodes }
    };
  }

  const incomingAll = new Map<string, Edge[]>();
  const reservedEdgeKeys = new Set<string>();
  for (const edge of input.graph.edges) {
    const list = incomingAll.get(edge.target) ?? [];
    list.push(edge);
    incomingAll.set(edge.target, list);
    reservedEdgeKeys.add(effectiveEdgeKey(edge));
  }
  for (const list of incomingAll.values()) {
    list.sort(compareEdges);
  }

  // Single O(V + E) multi-source upstream walk across all boundaries.
  const allBatchNodeIds = new Set<string>();
  const walkStack: string[] = [];
  for (const boundary of sortedBoundaries) {
    walkStack.push(boundary.node);
  }
  while (walkStack.length > 0) {
    const current = walkStack.pop();
    if (current === undefined || allBatchNodeIds.has(current)) {
      continue;
    }
    const node = requireNode(nodes, current);
    if (liveNodeIds.has(current)) {
      const descriptor = input.descriptors.get(node.type);
      // Constant control nodes (e.g. ConstantFloat) execute natively in the finite kernel too,
      // so they may feed both a live node and a batch node. Non-constant live nodes feeding a
      // batch node are live-to-batch taps (WP27).
      if (descriptor?.kind !== "control" || descriptor.op !== "constant") {
        fail(current, "unsupported", "Live-to-batch taps are deferred (WP27)");
      }
    }
    allBatchNodeIds.add(current);
    for (const edge of incomingAll.get(current) ?? []) {
      if (!allBatchNodeIds.has(edge.source)) {
        walkStack.push(edge.source);
      }
    }
  }

  const batchNodes = [...allBatchNodeIds].sort(compareNames);
  // Normalize each reachable batch node and incoming batch edge ONCE into bounded JSON snapshots
  // so both the canonical dirty-input hash and the rewritten batch region graph derive from the same values.
  const clonedBatchNodes = new Map<string, NodeDescriptor>();
  const clonedIncoming = new Map<string, Edge[]>();
  for (const id of batchNodes) {
    clonedBatchNodes.set(id, cloneNode(requireNode(nodes, id)));
    const normalizedEdges = (incomingAll.get(id) ?? []).map((edge) => cloneEdge(edge));
    normalizedEdges.sort(compareEdges);
    clonedIncoming.set(id, normalizedEdges);
  }
  const upstreamHashes = computeUpstreamNodeHashes(batchNodes, clonedBatchNodes, clonedIncoming);

  // Partition reachable batch nodes into undirected connected components in O(V + E).
  // Because `allBatchNodeIds` is upstream-closed, two boundaries share an ancestor iff
  // they belong to the same connected component of the reachable batch graph.
  const nodeIndexById = new Map<string, number>(batchNodes.map((id, index) => [id, index]));
  const parent = batchNodes.map((_, index) => index);
  const rank = new Int32Array(batchNodes.length);
  function find(index: number): number {
    let root = index;
    while (parent[root] !== root) {
      root = parent[root];
    }
    let current = index;
    while (parent[current] !== root) {
      const next = parent[current];
      parent[current] = root;
      current = next;
    }
    return root;
  }
  function union(a: number, b: number): void {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA === rootB) {
      return;
    }
    if (rank[rootA] < rank[rootB]) {
      parent[rootA] = rootB;
    } else if (rank[rootA] > rank[rootB]) {
      parent[rootB] = rootA;
    } else {
      parent[rootB] = rootA;
      rank[rootA]++;
    }
  }

  for (let index = 0; index < batchNodes.length; index++) {
    for (const edge of incomingAll.get(batchNodes[index]) ?? []) {
      const sourceIndex = nodeIndexById.get(edge.source);
      if (sourceIndex !== undefined) {
        union(index, sourceIndex);
      }
    }
  }

  const componentNodes = new Map<number, string[]>();
  for (let index = 0; index < batchNodes.length; index++) {
    const root = find(index);
    const list = componentNodes.get(root) ?? [];
    list.push(batchNodes[index]);
    componentNodes.set(root, list);
  }

  const slotById = new Map(plan.slots.map((slot) => [slot.id, slot]));
  const reservedNodeIds = new Set<string>(nodes.keys());
  const componentBoundaries = new Map<number, BoundaryRegionInfo[]>();

  for (const boundary of sortedBoundaries) {
    const slot = slotById.get(boundary.slot);
    if (!slot) {
      fail(boundary.node, "slot", `Missing plan slot for boundary ${boundary.slot}`);
    }
    const writeNodeId = slotWriteId(boundary.node, boundary.output, reservedNodeIds);
    const writeEdgeId = slotWriteEdgeId(boundary.node, boundary.output, reservedEdgeKeys);
    const writeProperties = buildSlotWriteProperties(boundary, slot, input.session.sampleRate);
    const upstreamHash = upstreamHashes.get(boundary.node);
    if (upstreamHash === undefined) {
      fail(boundary.node, "batch_hash", `Missing upstream batch hash for ${boundary.node}`);
    }

    // Hash only batch inputs (upstream nodes, edges, boundary binding identity, and for PCM
    // slots the session sampleRate/channels embedded in SlotWrite) — never observed output
    // metadata (like batchTextures dimensions/format or prepared PCM frames/contentHash) —
    // so updating a plan with contracts discovered from a finished batch run does not falsely
    // re-dirty it.
    const slotHash = slot.kind === "buffer"
      ? hash([
        "batch-slot-v2",
        boundary.slot,
        slot.kind,
        boundary.node,
        boundary.output,
        slot.channels,
        input.session.sampleRate,
        upstreamHash
      ])
      : hash([
        "batch-slot-v2",
        boundary.slot,
        slot.kind,
        boundary.node,
        boundary.output,
        upstreamHash
      ]);

    const boundaryNodeIndex = nodeIndexById.get(boundary.node);
    if (boundaryNodeIndex === undefined) {
      fail(boundary.node, "missing_node", boundary.node);
    }
    const root = find(boundaryNodeIndex);
    const list = componentBoundaries.get(root) ?? [];
    list.push({ boundary, writeNodeId, writeEdgeId, writeProperties, slotHash });
    componentBoundaries.set(root, list);
  }

  const batchRegions: BatchRegion[] = [];
  for (const [root, component] of componentBoundaries.entries()) {
    component.sort((a, b) => compareNames(a.boundary.slot, b.boundary.slot));
    const slots = component.map((item) => item.boundary.slot);
    const regionId = `@batch-region:${hash(["batch-region-v1", slots]).slice(0, 16)}`;
    const regionNodeIds = componentNodes.get(root) ?? [];
    const regionNodes: NodeDescriptor[] = regionNodeIds.map((id) => requireNode(clonedBatchNodes, id));
    const regionEdges: Edge[] = [];
    const regionEdgeKeys = new Set<string>();
    for (const id of regionNodeIds) {
      for (const edge of clonedIncoming.get(id) ?? []) {
        const key = effectiveEdgeKey(edge);
        if (regionEdgeKeys.has(key)) {
          fail(edge.target, "identity_collision", key);
        }
        regionEdgeKeys.add(key);
        regionEdges.push(edge);
      }
    }
    regionEdges.sort(compareEdges);

    const slotHashes: Record<string, string> = {};
    for (const item of component) {
      regionNodes.push({
        id: item.writeNodeId,
        type: SLOT_WRITE_NODE_TYPE,
        properties: { ...item.writeProperties }
      });
      regionEdges.push({
        id: item.writeEdgeId,
        source: item.boundary.node,
        sourceHandle: item.boundary.output,
        target: item.writeNodeId,
        targetHandle: "value"
      });
      slotHashes[item.boundary.slot] = item.slotHash;
    }

    const inputHash = hash([
      "batch-region-input-v1",
      component.map((item) => [item.boundary.slot, item.slotHash])
    ]);

    batchRegions.push({
      id: regionId,
      slots,
      graph: { nodes: regionNodes, edges: regionEdges },
      inputHash,
      slotHashes
    });
  }

  batchRegions.sort((a, b) => compareNames(a.slots[0], b.slots[0]));

  const inactiveNodes = [...nodes.keys()]
    .filter((id) => !liveNodeIds.has(id) && !allBatchNodeIds.has(id))
    .sort(compareNames);

  return {
    batchRegions,
    report: { liveNodes, stoppedNodes, batchNodes, inactiveNodes }
  };
}
