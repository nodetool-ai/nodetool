// Run with the native tst_daemon_asset_references executable as the argument.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { openAssetDraft } from "./index.js";

const decoder = new TextDecoder("utf-8", { fatal: true });

function replyBody(reply) {
  return reply.payload?.length ? JSON.parse(decoder.decode(reply.payload)) : reply.result;
}

const child = spawn(process.argv[2], ["--stdio"], { stdio: ["pipe", "pipe", "inherit"] });
const exit = once(child, "exit");
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
const daemon = {
  welcome: {},
  connected: true,
  onReconnect() {
    return () => {};
  },
  async call(method, params, payload, options) {
    options?.assertWelcome?.(this.welcome);
    child.stdin.write(JSON.stringify({ method, params, payload: payload?.toString() }) + "\n");
    const line = await lines.next();
    if (line.done) throw Error("Fixture stopped");
    const reply = JSON.parse(line.value);
    if (reply.error) throw Error(reply.error);
    if (reply.payload) reply.payload = Buffer.from(reply.payload);
    return reply;
  }
};
try {
  const get = async (id) => replyBody(await daemon.call("rows.get", { kind: "asset", id }));
  const search = async (text, query = {}) =>
    replyBody(await daemon.call("rows.list", { kind: "asset", query: { ...query, search: text } }));
  const replaceBytes = async (id, bytes) => {
    const asset = await get(id);
    const { result } = await daemon.call("assets.stage", {
      name: String(asset.name),
      contentType: String(asset.content_type),
      projectId: typeof asset.project_id === "string" ? asset.project_id : undefined,
      replaceAssetId: asset.id
    });
    await writeFile(result.path, bytes, { flag: "r+" });
    return replyBody(await daemon.call("assets.replaceBytes", { id: asset.id, handle: result.handle }));
  };
  const removeEntityMarker = async (id, expectedMetadata) => {
    const metadata = { ...expectedMetadata };
    delete metadata.nodetool_entity;
    return replyBody(await daemon.call("assets.updateMetadata", { id, metadata, expectedMetadata }));
  };
  const remove = async (id) => replyBody(await daemon.call("assets.delete", { id }));

  const image = "a".repeat(32);
  const entity = "b".repeat(32);
  const other = "c".repeat(32);
  const page = await search("image", { project_id: "project" });
  assert.deepEqual(page.assets.map((asset) => asset.id), [image]);
  const before = await get(entity);
  assert.equal(before.metadata.nodetool_entity.reference_asset_id, image);
  assert.equal((await replaceBytes(image, Buffer.from("new pixels"))).id, image);
  await assert.rejects(remove(image), /entity/i);
  const updated = await removeEntityMarker(entity, before.metadata);
  assert.equal(updated.id, entity);
  assert.equal(updated.metadata?.nodetool_entity, undefined);
  await assert.rejects(removeEntityMarker(entity, before.metadata));
  const shot = (id) => ({ shots: [{ image_asset_id: id }] });
  const draft = await openAssetDraft({
    daemon,
    draftId: "board",
    kind: "storyboard",
    document: shot(image),
    onError: assert.fail
  });
  await assert.rejects(remove(image), /draft/i);
  await assert.rejects(draft.update(shot("d".repeat(32))));
  await assert.rejects(remove(image), /draft/i);
  await draft.update(shot(other));
  await assert.rejects(remove(other), /draft/i);
  await remove(image);
  await draft.release();
  await remove(other);
  assert.equal((await get(entity)).id, entity);
  console.log("PASS TypeScript ↔ native SQLite stores: search, replace, marker CAS, draft handover, delete");
} finally {
  child.stdin.end();
  assert.equal((await exit)[0], 0);
}
