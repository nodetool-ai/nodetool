// @vitest-environment jsdom
import { useLayoutEffect } from "react";
import { render, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { useHost } from "@nodetool-ai/editor-kit/host";
import { ThemeNodetool, ThemeRoot } from "@nodetool-ai/ui";
import type { Model3DEditorProps as CanvasProps } from "../src/Model3DEditor.js";
import { Model3DEditor } from "../src/surface.js";

const read = vi.fn<() => Promise<Uint8Array>>();
const committed = vi.fn();

vi.mock("../src/session.js", () => ({
  Model3DSession: class {
    read = read;
    dispose = vi.fn();
  }
}));

// Observe the first commit, before the surface's passive effect loads the next file.
vi.mock("../src/Model3DEditor.js", () => ({
  default: function Canvas({ sourceBytes }: CanvasProps) {
    const host = useHost();
    useLayoutEffect(() => {
      committed(host, sourceBytes);
    }, [host, sourceBytes]);
    return null;
  }
}));

it("never displays a prior host's model under another host with the same asset ID", async () => {
  const first = createMemoryHost();
  const second = createMemoryHost();
  const a = Uint8Array.of(1);
  const b = Uint8Array.of(2);
  read.mockResolvedValueOnce(a).mockResolvedValueOnce(b);
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = vi
        .fn()
        .mockReturnValueOnce("blob:a")
        .mockReturnValueOnce("blob:b");
      static revokeObjectURL = vi.fn();
    }
  );
  const page = (host: typeof first) => (
    <ThemeRoot theme={ThemeNodetool}>
      <Model3DEditor documentId="model" host={host} />
    </ThemeRoot>
  );
  const view = render(page(first));
  try {
    await waitFor(() => expect(committed).toHaveBeenCalledWith(first, a));
    view.rerender(page(second));
    await waitFor(() => expect(committed).toHaveBeenCalledWith(second, b));
    expect(committed).not.toHaveBeenCalledWith(second, a);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:a");
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
    first.dispose();
    second.dispose();
  }
});
