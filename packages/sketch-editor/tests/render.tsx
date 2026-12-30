import type { ReactNode } from "react";
import { render as renderReact, renderHook as renderReactHook, type RenderOptions, type RenderHookOptions } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { EditorHostProvider } from "@nodetool-ai/editor-kit/host";
import { EditorLocaleProvider } from "@nodetool-ai/editor-kit/locale";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { afterAll } from "vitest";

import { SketchProvider, testSketch } from "./instance.js";
import { sketchLocale } from "../src/i18n.js";

export * from "@testing-library/react";

export const host = createMemoryHost();
afterAll(() => host.dispose());
if (typeof ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

function wrapper({ children }: { children: ReactNode }) {
  return (
    <EditorHostProvider host={host}>
      <EditorLocaleProvider {...sketchLocale}>
        <SketchProvider instance={testSketch}>{children}</SketchProvider>
      </EditorLocaleProvider>
    </EditorHostProvider>
  );
}

export function render(children: ReactNode, options?: RenderOptions) {
  return renderReact(children, { wrapper, ...options });
}

export function renderHook<Result, Props>(hook: (props: Props) => Result, options?: RenderHookOptions<Props>) {
  const Inner = options?.wrapper;
  return renderReactHook(hook, {
    ...options,
    wrapper: Inner ? ({ children }) => wrapper({ children: <Inner>{children}</Inner> }) : wrapper
  });
}
