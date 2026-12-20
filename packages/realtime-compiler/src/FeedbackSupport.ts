import type { NodeDescriptor } from "@nodetool-ai/protocol";
import { compareNames, fail, hash } from "./CompilerSupport.js";
import type { AudioNode, DspKernel, LiveDescriptor, RenderPass, ShaderDescriptor, TextureContract } from "./Types.js";

/** Built-in render feedback module name (realtime design sections 5.3, 9.4, 9.5, RT-F37). */
export const FRAME_DELAY_MODULE = "feedback.frameDelay@1" as const;

/** Built-in audio feedback kernel name (realtime design section 5.3). */
export const BLOCK_DELAY_KERNEL = "block-delay" as const;

export function isDelayedShader(descriptor: LiveDescriptor | undefined): descriptor is ShaderDescriptor {
  return descriptor?.kind === "shader" && descriptor.delayedInputs === true;
}

export function isDelayedAudioKernel(kernel: DspKernel): boolean {
  return kernel === BLOCK_DELAY_KERNEL;
}

/**
 * Validate that only the canonical FrameDelay module/ABI declares `delayedInputs: true`
 * before exempting its texture inputs from cycle detection (section 5.3, 9.4).
 */
export function validateDelayedShaderDescriptor(nodeId: string, descriptor: ShaderDescriptor): void {
  if (!descriptor.delayedInputs) {
    return;
  }
  if (descriptor.module !== FRAME_DELAY_MODULE) {
    fail(nodeId, "descriptor", `Only ${FRAME_DELAY_MODULE} supports delayedInputs`);
  }
  const inputNames = Object.keys(descriptor.textureInputs);
  if (inputNames.length !== 1 || inputNames[0] !== "source" || descriptor.uniforms.length !== 0) {
    fail(nodeId, "descriptor", `${FRAME_DELAY_MODULE} requires one 'source' texture input and no uniforms`);
  }
  const sourceInput = descriptor.textureInputs.source;
  if (sourceInput.optional === true) {
    fail(nodeId, "descriptor", `${FRAME_DELAY_MODULE} 'source' texture input must be required`);
  }
  if (sourceInput.alpha !== "premultiplied" || descriptor.texture.alpha !== "premultiplied") {
    fail(nodeId, "descriptor", `${FRAME_DELAY_MODULE} requires premultiplied alpha on input and output`);
  }
  if (sourceInput.colorSpace !== "linear" || descriptor.texture.colorSpace !== "linear") {
    fail(nodeId, "descriptor", `${FRAME_DELAY_MODULE} requires linear colorSpace on input and output`);
  }
}

/**
 * Resolve a shader pass's output contract, applying an optional structural
 * `formatProperty` override (e.g. FrameDelay's `rgba16float` / `rgba8unorm`).
 */
export function resolveShaderOutputContract(
  node: NodeDescriptor,
  descriptor: ShaderDescriptor
): TextureContract {
  if (!descriptor.formatProperty) {
    return descriptor.texture;
  }
  const raw: unknown =
    node.properties && Object.hasOwn(node.properties, descriptor.formatProperty)
      ? node.properties[descriptor.formatProperty]
      : descriptor.texture.format;
  if (raw !== "rgba16float" && raw !== "rgba8unorm") {
    fail(node.id, "texture_contract", `Unsupported feedback format: ${String(raw)}`);
  }
  return { ...descriptor.texture, format: raw };
}

/**
 * Reject circular input-relative size dependencies across render passes
 * (possible when a FrameDelay cycle uses `size.kind === "input"`).
 */
export function validateNoInputSizeCycles(passes: readonly RenderPass[]): void {
  const indexByNode = new Map<string, number>();
  for (let i = 0; i < passes.length; i++) {
    indexByNode.set(passes[i].node, i);
  }
  const dependents: number[][] = Array.from({ length: passes.length }, () => []);
  const indegree = new Array<number>(passes.length).fill(0);
  const queue: number[] = [];
  for (let i = 0; i < passes.length; i++) {
    const pass = passes[i];
    if (pass.output.size.kind === "input") {
      const source = pass.inputs[pass.output.size.input];
      const producer = source !== undefined ? indexByNode.get(source) : undefined;
      if (producer !== undefined) {
        dependents[producer].push(i);
        indegree[i] = 1;
        continue;
      }
    }
    queue.push(i);
  }
  let resolved = 0;
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const current = queue[cursor];
    resolved++;
    for (const next of dependents[current]) {
      indegree[next] -= 1;
      if (indegree[next] === 0) {
        queue.push(next);
      }
    }
  }
  if (resolved !== passes.length) {
    const stuck = passes.find((_, i) => indegree[i] > 0)?.node ?? "$render";
    fail(stuck, "size", "Circular input-relative dimensions across feedback passes");
  }
}

export interface AudioSubgraphHasher {
  /** True iff `rootNode` reaches at least one delayed kernel (`block-delay`) upstream. */
  hasDelayedUpstream(rootNode: string): boolean;
  /** Deterministic O(1) lookup of the cyclic upstream subgraph hash for `rootNode` (RT-F48). */
  cyclicHash(rootNode: string): string;
  /** Deterministic traversal stats for complexity verification. */
  readonly stats: { readonly edgeVisits: number; readonly sccCount: number };
}

/**
 * Build an iterative Tarjan SCC condensation over the audio graph
 * (`O(V log V + E)` with canonical per-SCC member sorting) so each sink
 * resolves both delayed-upstream membership and its logical subgraph hash
 * in `O(1)` per sink without per-sink graph walks (RT-F48, §11.3).
 */
export function buildAudioSubgraphHasher(
  audioNodes: readonly AudioNode[],
  localNodeHashes: ReadonlyMap<string, string>
): AudioSubgraphHasher {
  const n = audioNodes.length;
  const idToIndex = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    idToIndex.set(audioNodes[i].node, i);
  }

  // Upstream adjacency: node -> indices of its producers (including delayed edges).
  const upstream: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) {
    for (const edge of audioNodes[i].in) {
      const producer = idToIndex.get(edge.node);
      if (producer !== undefined) {
        upstream[i].push(producer);
      }
    }
  }

  // Iterative Tarjan SCC on upstream edges.
  // Because Tarjan emits an SCC after all nodes reachable upstream from it,
  // `sccs` is emitted directly in upstream-first topological order!
  const index = new Int32Array(n).fill(-1);
  const lowlink = new Int32Array(n);
  const onStack = new Uint8Array(n);
  const tarjanStack: number[] = [];
  const sccOf = new Int32Array(n).fill(-1);
  const sccs: number[][] = [];
  let nextIndex = 0;
  let edgeVisits = 0;

  for (let start = 0; start < n; start++) {
    if (index[start] !== -1) {
      continue;
    }
    const callNodes: number[] = [start];
    const callIter: number[] = [0];
    index[start] = nextIndex;
    lowlink[start] = nextIndex;
    nextIndex++;
    tarjanStack.push(start);
    onStack[start] = 1;

    while (callNodes.length > 0) {
      const top = callNodes.length - 1;
      const v = callNodes[top];
      const nextEdge = callIter[top];
      if (nextEdge < upstream[v].length) {
        callIter[top] = nextEdge + 1;
        edgeVisits++;
        const w = upstream[v][nextEdge];
        if (index[w] === -1) {
          index[w] = nextIndex;
          lowlink[w] = nextIndex;
          nextIndex++;
          tarjanStack.push(w);
          onStack[w] = 1;
          callNodes.push(w);
          callIter.push(0);
        } else if (onStack[w] === 1 && index[w] < lowlink[v]) {
          lowlink[v] = index[w];
        }
      } else {
        callNodes.pop();
        callIter.pop();
        if (callNodes.length > 0) {
          const parent = callNodes[callNodes.length - 1];
          if (lowlink[v] < lowlink[parent]) {
            lowlink[parent] = lowlink[v];
          }
        }
        if (lowlink[v] === index[v]) {
          const sccIndex = sccs.length;
          const members: number[] = [];
          while (tarjanStack.length > 0) {
            const member = tarjanStack.pop();
            if (member === undefined) {
              break;
            }
            onStack[member] = 0;
            sccOf[member] = sccIndex;
            members.push(member);
            if (member === v) {
              break;
            }
          }
          sccs.push(members);
        }
      }
    }
  }

  // Evaluate delayed-upstream reachability and canonical SCC hashes in upstream-first order.
  const sccDelayed = new Uint8Array(sccs.length);
  const sccHashes = new Array<string>(sccs.length);
  for (let c = 0; c < sccs.length; c++) {
    const members = sccs[c];
    let delayed = false;
    for (const m of members) {
      if (isDelayedAudioKernel(audioNodes[m].kernel)) {
        delayed = true;
      }
      for (const u of upstream[m]) {
        edgeVisits++;
        if (sccOf[u] !== c && sccDelayed[sccOf[u]] === 1) {
          delayed = true;
        }
      }
    }
    sccDelayed[c] = delayed ? 1 : 0;
    const sortedMembers = [...members].sort((a, b) => compareNames(audioNodes[a].node, audioNodes[b].node));
    sccHashes[c] = hash([
      "audio-scc-v1",
      sortedMembers.map((m) => {
        const node = audioNodes[m];
        return [
          node.node,
          localNodeHashes.get(node.node) ?? null,
          node.in.map((edge) => {
            const producer = idToIndex.get(edge.node);
            if (producer === undefined) {
              return [edge.node, edge.output, null];
            }
            const producerScc = sccOf[producer];
            return producerScc === c
              ? [edge.node, edge.output, "internal"]
              : [edge.node, edge.output, sccHashes[producerScc]];
          })
        ];
      })
    ]);
  }

  return {
    hasDelayedUpstream(rootNode: string): boolean {
      const idx = idToIndex.get(rootNode);
      return idx !== undefined && sccDelayed[sccOf[idx]] === 1;
    },
    cyclicHash(rootNode: string): string {
      const idx = idToIndex.get(rootNode);
      if (idx === undefined) {
        return fail(rootNode, "missing_input", "Audio output has no producer");
      }
      return hash(["audio-cyclic-sink-v1", rootNode, sccHashes[sccOf[idx]]]);
    },
    stats: { edgeVisits, sccCount: sccs.length }
  };
}
