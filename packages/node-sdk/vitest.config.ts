import { defineConfig } from "vitest/config";
import { resolve } from "path";
export default defineConfig({
  resolve: {
    alias: {
      "@nodetool-ai/kernel": resolve(__dirname, "../kernel/src/index.ts"),
      "@nodetool-ai/protocol": resolve(__dirname, "../protocol/src"),
      "@nodetool-ai/config": resolve(__dirname, "../config/src/index.ts"),
      // Subpaths must precede the root alias — Vite alias matching is
      // prefix-based, so `@nodetool-ai/runtime` would otherwise rewrite
      // `@nodetool-ai/runtime/tracing` to `…/src/index.ts/tracing`.
      "@nodetool-ai/runtime/safe-url": resolve(
        __dirname,
        "../runtime/src/providers/safe-url.ts"
      ),
      "@nodetool-ai/runtime/tracing": resolve(
        __dirname,
        "../runtime/src/tracing-helpers.ts"
      ),
      "@nodetool-ai/runtime/context": resolve(
        __dirname,
        "../runtime/src/context.ts"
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
      "@nodetool-ai/runtime/speech-audio": resolve(
        __dirname,
        "../runtime/src/speech-audio.ts"
      ),
      "@nodetool-ai/runtime/ffmpeg-codecs": resolve(
        __dirname,
        "../runtime/src/ffmpeg-codecs.ts"
      ),
      "@nodetool-ai/runtime": resolve(__dirname, "../runtime/src/index.ts")
    }
  },
  test: {
    include: ["tests/**/*.test.ts"]
  }
});
