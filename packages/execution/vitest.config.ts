import { defineConfig } from "vitest/config";
import { resolve } from "path";

export default defineConfig({
  resolve: {
    alias: {
      "@nodetool-ai/node-catalog": resolve(__dirname, "../node-catalog/src/index.ts"),
      "@nodetool-ai/protocol": resolve(__dirname, "../protocol/src"),
      "@nodetool-ai/kernel": resolve(__dirname, "../kernel/src/index.ts"),
      // Subpaths before the root alias (Vite alias is prefix-based).
      "@nodetool-ai/runtime/safe-url": resolve(
        __dirname,
        "../runtime/src/providers/safe-url.ts"
      ),
      "@nodetool-ai/runtime/tracing": resolve(
        __dirname,
        "../runtime/src/tracing-helpers.ts"
      ),
      "@nodetool-ai/runtime/chat": resolve(__dirname, "../runtime/src/chat.ts"),
      "@nodetool-ai/runtime/trim-video-window": resolve(
        __dirname,
        "../runtime/src/trim-video-window.ts"
      ),
      "@nodetool-ai/runtime/speech-audio": resolve(
        __dirname,
        "../runtime/src/speech-audio.ts"
      ),
      "@nodetool-ai/runtime/ffmpeg-codecs": resolve(
        __dirname,
        "../runtime/src/ffmpeg-codecs.ts"
      ),
      "@nodetool-ai/runtime/context": resolve(
        __dirname,
        "../runtime/src/context.ts"
      ),
      "@nodetool-ai/runtime/entities": resolve(
        __dirname,
        "../runtime/src/entities.ts"
      ),
      "@nodetool-ai/runtime/media-ref-bytes": resolve(
        __dirname,
        "../runtime/src/media-ref-bytes.ts"
      ),
      "@nodetool-ai/runtime/prompt-asset-refs": resolve(
        __dirname,
        "../runtime/src/prompt-asset-refs.ts"
      ),
      "@nodetool-ai/runtime/provider-transport": resolve(
        __dirname,
        "../runtime/src/providers/provider-transport.ts"
      ),
      "@nodetool-ai/runtime/provider-registry": resolve(
        __dirname,
        "../runtime/src/providers/builtin-registry.ts"
      ),
      "@nodetool-ai/runtime/generation": resolve(
        __dirname,
        "../runtime/src/generation.ts"
      ),
      "@nodetool-ai/runtime/cost-calculator": resolve(
        __dirname,
        "../runtime/src/providers/cost-calculator.ts"
      ),
      "@nodetool-ai/runtime/media/testing": resolve(
        __dirname,
        "../runtime/src/media/testing.ts"
      ),
      "@nodetool-ai/runtime/media": resolve(__dirname, "../runtime/src/media/index.ts"),
      "@nodetool-ai/runtime": resolve(__dirname, "../runtime/src/index.ts"),
      "@nodetool-ai/node-sdk/cost-estimate": resolve(
        __dirname,
        "../node-sdk/src/cost-estimate.ts"
      ),
      "@nodetool-ai/node-sdk/pricing-params": resolve(
        __dirname,
        "../node-sdk/src/pricing-params.ts"
      ),
      "@nodetool-ai/node-sdk/code-body": resolve(
        __dirname,
        "../node-sdk/src/code-body.ts"
      ),
      "@nodetool-ai/node-sdk/code-analysis": resolve(
        __dirname,
        "../node-sdk/src/code-analysis.ts"
      ),
      "@nodetool-ai/node-sdk": resolve(__dirname, "../node-sdk/src/index.ts"),
      // Subpaths before the root (Vite alias is prefix-based).
      "@nodetool-ai/config/paths": resolve(__dirname, "../config/src/paths.ts"),
      "@nodetool-ai/config/writer-lock": resolve(
        __dirname,
        "../config/src/writer-lock.ts"
      ),
      "@nodetool-ai/config": resolve(__dirname, "../config/src/index.ts"),
      // Dependency-free source, so the app-debug tests exercise the real
      // runtime core rather than a build of it.
      "@nodetool-ai/app-runtime": resolve(
        __dirname,
        "../app-runtime/src/index.ts"
      ),
      // Same reason: the timeline validator should check the assembly code as
      // written, not a build of it. `/scene` is the GPU-free render surface,
      // and must be aliased before the root (Vite alias is prefix-based).
      "@nodetool-ai/timeline/scene": resolve(
        __dirname,
        "../timeline/src/scene.ts"
      ),
      "@nodetool-ai/timeline/dependencyHash.js": resolve(
        __dirname,
        "../timeline/src/dependencyHash.ts"
      ),
      // The craft-score reference band loads the shipped examples through
      // this subpath, same as the product. Alias before the root (Vite alias
      // is prefix-based).
      "@nodetool-ai/timeline/examples/node": resolve(
        __dirname,
        "../timeline/src/examples/node.ts"
      ),
      "@nodetool-ai/timeline/music/process": resolve(
        __dirname,
        "../timeline/src/music/process.ts"
      ),
      "@nodetool-ai/timeline/ops": resolve(
        __dirname,
        "../timeline/src/ops/index.ts"
      ),
      "@nodetool-ai/timeline/generative": resolve(
        __dirname,
        "../timeline/src/generative.ts"
      ),
      "@nodetool-ai/timeline": resolve(__dirname, "../timeline/src/index.ts")
    }
  },
  test: {
    root: resolve(__dirname),
    include: ["tests/**/*.test.ts"],
    testTimeout: 30000
  }
});
