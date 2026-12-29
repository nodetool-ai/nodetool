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
import { once as eventsOnce } from "../host/events.mjs";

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

test("ASTRA-F-GUEST-7: unpipe() detaches listeners so subsequent writes and end do not reach dest", async () => {
  const source = new PassThrough();
  const written = [];
  let ended = false;
  const dest = new Writable({
    write(chunk, _enc, cb) {
      written.push(chunk.toString("utf8"));
      cb();
    },
    final(cb) {
      ended = true;
      cb();
    }
  });
  source.pipe(dest);
  source.write("before");
  source.unpipe(dest);
  source.end("after");
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(written, ["before"]);
  assert.equal(ended, false);
});

test("ASTRA-F-GUEST-8: backpressure counts bytes and in-flight writes across Writable, Readable, and Transform", async () => {
  let releaseWrite;
  let drained = false;
  const w = new Writable({
    highWaterMark: 1,
    write(_chunk, _enc, cb) {
      releaseWrite = cb;
    }
  });
  w.on("drain", () => {
    drained = true;
  });
  // Single 3-byte in-flight write exceeds highWaterMark: 1 -> must return false.
  assert.equal(w.write(Buffer.from("abc")), false);
  assert.equal(drained, false);
  releaseWrite();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(drained, true);

  // Readable byte-mode highWaterMark counts bytes, not chunks.
  const r = new Readable({ highWaterMark: 4, read() {} });
  assert.equal(r.push(Buffer.from("ab")), true);
  assert.equal(r.push(Buffer.from("cd")), false);

  // Transform holds write callback when readable buffer hits highWaterMark.
  const t = new Transform({
    highWaterMark: 2,
    transform(chunk, _enc, cb) {
      cb(null, chunk);
    }
  });
  let writeDone = false;
  assert.equal(t.write(Buffer.from("abcd"), () => { writeDone = true; }), false);
  assert.equal(writeDone, false);
  assert.equal(t.read(4).toString("utf8"), "abcd");
  assert.equal(writeDone, true);
});

test("ASTRA-F-GUEST-17: Duplex/PassThrough emits close after both end and finish", async () => {
  const pt = new PassThrough();
  const events = [];
  pt.on("end", () => events.push("end"));
  pt.on("finish", () => events.push("finish"));
  pt.on("close", () => events.push("close"));
  pt.on("data", () => {});

  const done = streamPromises.finished(pt);
  pt.end("hello");
  await done;
  assert.equal(events.indexOf("close"), events.length - 1);
  assert.ok(events.includes("end") && events.includes("finish"));
});

test("ASTRA-F-GUEST-18: pipeline detects premature destination close and cleans up upstream listeners", async () => {
  const source = new Readable({ read() {} });
  const dest = new Writable({ write(_c, _e, cb) { cb(); } });
  const p = streamPromises.pipeline(source, dest);
  dest.end();
  await assert.rejects(() => p, /Premature close/i);
  assert.equal(source.readableEnded, false);
  assert.equal(source.destroyed, true);
  assert.equal(source.listenerCount("error"), 0);
});

test("ASTRA-F-GUEST-19: Readable.read(size) slices bytes and setEncoding preserves split multibyte UTF-8", async () => {
  const r = new Readable({ read() {} });
  r.push(Buffer.from("abcd"));
  r.push(null);
  assert.equal(r.read(1).toString("utf8"), "a");
  assert.equal(r.read(2).toString("utf8"), "bc");
  assert.equal(r.read(10).toString("utf8"), "d");
  assert.equal(r.read(), null);

  // Split 2-byte UTF-8 'é' (0xc3 0xa9) across two chunks
  const r2 = new Readable({ read() {} });
  r2.setEncoding("utf8");
  const pieces = [];
  r2.on("data", (s) => pieces.push(s));
  const ended = new Promise((res) => r2.once("end", res));
  r2.push(Buffer.from([0x63, 0x61, 0x66, 0xc3]));
  r2.push(Buffer.from([0xa9]));
  r2.push(null);
  await ended;
  assert.equal(pieces.join(""), "café");
});

test("ASTRA-F-GUEST-20: async iteration stops producing and destroys stream on early break", async () => {
  let produced = 0;
  let generatorClosed = false;
  function* gen() {
    try {
      for (let i = 0; i < 100; i++) {
        produced += 1;
        yield i;
      }
    } finally {
      generatorClosed = true;
    }
  }
  const r = Readable.from(gen());
  for await (const val of r) {
    assert.equal(val, 0);
    break;
  }
  assert.equal(produced, 1);
  assert.equal(generatorClosed, true);
  assert.equal(r.destroyed, true);
});

test("ASTRA-F-GUEST-21: Readable.from treats Buffer and string as single chunks and resolves promise items", async () => {
  const bufChunks = [];
  for await (const c of Readable.from(Buffer.from("ab"))) bufChunks.push(c);
  assert.equal(bufChunks.length, 1);
  assert.deepEqual(bufChunks[0], Buffer.from("ab"));

  const strChunks = [];
  for await (const c of Readable.from("hello")) strChunks.push(c);
  assert.deepEqual(strChunks, ["hello"]);

  const promiseChunks = [];
  for await (const c of Readable.from([Promise.resolve("p1"), Promise.resolve("p2")])) {
    promiseChunks.push(c);
  }
  assert.deepEqual(promiseChunks, ["p1", "p2"]);
});

test("ASTRA-F-GUEST-22: events.once(readable, 'data') and prependOnceListener activate flowing mode", async () => {
  const r = new Readable({
    read() {
      this.push("ready");
      this.push(null);
    }
  });
  const [chunk] = await eventsOnce(r, "data");
  assert.equal(chunk.toString("utf8"), "ready");

  const r2 = new Readable({
    read() {
      this.push("prepended");
      this.push(null);
    }
  });
  const got = await new Promise((resolve) => {
    r2.prependOnceListener("data", (c) => resolve(c.toString("utf8")));
  });
  assert.equal(got, "prepended");
});

test("ASTRA-F-GUEST-23: corked writable uncorks and finishes cleanly on end()", async () => {
  const written = [];
  const w = new Writable({
    write(chunk, _enc, cb) {
      written.push(chunk.toString("utf8"));
      queueMicrotask(cb);
    }
  });
  w.cork();
  w.cork();
  const finishedPromise = new Promise((resolve) => w.once("finish", resolve));
  w.end("x");
  await finishedPromise;
  assert.equal(w.writableFinished, true);
  assert.deepEqual(written, ["x"]);
});
