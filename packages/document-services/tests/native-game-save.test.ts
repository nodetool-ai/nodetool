import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createNodeClient } from "@nodetool-ai/service-module";
import { Game, initTestDb, ModelObserver } from "@nodetool-ai/models";
import { nativeGameDocument, type NativeGameDocument } from "@nodetool-ai/protocol/native-game";
import { documents } from "../src/module.js";
import type { SaveHost } from "../src/save.js";
import { DocumentSaveRefusal } from "../src/save-rules.js";

const ID = "0123456789abcdef0123456789abcdef";
const files = new Map<string, string>();
const workspace = {
  async readText(path: string) { return files.get(path) ?? null; },
  async write(path: string, data: string) { files.set(path, data); }
};
const host: SaveHost = { nativeGameWorkspace: async () => workspace };
const client = () => createNodeClient(documents, host);

function document(revision: number, title: string): NativeGameDocument {
  return nativeGameDocument.parse({ schemaVersion: 4, engine: "native-cpp-1", dimension: "3d", id: ID,
    revision, title, initialSceneId: "scene", scenes: [{ id: "scene" }] });
}

async function save(revision: number, base: string, mutation: string, title: string) {
  return client().save({ kind: "nativegame", id: ID, baseUpdatedAt: base, mutationId: mutation.repeat(32),
    document: document(revision, title) } as never, { userId: "owner" });
}

beforeEach(async () => {
  initTestDb();
  files.clear();
  const source = JSON.stringify(document(0, "Start"));
  const digest = createHash("sha256").update(source).digest("hex");
  files.set(`games/${ID}/native/${digest}.json`, source);
  await Game.insertNew({ id: ID, userId: "owner", projectId: "project", workspaceId: "workspace", name: "Start", revision: "0", draftVersionId: digest });
});
afterEach(() => { ModelObserver.clear(); });

describe("native game saves through documents.save", () => {
  it("maps the integer revision to updatedAt and replays a lost acknowledgement", async () => {
    const first = await save(1, "0", "a", "First") as { updatedAt: string; replayed: boolean; document: NativeGameDocument };
    expect(first).toMatchObject({ updatedAt: "1", schemaVersion: 0, projectId: "project", replayed: false });
    expect(first.document.title).toBe("First");

    const again = await save(1, "0", "a", "First");
    expect(again).toMatchObject({ updatedAt: "1", replayed: true });

    const second = await save(2, "1", "b", "Second");
    expect(second).toMatchObject({ updatedAt: "2", replayed: false });

    const late = await save(1, "0", "a", "First") as { updatedAt: string; replayed: boolean; document: NativeGameDocument };
    expect(late).toMatchObject({ updatedAt: "1", replayed: true });
    expect(late.document.title).toBe("Second");

    const stale = await save(2, "1", "c", "Stale").catch((error: unknown) => error);
    expect(stale).toBeInstanceOf(DocumentSaveRefusal);
    expect(stale).toMatchObject({ status: 409, currentUpdatedAt: "2" });
  });

  it("refuses a candidate that does not advance the revision and a game of another user", async () => {
    const flat = await save(0, "0", "d", "Flat").catch((error: unknown) => error);
    expect(flat).toMatchObject({ status: 400 });
    const foreign = await client().save({ kind: "nativegame", id: ID, baseUpdatedAt: "0", mutationId: "e".repeat(32),
      document: document(1, "Foreign") } as never, { userId: "other" }).catch((error: unknown) => error);
    expect(foreign).toMatchObject({ status: 404 });
  });
});
