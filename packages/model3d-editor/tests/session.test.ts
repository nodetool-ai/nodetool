import { describe, expect, it, vi } from "vitest";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { DocumentConflictError } from "@nodetool-ai/document-client";
import { createEditingInstance } from "@nodetool-ai/editor-kit/liveSession";
import {
  buildModel3dSceneFromGltf,
  parseModel3D,
  serializeModel3D,
  setTransform,
  type Model3DFile
} from "@nodetool-ai/model3d";
import { Model3DSession } from "../src/session.js";

const id = "6789".repeat(8);
const source: Model3DFile = {
  format: "glb",
  json: {
    asset: { version: "2.0" },
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: "Marker", extras: { nodetool_id: "marker", custom: true } }
    ],
    buffers: [{ byteLength: 4 }]
  },
  bin: new Uint8Array([0x00, 0xff, 0x33, 0x88])
};
const fileBytes = serializeModel3D(source);
const document = { id, scene: buildModel3dSceneFromGltf(source.json) };
const setup = () =>
  createMemoryHost({
    documents: [{ id, kind: "model3d", document, fileBytes }]
  });

describe("Model3DSession", () => {
  it("opens a self-contained glTF with embedded data", async () => {
    const bytes = serializeModel3D({
      format: "gltf",
      json: {
        ...source.json,
        buffers: [
          {
            byteLength: 4,
            uri: "data:application/octet-stream;base64,AP8ziA=="
          }
        ]
      },
      bin: null
    });
    const host = createMemoryHost({
      documents: [{ id, kind: "model3d", document, fileBytes: bytes }]
    });
    const session = new Model3DSession(host, id, vi.fn());
    try {
      expect(await session.read()).toEqual(bytes);
    } finally {
      session.dispose();
      host.dispose();
    }
  });

  it.each([
    { buffers: [{ byteLength: 4, uri: "mesh.bin" }] },
    { images: [{ uri: "texture.png" }] }
  ])(
    "returns unsupported sidecar files to the host viewer without changing them",
    async (sidecars) => {
      const bytes = serializeModel3D({
        format: "gltf",
        json: { ...source.json, buffers: [], ...sidecars },
        bin: null
      });
      const host = createMemoryHost({
        documents: [{ id, kind: "model3d", document, fileBytes: bytes }]
      });
      const session = new Model3DSession(host, id, vi.fn());
      try {
        await expect(session.read()).rejects.toThrow("external files");
        const current = new Uint8Array(
          await host.media.readBytes(`asset://${id}`)
        );
        expect(current).toEqual(bytes);
      } finally {
        session.dispose();
        host.dispose();
      }
    }
  );

  it("keeps the binary chunk on transform, competing saves, reopen and undo", async () => {
    const host = setup();
    const changed = vi.fn();
    const local = new Model3DSession(host, id, changed);
    const remote = new Model3DSession(host, id, vi.fn());
    const [before] = await Promise.all([local.read(), remote.read()]);
    expect(before).toEqual(fileBytes);
    const next = parseModel3D(before);
    setTransform(next.json, "marker", { position: [1, 2, 3] });
    const edited = serializeModel3D(next);
    await remote.save(edited);
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    await expect(local.save(before)).rejects.toBeInstanceOf(
      DocumentConflictError
    );
    expect(await local.read()).toEqual(edited);
    local.dispose();
    remote.dispose();
    const reopened = new Model3DSession(host, id, vi.fn());
    const actual = parseModel3D(await reopened.read());
    expect(actual.bin).toEqual(source.bin);
    expect(actual.json.nodes?.[0]).toMatchObject({
      translation: [1, 2, 3],
      extras: { custom: true, nodetool_id: "marker" }
    });
    await host.documents.undo({
      kind: "model3d",
      id,
      userId: host.userId,
      expectedRevision: 1,
      mutationId: createEditingInstance()
    });
    await vi.waitFor(async () => expect(await reopened.read()).toEqual(before));
    reopened.dispose();
    host.dispose();
  });

  it("refuses a lossy export and never accepts a malformed model", async () => {
    const host = setup();
    const session = new Model3DSession(host, id, vi.fn());
    await session.read();
    await expect(session.save(new Uint8Array())).rejects.toThrow();
    await expect(
      session.save(serializeModel3D({ ...source, bin: null }))
    ).rejects.toThrow();
    expect(await session.read()).toEqual(fileBytes);
    session.dispose();
    host.dispose();
  });
});
