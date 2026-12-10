// Verifies the QuickJS FolderLockOps adapter (`folder-lock-ops.mjs`) both in
// isolation and end-to-end inside `nodetool-graph-runner module-serve` with
// ZERO `fs-promises.mjs` slice and ZERO `Secret`/`clearSecretCache` shims.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { strToU8, zipSync } from "fflate";
import { buildServiceModule } from "../../module-build.mjs";
import { createQuickJsFolderLockOps } from "./folder-lock-ops.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../../../..");
const runner =
  process.env.NODETOOL_GRAPH_RUNNER ??
  join(repo, "native/graph-runner/build/nodetool-graph-runner");

test("createQuickJsFolderLockOps delegates openExclusive, link, readlink, rmdir to __host.folders", async () => {
  const calls = [];
  const fakeHost = {
    folders: {
      openExclusive(path) {
        calls.push(["openExclusive", path]);
        if (path.endsWith("/exists")) throw new Error("EEXIST: file exists");
        return 42;
      },
      write(fd, text) {
        calls.push(["write", fd, text]);
      },
      fsync(fd) {
        calls.push(["fsync", fd]);
      },
      touch(fd) {
        calls.push(["touch", fd]);
      },
      close(fd) {
        calls.push(["close", fd]);
      },
      link(from, to) {
        calls.push(["link", from, to]);
      },
      readlink(path) {
        calls.push(["readlink", path]);
        return "pid:[4026531836]";
      }
    },
    files: {
      bound: () => false,
      rmdir(path) {
        calls.push(["rmdir", path]);
      }
    }
  };

  const ops = createQuickJsFolderLockOps(() => fakeHost);
  const handle = await ops.openExclusive("/tmp/a.lock");
  await handle.writeFile("pid\nhost\n");
  await handle.writeFile(new TextEncoder().encode("bytes"));
  await handle.sync();
  await handle.utimes(new Date(), new Date());
  await handle.close();

  await assert.rejects(
    () => ops.openExclusive("/tmp/exists"),
    (err) => err.code === "EEXIST" && err.path === "/tmp/exists"
  );

  await ops.link("/tmp/a", "/tmp/b");
  assert.equal(await ops.readlink("/proc/self/ns/pid"), "pid:[4026531836]");
  await ops.rmdir("/tmp/legacy-guard");

  assert.deepEqual(calls, [
    ["openExclusive", "/tmp/a.lock"],
    ["write", 42, "pid\nhost\n"],
    ["write", 42, "bytes"],
    ["fsync", 42],
    ["touch", 42],
    ["close", 42],
    ["openExclusive", "/tmp/exists"],
    ["link", "/tmp/a", "/tmp/b"],
    ["readlink", "/proc/self/ns/pid"],
    ["rmdir", "/tmp/legacy-guard"]
  ]);
});

test("documents guest builds and runs save + settings in QuickJS without fs-promises.mjs or Secret shims", async (t) => {
  if (!existsSync(runner)) {
    t.skip(`nodetool-graph-runner not built at ${runner}`);
    return;
  }

  const work = await mkdtemp(join(tmpdir(), "documents-t15-guest-"));
  try {
    const manifest = JSON.parse(readFileSync(join(here, "manifest.json"), "utf8"));
    const built = await buildServiceModule({
      entry: join(here, "entry.mjs"),
      outDir: join(work, "out"),
      manifest,
      compiler: runner
    });

    assert.ok(built.bytecode && existsSync(built.bytecode), "compiled bytecode without slices");

    const bundleSource = readFileSync(built.bundle, "utf8");
    assert.ok(!bundleSource.includes("slices/"));

    // Run the compiled module in QuickJS via `nodetool-graph-runner module-serve`.
    const dbPath = join(work, "test.sqlite3");
    const projectDir = join(work, "project-folder");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(projectDir, { recursive: true });

    const child = spawn(runner, [
      "module-serve",
      "--bytecode",
      built.bytecode,
      "--manifest",
      built.manifest,
      "--database",
      dbPath,
      "--folder",
      projectDir
    ]);

    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    let stderrText = "";
    child.stderr.on("data", (chunk) => {
      stderrText += chunk.toString();
    });

    const call = async (procedure, input, user = "u1") => {
      child.stdin.write(`${JSON.stringify({ procedure, input, user })}\n`);
      const next = await lines.next();
      if (next.done) throw new Error(`module-serve exited early. stderr:\n${stderrText}`);
      return JSON.parse(next.value);
    };

    try {
      const startup = await lines.next();
      assert.ok(!startup.done, `module-serve failed to start. stderr:\n${stderrText}`);

      // 1. Migrate DB inside QuickJS.
      const migrated = await call("migrate", {});
      assert.equal(migrated.ok, true, `migrate failed: ${JSON.stringify(migrated)}`);

      // 2. Exercise settings.list, settings.update, settings.setToolRule, settings.toolRules
      //    with zero Secret or clearSecretCache shims.
      const listed = await call("settings.list", {});
      assert.equal(listed.ok, true, `settings.list failed: ${JSON.stringify(listed)}`);
      const plain = listed.value.settings.find((row) => !row.is_secret);
      const secretRow = listed.value.settings.find((row) => row.is_secret);
      assert.ok(plain, "expected at least one non-secret setting");
      if (secretRow) {
        assert.equal(secretRow.value, null, "guest reports no DB secrets");
      }

      const updated = await call("settings.update", {
        settings: { [plain.env_var]: "quickjs-val" }
      });
      assert.equal(updated.ok, true, `settings.update failed: ${JSON.stringify(updated)}`);

      const listedAfter = await call("settings.list", {});
      assert.equal(
        listedAfter.value.settings.find((row) => row.env_var === plain.env_var)?.value,
        "quickjs-val"
      );

      // 3. Seed a workspace, project, and script row directly in SQLite, then save
      //    through the QuickJS guest so phase 3 acquires the folder lock via
      //    SaveHost.folderLockOps -> globalThis.__host.folders and writes the project file.
      const { DatabaseSync } = await import("node:sqlite");
      const db = new DatabaseSync(dbPath);
      const now = new Date().toISOString();
      const wsId = "1".repeat(32);
      const projId = "2".repeat(32);
      const scriptId = "3".repeat(32);
      try {
        db.prepare(
          `INSERT INTO nodetool_workspaces (id, user_id, name, path, project_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(wsId, "u1", "Test Folder", projectDir, projId, now, now);
        db.prepare(
          `INSERT INTO projects (id, user_id, name, workspace_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).run(projId, "u1", "Test Project", wsId, now, now);
        db.prepare(
          `INSERT INTO scripts (id, user_id, project_id, name, document, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          scriptId,
          "u1",
          projId,
          "Episode 1",
          JSON.stringify({ version: 1, title: "Episode 1", lines: [] }),
          now,
          now
        );
      } finally {
        db.close();
      }

      const saved = await call("save", {
        kind: "script",
        id: scriptId,
        name: "Episode 1 Revised",
        baseUpdatedAt: now,
        mutationId: "a".repeat(32)
      });
      assert.equal(saved.ok, true, `documents.save failed: ${JSON.stringify(saved)}\n${stderrText}`);
      assert.equal(saved.value.replayed, false);
      assert.equal(saved.value.projectId, projId);

      // Trigger a second read call so module-serve drains phase 3 afterReply work.
      const loaded = await call("load", { kind: "script", id: scriptId });
      assert.equal(loaded.ok, true, `documents.load failed: ${JSON.stringify(loaded)}`);
      assert.equal(loaded.value.name, "Episode 1 Revised");

      // Verify the project file was written under the folder lock!
      const scriptsDir = join(projectDir, "Scripts");
      const files = await readdir(scriptsDir);
      assert.ok(files.length > 0, `expected script file in ${scriptsDir}`);
      const content = await readFile(join(scriptsDir, files[0]), "utf8");
      assert.ok(content.includes(scriptId), "project file contains script id");
      // Verify no warning about phase 3 file failure was logged.
      assert.ok(
        !stderrText.includes("file failed after the commit"),
        `unexpected phase 3 file failure in stderr:\n${stderrText}`
      );
    } finally {
      child.stdin.end();
      await new Promise((r) => child.once("close", r));
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

test("A2-1 & A2-5: QuickJS documents guest refuses invalid workflow move (tags: 42) and sets file_error on corrupted .sketch.ora", async (t) => {
  if (!existsSync(runner)) {
    t.skip(`nodetool-graph-runner not built at ${runner}`);
    return;
  }

  const work = await mkdtemp(join(tmpdir(), "documents-a2-file-sync-"));
  try {
    const manifest = JSON.parse(readFileSync(join(here, "manifest.json"), "utf8"));
    const built = await buildServiceModule({
      entry: join(here, "entry.mjs"),
      outDir: join(work, "out"),
      manifest,
      compiler: runner
    });

    const dbPath = join(work, "test.sqlite3");
    const projectsRoot = join(work, "projects");
    const projectDirA = join(projectsRoot, "project-a");
    const projectDirB = join(projectsRoot, "project-b");
    mkdirSync(join(projectDirA, "Sketches"), { recursive: true });
    mkdirSync(projectDirB, { recursive: true });

    const child = spawn(runner, [
      "module-serve",
      "--bytecode",
      built.bytecode,
      "--manifest",
      built.manifest,
      "--database",
      dbPath,
      "--folder",
      projectsRoot
    ]);

    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    let stderrText = "";
    child.stderr.on("data", (chunk) => {
      stderrText += chunk.toString();
    });

    const call = async (procedure, input, user = "u1") => {
      child.stdin.write(`${JSON.stringify({ procedure, input, user })}\n`);
      const next = await lines.next();
      if (next.done) throw new Error(`module-serve exited early. stderr:\n${stderrText}`);
      return JSON.parse(next.value);
    };

    try {
      const startup = await lines.next();
      assert.ok(!startup.done, `module-serve failed to start. stderr:\n${stderrText}`);

      const migrated = await call("migrate", {});
      assert.equal(migrated.ok, true, `migrate failed: ${JSON.stringify(migrated)}`);

      const { DatabaseSync } = await import("node:sqlite");
      const now = new Date().toISOString();
      const wsA = "1".repeat(32);
      const wsB = "2".repeat(32);
      const projA = "3".repeat(32);
      const projB = "4".repeat(32);
      const workflowId = "5".repeat(32);
      const sketchId = "6".repeat(32);
      const sketchDoc = {
        sketch: {
          version: 3,
          canvas: { width: 8, height: 8, backgroundColor: "#ffffff" },
          layers: [],
          activeLayerId: "",
          maskLayerId: null
        },
        layerBindings: []
      };

      // Write a corrupted .sketch.ora file before seeding the sketch row.
      const corruptedSketchPath = join(projectDirA, "Sketches", "Corrupt.sketch.ora");
      writeFileSync(corruptedSketchPath, "not-a-valid-zip-archive", "utf8");

      const db = new DatabaseSync(dbPath);
      try {
        db.prepare(
          `INSERT INTO nodetool_workspaces (id, user_id, name, path, project_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(wsA, "u1", "Folder A", projectDirA, projA, now, now);
        db.prepare(
          `INSERT INTO nodetool_workspaces (id, user_id, name, path, project_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(wsB, "u1", "Folder B", projectDirB, projB, now, now);
        db.prepare(
          `INSERT INTO projects (id, user_id, name, workspace_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).run(projA, "u1", "Project A", wsA, now, now);
        db.prepare(
          `INSERT INTO projects (id, user_id, name, workspace_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).run(projB, "u1", "Project B", wsB, now, now);
        db.prepare(
          `INSERT INTO nodetool_workflows (id, user_id, project_id, access, name, description, tags, graph, settings, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          workflowId,
          "u1",
          projA,
          "private",
          "MoveMe",
          "",
          "[]",
          JSON.stringify({ nodes: [], edges: [] }),
          "{}",
          now,
          now
        );
        db.prepare(
          `INSERT INTO image_documents (id, user_id, project_id, name, width, height, background_color, document, file_path, file_hash, file_error, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          sketchId,
          "u1",
          projA,
          "Corrupt",
          8,
          8,
          "#ffffff",
          JSON.stringify(sketchDoc),
          "Sketches/Corrupt.sketch.ora",
          "0".repeat(64),
          null,
          now,
          now
        );
      } finally {
        db.close();
      }

      // ── A2-1: workflow move after external edit sets "tags": 42 ─────────
      const firstSave = await call("save", {
        kind: "workflow",
        id: workflowId,
        body: {
          access: "private",
          name: "MoveMe",
          graph: { nodes: [], edges: [] }
        },
        baseUpdatedAt: now,
        mutationId: "b".repeat(32)
      });
      assert.equal(firstSave.ok, true, `initial workflow save failed: ${JSON.stringify(firstSave)}`);

      // Drain phase 3 afterReply so the workflow file and its file_hash are written.
      const loadedWorkflow = await call("load", { kind: "workflow", id: workflowId });
      assert.equal(loadedWorkflow.ok, true);
      const wfFilePath = join(projectDirA, loadedWorkflow.value.workflow.file_path);
      assert.ok(existsSync(wfFilePath), `expected workflow file at ${wfFilePath}`);

      // Simulate an external edit setting "tags": 42.
      const wfJson = JSON.parse(readFileSync(wfFilePath, "utf8"));
      wfJson.tags = 42;
      writeFileSync(wfFilePath, `${JSON.stringify(wfJson, null, 2)}\n`, "utf8");

      // Attempt to move the workflow to Project B: must be refused!
      const moveAttempt = await call("save", {
        kind: "workflow",
        id: workflowId,
        body: {
          access: "private",
          name: "MoveMe",
          project_id: projB,
          graph: { nodes: [], edges: [] }
        },
        baseUpdatedAt: firstSave.value.updatedAt,
        mutationId: "c".repeat(32)
      });
      assert.equal(
        moveAttempt.ok,
        false,
        `expected workflow move to be refused on invalid external edit, got: ${JSON.stringify(moveAttempt)}`
      );
      assert.match(
        moveAttempt.message ?? "",
        /"tags" must be a list of strings/,
        `expected tags validation refusal message, got: ${JSON.stringify(moveAttempt)}`
      );

      // Verify the DB row stayed in Project A and recorded file_error, and the file remains intact.
      const dbCheck1 = new DatabaseSync(dbPath);
      try {
        const wfRow = dbCheck1
          .prepare("SELECT project_id, file_error FROM nodetool_workflows WHERE id = ?")
          .get(workflowId);
        assert.equal(wfRow.project_id, projA, "workflow must remain in original project");
        assert.match(wfRow.file_error ?? "", /"tags" must be a list of strings/);
      } finally {
        dbCheck1.close();
      }
      assert.equal(JSON.parse(readFileSync(wfFilePath, "utf8")).tags, 42);

      // ── A2-5: sketch save on corrupted .sketch.ora sets file_error ──────
      const sketchSave = await call("save", {
        kind: "sketch",
        id: sketchId,
        name: "Corrupt",
        document: {
          ...sketchDoc,
          sketch: { ...sketchDoc.sketch, activeLayerId: "layer-1" }
        },
        baseUpdatedAt: now,
        mutationId: "d".repeat(32)
      });
      assert.equal(sketchSave.ok, true, `sketch save failed: ${JSON.stringify(sketchSave)}`);

      // Drain phase 3 afterReply via a read call.
      const loadedSketch = await call("load", { kind: "image_document", id: sketchId });
      assert.equal(loadedSketch.ok, true);

      const dbCheck2 = new DatabaseSync(dbPath);
      try {
        const sketchRow = dbCheck2
          .prepare("SELECT file_error FROM image_documents WHERE id = ?")
          .get(sketchId);
        assert.match(
          sketchRow.file_error ?? "",
          /The file is not a zip/,
          `expected corrupted .sketch.ora archive check to set file_error, got: ${JSON.stringify(sketchRow)}`
        );
      } finally {
        dbCheck2.close();
      }
      assert.equal(
        readFileSync(corruptedSketchPath, "utf8"),
        "not-a-valid-zip-archive",
        "corrupted sketch file must be preserved, not overwritten"
      );

      // ── A2R-2: valid external sketch edit + two consecutive native saves ─
      const editedSketchId = "7".repeat(32);
      const externalSketchDoc = {
        sketch: {
          version: 3,
          canvas: { width: 16, height: 16, backgroundColor: "#112233" },
          layers: [],
          activeLayerId: "",
          maskLayerId: null
        },
        layerBindings: []
      };
      const externalArchive = zipSync({
        mimetype: [strToU8("image/openraster"), { level: 0 }],
        "nodetool/sketch.json": strToU8(
          `${JSON.stringify(
            {
              format: "nodetool.sketch",
              version: 1,
              id: editedSketchId,
              width: 16,
              height: 16,
              background_color: "#112233",
              workflow_id: null,
              document: externalSketchDoc
            },
            null,
            2
          )}\n`
        )
      });
      const editedSketchPath = join(projectDirA, "Sketches", "ExternallyEdited.sketch.ora");
      writeFileSync(editedSketchPath, externalArchive);

      const dbSeedEdited = new DatabaseSync(dbPath);
      try {
        dbSeedEdited
          .prepare(
            `INSERT INTO image_documents (id, user_id, project_id, name, width, height, background_color, document, file_path, file_hash, file_error, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            editedSketchId,
            "u1",
            projA,
            "ExternallyEdited",
            8,
            8,
            "#ffffff",
            JSON.stringify(sketchDoc),
            "Sketches/ExternallyEdited.sketch.ora",
            "f".repeat(64),
            null,
            now,
            now
          );
      } finally {
        dbSeedEdited.close();
      }

      const save1 = await call("save", {
        kind: "sketch",
        id: editedSketchId,
        name: "ExternallyEdited",
        document: {
          ...sketchDoc,
          sketch: { ...sketchDoc.sketch, activeLayerId: "layer-a" }
        },
        baseUpdatedAt: now,
        mutationId: "e".repeat(32)
      });
      assert.equal(save1.ok, true, `first sketch save failed: ${JSON.stringify(save1)}`);
      // Drain phase 3 afterReply via a read call.
      const afterSave1 = await call("load", { kind: "image_document", id: editedSketchId });
      assert.equal(afterSave1.ok, true);

      const save2 = await call("save", {
        kind: "sketch",
        id: editedSketchId,
        name: "ExternallyEdited",
        document: {
          ...sketchDoc,
          sketch: { ...sketchDoc.sketch, activeLayerId: "layer-b" }
        },
        baseUpdatedAt: save1.value.updatedAt,
        mutationId: "f".repeat(32)
      });
      assert.equal(save2.ok, true, `second sketch save failed: ${JSON.stringify(save2)}`);
      // Drain phase 3 afterReply via a read call.
      const afterSave2 = await call("load", { kind: "image_document", id: editedSketchId });
      assert.equal(afterSave2.ok, true);

      const dbCheck3 = new DatabaseSync(dbPath);
      try {
        const snapshots = dbCheck3
          .prepare(
            `SELECT id, save_type, name FROM image_document_versions
             WHERE image_document_id = ?`
          )
          .all(editedSketchId);
        const manualReplacementSnapshots = snapshots.filter(
          (row) => row.save_type === "manual" && row.name === "File edit replaced by a save"
        );
        assert.equal(
          manualReplacementSnapshots.length,
          0,
          `expected no replacement manual snapshots when guest cannot rewrite sketch archive, got: ${JSON.stringify(manualReplacementSnapshots)}`
        );

        const editedRow = dbCheck3
          .prepare("SELECT file_error FROM image_documents WHERE id = ?")
          .get(editedSketchId);
        assert.match(
          editedRow.file_error ?? "",
          /does not render sketch files/,
          `expected read-only sketch file_error to be recorded cleanly, got: ${JSON.stringify(editedRow)}`
        );
      } finally {
        dbCheck3.close();
      }
      assert.deepEqual(
        readFileSync(editedSketchPath),
        Buffer.from(externalArchive),
        "externally edited sketch archive must remain intact"
      );
    } finally {
      child.stdin.end();
      await new Promise((r) => child.once("close", r));
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
