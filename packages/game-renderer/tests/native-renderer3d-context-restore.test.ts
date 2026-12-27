// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNativeAssetBroker } from "../src/native-cpp/assets.js";

interface Deferred<T = void> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface PostMock {
  readonly id: number;
  readonly dispose: ReturnType<typeof vi.fn>;
  readonly resize: ReturnType<typeof vi.fn>;
  readonly render: ReturnType<typeof vi.fn>;
}

const state = vi.hoisted(() => ({
  envRestores: [] as Deferred<void>[],
  envRestoreCalls: 0,
  postCreations: [] as Array<{ deferred: Deferred<PostMock>; instance: PostMock }>,
  postCounter: 0
}));

vi.mock("three", async (importOriginal) => {
  const actual = await importOriginal<typeof import("three")>();
  class StubWebGLRenderer {
    info = {
      autoReset: false,
      reset() {},
      render: { calls: 0 },
      memory: { geometries: 0, textures: 0 },
      programs: []
    };
    outputColorSpace = actual.LinearSRGBColorSpace;
    toneMapping = actual.NoToneMapping;
    shadowMap = { enabled: false, type: actual.BasicShadowMap };
    capabilities = { getMaxAnisotropy: () => 1 };
    setPixelRatio() {}
    setSize() {}
    render() {}
    dispose() {}
    getContext() {
      return { finish() {} };
    }
  }
  return {
    ...actual,
    WebGLRenderer: StubWebGLRenderer
  };
});

vi.mock("../src/native-cpp/3d-environment.js", () => ({
  NativeEnvironment3D: class {
    readonly environments = new Map<string, object>([["scene", {}]]);
    readonly ambient = { visible: false };
    skyBuilds = 0;
    async prepare() {}
    async contextRestored() {
      state.envRestoreCalls += 1;
      const gate = deferred<void>();
      state.envRestores.push(gate);
      await gate.promise;
    }
    detach() {}
    dispose() {}
  }
}));

vi.mock("../src/native-cpp/3d-post.js", () => ({
  createNativePost3D: async () => {
    state.postCounter += 1;
    const instance: PostMock = {
      id: state.postCounter,
      dispose: vi.fn(),
      resize: vi.fn(),
      render: vi.fn()
    };
    const gate = deferred<PostMock>();
    state.postCreations.push({ deferred: gate, instance });
    return gate.promise;
  }
}));

vi.mock("../src/native-cpp/3d-hud.js", () => ({
  createNativeHud3D: async () => ({
    contextRestored() {},
    render() {},
    dispose() {}
  })
}));

vi.mock("../src/native-cpp/3d-particles.js", () => ({
  NativeParticles3D: class {
    count = 0;
    softDepthBytes = 0;
    softDepthPasses = 0;
    prepare() {}
    dispose() {}
  }
}));

import { createNativeRenderer3D } from "../src/native-cpp/renderer3d.js";

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 8; index += 1) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  state.envRestores.length = 0;
  state.envRestoreCalls = 0;
  state.postCreations.length = 0;
  state.postCounter = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function createRenderer() {
  const canvas = document.createElement("canvas");
  const assets = createNativeAssetBroker({ assets: [], fetchBytes: async () => new Uint8Array() });
  const onContextLost = vi.fn();
  const onContextRestored = vi.fn();
  const onError = vi.fn();
  const pendingRenderer = createNativeRenderer3D({
    canvas,
    assets,
    prepareModel: async () => { throw new Error("unexpected"); },
    onContextLost,
    onContextRestored,
    onError
  });
  await vi.waitFor(() => expect(state.postCreations).toHaveLength(1));
  const initialPost = state.postCreations.shift()!;
  initialPost.deferred.resolve(initialPost.instance);
  const renderer = await pendingRenderer;
  return { canvas, renderer, onContextLost, onContextRestored, onError, initialPost: initialPost.instance };
}

describe("NativeRenderer3D WebGL context restore races", () => {
  it("ignores a stale restore when webglcontextlost arrives during environment restoration", async () => {
    const { canvas, renderer, onContextLost, onContextRestored, onError } = await createRenderer();
    try {
      canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
      expect(renderer.stats.contextLost).toBe(true);
      expect(onContextLost).toHaveBeenCalledTimes(1);

      canvas.dispatchEvent(new Event("webglcontextrestored"));
      await vi.waitFor(() => expect(state.envRestores).toHaveLength(1));

      // Context is lost again while environment.contextRestored() is still pending.
      canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
      expect(onContextLost).toHaveBeenCalledTimes(2);

      state.envRestores[0]!.resolve();
      await flushMicrotasks();

      expect(renderer.stats.contextLost).toBe(true);
      expect(onContextRestored).not.toHaveBeenCalled();
      expect(state.postCreations).toHaveLength(0);
      expect(onError).not.toHaveBeenCalled();
    } finally {
      renderer.dispose();
    }
  });

  it("disposes rebuilt post-processing and stays lost if webglcontextlost arrives during post rebuild", async () => {
    const { canvas, renderer, onContextRestored, onError } = await createRenderer();
    try {
      canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
      canvas.dispatchEvent(new Event("webglcontextrestored"));
      await vi.waitFor(() => expect(state.envRestores).toHaveLength(1));
      state.envRestores[0]!.resolve();
      await vi.waitFor(() => expect(state.postCreations).toHaveLength(1));

      // Context is lost again while createNativePost3D() is pending.
      canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));

      const stalePost = state.postCreations[0]!;
      stalePost.deferred.resolve(stalePost.instance);
      await flushMicrotasks();

      expect(stalePost.instance.dispose).toHaveBeenCalledTimes(1);
      expect(renderer.stats.contextLost).toBe(true);
      expect(onContextRestored).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
    } finally {
      renderer.dispose();
    }
  });

  it("serializes concurrent webglcontextrestored events without leaking post-processing or duplicating callbacks", async () => {
    const { canvas, renderer, onContextRestored, onError } = await createRenderer();
    try {
      canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
      canvas.dispatchEvent(new Event("webglcontextrestored"));
      await vi.waitFor(() => expect(state.envRestores).toHaveLength(1));
      state.envRestores[0]!.resolve();
      await vi.waitFor(() => expect(state.postCreations).toHaveLength(1));

      // A second webglcontextrestored arrives before the first restore finishes.
      canvas.dispatchEvent(new Event("webglcontextrestored"));
      await flushMicrotasks();

      // The second restore must wait for the first to finish before touching environment.
      expect(state.envRestoreCalls).toBe(1);

      const firstPost = state.postCreations[0]!;
      firstPost.deferred.resolve(firstPost.instance);

      // The superseded first restore disposes its rebuilt post-processor and does not fire onContextRestored.
      await vi.waitFor(() => expect(state.envRestores).toHaveLength(2));
      expect(firstPost.instance.dispose).toHaveBeenCalledTimes(1);
      expect(onContextRestored).not.toHaveBeenCalled();

      state.envRestores[1]!.resolve();
      await vi.waitFor(() => expect(state.postCreations).toHaveLength(2));
      const secondPost = state.postCreations[1]!;
      secondPost.deferred.resolve(secondPost.instance);

      await vi.waitFor(() => expect(onContextRestored).toHaveBeenCalledTimes(1));
      expect(secondPost.instance.dispose).not.toHaveBeenCalled();
      expect(renderer.stats.contextLost).toBe(false);
      expect(onError).not.toHaveBeenCalled();
    } finally {
      renderer.dispose();
    }
  });
});
