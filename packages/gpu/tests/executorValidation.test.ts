import { describe, it, expect, vi } from "vitest";
import tgpu from "typegpu";
import * as d from "typegpu/data";
import { defineModule } from "../src/module.js";
import { createExecutor } from "../src/executor.js";
import { LabeledTexture, type LabeledTextureMeta } from "../src/texture.js";
import type { GPUContext, ScratchPool } from "../src/context.js";

/**
 * Executor input-validation — bindingKind still throws loudly; alpha is
 * checked-and-auto-bridged through `alpha/convert/*` (covered by the GPU
 * tests in `alphaConvert.test.ts`). The CPU-side cases that *throw* run
 * without a device.
 */

const Params = d.struct({ x: d.f32 });

const layout = tgpu.bindGroupLayout({
  params: { uniform: Params },
  source: { texture: "float" },
  samp: { sampler: "filtering" }
});

const linearPremul = defineModule({
  id: "_test.linearPremul",
  version: 1,
  surface: "internal",
  category: "_canary",
  linearity: "linear-in-rgb",
  kind: "fragment",
  params: Params,
  paramDefaults: { x: 0 },
  layout,
  samplers: {
    samp: {
      magFilter: "linear",
      minFilter: "linear",
      addressModeU: "clamp-to-edge",
      addressModeV: "clamp-to-edge"
    }
  },
  wgsl: /* wgsl */ `
@fragment
fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  return textureSample(layout.$.source, layout.$.samp, uv) * layout.$.params.x;
}
`,
  io: {
    inputs: {
      source: {
        colorSpace: "linear",
        alpha: "premultiplied",
        bindingKinds: ["texture_2d"]
      }
    },
    output: {
      colorSpace: "linear",
      alpha: "premultiplied",
      format: "rgba8unorm",
      dimensions: "same-as:source"
    },
    rod: "same-as:source"
  }
});

function fakeLabeled(meta: LabeledTextureMeta): LabeledTexture {
  return new LabeledTexture(
    { createView: () => ({}) } as unknown as GPUTexture,
    {
      label: "fake",
      format: "rgba8unorm",
      width: 1,
      height: 1,
      meta
    }
  );
}

// Validation runs before any ctx use, so a stub explodes only if a *passing*
// case wrongly reaches encodeFragment/encodeCompute (which it shouldn't in
// these throw-cases).
const STUB_CTX = {} as GPUContext;

describe("Executor input validation (CPU)", () => {
  const executor = createExecutor();

  it("throws on bindingKind mismatch", () => {
    const source = fakeLabeled({
      colorSpace: "linear",
      alpha: "premultiplied",
      bindingKind: "texture_external"
    });
    const output = fakeLabeled({
      colorSpace: "linear",
      alpha: "premultiplied",
      bindingKind: "texture_2d"
    });
    expect(() =>
      executor.encode({
        ctx: STUB_CTX,
        module: linearPremul,
        encoder: {} as GPUCommandEncoder,
        inputs: { source },
        output,
        params: { x: 0 },
        dispatch: { kind: "fragment" }
      })
    ).toThrow(/binding kind "texture_external"/);
  });

  it("throws on missing required input", () => {
    const output = fakeLabeled({
      colorSpace: "linear",
      alpha: "premultiplied",
      bindingKind: "texture_2d"
    });
    expect(() =>
      executor.encode({
        ctx: STUB_CTX,
        module: linearPremul,
        encoder: {} as GPUCommandEncoder,
        inputs: {},
        output,
        params: { x: 0 },
        dispatch: { kind: "fragment" }
      })
    ).toThrow(/missing required input "source"/);
  });

  it("releases acquired scratch textures when alpha-convert pass encoding throws", () => {
    // Ensure GPUTextureUsage flags exist in CPU-only environments without Dawn.
    const g = globalThis as { GPUTextureUsage?: Record<string, number> };
    const hadUsage = "GPUTextureUsage" in g;
    if (!hadUsage) {
      g.GPUTextureUsage = {
        COPY_SRC: 0x01,
        COPY_DST: 0x02,
        TEXTURE_BINDING: 0x04,
        STORAGE_BINDING: 0x08,
        RENDER_ATTACHMENT: 0x10
      };
    }

    const acquired: LabeledTexture[] = [];
    const released: LabeledTexture[] = [];
    const scratch: ScratchPool = {
      acquire: vi.fn((spec) => {
        const tex = fakeLabeled({
          colorSpace: spec.meta?.colorSpace ?? "linear",
          alpha: spec.meta?.alpha ?? "premultiplied",
          bindingKind: spec.meta?.bindingKind ?? "texture_2d"
        });
        acquired.push(tex);
        return tex;
      }),
      release: vi.fn((tex) => {
        released.push(tex);
      }),
      dispose: vi.fn()
    };

    const failingCtx = {
      scratch,
      root: {
        unwrap: vi.fn(() => {
          throw new Error("injected bind-group layout failure");
        })
      },
      device: {
        createBindGroup: vi.fn()
      },
      capabilities: { textureExternal: false, f16Storage: true },
      pipelineCache: { get: vi.fn(), set: vi.fn() },
      uniformRing: { beginSubmission: vi.fn(), acquire: vi.fn(), dispose: vi.fn() },
      getDefaultWhiteTexture: vi.fn()
    } as unknown as GPUContext;

    const straightSource = fakeLabeled({
      colorSpace: "linear",
      alpha: "straight",
      bindingKind: "texture_2d"
    });
    const output = fakeLabeled({
      colorSpace: "linear",
      alpha: "premultiplied",
      bindingKind: "texture_2d"
    });

    try {
      expect(() =>
        executor.encode({
          ctx: failingCtx,
          module: linearPremul,
          encoder: {} as GPUCommandEncoder,
          inputs: { source: straightSource },
          output,
          params: { x: 0 },
          dispatch: { kind: "fragment" }
        })
      ).toThrow("injected bind-group layout failure");

      expect(acquired).toHaveLength(1);
      expect(released).toEqual(acquired);
    } finally {
      if (!hadUsage) {
        delete g.GPUTextureUsage;
      }
    }
  });

  it("releases earlier scratch textures when acquiring a second input's alpha-convert scratch fails", () => {
    const g = globalThis as { GPUTextureUsage?: Record<string, number> };
    const hadUsage = "GPUTextureUsage" in g;
    if (!hadUsage) {
      g.GPUTextureUsage = {
        COPY_SRC: 0x01,
        COPY_DST: 0x02,
        TEXTURE_BINDING: 0x04,
        STORAGE_BINDING: 0x08,
        RENDER_ATTACHMENT: 0x10
      };
    }

    const twoInputLayout = tgpu.bindGroupLayout({
      params: { uniform: Params },
      a: { texture: "float" },
      b: { texture: "float" }
    });
    const twoInputModule = defineModule({
      id: "_test.twoInputPremul",
      version: 1,
      surface: "internal",
      category: "_canary",
      linearity: "linear-in-rgb",
      kind: "fragment",
      params: Params,
      paramDefaults: { x: 0 },
      layout: twoInputLayout,
      samplers: {},
      wgsl: `@fragment fn fs_main() -> @location(0) vec4f { return vec4f(0.0); }`,
      io: {
        inputs: {
          a: { colorSpace: "linear", alpha: "premultiplied", bindingKinds: ["texture_2d"] },
          b: { colorSpace: "linear", alpha: "premultiplied", bindingKinds: ["texture_2d"] }
        },
        output: {
          colorSpace: "linear",
          alpha: "premultiplied",
          format: "rgba8unorm",
          dimensions: "same-as:a"
        },
        rod: "same-as:a"
      }
    });

    const acquired: LabeledTexture[] = [];
    const released: LabeledTexture[] = [];
    let acquireCount = 0;
    const scratch: ScratchPool = {
      acquire: vi.fn((spec) => {
        acquireCount += 1;
        if (acquireCount === 2) {
          throw new Error("injected second acquire OOM");
        }
        const tex = new LabeledTexture(
          { createView: () => ({}) } as unknown as GPUTexture,
          {
            label: "scratch-a",
            format: "rgba8unorm",
            width: 1,
            height: 1,
            meta: {
              colorSpace: spec.meta?.colorSpace ?? "linear",
              alpha: spec.meta?.alpha ?? "premultiplied",
              bindingKind: spec.meta?.bindingKind ?? "texture_2d"
            }
          }
        );
        acquired.push(tex);
        return tex;
      }),
      release: vi.fn((tex) => {
        released.push(tex);
      }),
      dispose: vi.fn()
    };

    const fakePass = {
      setPipeline: vi.fn(),
      setBindGroup: vi.fn(),
      dispatchWorkgroups: vi.fn(),
      end: vi.fn()
    };
    const fakeEncoder = {
      beginComputePass: vi.fn(() => fakePass)
    } as unknown as GPUCommandEncoder;

    const fakeCtx = {
      scratch,
      root: { unwrap: vi.fn(() => ({})) },
      device: {
        createBindGroup: vi.fn(() => ({})),
        createShaderModule: vi.fn(() => ({})),
        createPipelineLayout: vi.fn(() => ({})),
        createComputePipeline: vi.fn(() => ({})),
        queue: { writeBuffer: vi.fn() }
      },
      capabilities: { textureExternal: false, f16Storage: true },
      pipelineCache: { get: vi.fn(() => undefined), set: vi.fn() },
      uniformRing: { beginSubmission: vi.fn(), acquire: vi.fn(() => ({})), dispose: vi.fn() },
      getDefaultWhiteTexture: vi.fn()
    } as unknown as GPUContext;

    const makeStraight = () =>
      new LabeledTexture(
        { createView: () => ({}) } as unknown as GPUTexture,
        {
          label: "straight",
          format: "rgba8unorm",
          width: 1,
          height: 1,
          meta: { colorSpace: "linear", alpha: "straight", bindingKind: "texture_2d" }
        }
      );

    try {
      expect(() =>
        executor.encode({
          ctx: fakeCtx,
          module: twoInputModule,
          encoder: fakeEncoder,
          inputs: { a: makeStraight(), b: makeStraight() },
          output: fakeLabeled({
            colorSpace: "linear",
            alpha: "premultiplied",
            bindingKind: "texture_2d"
          }),
          params: { x: 0 },
          dispatch: { kind: "fragment" }
        })
      ).toThrow("injected second acquire OOM");

      expect(acquired).toHaveLength(1);
      expect(released).toEqual(acquired);
    } finally {
      if (!hadUsage) {
        delete g.GPUTextureUsage;
      }
    }
  });
});
