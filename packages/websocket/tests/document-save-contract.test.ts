/**
 * The document save contract (`@nodetool-ai/document-services/contract`)
 * through the tRPC routers, on SQLite and on PostgreSQL, with real project
 * folders.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModelChangeEvent, ModelObserver, closeDb, initTestDb } from "@nodetool-ai/models";
import type { RefDocumentKind } from "@nodetool-ai/protocol";
import {
  DOCUMENT_SAVE_CONTRACT,
  type ContractHost
} from "@nodetool-ai/document-services/contract";
import {
  cancelProjectReconciles,
  flushProjectReconciles
} from "@nodetool-ai/project-services/project-index";
import { initPgliteDb } from "../../project-services/tests/_helpers/pglite-db.js";
import { USER, routerHost, scope, update, updates } from "./document-save-contract-host.js";
import {
  projectWithFolder,
  useProjectFolders,
  type ProjectFolderFixture
} from "./project-folder-fixture.js";

/** While set, a save reaches the end of its commit and gets no further. */
const crash = vi.hoisted(() => ({ reached: null as (() => void) | null }));

vi.mock("@nodetool-ai/models", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/models")>();
  return {
    ...actual,
    syncCommittedDocumentFile: (
      ...args: Parameters<typeof actual.syncCommittedDocumentFile>
    ) => {
      const { reached } = crash;
      if (!reached) return actual.syncCommittedDocumentFile(...args);
      crash.reached = null;
      reached();
      return new Promise<void>(() => {});
    }
  };
});

const host: ContractHost = {
  ...routerHost,
  async saveAndCrash(save) {
    await new Promise<void>((resolve, reject) => {
      crash.reached = resolve;
      update(save).catch(reject);
    });
  }
};

let folders: ProjectFolderFixture;

describe.each([
  ["sqlite", () => initTestDb()],
  ["postgres", () => initPgliteDb()]
] as const)("document save contract on %s", (_dialect, init) => {
  beforeEach(async () => {
    await init();
    folders = await useProjectFolders([USER]);
    const { project, folder } = await projectWithFolder(USER, "Contract");
    scope.projectId = project.id;
    scope.projectFolder = folder.path ?? "";
    updates.clear();
    ModelObserver.subscribe((instance, event) => {
      if (event !== ModelChangeEvent.UPDATED) return;
      const id = String(instance.partitionValue());
      updates.set(id, (updates.get(id) ?? 0) + 1);
    });
  });

  afterEach(async () => {
    crash.reached = null;
    await flushProjectReconciles();
    cancelProjectReconciles();
    ModelObserver.clear();
    await closeDb();
    await folders.cleanup();
  });

  it.each(DOCUMENT_SAVE_CONTRACT.map((entry) => [entry.kind, entry.name, entry] as const))(
    "%s: %s",
    async (_kind: RefDocumentKind, _name, entry) => {
      await entry.run(host, (actual, expected, label) => {
        expect(actual, label).toEqual(expected);
      });
    }
  );
});
