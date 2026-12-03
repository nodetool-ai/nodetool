// Verifies the QuickJS FolderLockOps adapter (`folder-lock-ops.mjs`) both in
// isolation and end-to-end inside `nodetool-graph-runner module-serve` with
// ZERO `fs-promises.mjs` slice and ZERO `Secret`/`clearSecretCache` shims.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildServiceModule, SLICES } from "../../module-build.mjs";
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
    // Strip Secret and clearSecretCache shims from a temporary copy of slices/models.mjs
    // and remove the node:fs/promises slice completely.
    const rawModelsSlice = readFileSync(join(here, "slices/models.mjs"), "utf8");
    const modelsSliceNoSecret = rawModelsSlice
      .replace(/\/\/ Secrets:[\s\S]*?export const Secret = \{[\s\S]*?\};\n/, "")
      .replace(/\/\/ The guest keeps no secret cache:[\s\S]*?export function clearSecretCache\(\) \{\}\n?/, "");
    assert.ok(!/\bSecret\b/.test(modelsSliceNoSecret), "temp models slice has no Secret shim");
    assert.ok(
      !/\bclearSecretCache\b/.test(modelsSliceNoSecret),
      "temp models slice has no clearSecretCache shim"
    );
    // Rebase relative paths from slices/models.mjs to work dir
    const rebased = modelsSliceNoSecret.replaceAll(
      '"../../../../../../packages/',
      `"${join(repo, "packages")}/`
    );
    const tempModelsSlice = join(work, "models-no-secret.mjs");
    writeFileSync(tempModelsSlice, rebased, "utf8");

    const customSlices = {
      documents: {
        ...SLICES.documents,
        "@nodetool-ai/models": tempModelsSlice
      }
    };
    delete customSlices.documents["node:fs/promises"];

    const manifest = JSON.parse(readFileSync(join(here, "manifest.json"), "utf8"));
    const built = await buildServiceModule({
      entry: join(here, "entry.mjs"),
      outDir: join(work, "out"),
      manifest,
      slices: customSlices,
      compiler: runner
    });

    assert.ok(built.bytecode && existsSync(built.bytecode), "compiled bytecode without fs-promises.mjs or Secret shim");

    // Verify the bundle does not include slices/fs-promises.mjs.
    const bundleSource = readFileSync(built.bundle, "utf8");
    assert.ok(!bundleSource.includes("slices/fs-promises.mjs"));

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
      const { default: Database } = await import("better-sqlite3");
      const db = new Database(dbPath);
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
