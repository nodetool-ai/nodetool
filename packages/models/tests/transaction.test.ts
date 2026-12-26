/**
 * Ambient transactions (withTransaction) and access epochs, on SQLite and on
 * PostgreSQL through PGlite.
 */
import { afterEach, describe, expect, it } from "vitest";
import { closeDb, getPortableDb, inTransaction, initTestDb, withTransaction } from "../src/db.js";
import { bumpAccessEpochs, changingAccess, lockAccessEpochs } from "../src/access-epoch.js";
import { Workflow } from "../src/workflow.js";
import { accessEpochs } from "../src/schema/access-epochs.js";
import { initPgliteTestDb } from "./helpers/pglite-test-db.js";

function makeWorkflow(name: string) {
  return Workflow.create<Workflow>({
    user_id: "u1",
    name,
    description: "",
    tags: [],
    access: "private",
    graph: { nodes: [], edges: [] },
    run_mode: "workflow"
  });
}

async function names(): Promise<string[]> {
  return (await Workflow.paginate("u1", { limit: 100 }))[0].map((wf) => wf.name).sort();
}

const DIALECTS: [string, () => Promise<void>][] = [
  ["sqlite", async () => void initTestDb()],
  ["postgres", initPgliteTestDb]
];

describe.each(DIALECTS)("withTransaction on %s", { timeout: 30_000 }, (name, init) => {
  afterEach(async () => {
    await closeDb();
  });

  it("commits what the body wrote through model methods", async () => {
    await init();
    const result = await withTransaction(async () => {
      expect(inTransaction()).toBe(true);
      await makeWorkflow("a");
      await makeWorkflow("b");
      return "done";
    });
    expect(result).toBe("done");
    expect(inTransaction()).toBe(false);
    expect(await names()).toEqual(["a", "b"]);
  });

  it("rolls back every write when the body throws", async () => {
    await init();
    await makeWorkflow("before");
    await expect(
      withTransaction(async () => {
        await makeWorkflow("inside");
        await bumpAccessEpochs([{ kind: "workflow", id: "w1" }]);
        throw new Error("refused");
      })
    ).rejects.toThrow("refused");
    expect(await names()).toEqual(["before"]);
    expect(await getPortableDb().select().from(accessEpochs)).toEqual([]);
  });

  it("runs a nested call in the outer transaction", async () => {
    await init();
    await expect(
      withTransaction(async () => {
        await withTransaction(async () => {
          await makeWorkflow("nested");
        });
        throw new Error("outer fails");
      })
    ).rejects.toThrow("outer fails");
    expect(await names()).toEqual([]);
  });

  it("does not hand a finished transaction to work the body started (review F21)", async () => {
    await init();
    let later: Promise<void> = Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await withTransaction(async () => {
      // Work started inside the body that runs after the commit.
      later = gate.then(async () => {
        expect(inTransaction()).toBe(false);
        await expect(
          withTransaction(async () => {
            await makeWorkflow("after commit");
            throw new Error("refused");
          })
        ).rejects.toThrow("refused");
      });
    });
    release();
    await later;
    expect(await names()).toEqual([]);
  });

  it("counts access changes and reads them under a share lock", async () => {
    await init();
    const doc = { kind: "workflow", id: "w1" };
    const project = { kind: "project", id: "p1" };
    expect(await withTransaction(() => lockAccessEpochs([doc, project]))).toEqual(
      new Map([
        ["workflow:w1", 0],
        ["project:p1", 0]
      ])
    );
    await changingAccess([doc, doc], async () => undefined);
    await changingAccess([doc, project], async () => undefined);
    const epochs = await withTransaction(() => lockAccessEpochs([project, doc]));
    expect(epochs.get("workflow:w1")).toBe(2);
    expect(epochs.get("project:p1")).toBe(1);

    // On PostgreSQL a change of access that fails leaves the epoch as it
    // was. SQLite runs the change without a transaction, and an extra count
    // is harmless.
    await expect(
      changingAccess([doc], async () => {
        throw new Error("no");
      })
    ).rejects.toThrow("no");
    expect((await withTransaction(() => lockAccessEpochs([doc]))).get("workflow:w1")).toBe(
      name === "postgres" ? 2 : 3
    );
  });
});

describe("withTransaction on SQLite with other requests", () => {
  afterEach(async () => {
    await closeDb();
  });

  it("refuses a query from outside the body while the transaction is open", async () => {
    initTestDb();
    let release: () => void = () => undefined;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const open = withTransaction(async () => {
      await makeWorkflow("inside");
      // A body that waits on something other than the database lets other
      // requests run while it is open.
      await waiting;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await expect(makeWorkflow("outside")).rejects.toThrow(/inside a transaction/);
    release();
    await open;
    expect(await names()).toEqual(["inside"]);
  });

  it("does not see a request that was already running when it was called", async () => {
    initTestDb();
    // The other request's next query is queued before the transaction is
    // asked for. The transaction starts on a later turn, after it ran.
    const other = (async () => {
      await makeWorkflow("other-1");
      await makeWorkflow("other-2");
    })();
    await expect(
      withTransaction(async () => {
        await makeWorkflow("inside");
        throw new Error("roll back");
      })
    ).rejects.toThrow("roll back");
    await other;
    expect(await names()).toEqual(["other-1", "other-2"]);
  });
});

describe("changes of access count", () => {
  afterEach(async () => {
    await closeDb();
  });

  it("increments the epoch of the document or project each change touches", async () => {
    initTestDb();
    const { WorkflowCollaborator } = await import("../src/workflow-collaborator.js");
    const { WorkflowShare } = await import("../src/workflow-share.js");
    const { DocumentCollaborator } = await import("../src/document-sharing.js");
    const { moveDocumentToProject } = await import("../src/project-membership.js");
    const { Project } = await import("../src/project.js");
    const epoch = async (kind: string, id: string) =>
      (await withTransaction(() => lockAccessEpochs([{ kind, id }]))).get(`${kind}:${id}`);

    await Project.create<Project>({ id: "p1", user_id: "u1", name: "One" });
    await Project.create<Project>({ id: "p2", user_id: "u1", name: "Two" });
    const wf = await makeWorkflow("shared");
    await WorkflowCollaborator.upsert({ workflowId: wf.id, userId: "u2", role: "editor", invitedBy: "u1" });
    // Adding a grant takes nothing away, so it does not count.
    expect(await epoch("workflow", wf.id)).toBe(0);
    await WorkflowCollaborator.setRole(wf.id, "u2", "viewer");
    await WorkflowCollaborator.remove(wf.id, "u2");
    const share = await WorkflowShare.ensure({ workflowId: wf.id, role: "viewer", createdBy: "u1" });
    await share.revoke();
    expect(await epoch("workflow", wf.id)).toBe(3);

    await DocumentCollaborator.remove("timeline", "t1", "u2");
    expect(await epoch("timeline", "t1")).toBe(1);

    const { ImageDocument } = await import("../src/image-document.js");
    const sketch = await ImageDocument.create<ImageDocument>({ user_id: "u1", project_id: "p1", name: "s" });
    expect(await moveDocumentToProject("u1", "sketch", sketch.id, "p2")).toBe(true);
    expect(await epoch("sketch", sketch.id)).toBe(1);
    expect(await Workflow.deleteOwned("u1", wf.id)).toBe(true);
    // The delete and the grant rows it removes each count.
    expect(await epoch("workflow", wf.id)).toBeGreaterThan(3);

    await Project.tombstoneOwned("u1", "p1");
    expect(await epoch("project", "p1")).toBe(1);
  });

  it("resolves short ids and ownership before bumping access epochs", async () => {
    initTestDb();
    const { shortResourceId } = await import("@nodetool-ai/protocol");
    const { TimelineSequence } = await import("../src/timeline-sequence.js");
    const { ImageDocument } = await import("../src/image-document.js");
    const { Storyboard } = await import("../src/storyboard.js");
    const { Script } = await import("../src/script.js");
    const { JsScript } = await import("../src/js-script.js");
    const { Application } = await import("../src/application.js");
    const { Asset } = await import("../src/asset.js");
    const { Project } = await import("../src/project.js");
    const { moveDocumentToProject } = await import("../src/project-membership.js");

    const allEpochs = async () =>
      getPortableDb()
        .select({
          id: accessEpochs.id,
          kind: accessEpochs.kind,
          object_id: accessEpochs.object_id,
          epoch: accessEpochs.epoch
        })
        .from(accessEpochs);

    const p1 = await Project.create<Project>({ user_id: "u1", name: "One" });
    const p2 = await Project.create<Project>({ user_id: "u1", name: "Two" });
    const p3 = await Project.create<Project>({ user_id: "u1", name: "Three" });
    const personal = await Project.ensurePersonal("u1");

    // Missing / unowned / personal / unsupported calls must create zero epoch rows.
    expect(await Workflow.deleteOwned("u1", "missing-wf")).toBe(false);
    expect(await TimelineSequence.deleteOwned("u1", "missing-tl")).toBe(false);
    expect(await ImageDocument.deleteOwned("u1", "missing-sk")).toBe(false);
    expect(await Storyboard.deleteOwned("u1", "missing-sb")).toBe(false);
    expect(await Script.deleteOwned("u1", "missing-sc")).toBe(false);
    expect(await JsScript.deleteOwned("u1", "missing-js")).toBe(false);
    expect(await Project.tombstoneOwned("u1", "missing-proj")).toBeNull();
    expect(await Project.tombstoneOwned("u1", personal.id)).toBeNull();
    expect(await Project.deleteOwned("u1", "missing-proj")).toBe(false);
    expect(await Project.deleteOwned("u1", personal.id)).toBe(false);
    expect(await moveDocumentToProject("u1", "entity", "missing-ent", p2.id)).toBe(false);
    expect(await moveDocumentToProject("u1", "sketch", "missing-sk", p2.id)).toBe(false);
    expect(await moveDocumentToProject("u1", "game", "any-game", p2.id)).toBe(false);
    expect(await TimelineSequence.moveToProject("u1", "missing-tl", p2.id)).toBe(false);

    const otherWf = await Workflow.create<Workflow>({
      user_id: "u2",
      name: "other",
      description: "",
      tags: [],
      access: "private",
      graph: { nodes: [], edges: [] },
      run_mode: "workflow"
    });
    expect(await Workflow.deleteOwned("u1", otherWf.id)).toBe(false);
    expect(await allEpochs()).toEqual([]);

    // Deleting / tombstoning / moving via 12-character short ids must bump only canonical full ids.
    const wf = await makeWorkflow("wf-short");
    const tl = await TimelineSequence.create<TimelineSequence>({
      user_id: "u1",
      project_id: p1.id,
      name: "tl",
      fps: 30,
      width: 16,
      height: 9,
      duration_ms: 1,
      document: JSON.stringify({ tracks: [], clips: [], markers: [] })
    });
    const sk = await ImageDocument.create<ImageDocument>({
      user_id: "u1",
      project_id: p1.id,
      name: "sk",
      width: 8,
      height: 8,
      background_color: "#fff",
      document: JSON.stringify({
        sketch: { layers: [], activeLayerId: null, maskLayerId: null },
        layerBindings: []
      })
    });
    const sb = await Storyboard.create<Storyboard>({
      user_id: "u1",
      project_id: p1.id,
      name: "sb",
      document: JSON.stringify({ shots: [] })
    });
    const sc = await Script.create<Script>({
      user_id: "u1",
      project_id: p1.id,
      name: "sc",
      document: JSON.stringify({ cast: [], sections: [] })
    });
    const js = new JsScript({
      user_id: "u1",
      project_id: p1.id,
      name: "js",
      document: JSON.stringify({
        schemaVersion: 1,
        code: "",
        inputs: [],
        outputs: [],
        packages: [],
        secrets: [],
        timeoutMs: 30000,
        tests: []
      })
    });
    await js.save();
    const { createEmptyDocument } = await import("@nodetool-ai/app-runtime");
    const app = await Application.create<Application>({
      user_id: "u1",
      project_id: p1.id,
      name: "app",
      document: JSON.stringify(createEmptyDocument("app"))
    });
    const entity = await Asset.create<Asset>({
      user_id: "u1",
      project_id: p1.id,
      name: "hero",
      content_type: "image/png",
      metadata: {
        nodetool_entity: {
          kind: "character",
          name: "Hero",
          descriptor: "Hero, in full",
          tags: ["cast"]
        }
      }
    });

    expect(await moveDocumentToProject("u1", "entity", shortResourceId(entity.id), p2.id)).toBe(true);
    expect(await moveDocumentToProject("u1", "storyboard", shortResourceId(sb.id), p2.id)).toBe(true);
    expect(await moveDocumentToProject("u1", "script", shortResourceId(sc.id), p2.id)).toBe(true);
    expect(await moveDocumentToProject("u1", "timeline", shortResourceId(tl.id), p2.id)).toBe(true);
    expect(await moveDocumentToProject("u1", "sketch", shortResourceId(sk.id), p2.id)).toBe(true);
    expect(await moveDocumentToProject("u1", "application", shortResourceId(app.id), p2.id)).toBe(true);
    expect(await moveDocumentToProject("u1", "jsscript", shortResourceId(js.id), p2.id)).toBe(true);

    expect(await Workflow.deleteOwned("u1", shortResourceId(wf.id))).toBe(true);
    expect(await TimelineSequence.deleteOwned("u1", shortResourceId(tl.id))).toBe(true);
    expect(await ImageDocument.deleteOwned("u1", shortResourceId(sk.id))).toBe(true);
    expect(await Storyboard.deleteOwned("u1", shortResourceId(sb.id))).toBe(true);
    expect(await Script.deleteOwned("u1", shortResourceId(sc.id))).toBe(true);
    expect(await JsScript.deleteOwned("u1", shortResourceId(js.id))).toBe(true);
    expect(await Project.tombstoneOwned("u1", shortResourceId(p2.id))).not.toBeNull();
    expect(await Project.deleteOwned("u1", shortResourceId(p3.id))).toBe(true);

    const rows = await allEpochs();
    const ids = new Set(rows.map((r) => r.id));
    expect(rows.every((r) => r.object_id.length === 32)).toBe(true);
    for (const expected of [
      `workflow:${wf.id}`,
      `timeline:${tl.id}`,
      `sketch:${sk.id}`,
      `storyboard:${sb.id}`,
      `script:${sc.id}`,
      `jsscript:${js.id}`,
      `application:${app.id}`,
      `entity:${entity.id}`,
      `project:${p2.id}`,
      `project:${p3.id}`
    ]) {
      expect(ids.has(expected)).toBe(true);
    }
  });
});
