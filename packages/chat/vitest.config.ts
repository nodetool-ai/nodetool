import { defineConfig } from "vitest/config";
import { resolve } from "path";

export default defineConfig({
  resolve: {
    // Vite's alias map is prefix-based, so a subpath entry must come before
    // the bare package name — otherwise `@nodetool-ai/agents/js-sandbox` gets
    // rewritten to `../agents/src/index.ts/js-sandbox` and fails to resolve.
    alias: [
      {
        find: "@nodetool-ai/agents/js-sandbox",
        replacement: resolve(__dirname, "../agents/src/js-sandbox.ts")
      },
      {
        find: "@nodetool-ai/agents/chat-loop",
        replacement: resolve(__dirname, "../agents/src/chat-loop.ts")
      },
      {
        find: "@nodetool-ai/agents/guest",
        replacement: resolve(__dirname, "../agents/src/guest.ts")
      },
      {
        find: /^@nodetool-ai\/agents$/,
        replacement: resolve(__dirname, "../agents/src/index.ts")
      },
      {
        find: /^@nodetool-ai\/protocol$/,
        replacement: resolve(__dirname, "../protocol/src/index.ts")
      },
      {
        find: /^@nodetool-ai\/config$/,
        replacement: resolve(__dirname, "../config/src/index.ts")
      },
      {
        find: "@nodetool-ai/runtime/chat",
        replacement: resolve(__dirname, "../runtime/src/chat.ts")
      },
      {
        find: "@nodetool-ai/runtime/providers",
        replacement: resolve(__dirname, "../runtime/src/providers.ts")
      },
      {
        find: "@nodetool-ai/runtime/safe-url",
        replacement: resolve(__dirname, "../runtime/src/providers/safe-url.ts")
      },
      {
        find: "@nodetool-ai/runtime/tracing",
        replacement: resolve(__dirname, "../runtime/src/tracing-helpers.ts")
      },
      {
        find: "@nodetool-ai/runtime/context",
        replacement: resolve(__dirname, "../runtime/src/context.ts")
      },
      {
        find: "@nodetool-ai/runtime/entities",
        replacement: resolve(__dirname, "../runtime/src/entities.ts")
      },
      {
        find: "@nodetool-ai/runtime/media-ref-bytes",
        replacement: resolve(__dirname, "../runtime/src/media-ref-bytes.ts")
      },
      {
        find: "@nodetool-ai/runtime/prompt-asset-refs",
        replacement: resolve(__dirname, "../runtime/src/prompt-asset-refs.ts")
      },
      {
        find: "@nodetool-ai/runtime/media/testing",
        replacement: resolve(__dirname, "../runtime/src/media/testing.ts")
      },
      {
        find: "@nodetool-ai/runtime/media",
        replacement: resolve(__dirname, "../runtime/src/media/index.ts")
      },
      {
        find: /^@nodetool-ai\/runtime$/,
        replacement: resolve(__dirname, "../runtime/src/index.ts")
      }
    ]
  },
  test: {
    include: ["tests/**/*.test.ts"]
  }
});
