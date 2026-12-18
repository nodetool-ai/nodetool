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

/**
 * Compute a deterministic logical upstream subgraph hash (RT-F48) for an audio
 * sink whose graph contains delayed feedback edges. Traverses all reachable
 * upstream audio nodes across both regular and delayed edges, independent of
 * physical buffer IDs, param slot IDs, and graph input ordering.
 */
export function computeCyclicAudioSubgraphHash(
  rootNode: string,
  audioNodes: readonly AudioNode[],
  localNodeHashes: ReadonlyMap<string, string>
): string {
  const byId = new Map<string, AudioNode>(audioNodes.map((entry) => [entry.node, entry]));
  const visited = new Set<string>();
  const stack: string[] = [rootNode];
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined || visited.has(id)) {
      continue;
    }
    visited.add(id);
    const node = byId.get(id);
    if (!node) {
      continue;
    }
    for (const edge of node.in) {
      if (!visited.has(edge.node)) {
        stack.push(edge.node);
      }
    }
  }
  const ordered = [...visited].sort(compareNames);
  return hash([
    "audio-cyclic-subgraph-v1",
    rootNode,
    ordered.map((id) => {
      const node = byId.get(id);
      return [
        id,
        localNodeHashes.get(id) ?? null,
        node ? node.in.map((edge) => [edge.node, edge.output]) : []
      ];
    })
  ]);
}
