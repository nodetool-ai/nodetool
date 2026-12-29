import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import {
  ByteLengthQueuingStrategy,
  CountQueuingStrategy,
  ReadableStream,
  TextDecoderStream,
  TextEncoderStream,
  TransformStream,
  WritableStream,
  installStreams
} from "../env/streams.mjs";

const guestDir = dirname(dirname(fileURLToPath(import.meta.url)));

test("ReadableStream -> TransformStream -> WritableStream pipeline", async () => {
  const readable = new ReadableStream(
    {
      start(controller) {
        controller.enqueue(1);
        controller.enqueue(2);
        controller.enqueue(3);
        controller.close();
      }
    },
    new CountQueuingStrategy({ highWaterMark: 4 })
  );

  const doubler = new TransformStream({
    transform(chunk, controller) {
      controller.enqueue(chunk * 2);
    }
  });

  const collected = [];
  const writable = new WritableStream({
    write(chunk) {
      collected.push(chunk);
    }
  });

  await readable.pipeThrough(doubler).pipeTo(writable);
  assert.deepEqual(collected, [2, 4, 6]);
});

test("TextEncoderStream and TextDecoderStream round-trip multibyte UTF-8 and split surrogates", async () => {
  const emoji = "😀"; // surrogate pair \uD83D \uDE00
  const inputChunks = ["hello ", emoji[0], emoji[1], " café"];

  const src = new ReadableStream({
    start(controller) {
      for (const c of inputChunks) controller.enqueue(c);
      controller.close();
    }
  });

  const encodedChunks = [];
  await src
    .pipeThrough(new TextEncoderStream())
    .pipeTo(
      new WritableStream(
        {
          write(chunk) {
            assert.ok(chunk instanceof Uint8Array);
            encodedChunks.push(chunk);
          }
        },
        new ByteLengthQueuingStrategy({ highWaterMark: 1024 })
      )
    );

  // Split every single byte individually into TextDecoderStream to test streaming UTF-8 assembly.
  const allBytes = new Uint8Array(encodedChunks.reduce((n, c) => n + c.byteLength, 0));
  let offset = 0;
  for (const c of encodedChunks) {
    allBytes.set(c, offset);
    offset += c.byteLength;
  }

  const byteStream = new ReadableStream({
    start(controller) {
      for (let i = 0; i < allBytes.length; i++) {
        controller.enqueue(allBytes.subarray(i, i + 1));
      }
      controller.close();
    }
  });

  let decoded = "";
  await byteStream.pipeThrough(new TextDecoderStream("utf-8")).pipeTo(
    new WritableStream({
      write(chunk) {
        decoded += chunk;
      }
    })
  );

  assert.equal(decoded, "hello 😀 café");
});

test("installStreams installs Web Streams globals on target", () => {
  const target = {};
  installStreams(target);
  for (const name of [
    "ReadableStream",
    "WritableStream",
    "TransformStream",
    "TextDecoderStream",
    "TextEncoderStream",
    "ByteLengthQueuingStrategy",
    "CountQueuingStrategy"
  ]) {
    assert.equal(typeof target[name], "function", `missing ${name}`);
  }
});

test("ASTRA-F-GUEST-11: bundled env/streams initializes AbortController before web-streams-polyfill so controller.signal works", async () => {
  const result = await build({
    entryPoints: [join(guestDir, "env", "streams.mjs")],
    bundle: true,
    format: "iife",
    globalName: "__StreamsMod",
    platform: "browser",
    write: false
  });
  const code = result.outputFiles[0].text;
  // Fresh VM realm WITHOUT preinstalled AbortController / AbortSignal (like QuickJS).
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    TextEncoder,
    TextDecoder,
    DOMException
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(code, ctx);
  assert.equal(typeof sandbox.AbortController, "function");
  assert.equal(typeof sandbox.AbortSignal, "function");

  const signalCheck = vm.runInContext(
    `(() => {
      let seenSignal = null;
      const ws = new __StreamsMod.WritableStream({
        start(controller) {
          seenSignal = controller.signal;
        }
      });
      return Boolean(seenSignal && seenSignal.aborted === false);
    })()`,
    ctx
  );
  assert.equal(signalCheck, true);
});
