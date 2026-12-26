import assert from "node:assert/strict";
import test from "node:test";
import { binaryName, connectDaemon } from "./index.js";

test("binaryName resolves supported native-runtime platform packages and rejects unsupported targets", () => {
  assert.equal(
    binaryName("darwin", "arm64"),
    "@nodetool-ai/native-runtime-darwin-arm64"
  );
  assert.equal(
    binaryName("linux", "x64"),
    "@nodetool-ai/native-runtime-linux-x64"
  );
  assert.equal(
    binaryName("win32", "x64"),
    "@nodetool-ai/native-runtime-win32-x64"
  );
  assert.throws(() => binaryName("win32", "ia32"), /Unsupported platform/);
});

test("connectDaemon is exported as an async helper", () => {
  assert.equal(typeof connectDaemon, "function");
});
