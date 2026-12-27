/**
 * Premultiplied-alpha invariant validator (Item 5 of the shader-pool
 * invariant enforcement plan).
 *
 * When enabled (env flag `NODETOOL_GPU_DEBUG` contains `"premul"`), the
 * Executor calls {@link encodePremulValidationPass} after every dispatch that
 * writes a premultiplied output. The pass runs a small compute shader that
 * scans the output texture and atomically increments counters in a tiny
 * storage buffer whenever a texel violates the premul invariant
 * (`rgb ≤ a`, `rgb ≥ 0`, no NaN).
 *
 * The buffer is then copied into a readback buffer registered on the
 * context's debug sink; the host calls {@link consumePremulDebugWarnings}
 * after submit to map, read, and log violations.
 *
 * Zero overhead when the flag is off: the gate function short-circuits before
 * any allocation. The validator only reads the output texture — it never
 * mutates it — so it cannot perturb pipeline behaviour even when enabled.
 */

import type { GPUContext } from "../context.js";
import { moduleKey, type ShaderModule } from "../module.js";
import type { LabeledTexture } from "../texture.js";

/** One violation report, materialized after readback. */
export interface DebugViolation {
  /** `id@version` of the module whose output was scanned. */
  readonly moduleKey: string;
  /** Total texels scanned. */
  readonly totalChecked: number;
  /** Texels where any RGB channel exceeds alpha by more than epsilon. */
  readonly rgbExceedsA: number;
  /** Texels with any channel < -epsilon. */
  readonly negative: number;
  /** Texels with NaN in any channel. */
  readonly nan: number;
}

/** A queued readback; the executor pushes these onto {@link DebugSink}. */
export interface DebugReadback {
  readonly moduleKey: string;
  readonly buffer: GPUBuffer;
  /**
   * The counters buffer the validation pass wrote, copied into `buffer`. Only
   * needed while the encoder runs; the consumer destroys it once the readback
   * completes.
   */
  readonly countersBuffer?: GPUBuffer;
}

/** Mutable list of pending readbacks; one per {@link GPUContext}. */
export type DebugSink = DebugReadback[];

/**
 * Pending readbacks per context. Kept beside the context rather than on it:
 * the sink is this module's own bookkeeping, not part of the {@link GPUContext}
 * contract, and a weak key lets a discarded context take its queue with it.
 */
const debugSinks = new WeakMap<GPUContext, DebugSink>();

const COUNTERS_SIZE_BYTES = 16; // 4 × u32: rgbExceedsA, negative, nan, totalChecked

const VALIDATOR_WGSL = /* wgsl */ `
struct Counters {
  rgbExceedsA: atomic<u32>,
  negative: atomic<u32>,
  nan: atomic<u32>,
  totalChecked: atomic<u32>,
};
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> counters: Counters;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let dims = textureDimensions(src);
  if (gid.x >= dims.x || gid.y >= dims.y) { return; }
  let c = textureLoad(src, vec2i(i32(gid.x), i32(gid.y)), 0);
  atomicAdd(&counters.totalChecked, 1u);
  let eps = 1.0 / 255.0;
  if (c.r != c.r || c.g != c.g || c.b != c.b || c.a != c.a) {
    atomicAdd(&counters.nan, 1u);
    return;
  }
  if (c.r < -eps || c.g < -eps || c.b < -eps || c.a < -eps) {
    atomicAdd(&counters.negative, 1u);
  }
  if (c.r > c.a + eps || c.g > c.a + eps || c.b > c.a + eps) {
    atomicAdd(&counters.rgbExceedsA, 1u);
  }
}
`;

// --- Gating ------------------------------------------------------------------

let cachedFlag: boolean | null = null;

function readEnvFlag(): boolean {
  // SAFETY: this package compiles without @types/node, so `process` is not a
  // declared global here. The asserted shape only claims optional members, and
  // the optional chain reads the flag as unset in a host that has no
  // `process` (browser, worker) — which leaves the validator off.
  const raw = (globalThis as { process?: { env?: Record<string, string | undefined> } })
    .process?.env?.NODETOOL_GPU_DEBUG;
  if (!raw) {
    return false;
  }
  return raw
    .split(",")
    .map((tag) => tag.trim().toLowerCase())
    .includes("premul");
}

/**
 * Whether the premul debug pass should run. Cached on first read for zero
 * overhead in the hot path; {@link setPremulDebugEnabled} exists for tests
 * that need to flip it without re-importing the module.
 */
export function isPremulDebugEnabled(): boolean {
  if (cachedFlag === null) {
    cachedFlag = readEnvFlag();
  }
  return cachedFlag;
}

/** Test hook: forcibly toggle the cached gate (bypassing env). */
export function setPremulDebugEnabled(enabled: boolean): void {
  cachedFlag = enabled;
}

/** Test hook: clear the cache so the next call re-reads the env. */
export function resetPremulDebugCache(): void {
  cachedFlag = null;
}

// --- Pipeline + encoding -----------------------------------------------------

const pipelineByDevice = new WeakMap<GPUDevice, GPUComputePipeline>();
const bindGroupLayoutByDevice = new WeakMap<GPUDevice, GPUBindGroupLayout>();

function getValidatorPipeline(device: GPUDevice) {
  let pipeline = pipelineByDevice.get(device);
  let bindGroupLayout = bindGroupLayoutByDevice.get(device);
  if (pipeline && bindGroupLayout) {
    return { pipeline, bindGroupLayout };
  }
  bindGroupLayout = device.createBindGroupLayout({
    label: "premul-validator-bgl",
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.COMPUTE,
        texture: { sampleType: "float", viewDimension: "2d" }
      },
      {
        binding: 1,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type: "storage" }
      }
    ]
  });
  const shaderModule = device.createShaderModule({
    label: "premul-validator-shader",
    code: VALIDATOR_WGSL
  });
  pipeline = device.createComputePipeline({
    label: "premul-validator-pipeline",
    layout: device.createPipelineLayout({ bindGroupLayouts: [bindGroupLayout] }),
    compute: { module: shaderModule, entryPoint: "main" }
  });
  pipelineByDevice.set(device, pipeline);
  bindGroupLayoutByDevice.set(device, bindGroupLayout);
  return { pipeline, bindGroupLayout };
}

export interface EncodeValidationArgs {
  ctx: GPUContext;
  module: ShaderModule;
  encoder: GPUCommandEncoder;
  output: LabeledTexture;
}

/**
 * Encode a debug validation pass into the given encoder, then schedule a
 * buffer-to-buffer copy into a fresh readback buffer queued for this context.
 * Caller is responsible for `consumePremulDebugWarnings` after submit to
 * actually map the readback.
 *
 * Silently skips if the output texture lacks `TEXTURE_BINDING` usage: the
 * pass needs to sample the output and we will not silently re-allocate
 * with extra usage flags. The host should add `TEXTURE_BINDING` to outputs
 * it wants validated.
 */
export function encodePremulValidationPass(args: EncodeValidationArgs): void {
  const { ctx, module, encoder, output } = args;
  if ((output.texture.usage & GPUTextureUsage.TEXTURE_BINDING) === 0) {
    return;
  }
  const { device } = ctx;
  const { pipeline, bindGroupLayout } = getValidatorPipeline(device);

  const counters = device.createBuffer({
    label: "premul-validator-counters",
    size: COUNTERS_SIZE_BYTES,
    usage:
      GPUBufferUsage.STORAGE |
      GPUBufferUsage.COPY_SRC |
      GPUBufferUsage.COPY_DST
  });
  let readback: GPUBuffer | undefined;
  try {
    // Zero the counters before the pass.
    device.queue.writeBuffer(counters, 0, new Uint32Array([0, 0, 0, 0]));

    readback = device.createBuffer({
      label: "premul-validator-readback",
      size: COUNTERS_SIZE_BYTES,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
    });

    const bindGroup = device.createBindGroup({
      label: "premul-validator-bindgroup",
      layout: bindGroupLayout,
      entries: [
        { binding: 0, resource: output.createView() },
        { binding: 1, resource: { buffer: counters } }
      ]
    });

    const pass = encoder.beginComputePass({ label: "premul-validator-pass" });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    const wgX = Math.ceil(output.width / 8);
    const wgY = Math.ceil(output.height / 8);
    pass.dispatchWorkgroups(Math.max(1, wgX), Math.max(1, wgY), 1);
    pass.end();

    encoder.copyBufferToBuffer(counters, 0, readback, 0, COUNTERS_SIZE_BYTES);
  } catch (err) {
    readback?.destroy();
    counters.destroy();
    throw err;
  }

  let sink = debugSinks.get(ctx);
  if (!sink) {
    sink = [];
    debugSinks.set(ctx, sink);
  }
  sink.push({
    moduleKey: moduleKey(module.id, module.version),
    buffer: readback,
    countersBuffer: counters
  });
}

// --- Readback / reporting ----------------------------------------------------

/**
 * Map every queued debug readback, decode the four-counter struct, log a
 * warning per non-zero entry, and return the violations. Buffers are
 * destroyed after read so a long-running host doesn't leak.
 *
 * Safe to call when no validation passes were encoded — returns `[]`.
 */
export async function consumePremulDebugWarnings(
  ctx: GPUContext
): Promise<DebugViolation[]> {
  const sink = debugSinks.get(ctx);
  if (!sink || sink.length === 0) {
    return [];
  }
  // Detach so concurrent encoders can begin a fresh batch.
  debugSinks.delete(ctx);
  const violations: DebugViolation[] = [];
  let index = 0;
  try {
    for (; index < sink.length; index++) {
      const entry = sink[index];
      let mapped = false;
      let view: Uint32Array;
      try {
        await entry.buffer.mapAsync(GPUMapMode.READ);
        mapped = true;
        view = new Uint32Array(entry.buffer.getMappedRange().slice(0));
      } finally {
        try {
          if (mapped) {
            entry.buffer.unmap();
          }
        } finally {
          entry.buffer.destroy();
          entry.countersBuffer?.destroy();
        }
      }
      const violation: DebugViolation = {
        moduleKey: entry.moduleKey,
        rgbExceedsA: view[0] ?? 0,
        negative: view[1] ?? 0,
        nan: view[2] ?? 0,
        totalChecked: view[3] ?? 0
      };
      if (
        violation.rgbExceedsA > 0 ||
        violation.negative > 0 ||
        violation.nan > 0
      ) {
        // `console` is not in this package's tsconfig `lib`, but every host
        // (browser, Electron, Node) has it on globalThis. Routed through a
        // typed alias so DOM lib isn't required.
        // SAFETY: the asserted shape claims one optional member, read through
        // `?.` below, so a host without `console` logs nothing instead of
        // throwing.
        const con = (globalThis as { console?: { warn(...args: unknown[]): void } })
          .console;
        con?.warn(
          `[gpu/premul-debug] ${violation.moduleKey}: ` +
            `rgbExceedsA=${violation.rgbExceedsA} ` +
            `negative=${violation.negative} ` +
            `nan=${violation.nan} ` +
            `(of ${violation.totalChecked} texels)`
        );
      }
      violations.push(violation);
    }
    return violations;
  } finally {
    for (let i = index + 1; i < sink.length; i++) {
      const remaining = sink[i];
      remaining.buffer.destroy();
      remaining.countersBuffer?.destroy();
    }
  }
}
