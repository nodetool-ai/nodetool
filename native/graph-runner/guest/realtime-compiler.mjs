// Guest bridge for @nodetool-ai/realtime-compiler (design sections 5.5, 6.2).
// Runs synchronously on the runner worker thread between actor steps (RT-F45).
import { hasStreamingOutput } from "@nodetool-ai/node-sdk";
import { compileRealtimeGraph } from "@nodetool-ai/realtime-compiler";
import bundledGpuCatalogJson from "nodetool:gpu-catalog";

export function gpuCatalogJson() {
  return typeof bundledGpuCatalogJson === "string" ? bundledGpuCatalogJson : "";
}

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

// Normalize editor-format GraphData nodes (`data` + `dynamic_properties`) into
// `properties`, matching `kernel/normalize.cpp:84-98`, so callers sending either
// format compile identically.
function normalizeGraphNodes(rawGraph) {
  if (!isPlainObject(rawGraph) || !Array.isArray(rawGraph.nodes)) {
    return rawGraph;
  }
  const nodes = rawGraph.nodes.map((raw) => {
    if (!isPlainObject(raw)) return raw;
    const hasProps = isPlainObject(raw.properties);
    const hasData = isPlainObject(raw.data);
    const hasDyn = isPlainObject(raw.dynamic_properties);
    if (hasProps && !hasData && !hasDyn) return raw;
    const base = hasProps ? raw.properties : hasData ? raw.data : {};
    const properties = hasDyn ? { ...base, ...raw.dynamic_properties } : { ...base };
    const copy = { ...raw, properties };
    delete copy.data;
    return copy;
  });
  return { ...rawGraph, nodes };
}

/**
 * Compiles a workflow graph JSON payload using @nodetool-ai/realtime-compiler.
 * Collects static `liveDescriptor` declarations from registered guest classes,
 * merges optional caller descriptor overrides, discovers live outputs when
 * omitted, and compiles with `allowPendingBoundaries: true` so graphs with
 * pending batch producers compile and run smoothly before batch completion.
 */
export function compileRealtime(requestJson, classes, lazyNodes = null) {
  const request = JSON.parse(requestJson);
  const graph = normalizeGraphNodes(request.graph ?? { nodes: [], edges: [] });
  const descriptors = new Map();

  if (lazyNodes?.snapshot?.liveDescriptors && typeof lazyNodes.snapshot.liveDescriptors === "object") {
    for (const [nodeType, desc] of Object.entries(lazyNodes.snapshot.liveDescriptors)) {
      if (desc) descriptors.set(nodeType, desc);
    }
  }
  for (const [nodeType, cls] of classes.entries()) {
    if (cls && cls.liveDescriptor) {
      descriptors.set(nodeType, cls.liveDescriptor);
    }
  }
  if (request.descriptors && typeof request.descriptors === "object") {
    for (const [nodeType, desc] of Object.entries(request.descriptors)) {
      if (desc) descriptors.set(nodeType, desc);
    }
  }

  const outputs =
    Array.isArray(request.outputs) && request.outputs.length > 0
      ? request.outputs
      : (graph.nodes ?? [])
          .filter((n) => {
            const d = descriptors.get(n.type);
            return d && (d.kind === "render-output" || d.kind === "audio-output");
          })
          .map((n) => n.id);

  if (outputs.length === 0) {
    return JSON.stringify({
      status: "error",
      diagnostics: [
        {
          node: "$graph",
          reason: "outputs",
          detail: "Graph has no live render-output or audio-output nodes"
        }
      ]
    });
  }

  const session = request.session ?? {
    sampleRate: 44100,
    quantum: 128,
    channels: "stereo",
    width: 1920,
    height: 1080,
    seed: 1
  };
  const revision = request.revision ?? 1;

  const result = compileRealtimeGraph({
    graph,
    descriptors,
    outputs,
    session,
    revision,
    batchTextures: request.batchTextures,
    batchPcm: request.batchPcm,
    allocation: request.allocation,
    allowPendingBoundaries: true
  });

  // A11/S8: propagate streaming audio producer metadata into rewritten SlotWrite
  // nodes (`kind: "stream"`) so streaming batch producers run through SlotWrite's
  // streaming path end-to-end without editing packages/realtime-compiler.
  if (result && result.status === "ok" && Array.isArray(result.batchRegions)) {
    const nodeById = new Map();
    for (const n of graph.nodes ?? []) {
      if (isPlainObject(n) && typeof n.id === "string") {
        nodeById.set(n.id, n);
      }
    }
    const isStreamingProducer = (nodeId) => {
      const node = nodeById.get(nodeId);
      if (!node) return false;
      if (node.is_streaming_output === true) return true;
      const cls = classes.get(node.type);
      if (cls && (hasStreamingOutput(cls) || cls.isStreamingOutput === true)) return true;
      const snapFlag = lazyNodes?.snapshot?.flags?.[node.type]?.is_streaming_output;
      return snapFlag === true;
    };
    for (const region of result.batchRegions) {
      if (!isPlainObject(region?.graph) || !Array.isArray(region.graph.nodes)) continue;
      for (const n of region.graph.nodes) {
        if (!isPlainObject(n) || n.type !== "nodetool.realtime.SlotWrite") continue;
        const props = isPlainObject(n.properties) ? n.properties : null;
        if (!props || props.kind !== "buffer") continue;
        const srcId = typeof props.sourceNode === "string" ? props.sourceNode : props.source_node;
        if (typeof srcId === "string" && isStreamingProducer(srcId)) {
          props.kind = "stream";
          n.is_streaming_input = true;
          n.input_mode = "streaming";
        }
      }
    }
  }

  return JSON.stringify(result);
}
