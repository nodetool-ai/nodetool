import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createAssetConnection, createNativeAssetService } from "../src/native-assets.ts";

const reply = (value) => ({ payload: new TextEncoder().encode(JSON.stringify(value)) });

test("asset reads, search and subscriptions use the shared daemon", async () => {
  const calls = [];
  const cursor = { epoch: "daemon", seq: 5 };
  const page = { assets: [{ id: "image" }], next: "cursor" };
  const service = createNativeAssetService({
    async call(method, params) {
      calls.push({ method, params });
      return reply(page);
    },
    async subscribe(options) {
      assert.deepEqual(options.kinds, ["asset"]);
      assert.equal(options.projectId, "project");
      assert.deepEqual(options.since, cursor);
      options.onEvent({ kind: "asset", id: "image", change: "updated" });
      return { cursor, async unsubscribe() {} };
    }
  });
  assert.deepEqual(await service.list({ project_id: "project" }), page);
  assert.deepEqual(await service.search("%_A", { cursor: "second" }), page);
  assert.deepEqual(calls, [
    { method: "rows.list", params: { kind: "asset", query: { project_id: "project" } } },
    { method: "rows.list", params: { kind: "asset", query: { cursor: "second", search: "%_A" } } }
  ]);
  const events = [];
  const sub = await service.watch({ projectId: "project", since: cursor, onEvent: (event) => events.push(event) });
  assert.deepEqual(events, [{ kind: "asset", id: "image", change: "updated" }]);
  await sub.unsubscribe();
});

test("clearing an entity only writes metadata and keeps CAS fields", async () => {
  const before = { nodetool_entity: { kind: "location" }, keep: { x: 1 } };
  const service = createNativeAssetService({
    async call(method, params) {
      assert.equal(method, "assets.updateMetadata");
      assert.deepEqual(params, { id: "image", expectedMetadata: before, metadata: { keep: { x: 1 } } });
      return reply({ id: "image", metadata: params.metadata });
    }
  });
  assert.deepEqual(await service.removeEntityMarker("image", before), { id: "image", metadata: { keep: { x: 1 } } });
  assert.deepEqual(before.nodetool_entity, { kind: "location" });
});

test("replacement retains the id, publishes staged bytes, and discards on failure", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "nodetool-native-assets-"));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const path = join(directory, "staged");
  const asset = { id: "stable", name: "shot.png", content_type: "image/png", project_id: "project" };
  const bytes = Buffer.from("new pixels");
  const calls = [];
  let expectedUpdatedAt;
  let refuse = false;
  const welcome = {};
  const service = createNativeAssetService({
    welcome,
    async call(method, params, _, options) {
      calls.push(method);
      options?.assertWelcome(welcome);
      switch (method) {
        case "rows.get":
          return reply(asset);
        case "assets.stage":
          assert.equal(params.projectId, "project");
          assert.equal(params.replaceAssetId, asset.id);
          await writeFile(path, "");
          return { result: { handle: "temp", path } };
        case "assets.replaceBytes":
          assert.deepEqual(params, { id: "stable", handle: "temp", ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}) });
          assert.deepEqual(await readFile(path), bytes);
          if (refuse) throw new Error("replacement refused");
          return reply(asset);
        case "assets.discard":
          assert.deepEqual(params, { handle: "temp" });
          return { result: {} };
        default:
          assert.fail(method);
      }
    }
  });
  assert.equal((await service.replaceFile(asset.id, { bytes })).id, asset.id);
  refuse = true;
  expectedUpdatedAt = "stale";
  await assert.rejects(service.replaceFile(asset.id, { bytes }, expectedUpdatedAt), /replacement refused/);
  assert.deepEqual(calls, ["rows.get", "assets.stage", "assets.replaceBytes", "rows.get", "assets.stage", "assets.replaceBytes", "assets.discard"]);
});

test("synthetic folder rows use the result header and missing assets retain not_found", async () => {
  const folder = { id: "dir:project:Empty", name: "Empty", content_type: "folder" };
  const service = createNativeAssetService({
    async call(method, params) {
      if (method === "rows.get") return reply(null);
      assert.equal(method, "assets.createFolder");
      assert.deepEqual(params, { name: "Empty", projectId: "project", parentId: "" });
      return { result: folder };
    }
  });
  assert.deepEqual(await service.createFolder("Empty", "project"), folder);
  await assert.rejects(service.get("missing"), { code: "not_found" });
});

test("the dedicated asset writer opens lazily, retries and closes exactly once", async () => {
  let connects = 0, closes = 0;
  const connection = createAssetConnection(async () => {
    if (++connects === 1) throw Error("offline");
    return { async close() { closes++; } };
  });
  assert.equal(connects, 0);
  await assert.rejects(connection.service(), /offline/);
  await Promise.all([connection.service(), connection.service()]);
  assert.equal(connects, 2);
  await connection.close();
  await connection.close();
  assert.equal(closes, 1);
  await assert.rejects(connection.service(), /closed/);
});

test("shutdown closes an asset writer that connected after teardown began", async () => {
  let resolve;
  let closes = 0;
  const connection = createAssetConnection(() => new Promise(ok => { resolve = ok; }));
  const first = connection.service();
  const stopped = connection.close();
  resolve({ async close() { closes++; } });
  await assert.rejects(first, /closed/);
  await stopped;
  assert.equal(closes, 1);
});
