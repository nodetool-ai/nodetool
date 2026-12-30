import { expect, vi } from "vitest";
import { DocumentConflictError } from "@nodetool-ai/document-client";
import type { CoreHost } from "@nodetool-ai/editor-kit/ports";
import { createEditingInstance } from "@nodetool-ai/editor-kit/liveSession";
import {
  buildModel3dSceneFromGltf,
  parseModel3D,
  serializeModel3D,
  setTransform,
  type Model3DFile
} from "@nodetool-ai/model3d";
import { Model3DSession } from "@nodetool-ai/model3d-editor/session";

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

export const initialModelBytes = serializeModel3D(source);
export const initialModelScene = buildModel3dSceneFromGltf(source.json);

export async function exerciseModel3DEditor(
  host: CoreHost,
  id: string,
  userId: string
) {
  const local = new Model3DSession(host, id, vi.fn());
  const remote = new Model3DSession(host, id, vi.fn());
  try {
    const [before] = await Promise.all([local.read(), remote.read()]);
    expect(before).toEqual(initialModelBytes);
    const next = parseModel3D(before);
    setTransform(next.json, "marker", { position: [1, 2, 3] });
    const edited = serializeModel3D(next);
    await remote.save(edited);
    await expect(local.save(edited)).rejects.toBeInstanceOf(
      DocumentConflictError
    );
    expect(await local.read()).toEqual(edited);
  } finally {
    local.dispose();
    remote.dispose();
  }
  const reopened = new Model3DSession(host, id, vi.fn());
  try {
    const saved = await reopened.read();
    const actual = parseModel3D(saved);
    expect(actual.bin).toEqual(source.bin);
    expect(actual.json.nodes?.[0]).toMatchObject({
      translation: [1, 2, 3],
      extras: { custom: true, nodetool_id: "marker" }
    });
    const ref = { kind: "model3d" as const, id, userId };
    const snapshot = await host.documents.getSnapshot(ref);
    expect(snapshot.document).toMatchObject({
      scene: {
        version: 1,
        objects: [{ id: "marker", position: [1, 2, 3], name: "Marker" }]
      }
    });
    await host.documents.undo({
      ...ref,
      expectedRevision: snapshot.revision,
      mutationId: createEditingInstance()
    });
    const original = new Uint8Array(
      await host.media.readBytes(`asset://${id}`)
    );
    expect(original).toEqual(initialModelBytes);
    return { saved, revision: snapshot.revision };
  } finally {
    reopened.dispose();
  }
}
