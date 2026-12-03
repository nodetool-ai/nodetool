/**
 * The parts a document save is built from: the stored save results, held
 * effects and savepoints, on SQLite and on PostgreSQL through PGlite.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEmptyDocument } from "@nodetool-ai/app-runtime";
import { emptyJsScriptDocument } from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import { Application } from "../src/application.js";
import { ModelChangeEvent, ModelObserver } from "../src/base-model.js";
import { lockDocumentRow } from "../src/committed-document.js";
import { closeDb, initTestDb, withHeldEffects, withSavepoint, withTransaction } from "../src/db.js";
import {
  DOCUMENT_MUTATION_LIMIT,
  DOCUMENT_MUTATION_MAX_AGE_MS,
  DocumentMutations
} from "../src/document-mutations.js";
import { ImageDocument } from "../src/image-document.js";
import { JsScript } from "../src/js-script.js";
import { Script, emptyScriptDocument } from "../src/script.js";
import { Storyboard, emptyStoryboardDocument } from "../src/storyboard.js";
import { TimelineSequence, setTimelineFileSync } from "../src/timeline-sequence.js";
import { TimelineSequenceVersion } from "../src/timeline-sequence-version.js";
import { Workflow } from "../src/workflow.js";
import { initPgliteTestDb } from "./helpers/pglite-test-db.js";

const DIALECTS: [string, () => Promise<void>][] = [
  ["sqlite", async () => void initTestDb()],
  ["postgres", initPgliteTestDb]
];

const RESULT = {
  updatedAt: "2026-12-02T10:00:00.000Z",
  schemaVersion: 2,
  stripped: ["clips[].unknown"],
  leftFile: null
};
const NOW = new Date("2026-12-02T12:00:00.000Z");

function mutationId(index: number): string {
  return index.toString(16).padStart(32, "0");
}

function makeTimeline(): Promise<TimelineSequence> {
  return TimelineSequence.create<TimelineSequence>({
    user_id: "u1",
    project_id: "default",
    name: "Fox"
  });
}

const row = (id: string) => ({ id, user_id: "u1", project_id: "default", name: "Fox" });

/** How each kind is made under an id and removed, as `removeDocument` does. */
const MAKE = {
  workflow: {
    make: (id: string) => Workflow.create({ ...row(id), graph: { nodes: [], edges: [] } }),
    remove: (id: string) => Workflow.deleteOwned("u1", id)
  },
  timeline: {
    make: (id: string) => TimelineSequence.create(row(id)),
    remove: (id: string) => TimelineSequence.deleteOwned("u1", id)
  },
  storyboard: {
    make: (id: string) =>
      Storyboard.create({ ...row(id), document: JSON.stringify(emptyStoryboardDocument()) }),
    remove: (id: string) => Storyboard.deleteOwned("u1", id)
  },
  script: {
    make: (id: string) =>
      Script.create({ ...row(id), document: JSON.stringify(emptyScriptDocument()) }),
    remove: (id: string) => Script.deleteOwned("u1", id)
  },
  sketch: {
    make: (id: string) => ImageDocument.create({ ...row(id), document: JSON.stringify({ sketch: {}, layerBindings: [] }) }),
    remove: (id: string) => ImageDocument.deleteOwned("u1", id)
  },
  application: {
    make: (id: string) => Application.create({ ...row(id), document: JSON.stringify(createEmptyDocument("Fox")) }),
    remove: async (id: string) => (await Application.findById(id))?.delete()
  },
  jsscript: {
    make: (id: string) => JsScript.create({ ...row(id), document: JSON.stringify(emptyJsScriptDocument()) }),
    remove: (id: string) => JsScript.deleteOwned("u1", id)
  }
};

describe.each(DIALECTS)("document saves on %s", { timeout: 30_000 }, (_name, init) => {
  beforeEach(init);
  afterEach(async () => {
    ModelObserver.clear();
    setTimelineFileSync(null);
    await closeDb();
  });

  it("finds a result by kind, document and mutation", async () => {
    await DocumentMutations.record("timeline", "d1", mutationId(1), RESULT, NOW);
    expect(await DocumentMutations.find("timeline", "d1", mutationId(1))).toEqual(RESULT);
    expect(await DocumentMutations.find("sketch", "d1", mutationId(1))).toBeNull();
    expect(await DocumentMutations.find("timeline", "d2", mutationId(1))).toBeNull();
    expect(await DocumentMutations.find("timeline", "d1", mutationId(2))).toBeNull();
  });

  it("refuses a second result for one mutation", async () => {
    await DocumentMutations.record("timeline", "d1", mutationId(1), RESULT, NOW);
    await expect(
      DocumentMutations.record("timeline", "d1", mutationId(1), RESULT, NOW)
    ).rejects.toThrow();
  });

  it("keeps the newest results of a document, and none past the age limit", async () => {
    for (let i = 0; i <= DOCUMENT_MUTATION_LIMIT; i += 1) {
      await DocumentMutations.record(
        "timeline",
        "d1",
        mutationId(i),
        RESULT,
        new Date(NOW.getTime() - 1000 * (DOCUMENT_MUTATION_LIMIT - i))
      );
    }
    const old = new Date(NOW.getTime() - DOCUMENT_MUTATION_MAX_AGE_MS - 1);
    await DocumentMutations.record("sketch", "d2", mutationId(0), RESULT, old);
    await DocumentMutations.prune("timeline", "d1", NOW);

    expect(await DocumentMutations.find("timeline", "d1", mutationId(0))).toBeNull();
    for (let i = 1; i <= DOCUMENT_MUTATION_LIMIT; i += 1) {
      expect(await DocumentMutations.find("timeline", "d1", mutationId(i))).toEqual(RESULT);
    }
    expect(await DocumentMutations.find("sketch", "d2", mutationId(0))).toBeNull();
  });

  it.each(Object.keys(MAKE) as (keyof typeof MAKE)[])(
    "drops the results of a removed %s, so a recreated one has none",
    async (kind) => {
      const { make, remove } = MAKE[kind];
      await make("d1");
      await DocumentMutations.record(kind, "d1", mutationId(1), RESULT, NOW);
      await DocumentMutations.record(kind, "d2", mutationId(1), RESULT, NOW);
      await remove("d1");
      await make("d1");
      expect(await DocumentMutations.find(kind, "d1", mutationId(1))).toBeNull();
      expect(await DocumentMutations.find(kind, "d2", mutationId(1))).toEqual(RESULT);
    }
  );

  it("writes no file and sends no notification inside held effects", async () => {
    const row = await makeTimeline();
    const synced: string[] = [];
    setTimelineFileSync({
      saved: async (saved) => {
        synced.push(saved.name);
      },
      deleted: async () => {}
    });
    const seen: string[] = [];
    ModelObserver.subscribe((instance, event) => {
      seen.push(`${event} ${String(instance.partitionValue())}`);
    });

    const { result, held } = await withHeldEffects(async () => {
      await lockDocumentRow("timeline", row.id);
      return TimelineSequence.updateFieldsIfUnchanged(row.id, row.updated_at, { name: "Hare" });
    });

    expect(result?.name).toBe("Hare");
    expect(synced).toEqual([]);
    expect(seen).toEqual([]);
    expect(held.map(({ instance, event }) => [instance.partitionValue(), event])).toEqual([
      [row.id, ModelChangeEvent.UPDATED]
    ]);
    expect((await TimelineSequence.findById(row.id))?.name).toBe("Hare");
  });

  it("holds effects only in a transaction of its own", async () => {
    await expect(
      withTransaction(() => withHeldEffects(async () => undefined))
    ).rejects.toThrow("inside a transaction");
    await expect(withSavepoint(async () => undefined)).rejects.toThrow("needs a transaction");
  });

  it("rolls back a savepoint and goes on with the transaction", async () => {
    const { held } = await withHeldEffects(async () => {
      await DocumentMutations.record("timeline", "d1", mutationId(1), RESULT, NOW);
      await expect(
        withSavepoint(async () => {
          await makeTimeline();
          await DocumentMutations.record("timeline", "d1", mutationId(2), RESULT, NOW);
          // A constraint failure aborts a PostgreSQL transaction.
          await DocumentMutations.record("timeline", "d1", mutationId(1), RESULT, NOW);
        })
      ).rejects.toThrow();
      await DocumentMutations.record("timeline", "d1", mutationId(3), RESULT, NOW);
    });
    expect(held).toEqual([]);
    expect(await DocumentMutations.find("timeline", "d1", mutationId(1))).toEqual(RESULT);
    expect(await DocumentMutations.find("timeline", "d1", mutationId(2))).toBeNull();
    expect(await DocumentMutations.find("timeline", "d1", mutationId(3))).toEqual(RESULT);
  });

  it("reads the newest autosave, and no manual version", async () => {
    const row = await makeTimeline();
    expect(await TimelineSequenceVersion.newestAutosaveAt(row.id)).toBeNull();
    const autosave = await TimelineSequenceVersion.snapshot(row, { saveType: "autosave" });
    await TimelineSequenceVersion.snapshot(row, { saveType: "manual" });
    expect(await TimelineSequenceVersion.newestAutosaveAt(row.id)).toBe(autosave.created_at);
  });
});
