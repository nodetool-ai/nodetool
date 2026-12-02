import {
  emptyHostStoryboardDocument,
  isHostError,
  type Host,
  type HostBackend,
  type HostError,
  type HostErrorCode,
  type StoryboardRow
} from "../../src/host.js";

export interface HostContractFixture {
  readonly host: Host;
  readonly expectedBackend: HostBackend;
  /** Seed a non-secret setting row in the backend's store. */
  seedSetting(key: string, value: string): Promise<void>;
  /** Create a folder asset in the backend's store and return its id. */
  createFolder(name: string): Promise<string>;
  /** Abort the run's signal so subsequent Host calls fail with `cancelled`. */
  cancel(): void;
  /** Invoke an unserved namespace or root on this backend (must fail with `not_granted`). */
  invokeUnserved(): Promise<void>;
  /** Clean up any temporary resources allocated for this fixture. */
  cleanup?(): Promise<void>;
}

export type HostContractFactory = () => Promise<HostContractFixture>;

export interface HostContractCase {
  readonly id: number;
  readonly name: string;
  readonly run: (factory: HostContractFactory) => Promise<void>;
}

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Contract assertion failed: ${message}`);
  }
}

function assertEqual<T>(actual: T, expected: T, label: string): void {
  if (actual !== expected) {
    throw new Error(
      `Contract assertion failed (${label}): expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
    );
  }
}

function assertDeepJsonEqual(actual: unknown, expected: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) {
    throw new Error(
      `Contract assertion failed (${label}): expected ${b}, got ${a}`
    );
  }
}

function assertPlainJson(value: unknown, label: string): void {
  const roundTripped: unknown = JSON.parse(JSON.stringify(value));
  assertDeepJsonEqual(value, roundTripped, `${label} plain-JSON round trip`);
}

async function expectHostError(
  fn: () => Promise<unknown>,
  code: HostErrorCode,
  expectedBackend: HostBackend,
  label: string
): Promise<HostError> {
  let caught: unknown = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assert(
    isHostError(caught),
    `${label}: expected HostError(${code}), got ${caught instanceof Error ? `${caught.name}: ${caught.message}` : String(caught)}`
  );
  const hostErr = caught as HostError;
  assertEqual(hostErr.code, code, `${label} error code`);
  assertEqual(hostErr.backend, expectedBackend, `${label} error backend`);
  return hostErr;
}

async function withFixture(
  factory: HostContractFactory,
  body: (fixture: HostContractFixture) => Promise<void>
): Promise<void> {
  const fixture = await factory();
  try {
    assertEqual(fixture.host.backend, fixture.expectedBackend, "host.backend");
    await body(fixture);
  } finally {
    await fixture.cleanup?.();
  }
}

function sampleDocument(over?: {
  brief?: string;
  templateId?: string;
  recastKey?: string;
}) {
  const doc = emptyHostStoryboardDocument();
  doc.brief = over?.brief ?? "A rainy neon street";
  if (over?.templateId !== undefined) doc.templateId = over.templateId;
  if (over?.recastKey !== undefined) doc.recastKey = over.recastKey;
  return doc;
}

export const HOST_CONTRACT_CASES: readonly HostContractCase[] = [
  {
    id: 1,
    name: "1. storyboard round trip: create, get, list, update, delete, then get returns null",
    async run(factory) {
      await withFixture(factory, async ({ host }) => {
        const created = await host.db.storyboards.create({
          name: "Opening sequence",
          document: sampleDocument({ brief: "Dawn over harbor" })
        });
        assert(created.id.length > 0, "created storyboard has non-empty id");
        assertEqual(created.name, "Opening sequence", "created name");
        assertEqual(created.document.brief, "Dawn over harbor", "created brief");

        const fetched = await host.db.storyboards.get(created.id);
        assert(fetched !== null, "get returns created storyboard");
        assertEqual(fetched!.id, created.id, "fetched id");
        assertEqual(fetched!.name, "Opening sequence", "fetched name");

        const listed = await host.db.storyboards.list();
        assert(
          listed.rows.some((row) => row.id === created.id),
          "list contains created storyboard"
        );

        const updated = await host.db.storyboards.update(created.id, {
          name: "Opening sequence v2",
          document: sampleDocument({ brief: "Noon over harbor" }),
          baseUpdatedAt: created.updatedAt
        });
        assertEqual(updated.id, created.id, "updated id");
        assertEqual(updated.name, "Opening sequence v2", "updated name");
        assertEqual(updated.document.brief, "Noon over harbor", "updated brief");
        assert(
          updated.updatedAt !== created.updatedAt,
          "updatedAt advances on update"
        );

        await host.db.storyboards.delete(created.id);
        const afterDelete = await host.db.storyboards.get(created.id);
        assertEqual(afterDelete, null, "get after delete returns null");
      });
    }
  },
  {
    id: 2,
    name: "2. update with stale baseUpdatedAt throws conflict",
    async run(factory) {
      await withFixture(factory, async ({ host, expectedBackend }) => {
        const created = await host.db.storyboards.create({
          name: "CAS board",
          document: sampleDocument()
        });
        const firstUpdate = await host.db.storyboards.update(created.id, {
          name: "CAS board v2",
          baseUpdatedAt: created.updatedAt
        });
        assert(
          firstUpdate.updatedAt !== created.updatedAt,
          "first update changes updatedAt"
        );
        await expectHostError(
          () =>
            host.db.storyboards.update(created.id, {
              name: "CAS board stale",
              baseUpdatedAt: created.updatedAt
            }),
          "conflict",
          expectedBackend,
          "stale baseUpdatedAt"
        );
      });
    }
  },
  {
    id: 3,
    name: "3. update of a missing id throws not_found",
    async run(factory) {
      await withFixture(factory, async ({ host, expectedBackend }) => {
        await expectHostError(
          () =>
            host.db.storyboards.update("ffffffffffffffffffffffffffffffff", {
              name: "Does not exist"
            }),
          "not_found",
          expectedBackend,
          "update missing storyboard"
        );
      });
    }
  },
  {
    id: 4,
    name: "4. invalid create input throws invalid",
    async run(factory) {
      await withFixture(factory, async ({ host, expectedBackend }) => {
        await expectHostError(
          () => host.db.storyboards.create({ name: "" }),
          "invalid",
          expectedBackend,
          "empty storyboard name"
        );
      });
    }
  },
  {
    id: 5,
    name: "5. list pages with next until null and holds every row once",
    async run(factory) {
      await withFixture(factory, async ({ host }) => {
        const createdIds: string[] = [];
        for (let i = 0; i < 5; i++) {
          const row = await host.db.storyboards.create({
            name: `Paged board ${i}`,
            document: sampleDocument({ brief: `Brief ${i}` })
          });
          createdIds.push(row.id);
        }

        const collected: StoryboardRow[] = [];
        let cursor: string | null = null;
        let pages = 0;
        do {
          const page = await host.db.storyboards.list({ limit: 2 }, cursor);
          assert(page.rows.length <= 2, "page size respects limit");
          collected.push(...page.rows);
          cursor = page.next;
          pages += 1;
          assert(pages <= 10, "pagination terminates");
        } while (cursor !== null);

        assert(pages >= 3, "expected at least 3 pages for 5 items with limit 2");
        const seenIds = collected.map((r) => r.id);
        assertEqual(
          new Set(seenIds).size,
          seenIds.length,
          "no duplicate ids across pages"
        );
        for (const id of createdIds) {
          assert(seenIds.includes(id), `paginated result includes ${id}`);
        }
      });
    }
  },
  {
    id: 6,
    name: "6. recastOf finds the one matching board",
    async run(factory) {
      await withFixture(factory, async ({ host }) => {
        await host.db.storyboards.create({
          name: "Other board",
          document: sampleDocument({ templateId: "tpl-1", recastKey: "sku-a" })
        });
        const target = await host.db.storyboards.create({
          name: "Target recast",
          document: sampleDocument({ templateId: "tpl-1", recastKey: "sku-b" })
        });
        const found = await host.db.storyboards.list({
          recastOf: { templateId: "tpl-1", recastKey: "sku-b" }
        });
        assertEqual(found.rows.length, 1, "recastOf returns exactly 1 row");
        assertEqual(found.rows[0]?.id, target.id, "recastOf matches target id");

        const missing = await host.db.storyboards.list({
          recastOf: { templateId: "tpl-1", recastKey: "sku-missing" }
        });
        assertEqual(missing.rows.length, 0, "recastOf returns 0 rows when absent");
      });
    }
  },
  {
    id: 7,
    name: "7. storage.assets.put then db.assets.get and storage.assets.read round trip",
    async run(factory) {
      await withFixture(factory, async ({ host }) => {
        const payload = new Uint8Array([72, 101, 108, 108, 111, 32, 72, 111, 115, 116]);
        const created = await host.storage.assets.put(payload, {
          name: "greeting.txt",
          contentType: "text/plain"
        });
        assert(created.id.length > 0, "created asset has id");
        assertEqual(created.name, "greeting.txt", "created asset name");
        assertEqual(created.content_type, "text/plain", "created asset content_type");
        assert(
          !("get_url" in created) &&
            !("thumb_url" in created) &&
            !("proxy_url" in created) &&
            !("proxy_status" in created),
          "asset row omits URL and proxy fields"
        );

        const fetched = await host.db.assets.get(created.id);
        assert(fetched !== null, "db.assets.get returns created asset");
        assertEqual(fetched!.id, created.id, "db.assets.get id matches");
        assertEqual(fetched!.name, "greeting.txt", "db.assets.get name matches");

        const bytes = await host.storage.assets.read(created.id);
        assert(bytes !== null, "storage.assets.read returns bytes");
        assertEqual(bytes!.byteLength, payload.byteLength, "read byte length");
        for (let i = 0; i < payload.byteLength; i++) {
          assertEqual(bytes![i], payload[i], `read byte[${i}]`);
        }
      });
    }
  },
  {
    id: 8,
    name: "8. db.assets.list({ parent_id }) returns children of a folder",
    async run(factory) {
      await withFixture(factory, async ({ host, createFolder }) => {
        const folderA = await createFolder("Folder A");
        const folderB = await createFolder("Folder B");
        const inA1 = await host.storage.assets.put(new Uint8Array([1, 2, 3]), {
          name: "a1.bin",
          contentType: "application/octet-stream",
          parentId: folderA
        });
        const inA2 = await host.storage.assets.put(new Uint8Array([4, 5, 6]), {
          name: "a2.bin",
          contentType: "application/octet-stream",
          parentId: folderA
        });
        const inB = await host.storage.assets.put(new Uint8Array([7, 8, 9]), {
          name: "b1.bin",
          contentType: "application/octet-stream",
          parentId: folderB
        });

        const page = await host.db.assets.list({ parent_id: folderA });
        const ids = page.rows.map((r) => r.id);
        assert(ids.includes(inA1.id), "folder A list includes a1");
        assert(ids.includes(inA2.id), "folder A list includes a2");
        assert(!ids.includes(inB.id), "folder A list excludes b1");
      });
    }
  },
  {
    id: 9,
    name: "9. db.settings.get returns stored setting and null for unknown key",
    async run(factory) {
      await withFixture(factory, async ({ host, seedSetting }) => {
        await seedSetting("OLLAMA_KEEP_ALIVE", "15m");
        const found = await host.db.settings.get("OLLAMA_KEEP_ALIVE");
        assert(found !== null, "stored setting is returned");
        assertEqual(found!.key, "OLLAMA_KEEP_ALIVE", "setting key");
        assertEqual(found!.value, "15m", "setting value");

        const missing = await host.db.settings.get("NON_EXISTENT_SETTING_XYZ");
        assertEqual(missing, null, "unknown setting returns null");
      });
    }
  },
  {
    id: 10,
    name: "10. cancelled signal makes the next call throw cancelled",
    async run(factory) {
      await withFixture(factory, async ({ host, expectedBackend, cancel }) => {
        cancel();
        await expectHostError(
          () => host.db.storyboards.list(),
          "cancelled",
          expectedBackend,
          "storyboards.list after cancel"
        );
      });
    }
  },
  {
    id: 11,
    name: "11. unserved namespace throws not_granted and names the backend",
    async run(factory) {
      await withFixture(
        factory,
        async ({ expectedBackend, invokeUnserved }) => {
          const err = await expectHostError(
            invokeUnserved,
            "not_granted",
            expectedBackend,
            "unserved namespace"
          );
          assert(
            err.message.includes(expectedBackend),
            `not_granted message names backend "${expectedBackend}", got "${err.message}"`
          );
        }
      );
    }
  },
  {
    id: 12,
    name: "12. every returned row survives JSON.parse(JSON.stringify(row)) unchanged",
    async run(factory) {
      await withFixture(factory, async ({ host, seedSetting }) => {
        await seedSetting("OLLAMA_KEEP_ALIVE", "20m");
        const board = await host.db.storyboards.create({
          name: "JSON check",
          document: sampleDocument()
        });
        assertPlainJson(board, "storyboard row");

        const asset = await host.storage.assets.put(new Uint8Array([9, 8, 7]), {
          name: "json-check.bin",
          contentType: "application/octet-stream",
          metadata: { tag: "plain", count: 3 }
        });
        assertPlainJson(asset, "asset row");

        const setting = await host.db.settings.get("OLLAMA_KEEP_ALIVE");
        assert(setting !== null, "setting exists for JSON check");
        assertPlainJson(setting, "setting row");
      });
    }
  }
];
