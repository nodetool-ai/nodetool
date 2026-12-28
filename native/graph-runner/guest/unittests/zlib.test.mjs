import test from "node:test";
import assert from "node:assert/strict";
import * as nodeZlib from "node:zlib";
import zlibDefault, {
  crc32,
  createDeflate,
  createGzip,
  createGunzip,
  createInflate,
  createUnzip,
  deflate,
  deflateRawSync,
  deflateSync,
  gunzip,
  gunzipSync,
  gzip,
  gzipSync,
  inflate,
  inflateRawSync,
  inflateSync,
  unzipSync
} from "../host/zlib.mjs";
import { Readable, Writable, promises as streamPromises } from "../host/stream.mjs";

test("gzipSync/gunzipSync, deflateSync/inflateSync, deflateRawSync/inflateRawSync interoperate with Node node:zlib", () => {
  assert.equal(zlibDefault.gzipSync, gzipSync);
  const sample = Buffer.from("The quick brown fox jumps over the lazy dog. ".repeat(50), "utf8");

  // Guest compress -> Node decompress, and Node compress -> Guest decompress
  const gzGuest = gzipSync(sample);
  assert.deepEqual(nodeZlib.gunzipSync(gzGuest), sample);
  assert.deepEqual(gunzipSync(nodeZlib.gzipSync(sample)), sample);

  const dfGuest = deflateSync(sample);
  assert.deepEqual(nodeZlib.inflateSync(dfGuest), sample);
  assert.deepEqual(inflateSync(nodeZlib.deflateSync(sample)), sample);

  const rawGuest = deflateRawSync(sample);
  assert.deepEqual(nodeZlib.inflateRawSync(rawGuest), sample);
  assert.deepEqual(inflateRawSync(nodeZlib.deflateRawSync(sample)), sample);
});

test("crc32 matches Node's zlib.crc32 including incremental chaining", () => {
  const part1 = Buffer.from("hello ");
  const part2 = Buffer.from("world!");
  const combined = Buffer.concat([part1, part2]);

  assert.equal(crc32(combined), nodeZlib.crc32(combined));
  assert.equal(crc32(part2, crc32(part1)), nodeZlib.crc32(part2, nodeZlib.crc32(part1)));
  assert.equal(crc32("nodetool-guest"), nodeZlib.crc32("nodetool-guest"));
});

test("callback wrappers (gzip/gunzip/deflate/inflate) and streaming transforms work", async () => {
  const input = Buffer.from("async zlib payload ".repeat(20));

  const gz = await new Promise((resolve, reject) => gzip(input, (err, res) => (err ? reject(err) : resolve(res))));
  const out = await new Promise((resolve, reject) => gunzip(gz, (err, res) => (err ? reject(err) : resolve(res))));
  assert.deepEqual(out, input);

  const df = await new Promise((resolve, reject) => deflate(input, (err, res) => (err ? reject(err) : resolve(res))));
  const inf = await new Promise((resolve, reject) => inflate(df, (err, res) => (err ? reject(err) : resolve(res))));
  assert.deepEqual(inf, input);

  // Streaming gzip -> gunzip pipeline
  const chunks = [];
  const sink = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(Buffer.from(chunk));
      cb();
    }
  });
  await streamPromises.pipeline(
    Readable.from([Buffer.from("part-1-"), Buffer.from("part-2")], { objectMode: false }),
    createGzip(),
    createGunzip(),
    sink
  );
  assert.equal(Buffer.concat(chunks).toString("utf8"), "part-1-part-2");
});

test("ASTRA-F-GUEST-4: damaged gzip CRC32, gzip ISIZE, and zlib Adler-32 are rejected across sync, callback, and stream APIs", async () => {
  const gz = nodeZlib.gzipSync(Buffer.from("integrity check payload"));
  const badCrc = Buffer.from(gz);
  badCrc[badCrc.length - 8] ^= 0xff;
  const badSize = Buffer.from(gz);
  badSize[badSize.length - 1] ^= 0x01;

  const df = nodeZlib.deflateSync(Buffer.from("adler integrity payload"));
  const badAdler = Buffer.from(df);
  badAdler[badAdler.length - 1] ^= 0xff;

  assert.throws(() => gunzipSync(badCrc), /data check/i);
  assert.throws(() => gunzipSync(badSize), /length check/i);
  assert.throws(() => unzipSync(badCrc), /data check/i);
  assert.throws(() => inflateSync(badAdler), /data check/i);
  assert.throws(() => unzipSync(badAdler), /data check/i);

  // Callback APIs
  await assert.rejects(
    () => new Promise((res, rej) => gunzip(badCrc, (err, v) => (err ? rej(err) : res(v)))),
    /data check/i
  );
  await assert.rejects(
    () => new Promise((res, rej) => inflate(badAdler, (err, v) => (err ? rej(err) : res(v)))),
    /data check/i
  );

  // Streaming APIs
  const sink = () => new Writable({ write(_c, _e, cb) { cb(); } });
  await assert.rejects(
    () => streamPromises.pipeline(Readable.from([badCrc], { objectMode: false }), createGunzip(), sink()),
    /data check/i
  );
  await assert.rejects(
    () => streamPromises.pipeline(Readable.from([badSize], { objectMode: false }), createGunzip(), sink()),
    /length check/i
  );
  await assert.rejects(
    () => streamPromises.pipeline(Readable.from([badAdler], { objectMode: false }), createInflate(), sink()),
    /data check/i
  );
});

test("ASTRA-F-GUEST-5: concatenated gzip members decode completely in sync, callback, and streaming APIs", async () => {
  const concatGz = Buffer.concat([nodeZlib.gzipSync("foo"), nodeZlib.gzipSync("bar")]);
  assert.equal(gunzipSync(concatGz).toString("utf8"), "foobar");
  assert.equal(unzipSync(concatGz).toString("utf8"), "foobar");

  // Stream split 1 byte at a time across member boundary
  const oneByteChunks = Array.from(concatGz, (b) => Buffer.from([b]));
  const out = [];
  await streamPromises.pipeline(
    Readable.from(oneByteChunks, { objectMode: false }),
    createUnzip(),
    new Writable({
      write(chunk, _enc, cb) {
        out.push(Buffer.from(chunk));
        cb();
      }
    })
  );
  assert.equal(Buffer.concat(out).toString("utf8"), "foobar");

  // Trailing non-gzip garbage after a valid member must fail
  assert.throws(() => gunzipSync(Buffer.concat([nodeZlib.gzipSync("foo"), Buffer.from("junk")])), /header check/i);
});

test("ASTRA-F-GUEST-6: compression transforms copy/consume chunks before write callback so buffer reuse cannot corrupt output", async () => {
  for (const [createComp, decomp] of [
    [createGzip, nodeZlib.gunzipSync],
    [createDeflate, nodeZlib.inflateSync]
  ]) {
    const comp = createComp();
    const out = [];
    comp.on("data", (c) => out.push(Buffer.from(c)));
    const done = new Promise((resolve, reject) => {
      comp.once("end", resolve);
      comp.once("error", reject);
    });
    const buf = Buffer.from("one");
    comp.write(buf, () => {
      buf.fill(0x41); // reuse buffer immediately inside write callback
    });
    comp.end();
    await done;
    assert.equal(decomp(Buffer.concat(out)).toString("utf8"), "one");
  }
});

test("ASTRA-F-GUEST-26: zlib callback API does not invoke user callback twice when success callback throws", () => {
  let calls = 0;
  let caught = null;
  const scheduled = [];
  const origQueueMicrotask = globalThis.queueMicrotask;
  globalThis.queueMicrotask = (fn) => scheduled.push(fn);
  try {
    gzip(Buffer.from("hello"), (err, res) => {
      calls += 1;
      assert.equal(err, null);
      assert.ok(res.length > 0);
      throw new Error("zlib-cb-boom");
    });
    assert.equal(scheduled.length, 1);
    try {
      scheduled[0]();
    } catch (err) {
      caught = err;
    }
  } finally {
    globalThis.queueMicrotask = origQueueMicrotask;
  }
  assert.equal(calls, 1);
  assert.match(caught?.message ?? "", /zlib-cb-boom/);
});
