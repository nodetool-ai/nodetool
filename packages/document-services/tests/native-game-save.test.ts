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
    // The replay answers the candidate it committed, not the newer stored
    // document, so a stale editor keeps base 1 and its next save conflicts.
    expect(late).toMatchObject({ updatedAt: "1", replayed: true });
    expect(late.document).toEqual(document(1, "First"));

    // The same mutation id with another candidate is not a replay of it.
    const reused = await save(1, "0", "a", "Other").catch((error: unknown) => error);
    expect(reused).toBeInstanceOf(DocumentSaveRefusal);
    expect(reused).toMatchObject({ status: 409, currentUpdatedAt: "2" });

    const stale = await save(2, "1", "c", "Stale").catch((error: unknown) => error);
    expect(stale).toBeInstanceOf(DocumentSaveRefusal);
    expect(stale).toMatchObject({ status: 409, currentUpdatedAt: "2" });
  });

  it("refuses a reused mutation id whose candidate only a refused save wrote", async () => {
    await save(1, "0", "a", "First");
    // A save that lost the compare-and-set leaves its source behind as an
    // orphan, because the source is written before the transaction.
    const orphan = document(1, "Other");
    const source = JSON.stringify(orphan);
    files.set(`games/${ID}/native/${createHash("sha256").update(source).digest("hex")}.json`, source);

    const reused = await save(1, "0", "a", "Other").catch((error: unknown) => error);
    expect(reused).toBeInstanceOf(DocumentSaveRefusal);
    expect(reused).toMatchObject({ status: 409, currentUpdatedAt: "1" });
  });

  it("accepts the full id and a unique 12-character prefix, and refuses an ambiguous prefix", async () => {
    const full = await save(1, "0", "1", "Full");
    expect(full).toMatchObject({ updatedAt: "1", replayed: false });
    const prefixed = await client().save({ kind: "nativegame", id: ID.slice(0, 12), baseUpdatedAt: "1",
      mutationId: "2".repeat(32), document: document(2, "Prefix") } as never, { userId: "owner" });
    expect(prefixed).toMatchObject({ updatedAt: "2", replayed: false });

    // A second game whose id starts with the same 12 characters.
    const twin = `${ID.slice(0, 12)}${"f".repeat(20)}`;
    await Game.insertNew({ id: twin, userId: "owner", projectId: "project", workspaceId: "workspace", name: "Twin", revision: "0", draftVersionId: "initial" });
    const ambiguous = await client().save({ kind: "nativegame", id: ID.slice(0, 12), baseUpdatedAt: "2",
      mutationId: "3".repeat(32), document: document(3, "Ambiguous") } as never, { userId: "owner" }).catch((error: unknown) => error);
    expect(ambiguous).toBeInstanceOf(DocumentSaveRefusal);
    expect(ambiguous).toMatchObject({ status: 400 });
    expect(String((ambiguous as Error).message)).toContain("ambiguous");
  });

  it("refuses a candidate that does not advance the revision and a game of another user", async () => {
    const flat = await save(0, "0", "d", "Flat").catch((error: unknown) => error);
    expect(flat).toMatchObject({ status: 400 });
    const foreign = await client().save({ kind: "nativegame", id: ID, baseUpdatedAt: "0", mutationId: "e".repeat(32),
      document: document(1, "Foreign") } as never, { userId: "other" }).catch((error: unknown) => error);
    expect(foreign).toMatchObject({ status: 404 });
  });
});
