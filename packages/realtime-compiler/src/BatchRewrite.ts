import type { Edge, NodeDescriptor } from "@nodetool-ai/protocol";
import { compareNames, fail, hash } from "./CompilerSupport.js";
import type {
  BatchBoundary,
  BatchRegion,
  CompileInput,
  CompileReport,
  LiveDomain,
  LiveNodeReport,
  RealtimePlan,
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

function compareEdges(a: Edge, b: Edge): number {
  return (
    compareNames(a.source, b.source) ||
    compareNames(a.sourceHandle, b.sourceHandle) ||
    compareNames(a.target, b.target) ||
    compareNames(a.targetHandle, b.targetHandle) ||
    compareNames(a.edge_type ?? "", b.edge_type ?? "")
  );
}

type CanonicalJson =
  | string
  | number
  | boolean
  | null
  | readonly CanonicalJson[]
  | { readonly [key: string]: CanonicalJson };

type CanonicalBatchEdge = readonly [string, string, string, string, string | null];

function canonicalize(value: unknown, depth = 0): CanonicalJson {
  if (depth > 64 || value === null || value === undefined) {
    return null;
  }
  if (typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value !== "object") {
    return null;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item, depth + 1));
  }
  const sorted: Record<string, CanonicalJson> = {};
  for (const [key, entry] of Object.entries(value).sort(([a], [b]) => compareNames(a, b))) {
    if (entry !== undefined) {
      sorted[key] = canonicalize(entry, depth + 1);
    }
  }
  return sorted;
}

type NodePropertyMap = NonNullable<NodeDescriptor["properties"]>;

function cloneJsonRecord(value: NodePropertyMap, depth = 0): Record<string, CanonicalJson> {
  const copy: Record<string, CanonicalJson> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) {
      copy[key] = canonicalize(entry, depth + 1);
    }
  }
  return copy;
}

function cloneNode(node: NodeDescriptor): NodeDescriptor {
  const copy: NodeDescriptor = { ...node };
  if (node.properties) {
    copy.properties = cloneJsonRecord(node.properties);
  }
  if (node.dynamic_properties) {
    copy.dynamic_properties = cloneJsonRecord(node.dynamic_properties);
  }
  if (node.outputs) {
    copy.outputs = { ...node.outputs };
  }
  return copy;
}

function cloneEdge(edge: Edge): Edge {
  return { ...edge };
}

// Excludes UI-only layout metadata (`ui_properties`) so moving a node on the canvas never
// marks a batch region dirty.
function canonicalBatchNode(node: NodeDescriptor): CanonicalJson {
  const fields: Record<string, CanonicalJson> = {};
  for (const [key, entry] of Object.entries(node).sort(([a], [b]) => compareNames(a, b))) {
    if (key === "ui_properties" || entry === undefined) {
      continue;
    }
    fields[key] = canonicalize(entry);
  }
  return fields;
}

function canonicalBatchEdge(edge: Edge): CanonicalBatchEdge {
  return [edge.source, edge.sourceHandle, edge.target, edge.targetHandle, edge.edge_type ?? null];
}

function slotWriteId(node: string, output: string, graphNodes: ReadonlyMap<string, NodeDescriptor>): string {
  const id = `@slot-write:${encodeURIComponent(node)}:${encodeURIComponent(output)}`;
  if (graphNodes.has(id)) {
    fail(node, "identity_collision", id);
  }
  return id;
}

function slotWriteEdgeId(node: string, output: string): string {
  return `@slot-write-edge:${encodeURIComponent(node)}:${encodeURIComponent(output)}`;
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

interface BoundaryRegionInfo {
  readonly boundary: BatchBoundary;
  readonly visited: Set<string>;
  readonly writeNodeId: string;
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
  for (const edge of input.graph.edges) {
    const list = incomingAll.get(edge.target) ?? [];
    list.push(edge);
    incomingAll.set(edge.target, list);
  }
  for (const list of incomingAll.values()) {
    list.sort(compareEdges);
  }

  const slotById = new Map(plan.slots.map((slot) => [slot.id, slot]));
  const infos: BoundaryRegionInfo[] = [];

  for (const boundary of sortedBoundaries) {
    const slot = slotById.get(boundary.slot);
    if (!slot) {
      fail(boundary.node, "slot", `Missing plan slot for boundary ${boundary.slot}`);
    }
    const writeNodeId = slotWriteId(boundary.node, boundary.output, nodes);
    const writeProperties = buildSlotWriteProperties(boundary, slot, input.session.sampleRate);

    // Iterative upstream walk from the stopped boundary node through the original graph.
    const visited = new Set<string>();
    const stack: string[] = [boundary.node];
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined || visited.has(current)) {
        continue;
      }
      const node = nodes.get(current);
      if (!node) {
        fail(current, "missing_node", current);
      }
      if (liveNodeIds.has(current)) {
        const descriptor = input.descriptors.get(node.type);
        // Constant control nodes (e.g. ConstantFloat) execute natively in the finite kernel too,
        // so they may feed both a live node and a batch node. Non-constant live nodes feeding a
        // batch node are live-to-batch taps (WP27).
        if (descriptor?.kind !== "control" || descriptor.op !== "constant") {
          fail(current, "unsupported", "Live-to-batch taps are deferred (WP27)");
        }
      }
      visited.add(current);
      for (const edge of incomingAll.get(current) ?? []) {
        if (!visited.has(edge.source)) {
          stack.push(edge.source);
        }
      }
    }

    const sortedNodeIds = [...visited].sort(compareNames);
    const slotEdges: Edge[] = [];
    for (const id of sortedNodeIds) {
      for (const edge of incomingAll.get(id) ?? []) {
        slotEdges.push(edge);
      }
    }
    slotEdges.sort(compareEdges);

    // Hash only batch inputs (upstream nodes, edges, and boundary binding identity) — never
    // observed output metadata (like batchTextures dimensions/format) — so updating a plan
    // with the contract discovered from a finished batch run does not falsely re-dirty it.
    const slotHash = hash([
      "batch-slot-v1",
      boundary.slot,
      slot.kind,
      boundary.node,
      boundary.output,
      sortedNodeIds.map((id) => canonicalBatchNode(nodes.get(id)!)),
      slotEdges.map(canonicalBatchEdge)
    ]);

    infos.push({ boundary, visited, writeNodeId, writeProperties, slotHash });
  }

  // Merge boundaries whose upstream subgraphs share any node into one connected BatchRegion
  // so shared batch ancestors (e.g. a prompt or seed generator) run once per job.
  const parent = infos.map((_, index) => index);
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
    if (rootA !== rootB) {
      parent[rootB] = rootA;
    }
  }

  const nodeOwner = new Map<string, number>();
  for (let index = 0; index < infos.length; index++) {
    for (const nodeId of infos[index].visited) {
      const existing = nodeOwner.get(nodeId);
      if (existing === undefined) {
        nodeOwner.set(nodeId, index);
      } else {
        union(existing, index);
      }
    }
  }

  const components = new Map<number, BoundaryRegionInfo[]>();
  for (let index = 0; index < infos.length; index++) {
    const root = find(index);
    const list = components.get(root) ?? [];
    list.push(infos[index]);
    components.set(root, list);
  }

  const allBatchNodeIds = new Set<string>();
  const batchRegions: BatchRegion[] = [];

  for (const component of components.values()) {
    component.sort((a, b) => compareNames(a.boundary.slot, b.boundary.slot));
    const slots = component.map((item) => item.boundary.slot);
    const regionId = `@batch-region:${hash(["batch-region-v1", slots]).slice(0, 16)}`;
    const regionNodeSet = new Set<string>();
    for (const item of component) {
      for (const nodeId of item.visited) {
        regionNodeSet.add(nodeId);
        allBatchNodeIds.add(nodeId);
      }
    }
    const regionNodeIds = [...regionNodeSet].sort(compareNames);
    const regionNodes: NodeDescriptor[] = regionNodeIds.map((id) => cloneNode(nodes.get(id)!));
    const regionEdges: Edge[] = [];
    for (const id of regionNodeIds) {
      for (const edge of incomingAll.get(id) ?? []) {
        regionEdges.push(cloneEdge(edge));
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
        id: slotWriteEdgeId(item.boundary.node, item.boundary.output),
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

  const batchNodes = [...allBatchNodeIds].sort(compareNames);
  const inactiveNodes = [...nodes.keys()]
    .filter((id) => !liveNodeIds.has(id) && !allBatchNodeIds.has(id))
    .sort(compareNames);

  return {
    batchRegions,
    report: { liveNodes, stoppedNodes, batchNodes, inactiveNodes }
  };
}
