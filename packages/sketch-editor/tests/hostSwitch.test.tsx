// @vitest-environment jsdom
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { useLayoutEffect } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";

import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { useHost } from "@nodetool-ai/editor-kit/host";
import type { CoreHost } from "@nodetool-ai/editor-kit/ports";
import { ThemeRoot } from "@nodetool-ai/ui";
import { ThemeNodetool } from "@nodetool-ai/ui/themes";
import { SketchEditor } from "../src/SketchEditor.js";
import type { SketchPayload } from "../src/attachSketch.js";
import { createDefaultDocument } from "../src/components/types/index.js";
import {
  createSketchInstance, useSketchInstance, useSketchStore, type SketchInstance
} from "../src/stores/SketchInstance.js";
import { stub } from "./doubles.js";

const commits: { host: CoreHost; instance: SketchInstance; layer: string }[] = [];

// Keep the real editor root, hosts and WASM sessions. Observe every commit,
// including the one before a passive effect has a chance to hide a stale canvas.
vi.mock("../src/components/SketchEditor.js", () => ({
  default: function Probe() {
    const host = useHost();
    const instance = useSketchInstance();
    const layer = useSketchStore((state) => state.document.layers[0].name);
    useLayoutEffect(() => {
      commits.push({ host, instance, layer });
    });
    return <output>{layer}</output>;
  }
}));

const id = "1".repeat(32);
const hosts: ReturnType<typeof createMemoryHost>[] = [];

beforeAll(async () => {
  const manifest = createRequire(resolve("package.json")).resolve("@nodetool-ai/document-cores-wasm/package.json");
  const bytes = await readFile(join(dirname(manifest), "wasm", "extras.wasm"));
  vi.stubGlobal("fetch", async (url: URL) => {
    if (!url.pathname.endsWith("/extras.wasm")) {
      throw new Error("Unexpected request " + String(url));
    }
    return new Response(bytes);
  });
});
afterAll(() => vi.unstubAllGlobals());

function makeHost(name: string, readOnly = false) {
  const sketch = createDefaultDocument(8, 8);
  sketch.layers[0].name = name;
  const host = createMemoryHost({
    readOnly, documents: [{ id, kind: "image_document", document: { sketch, layerBindings: [] } }]
  });
  hosts.push(host);
  return host;
}

function view(host: CoreHost, name: string, instance?: SketchInstance, onSaved = vi.fn()) {
  return (
    <ThemeRoot theme={ThemeNodetool}>
      <SketchEditor host={host} documentId={id} instance={instance}
        attachment={{ name, updatedAt: name + "-timestamp", onSaved }} />
    </ThemeRoot>
  );
}

async function savedLayer(host: ReturnType<typeof createMemoryHost>) {
  const { document } = await host.documents.getSnapshot<SketchPayload>({
    kind: "image_document", id, userId: host.userId
  });
  return document.sketch.layers[0];
}

afterEach(() => {
  cleanup();
  for (const host of hosts.splice(0)) { host.dispose(); }
  commits.length = 0;
});

it.each(["owned", "supplied", "dropped"] as const)(
  "never renders the previous host's layer when changing to read-only (%s instance)",
  async (mode) => {
    const a = makeHost("private");
    const b = makeHost("public", true);
    const supplied = mode === "owned" ? undefined : createSketchInstance();
    const { rerender } = render(view(a, "first", supplied));
    await waitFor(() => {
      expect(a.errors).toEqual([]);
      expect(screen.getByText("private")).toBeTruthy();
    });
    const first = commits[0].instance;
    first.editor.getState().selectAll();
    await first.live!.flush();
    const upload = vi.spyOn(b.media, "upload");
    rerender(view(b, "second", mode === "supplied" ? supplied : undefined));
    await screen.findByText("public");
    const second = commits.at(-1)!.instance;
    expect(commits.filter(({ host }) => host === b).map(({ layer }) => layer)).toEqual(["public"]);
    expect(second === first).toBe(mode === "supplied");
    expect(second.session.getState()).toMatchObject({ name: "second", baseUpdatedAt: "second-timestamp" });
    expect(second.editor.getState().selection).toBeNull();
    expect(second.editor.getState().history[0].selection).toBeNull();
    expect(second.unsavedEdits.current).toBe(false);
    await second.live!.flush();
    expect(upload).not.toHaveBeenCalled();
  }
);

it.each(["reused", "replaced"] as const)(
  "finishes the old host's dirty save with its own callback for a %s instance",
  async (mode) => {
    const a = makeHost("private");
    const b = makeHost("public");
    const first = createSketchInstance();
    const second = mode === "reused" ? first : createSketchInstance();
    const oldSaved = vi.fn();
    const newSaved = vi.fn();
    const { rerender } = render(view(a, "first", first, oldSaved));
    await screen.findByText("private");
    const layer = first.editor.getState().document.layers[0].id;
    act(() => first.editor.getState().renameLayer(layer, "private draft"));
    rerender(view(b, "second", second, newSaved));
    await screen.findByText("public");
    await waitFor(() => expect(oldSaved).toHaveBeenCalledOnce());
    expect(oldSaved.mock.calls[0][0].sketch.layers[0].name).toBe("private draft");
    expect(newSaved).not.toHaveBeenCalled();
    expect((await savedLayer(a)).name).toBe("private draft");
    expect((await savedLayer(b)).name).toBe("public");
    expect(second.editor.getState().document.layers[0].name).toBe("public");
    expect(a.errors).toEqual([]);
    expect(b.errors).toEqual([]);
  }
);

it("keeps a pending bitmap upload with its original project when the host changes in place", async () => {
  const a = makeHost("private");
  const b = makeHost("public", true);
  const host = { ...a, projectId: "first" };
  const instance = createSketchInstance();
  const gate = Promise.withResolvers<void>();
  const assetId = "3".repeat(32);
  const upload = vi.spyOn(a.media, "upload").mockImplementation(async () => {
    await gate.promise;
    return stub<Awaited<ReturnType<typeof a.media.upload>>>({ id: assetId });
  });
  const publicUpload = vi.spyOn(b.media, "upload").mockRejectedValue(new Error("Wrong project"));
  const { rerender } = render(view(host, "first", instance));
  await screen.findByText("private");
  const layer = instance.editor.getState().document.layers[0].id;
  act(() => instance.editor.getState().updateLayerData(layer, "data:image/png;base64,AAAA"));
  Object.assign(host, b, { projectId: "second" });
  rerender(view(host, "second", instance));
  try {
    await waitFor(() => expect(upload).toHaveBeenCalledOnce());
    expect(screen.queryByText("private")).toBeNull();
    expect(screen.queryByText("public")).toBeNull();
  } finally {
    gate.resolve();
  }
  await screen.findByText("public");
  expect(publicUpload).not.toHaveBeenCalled();
  expect((await savedLayer(a)).imageReference?.uri).toBe("asset://" + assetId);
  expect((await savedLayer(b)).imageReference).toBeFalsy();
  expect(instance.unsavedEdits.current).toBe(false);
});
