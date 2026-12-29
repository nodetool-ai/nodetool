import test from "node:test";
import assert from "node:assert/strict";
import EventEmitterDefault, { EventEmitter, once } from "../host/events.mjs";
import { AbortController } from "../env/abort-controller.mjs";

test("EventEmitter core API: on, once, off, addListener, removeListener, removeAllListeners, emit, listeners, listenerCount, setMaxListeners, eventNames", () => {
  assert.equal(EventEmitterDefault, EventEmitter);
  assert.equal(EventEmitter.EventEmitter, EventEmitter);

  const ee = new EventEmitter();
  assert.equal(ee.getMaxListeners(), EventEmitter.defaultMaxListeners);
  ee.setMaxListeners(25);
  assert.equal(ee.getMaxListeners(), 25);

  const log = [];
  const fnA = (v) => log.push(`a:${v}`);
  const fnB = (v) => log.push(`b:${v}`);
  const fnOnce = (v) => log.push(`once:${v}`);

  ee.on("msg", fnA);
  ee.addListener("msg", fnB);
  ee.once("msg", fnOnce);

  assert.equal(ee.listenerCount("msg"), 3);
  assert.deepEqual(ee.listeners("msg"), [fnA, fnB, fnOnce]);
  assert.deepEqual(ee.eventNames(), ["msg"]);

  assert.equal(ee.emit("msg", 1), true);
  assert.deepEqual(log, ["a:1", "b:1", "once:1"]);
  assert.equal(ee.listenerCount("msg"), 2);

  ee.off("msg", fnB);
  assert.equal(ee.emit("msg", 2), true);
  assert.deepEqual(log, ["a:1", "b:1", "once:1", "a:2"]);

  // Removing a once listener before it fires works via original listener ref.
  const neverCalled = () => log.push("never");
  ee.once("other", neverCalled);
  ee.removeListener("other", neverCalled);
  assert.equal(ee.emit("other"), false);

  ee.removeAllListeners("msg");
  assert.equal(ee.listenerCount("msg"), 0);
  assert.deepEqual(ee.eventNames(), []);
});

test("EventEmitter throws unhandled error events", () => {
  const ee = new EventEmitter();
  assert.throws(() => ee.emit("error", new Error("boom")), /boom/);
});

test("events.once resolves with emitted args and rejects on error or AbortSignal", async () => {
  const ee = new EventEmitter();
  queueMicrotask(() => ee.emit("ready", "ok", 42));
  assert.deepEqual(await once(ee, "ready"), ["ok", 42]);

  const ee2 = new EventEmitter();
  queueMicrotask(() => ee2.emit("error", new Error("failed")));
  await assert.rejects(() => once(ee2, "ready"), /failed/);

  const ee3 = new EventEmitter();
  const ac = new AbortController();
  ac.abort("stop");
  await assert.rejects(
    () => once(ee3, "ready", { signal: ac.signal }),
    (e) => e instanceof Error && e.name === "AbortError" && e.code === "ABORT_ERR" && e.cause === "stop"
  );
});
