/**
 * Graph utilities for node and edge operations.
 *
 * Port of src/nodetool/workflows/graph_utils.py.
 */

import type { Edge, GraphData, NodeDescriptor } from "@nodetool-ai/protocol";
import { isControlEdge, TypeMetadata } from "@nodetool-ai/protocol";
import { Graph } from "./graph.js";
import { getDynamicSlotTypeString } from "./dynamic-slots.js";
import { isObjectValue, isString } from "./predicates.js";

/**
 * Find a node by ID or throw.
 */
export function findNodeOrThrow(graph: Graph, nodeId: string): NodeDescriptor {
  const node = graph.findNode(nodeId);
  if (!node) {
    throw new Error(`Node with ID ${nodeId} does not exist`);
  }
  return node;
}

/**
 * Returns mapping of targetHandle -> source output type string.
 *
 * For each incoming edge to nodeId, looks up the source node's outputs
 * to find the type of the sourceHandle.
 */
export function getNodeInputTypes(
  graph: Graph,
  nodeId: string
) {
  const result: Record<string, string | undefined> = {};

  for (const edge of graph.findIncomingEdges(nodeId)) {
    const sourceNode = graph.findNode(edge.source);
    if (
      sourceNode &&
      sourceNode.outputs &&
      Object.hasOwn(sourceNode.outputs, edge.sourceHandle)
    ) {
      result[edge.targetHandle] = sourceNode.outputs[edge.sourceHandle];
    } else {
      result[edge.targetHandle] = undefined;
    }
  }

  return result;
}

/**
 * BFS downstream subgraph starting from (nodeId, sourceHandle).
 *
 * Returns the initial edges from nodeId/sourceHandle, plus all
 * reachable downstream nodes and edges.
 */
export function getDownstreamSubgraph(
  graph: Graph,
  nodeId: string,
  sourceHandle: string
) {
  // Find initial edges from nodeId with matching sourceHandle
  const initialEdges = graph
    .findOutgoingEdges(nodeId)
    .filter((e) => e.sourceHandle === sourceHandle);

  const includedNodeIds = new Set<string>();
  // Stryker disable next-line ArrayDeclaration: a non-empty seed is equivalent — a bogus Edge has no source/target in includedNodeIds and is dropped by the endpoint filter below
  const includedEdges: Edge[] = [];

  // Seed BFS with targets of initial edges
  // Stryker disable next-line ArrayDeclaration: a non-empty seed is equivalent — a bogus node id has no outgoing edges, so BFS adds nothing for it
  const queue: string[] = [];
  const enqueued = new Set<string>();
  for (const e of initialEdges) {
    includedEdges.push(e);
    includedNodeIds.add(e.target);
    includedNodeIds.add(e.source);
    // Two initial edges can share a target (one output feeding two handles
    // of the same node); enqueueing it twice would duplicate all of its
    // outgoing edges in the result.
    if (!enqueued.has(e.target)) {
      enqueued.add(e.target);
      queue.push(e.target);
    }
  }

  // BFS over outgoing edges
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of graph.findOutgoingEdges(current)) {
      includedEdges.push(edge);
      if (!includedNodeIds.has(edge.target)) {
        includedNodeIds.add(edge.target);
        queue.push(edge.target);
      }
    }
  }

  // Collect nodes, skipping any missing
  const nodes: NodeDescriptor[] = [];
  for (const nid of includedNodeIds) {
    const node = graph.findNode(nid);
    if (node) nodes.push(node);
  }

  // Filter edges to those with both endpoints in included set. This is a
  // defensive no-op given the BFS above (every pushed edge's source is the
  // dequeued node and its target is added to the set), so its mutants are
  // equivalent — kept for safety against future changes to the BFS.
  // Stryker disable next-line MethodExpression: defensive no-op filter (see above)
  const filteredEdges = includedEdges.filter(
    // Stryker disable next-line ConditionalExpression,LogicalOperator: defensive no-op filter — both endpoints are always in the set
    (e) => includedNodeIds.has(e.source) && includedNodeIds.has(e.target)
  );

  return { initialEdges, nodes, edges: filteredEdges };
}

// ---------------------------------------------------------------------------
// Bypass rewriting
// ---------------------------------------------------------------------------

/**
 * Returns true if a node is marked as bypassed via ui_properties.bypassed.
 */
export function isNodeBypassed(node: NodeDescriptor): boolean {
  const ui = node.ui_properties;
  // Stryker disable next-line ConditionalExpression: the `typeof ui !== "object"` operand is equivalent to drop — a truthy non-object (string/number) never throws on `.bypassed` and still yields `=== true → false`
  if (!isObjectValue(ui)) return false;
  return ui.bypassed === true;
}

/**
 * Look up the declared type string of a node's output handle.
 */
function getOutputTypeString(
  node: NodeDescriptor | undefined,
  handle: string
): string | undefined {
  if (!node || !node.outputs) return undefined;
  return Object.hasOwn(node.outputs, handle) ? node.outputs[handle] : undefined;
}

/**
 * Look up the declared type string of a node's input (property) handle.
 *
 * Checks propertyTypes first (the authoritative map after graph load), then
 * a declared dynamic slot (`dynamic_inputs`), then falls back to a property
 * value carrying an explicit `type` field for
 * backwards compatibility with raw graph payloads. Plain string property
 * values are runtime data (saved literals), never type names — treating
 * them as types made bypass rewrites drop edges as "incompatible"
 * (mirrors Graph.validateEdgeTypes).
 */
export function getInputTypeString(
  node: NodeDescriptor | undefined,
  handle: string
): string | undefined {
  if (!node) return undefined;
  const fromPropertyTypes =
    node.propertyTypes && Object.hasOwn(node.propertyTypes, handle)
      ? node.propertyTypes[handle]
      : undefined;
  if (fromPropertyTypes) return fromPropertyTypes;
  // A declared dynamic slot is typed; an undeclared one stays undefined so
  // typesCompatible() keeps treating it as `any`.
  const fromSlot = getDynamicSlotTypeString(node, handle);
  if (fromSlot) return fromSlot;
  const props = node.properties;
  if (props && Object.hasOwn(props, handle)) {
    const val = props[handle];
    if (isObjectValue(val) && "type" in val) {
      const t = val.type;
      // Stryker disable next-line ConditionalExpression: forcing this true is equivalent — returning a non-string `t` vs undefined are indistinguishable downstream (typesCompatible treats both as compatible)
      if (isString(t)) return t;
    }
  }
  return undefined;
}

/**
 * Return true when two type strings are compatible according to
 * TypeMetadata rules. Missing type info on either side is treated as
 * compatible ("any") so that bypass still works on dynamic nodes where
 * handle types are not statically declared.
 */
function typesCompatible(
  sourceType: string | undefined,
  targetType: string | undefined
): boolean {
  // Stryker disable next-line ConditionalExpression,LogicalOperator: equivalent — removing/weakening this guard still returns true for a missing type, because TypeMetadata.fromString(undefined) throws and the catch below returns true
  if (!sourceType || !targetType) return true;
  try {
    const s = TypeMetadata.fromString(sourceType);
    const t = TypeMetadata.fromString(targetType);
    return s.isCompatibleWith(t);
  } catch {
    return true;
  }
}

/**
 * Rewrite a graph to route around nodes marked with
 * `ui_properties.bypassed === true`.
 *
 * For each bypassed node and each of its outgoing data edges, we look for
 * an incoming data edge whose source output type is compatible with the
 * outgoing edge's target input type. If one is found, a new edge is
 * created directly from the upstream source to the downstream target,
 * preserving the downstream handle and any edge metadata (id, ui_properties,
 * edge_type). Outgoing edges with no type-compatible input are dropped.
 *
 * When multiple incoming edges would match an outgoing edge, preference is
 * given to an incoming edge whose targetHandle matches the outgoing edge's
 * sourceHandle (name match), falling back to the first type-compatible one.
 *
 * Chained bypassed nodes (A → B(bypassed) → C(bypassed) → D) are handled
 * by iterating until no further bypassed node can be rewritten — each
 * iteration replaces bypassed sources with their already-resolved upstream
 * source so that a chain collapses into a direct edge from the first
 * non-bypassed source to the first non-bypassed target.
 *
 * Control edges (edge_type === "control") touching a bypassed node are
 * dropped: bypassing intentionally removes the node from execution, so
 * control connections to/from it no longer have a meaningful target.
 */
export function rewriteBypassedNodes(data: GraphData): GraphData {
  const bypassedIds = new Set(
    data.nodes.filter(isNodeBypassed).map((n) => n.id)
  );
  if (bypassedIds.size === 0) {
    return data;
  }

  const nodeById = new Map(data.nodes.map((n) => [n.id, n]));
  let currentEdges: Edge[] = [...data.edges];
  const processed = new Set<string>();

  const processBypassNode = (bypassId: string): void => {
    const incoming = currentEdges.filter((e) => e.target === bypassId);
    const incomingData = incoming.filter(
      (e) => !isControlEdge(e) && e.source !== bypassId
    );
    const outgoing = currentEdges.filter((e) => e.source === bypassId);
    const outgoingData = outgoing.filter(
      (e) => !isControlEdge(e) && e.target !== bypassId
    );

    const reroutedEdges: Edge[] = [];
    for (const outEdge of outgoingData) {
      const bypassNode = nodeById.get(bypassId);
      const bypassOutputType = getOutputTypeString(
        bypassNode,
        outEdge.sourceHandle
      );
      const targetNode = nodeById.get(outEdge.target);
      const targetInputType = getInputTypeString(
        targetNode,
        outEdge.targetHandle
      );

      // Prefer an incoming edge whose target handle matches the
      // outgoing source handle (name-based pairing), then fall back to
      // the first incoming edge whose source output type is compatible
      // with the downstream target's input type.
      const candidatesCompatibleWithDownstream: Edge[] = [];
      const candidatesCompatibleWithBypassOutput: Edge[] = [];
      for (const inEdge of incomingData) {
        const sourceNode = nodeById.get(inEdge.source);
        const sourceOutputType = getOutputTypeString(
          sourceNode,
          inEdge.sourceHandle
        );
        if (!typesCompatible(sourceOutputType, targetInputType)) continue;

        candidatesCompatibleWithDownstream.push(inEdge);
        if (typesCompatible(sourceOutputType, bypassOutputType)) {
          candidatesCompatibleWithBypassOutput.push(inEdge);
        }
      }

      const preferredCandidates =
        candidatesCompatibleWithBypassOutput.length > 0
          ? candidatesCompatibleWithBypassOutput
          : candidatesCompatibleWithDownstream;

      // When breaking a bypassed cycle, prefer already-resolved (non-bypassed)
      // upstream edges over cycle back-edges from unprocessed bypassed nodes.
      const resolvedCandidates = preferredCandidates.filter(
        (c) => !bypassedIds.has(c.source) || processed.has(c.source)
      );
      const rankedCandidates =
        resolvedCandidates.length > 0
          ? resolvedCandidates
          : preferredCandidates;

      const candidates: Edge[] = [];
      for (const candidate of rankedCandidates) {
        if (candidate.targetHandle === outEdge.sourceHandle) {
          candidates.unshift(candidate);
        } else {
          candidates.push(candidate);
        }
      }

      const matched = candidates[0];
      if (!matched) continue;

      reroutedEdges.push({
        ...outEdge,
        source: matched.source,
        sourceHandle: matched.sourceHandle
      });
    }

    // Drop all edges touching the bypassed node and append the rerouted
    // ones. Control edges attached to the bypassed node are dropped
    // here — bypassing removes the node from execution entirely.
    currentEdges = currentEdges.filter(
      (e) => e.source !== bypassId && e.target !== bypassId
    );
    currentEdges.push(...reroutedEdges);

    processed.add(bypassId);
  };

  // Iterate: process bypassed nodes whose bypassed predecessors have all
  // already been resolved. This guarantees a chain collapses in source→
  // target order. If remaining bypassed nodes form a cycle (e.g. a bypassed
  // Loop and its bypassed body), break one cycle edge per pass until every
  // bypassed node has been removed with no dangling edges.
  let didChange = true;
  while (didChange) {
    didChange = false;

    for (const bypassId of bypassedIds) {
      if (processed.has(bypassId)) continue;

      const incoming = currentEdges.filter((e) => e.target === bypassId);
      const hasUnprocessedBypassedUpstream = incoming.some(
        (e) =>
          e.source !== bypassId &&
          bypassedIds.has(e.source) &&
          !processed.has(e.source)
      );
      if (hasUnprocessedBypassedUpstream) continue;

      processBypassNode(bypassId);
      didChange = true;
    }

    if (!didChange && processed.size < bypassedIds.size) {
      let cycleBreaker: string | undefined;
      for (const bypassId of bypassedIds) {
        if (processed.has(bypassId)) continue;
        if (cycleBreaker === undefined) cycleBreaker = bypassId;
        const hasExternalIncoming = currentEdges.some(
          (e) =>
            e.target === bypassId &&
            !isControlEdge(e) &&
            (!bypassedIds.has(e.source) || processed.has(e.source))
        );
        if (hasExternalIncoming) {
          cycleBreaker = bypassId;
          break;
        }
      }
      if (cycleBreaker !== undefined) {
        processBypassNode(cycleBreaker);
        didChange = true;
      }
    }
  }

  // Remove bypassed nodes themselves from the node list.
  const remainingNodes = data.nodes.filter((n) => !bypassedIds.has(n.id));

  return { nodes: remainingNodes, edges: currentEdges };
}
