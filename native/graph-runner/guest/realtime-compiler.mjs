// Guest bridge for @nodetool-ai/realtime-compiler (design sections 5.5, 6.2).
// Runs synchronously on the runner worker thread between actor steps (RT-F45).
import { compileRealtimeGraph } from "@nodetool-ai/realtime-compiler";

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

  return JSON.stringify(result);
}
