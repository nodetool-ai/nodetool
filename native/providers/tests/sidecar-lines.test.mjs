// The built provider sidecar driven with raw JSON lines, for the cases that
// the C++ client never sends. NODETOOL_PROVIDER_SIDECAR_SCRIPT names the
// bundle (provider-sidecar.mjs).
// Run: NODETOOL_PROVIDER_SIDECAR_SCRIPT=<bundle> node --test native/providers/tests/sidecar-lines.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { test } from "node:test";

function startSidecar() {
  const script = process.env.NODETOOL_PROVIDER_SIDECAR_SCRIPT;
  assert.ok(script, "NODETOOL_PROVIDER_SIDECAR_SCRIPT is not set");
  const child = spawn(process.execPath, [script], { stdio: ["pipe", "pipe", "inherit"] });
  const lines = [];
  let changed = () => {};
  createInterface({ input: child.stdout }).on("line", (line) => {
    lines.push(JSON.parse(line));
    changed();
  });
  const send = (message) => child.stdin.write(JSON.stringify(message) + "\n");
  const waitFor = (match, ms = 10_000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no matching line in ${ms} ms: ${JSON.stringify(lines)}`)), ms);
      const check = () => {
        const found = lines.find(match);
        if (!found) return;
        clearTimeout(timer);
        changed = () => {};
        resolve(found);
      };
      changed = check;
      check();
    });
  const close = async () => {
    child.stdin.end();
    if (child.exitCode === null) await once(child, "exit");
  };
  send({ op: "configure", baseUrls: {}, publicFetch: "safe" });
  return { lines, send, waitFor, close };
}

test("a malformed approve, toolResult or cancel never ends the call it names", async () => {
  const sidecar = startSidecar();
  try {
    for (const method of ["approve", "toolResult", "cancel"]) {
      sidecar.send({ op: "call", method, id: 7, arg: "{not json" });
    }
    sidecar.send({ op: "call", method: "listModels", id: 8, arg: "[]" });
    await sidecar.waitFor((m) => m.op === "end" && m.id === 8);
    assert.deepEqual(sidecar.lines.filter((m) => m.id === 7), []);
  } finally {
    await sidecar.close();
  }
});
