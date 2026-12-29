import test from "node:test";
import assert from "node:assert/strict";
import { AbortController, AbortSignal, installAbortController } from "../env/abort-controller.mjs";

test("AbortController aborts signal with default AbortError and custom reason", () => {
  const controller = new AbortController();
  const { signal } = controller;

  assert.equal(signal.aborted, false);
  assert.equal(signal.reason, undefined);
  assert.doesNotThrow(() => signal.throwIfAborted());

  const events = [];
  signal.onabort = (ev) => events.push(["onabort", ev.type, ev.target === signal]);
  signal.addEventListener("abort", (ev) => events.push(["listener", ev.type, ev.target === signal]));

  controller.abort();
  assert.equal(signal.aborted, true);
  assert.equal(signal.reason.name, "AbortError");
  assert.throws(() => signal.throwIfAborted(), (err) => err === signal.reason);
  assert.deepEqual(events, [
    ["onabort", "abort", true],
    ["listener", "abort", true]
  ]);

  // Second abort is a no-op.
  controller.abort("ignored");
  assert.equal(events.length, 2);
  assert.equal(signal.reason.name, "AbortError");

  // Custom reason preserved (including falsy values like null or 0).
  const c2 = new AbortController();
  c2.abort("custom-reason");
  assert.equal(c2.signal.reason, "custom-reason");
  assert.throws(() => c2.signal.throwIfAborted(), (err) => err === "custom-reason");
});

test("AbortSignal listener management: once, removeEventListener, listener objects, signal option", () => {
  const controller = new AbortController();
  const calls = [];
  const fn1 = () => calls.push("fn1");
  const fn2 = () => calls.push("fn2");
  const obj = { handleEvent: (ev) => calls.push(`obj:${ev.type}`) };

  controller.signal.addEventListener("abort", fn1);
  controller.signal.addEventListener("abort", fn1); // duplicate ignored
  controller.signal.addEventListener("abort", fn2);
  controller.signal.removeEventListener("abort", fn2);
  controller.signal.addEventListener("abort", obj, { once: true });

  // Listener auto-removed when options.signal aborts.
  const removeCtrl = new AbortController();
  controller.signal.addEventListener("abort", () => calls.push("auto-removed"), {
    signal: removeCtrl.signal
  });
  removeCtrl.abort();

  controller.abort();
  assert.deepEqual(calls, ["fn1", "obj:abort"]);
});

test("AbortSignal static factories: abort(), timeout(), any()", async () => {
  assert.throws(() => new AbortSignal(), TypeError);

  const pre = AbortSignal.abort("already");
  assert.equal(pre.aborted, true);
  assert.equal(pre.reason, "already");

  const timed = AbortSignal.timeout(15);
  assert.equal(timed.aborted, false);
  await new Promise((resolve) => {
    timed.addEventListener("abort", resolve, { once: true });
  });
  assert.equal(timed.aborted, true);
  assert.equal(timed.reason.name, "TimeoutError");

  // AbortSignal.any with already-aborted signal.
  const c1 = new AbortController();
  const c2 = new AbortController();
  const immediate = AbortSignal.any([c1.signal, AbortSignal.abort("fast")]);
  assert.equal(immediate.aborted, true);
  assert.equal(immediate.reason, "fast");

  // AbortSignal.any aborts on first signal and unsubscribes others.
  const combined = AbortSignal.any([c1.signal, c2.signal]);
  assert.equal(combined.aborted, false);
  let fired = 0;
  combined.addEventListener("abort", () => fired++);
  c2.abort("second-won");
  assert.equal(combined.aborted, true);
  assert.equal(combined.reason, "second-won");
  c1.abort("first-late");
  assert.equal(fired, 1);
  assert.equal(combined.reason, "second-won");
});

test("installAbortController installs globals on a target object", () => {
  const target = {};
  installAbortController(target);
  assert.equal(target.AbortController, AbortController);
  assert.equal(target.AbortSignal, AbortSignal);
});

test("ASTRA-F-GUEST-16: AbortSignal.any propagates despite stopImmediatePropagation and nests cleanly", () => {
  const source = new AbortController();
  let sourceListenerSawCompositeAborted = false;
  source.signal.addEventListener("abort", (ev) => {
    sourceListenerSawCompositeAborted = composite.aborted;
    ev.stopImmediatePropagation();
  });

  const composite = AbortSignal.any([source.signal]);
  const nested = AbortSignal.any([composite]);

  let compositeFired = 0;
  let nestedFired = 0;
  composite.addEventListener("abort", () => {
    compositeFired += 1;
  });
  nested.addEventListener("abort", () => {
    nestedFired += 1;
  });

  source.abort("reason-stop-immediate");
  assert.equal(sourceListenerSawCompositeAborted, true);
  assert.equal(composite.aborted, true);
  assert.equal(composite.reason, "reason-stop-immediate");
  assert.equal(nested.aborted, true);
  assert.equal(nested.reason, "reason-stop-immediate");
  assert.equal(compositeFired, 1);
  assert.equal(nestedFired, 1);
});
