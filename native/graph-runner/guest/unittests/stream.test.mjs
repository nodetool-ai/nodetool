import test from "node:test";
import assert from "node:assert/strict";
import StreamDefault, {
  Duplex,
  PassThrough,
  Readable,
  Stream,
  Transform,
  Writable,
  finished,
  pipeline
} from "../host/stream.mjs";
import * as streamPromises from "../host/stream-promises.mjs";

test("Readable, Transform, PassThrough, Writable pipe and pipeline work end-to-end", async () => {
  assert.equal(StreamDefault, Stream);

  const src = Readable.from(["hello", " ", "world"], { objectMode: false });
  const upper = new Transform({
    transform(chunk, _enc, cb) {
      cb(null, Buffer.from(chunk.toString("utf8").toUpperCase()));
    }
  });
  const pass = new PassThrough();
  const out = [];
  const dest = new Writable({
    write(chunk, _enc, cb) {
      out.push(chunk.toString("utf8"));
      cb();
    }
  });

  await new Promise((resolve, reject) => {
    pipeline(src, upper, pass, dest, (err) => (err ? reject(err) : resolve()));
  });

  assert.equal(out.join(""), "HELLO WORLD");
});

test("stream/promises pipeline & finished propagate completion and errors", async () => {
  const src = Readable.from(["a", "b", "c"], { objectMode: true });
  const collected = [];
  const dest = new Writable({
    objectMode: true,
    write(chunk, _enc, cb) {
      collected.push(chunk);
      cb();
    }
  });

  await streamPromises.pipeline(src, dest);
  assert.deepEqual(collected, ["a", "b", "c"]);

  const failing = new Transform({
    transform(_chunk, _enc, cb) {
      cb(new Error("transform-boom"));
    }
  });
  const sink = new Writable({ write(_c, _e, cb) { cb(); } });
  await assert.rejects(
    () => streamPromises.pipeline(Readable.from(["x"], { objectMode: false }), failing, sink),
    /transform-boom/
  );

  // finished() on a Duplex
  const dup = new Duplex({
    read() {
      this.push("ping");
      this.push(null);
    },
    write(_chunk, _enc, cb) {
      cb();
    }
  });
  let finishedCalled = false;
  const donePromise = new Promise((resolve, reject) => {
    finished(dup, (err) => {
      finishedCalled = true;
      if (err) reject(err);
      else resolve();
    });
  });
  const chunks = [];
  dup.on("data", (c) => chunks.push(c.toString("utf8")));
  dup.end("in");
  await donePromise;
  assert.equal(finishedCalled, true);
  assert.deepEqual(chunks, ["ping"]);
});

test("Readable supports async iteration", async () => {
  const src = Readable.from([10, 20, 30], { objectMode: true });
  const seen = [];
  for await (const item of src) seen.push(item);
  assert.deepEqual(seen, [10, 20, 30]);
});
