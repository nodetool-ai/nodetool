import "./context-env.mjs";
import "../guest/env/index.mjs";
import { GuestContext } from "../guest/host/context.mjs";
import { assertLocalPathIsOwn, createLocalWorkspace } from "../guest/host/runtime.mjs";
import * as fs from "../guest/host/fs.mjs";
import { isHostError } from "guest-real:@nodetool-ai/runtime-core/host";
import { HOST_CONTRACT_CASES } from "../../../packages/runtime-core/tests/host-contract/cases.ts";

globalThis.__nodetool = {
  types() {
    return Promise.resolve("{}");
  }
};

const root = globalThis.__hostContractRoot;
if (typeof root === "string" && root.length > 0) {
  let caseIndex = 0;

  async function createNativeFixture() {
    caseIndex += 1;
    const dbPath = `${root}/case-${caseIndex}.sqlite3`;
    const userId = "native-user";
    let aborted = false;
    const signal = {
      get aborted() {
        return aborted;
      },
      reason: undefined,
      addEventListener() {},
      removeEventListener() {},
      throwIfAborted() {
        if (aborted) throw new Error("Aborted");
      }
    };
    const context = new GuestContext({
      jobId: `job-${caseIndex}`,
      workflowId: "wf-contract",
      userId,
      signal,
      modelOptions: { databasePath: dbPath }
    });
    const repo = context._models.repository;
    return {
      host: context.host,
      expectedBackend: "native",
      async seedSetting(key, value) {
        repo.put("settings", {
          key,
          value,
          description: "seeded setting"
        });
      },
      async createFolder(name) {
        const folder = repo.put("assets", {
          name,
          content_type: "folder",
          parent_id: userId,
          project_id: "default",
          size: 0
        });
        return folder.id;
      },
      async seedJob({ workflowId, status = "completed", name = "Contract job" }) {
        const job = repo.put("jobs", {
          workflow_id: workflowId,
          job_type: "workflow",
          project_id: "default",
          status,
          name
        });
        return job.id;
      },
      cancel() {
        aborted = true;
      },
      async invokeUnserved() {
        context.host.io.files("project");
      },
      async cleanup() {
        context.cleanupHostScratch();
        repo?.close?.();
      }
    };
  }

  function assert(condition, message) {
    if (!condition) throw new Error(`Assertion failed: ${message}`);
  }

  const extraCases = [
    {
      id: 26,
      name: "26. db.entities round trip: create, get, list filters, update, delete",
      async run(factory) {
        const fixture = await factory();
        try {
          const { host } = fixture;
          const img = await host.storage.assets.put(
            new Uint8Array([137, 80, 78, 71]),
            {
              name: "hero.png",
              contentType: "image/png"
            }
          );
          const created = await host.db.entities.create({
            kind: "character",
            name: "Nova",
            descriptor: "Red jacket, silver goggles",
            imageAssetId: img.id,
            tags: ["lead", "sci-fi"]
          });
          assert(created.id === img.id, "entity id matches image asset id");
          assert(created.kind === "character", "entity kind");
          assert(created.name === "Nova", "entity name");
          assert(
            JSON.stringify(JSON.parse(JSON.stringify(created))) === JSON.stringify(created),
            "entity row survives plain-JSON round trip"
          );

          const fetched = await host.db.entities.get(created.id);
          assert(fetched !== null && fetched.name === "Nova", "db.entities.get returns entity");

          const filtered = await host.db.entities.list({
            kind: "character",
            tags: ["lead"],
            nameContains: "nov"
          });
          assert(
            filtered.rows.some((r) => r.id === created.id),
            "db.entities.list filters match created entity"
          );

          const updated = await host.db.entities.update(created.id, {
            descriptor: "Blue jacket, silver goggles",
            tags: ["lead"]
          });
          assert(
            updated.descriptor === "Blue jacket, silver goggles",
            "db.entities.update updates descriptor"
          );

          await host.db.entities.delete(created.id);
          assert(
            (await host.db.entities.get(created.id)) === null,
            "db.entities.get after delete returns null"
          );
          assert(
            (await host.db.assets.get(img.id)) !== null,
            "underlying image asset remains intact after untagging entity"
          );
        } finally {
          await fixture.cleanup?.();
        }
      }
    },
    {
      id: 27,
      name: "27. io.fetch rejects unsafe URLs with not_granted and aborted signals with cancelled",
      async run(factory) {
        const fixture = await factory();
        try {
          const { host, cancel } = fixture;
          let unsafeErr = null;
          try {
            await host.io.fetch("http://127.0.0.1:8080/internal");
          } catch (err) {
            unsafeErr = err;
          }
          assert(isHostError(unsafeErr), "unsafe URL throws HostError");
          assert(unsafeErr.code === "not_granted", "unsafe URL error code is not_granted");
          assert(unsafeErr.backend === "native", "unsafe URL error backend is native");

          const callAbort = new AbortController();
          callAbort.abort();
          let abortedErr = null;
          try {
            await host.io.fetch("https://example.invalid/ping", { signal: callAbort.signal });
          } catch (err) {
            abortedErr = err;
          }
          assert(isHostError(abortedErr), "aborted call throws HostError");
          assert(abortedErr.code === "cancelled", "aborted call error code is cancelled");

          cancel();
          let cancelledErr = null;
          try {
            await host.io.fetch("https://example.invalid/ping");
          } catch (err) {
            cancelledErr = err;
          }
          assert(isHostError(cancelledErr), "run cancel throws HostError");
          assert(cancelledErr.code === "cancelled", "run cancel error code is cancelled");
        } finally {
          await fixture.cleanup?.();
        }
      }
    },
    {
      id: 28,
      name: "28. LocalWorkspace.isNestedFolder & assertLocalPathIsOwn & GuestContext.findProjectAsset (GR-13, GR-19, R4-GR-8, R4-GR-9)",
      async run() {
        const ws = createLocalWorkspace(root);
        fs.writeFileSync(`${root}/ordinary.txt`, "data");
        fs.mkdirSync(`${root}/plain-sub`, { recursive: true });
        // Ordinary existing file, absent output path, and plain subdir must pass.
        assert((await ws.isNestedFolder("ordinary.txt")) === false, "ordinary file is not nested folder");
        assert((await ws.isNestedFolder("out.png")) === false, "absent file is not nested folder");
        assert((await ws.isNestedFolder("plain-sub")) === false, "plain dir is not nested folder");
        assert((await ws.isNestedFolder("nested-proj")) === true, "nested project folder detected");
        await assertLocalPathIsOwn(ws, root, `${root}/ordinary.txt`);
        await assertLocalPathIsOwn(ws, root, `${root}/out.png`);
        await assertLocalPathIsOwn(ws, root, `${root}/plain-sub/out.png`);
        // Actual nested project folder must be refused.
        let nestedRefused = false;
        try {
          await assertLocalPathIsOwn(ws, root, `${root}/nested-proj/out.png`);
        } catch (err) {
          nestedRefused = err?.name === "WorkspaceReservedPathError";
        }
        assert(nestedRefused, "nested project folder path refused");
        // Reserved `.nodetool` path must still be refused.
        let reservedRefused = false;
        try {
          await assertLocalPathIsOwn(ws, root, `${root}/.nodetool/secret.json`);
        } catch (err) {
          reservedRefused = err?.name === "WorkspaceReservedPathError";
        }
        assert(reservedRefused, "direct .nodetool path refused");

        // ASTRA-R4-GR-8: literal `workspace` and `workspace/child` directories
        // must not have their leading `workspace` prefix stripped.
        assert((await ws.isNestedFolder("child")) === false, "root child is not nested folder");
        assert((await ws.isNestedFolder("workspace")) === false, "literal workspace without .nodetool is not nested folder");
        assert((await ws.isNestedFolder("workspace/child")) === true, "literal workspace/child project folder detected");
        await assertLocalPathIsOwn(ws, root, `${root}/workspace/ok.txt`);
        let literalChildRefused = false;
        try {
          await assertLocalPathIsOwn(ws, root, `${root}/workspace/child/out.png`);
        } catch (err) {
          literalChildRefused = err?.name === "WorkspaceReservedPathError";
        }
        assert(literalChildRefused, "literal workspace/child project folder refused");

        const literalWsRoot = `${root}/literal-ws-root`;
        const wsLiteral = createLocalWorkspace(literalWsRoot);
        assert((await wsLiteral.isNestedFolder("workspace")) === true, "literal workspace with .nodetool detected");
        let literalWorkspaceRefused = false;
        try {
          await assertLocalPathIsOwn(wsLiteral, literalWsRoot, `${literalWsRoot}/workspace/out.png`);
        } catch (err) {
          literalWorkspaceRefused = err?.name === "WorkspaceReservedPathError";
        }
        assert(literalWorkspaceRefused, "literal workspace project folder refused");

        // ASTRA-R4-GR-9: indeterminate filesystem errors from host.files.isNestedFolder
        // must translate into WorkspaceFolderCheckError instead of returning false.
        const realIsNested = globalThis.__host.files.isNestedFolder;
        globalThis.__host.files.isNestedFolder = () => {
          throw new Error("EIO: scandir failed");
        };
        let checkErrName = null;
        try {
          await ws.isNestedFolder("plain-sub");
        } catch (err) {
          checkErrName = err?.name ?? null;
        } finally {
          globalThis.__host.files.isNestedFolder = realIsNested;
        }
        assert(checkErrName === "WorkspaceFolderCheckError", `indeterminate check throws WorkspaceFolderCheckError (got ${checkErrName})`);

        // GuestContext.findProjectAsset returns null cleanly without projectId/grant.
        const ctx = new GuestContext({ jobId: "j-asset", workflowId: "wf" });
        assert((await ctx.findProjectAsset("docs/readme.md")) === null, "findProjectAsset returns null without projectId");
      }
    }
  ];

  const allCases = [...HOST_CONTRACT_CASES, ...extraCases];
  const results = [];
  let passed = 0;
  let failed = 0;
  for (const tc of allCases) {
    try {
      await tc.run(createNativeFixture);
      passed += 1;
      results.push({ id: tc.id, name: tc.name, ok: true });
    } catch (err) {
      failed += 1;
      results.push({
        id: tc.id,
        name: tc.name,
        ok: false,
        error: err instanceof Error ? `${err.name}: ${err.message}` : String(err)
      });
    }
  }

  globalThis.__hostContractResult = JSON.stringify({
    ok: failed === 0 && passed === allCases.length,
    passed,
    failed,
    total: allCases.length,
    results
  });
}
