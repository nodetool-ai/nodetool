import test from "node:test";
import assert from "node:assert/strict";
import * as nodeZlib from "node:zlib";
import zlibDefault, {
  crc32,
  createGzip,
  createGunzip,
  deflate,
  deflateRawSync,
  deflateSync,
  gunzip,
  gunzipSync,
  gzip,
  gzipSync,
  inflate,
  inflateRawSync,
  inflateSync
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
