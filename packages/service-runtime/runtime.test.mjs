import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build as esbuild } from "esbuild";
import {
  binaryName,
  connectDaemon,
  documentBinary,
  draftRegistration,
  findDocumentBinary,
  openAssetDraft,
  openDocument,
  openSharedDocument,
  resolveDocumentBinary,
  saveToProject,
  subscribe,
  verifyEndpoint
} from "./index.js";

async function startMockDocumentServer(handler) {
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    const lines = createInterface({ input: socket });
    lines.on("line", (raw) => {
      const req = JSON.parse(raw);
      handler(req, (frame) => {
        if (!socket.destroyed) socket.write(JSON.stringify(frame) + "\n");
      }, socket);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    port,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

test("draft updates stay ordered even when one fails", async () => {
  const events = [];
  const daemon = {
    welcome: {},
    async call(method, params, payload, options) {
      assert.deepEqual(options.requireCapabilities, ["documents.draft-assets.v1"]);
      assert.equal(params.draftId, "one");
      if (method === "documents.draft.release") {
        events.push("released");
        return;
      }
      assert.equal(method, "documents.draft.register");
      const value = JSON.parse(payload).ref;
      if (value === 1) await new Promise((r) => setTimeout(r, 10));
      events.push(value);
      if (value === 2) throw Error("NOT_FOUND");
    }
  };
  const draft = draftRegistration(daemon, "one", "storyboard");
  const doc = { ref: 1 };
  const one = draft.register(doc);
  doc.ref = 2;
  const two = assert.rejects(draft.register(doc), /NOT_FOUND/);
  const three = draft.register({ ref: 3 });
  const end = draft.release();
  await assert.rejects(draft.register({}), /closed/);
  await Promise.all([one, two, three, end]);
  assert.deepEqual(events, [1, 2, 3, "released"]);
});

test("draftRegistration validates draftId, kind, and active daemon welcome", () => {
  const daemon = { welcome: {}, async call() {} };
  assert.throws(() => draftRegistration(daemon, "", "timeline"), /Invalid draft/);
  assert.throws(() => draftRegistration(daemon, "   ", "timeline"), /Invalid draft/);
  assert.throws(() => draftRegistration(daemon, "d1", ""), /Invalid draft/);
  assert.throws(() => draftRegistration({ welcome: null, async call() {} }, "d1", "timeline"), /No active daemon connection/);
});

test("reject unknown packages and malformed endpoints", () => {
  assert.equal(binaryName("darwin", "arm64"), "@nodetool-ai/native-runtime-darwin-arm64");
  assert.equal(binaryName("linux", "x64"), "@nodetool-ai/native-runtime-linux-x64");
  assert.equal(binaryName("win32", "x64"), "@nodetool-ai/native-runtime-win32-x64");
  assert.throws(() => binaryName("linux", "x86"), /Unsupported platform/);
  const valid = {
    service: "nodetool-document-service",
    protocolVersion: 2,
    port: 1122,
    token: "test",
    kind: "timeline"
  };
  assert.equal(verifyEndpoint(valid, "timeline"), valid);
  for (const kind of ["timeline", "storyboard", "script"]) {
    assert.equal(verifyEndpoint({ ...valid, kind, persistent: true }, kind).kind, kind);
  }
  for (const change of [
    { kind: "script" },
    { service: "other" },
    { port: 0 },
    { port: 65536 },
    { port: 1.5 },
    { protocolVersion: 9 },
    { token: "" }
  ]) {
    assert.throws(() => verifyEndpoint({ ...valid, ...change }, "timeline"), /Incompatible document service endpoint/);
  }
  assert.throws(() => verifyEndpoint(null, "timeline"), /Incompatible document service endpoint/);
});

test("documentBinary and findDocumentBinary validate env override strictly and fail closed on invalid overrides", () => {
  const prev = process.env.NODETOOL_DOCUMENT_SERVICE_PATH;
  const dir = mkdtempSync(join(tmpdir(), "nt-sr-bin-"));
  const existing = join(dir, "fake-doc-service");
  writeFileSync(existing, "#!/bin/sh\nexit 0\n");
  if (process.platform !== "win32") {
    chmodSync(existing, 0o755);
  }
  try {
    process.env.NODETOOL_DOCUMENT_SERVICE_PATH = `  ${existing}  `;
    assert.equal(documentBinary(), existing);
    assert.equal(findDocumentBinary(), existing);

    const missing = join(dir, "does-not-exist");
    process.env.NODETOOL_DOCUMENT_SERVICE_PATH = missing;
    assert.throws(() => documentBinary(), /Invalid NODETOOL_DOCUMENT_SERVICE_PATH override/);
    assert.equal(findDocumentBinary(), null);

    // Directory path is rejected
    process.env.NODETOOL_DOCUMENT_SERVICE_PATH = dir;
    assert.throws(() => documentBinary(), /Invalid NODETOOL_DOCUMENT_SERVICE_PATH override/);
    assert.equal(findDocumentBinary(), null);

    if (process.platform !== "win32") {
      const nonExec = join(dir, "non-exec-doc-service");
      writeFileSync(nonExec, "not executable\n");
      chmodSync(nonExec, 0o644);
      process.env.NODETOOL_DOCUMENT_SERVICE_PATH = nonExec;
      assert.throws(() => documentBinary(), /Invalid NODETOOL_DOCUMENT_SERVICE_PATH override/);
      assert.equal(findDocumentBinary(), null);
    }

    delete process.env.NODETOOL_DOCUMENT_SERVICE_PATH;
    const found = findDocumentBinary();
    if (found === null) {
      assert.throws(() => documentBinary(), /Incompatible document service package|Unsupported platform/);
    } else {
      assert.equal(documentBinary(), found);
    }
  } finally {
    if (prev === undefined) delete process.env.NODETOOL_DOCUMENT_SERVICE_PATH;
    else process.env.NODETOOL_DOCUMENT_SERVICE_PATH = prev;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("F3/ASTRA-2/SOL-3: relative, bare, and non-executable NODETOOL_DOCUMENT_SERVICE_PATH fail closed before spawn even with a CWD decoy", async () => {
  const prevOverride = process.env.NODETOOL_DOCUMENT_SERVICE_PATH;
  const prevPath = process.env.PATH;
  const origCwd = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "nt-sr-decoy-"));
  const seed = join(dir, "seed.json");
  const state = join(dir, "doc.state");
  const marker = join(dir, "decoy-executed.txt");
  const decoyName =
    process.platform === "win32"
      ? "timeline-document-service.exe"
      : "timeline-document-service";
  const decoyPath = join(dir, decoyName);
  const nonExecPath = join(dir, "non-exec-doc-service");
  writeFileSync(seed, JSON.stringify({ tracks: [], clips: [] }));
  writeFileSync(
    decoyPath,
    `#!${process.execPath}\nimport { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "RAN");\nprocess.exit(0);\n`,
    "utf8"
  );
  writeFileSync(nonExecPath, "not executable\n", "utf8");
  if (process.platform !== "win32") {
    chmodSync(decoyPath, 0o755);
    chmodSync(nonExecPath, 0o644);
  }
  const pathSep = process.platform === "win32" ? ";" : ":";
  try {
    process.chdir(dir);
    process.env.PATH = `${dir}${pathSep}${prevPath ?? ""}`;

    const invalidOverrides = [
      `./${decoyName}`,
      decoyName,
      join(dir, "missing-doc-service"),
      dir,
      ...(process.platform === "win32" ? [] : [nonExecPath])
    ];

    for (const badOverride of invalidOverrides) {
      process.env.NODETOOL_DOCUMENT_SERVICE_PATH = badOverride;
      assert.equal(findDocumentBinary(), null, `expected findDocumentBinary() === null for ${badOverride}`);
      assert.throws(
        () => documentBinary(),
        /Invalid NODETOOL_DOCUMENT_SERVICE_PATH override/,
        `expected documentBinary() to throw for ${badOverride}`
      );
      await assert.rejects(
        openDocument({ file: seed, kind: "timeline", state, shared: false }),
        /Invalid NODETOOL_DOCUMENT_SERVICE_PATH override/,
        `expected openDocument() to fail closed before spawn for ${badOverride}`
      );
      await assert.rejects(
        openSharedDocument({ file: seed, kind: "timeline", state }),
        /Invalid NODETOOL_DOCUMENT_SERVICE_PATH override/,
        `expected openSharedDocument() to fail closed before spawn for ${badOverride}`
      );
    }

    assert.equal(existsSync(marker), false, "CWD decoy executable must never be spawned");
  } finally {
    process.chdir(origCwd);
    if (prevOverride === undefined) delete process.env.NODETOOL_DOCUMENT_SERVICE_PATH;
    else process.env.NODETOOL_DOCUMENT_SERVICE_PATH = prevOverride;
    if (prevPath === undefined) delete process.env.PATH;
    else process.env.PATH = prevPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ASTRA2-9: explicit relative, bare, missing, and non-executable binary arguments fail closed before spawn even with a CWD decoy", async () => {
  const prevPath = process.env.PATH;
  const origCwd = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "nt-sr-explicit-decoy-"));
  const seed = join(dir, "seed.json");
  const state = join(dir, "doc.state");
  const marker = join(dir, "explicit-decoy-ran.txt");
  const decoyName =
    process.platform === "win32"
      ? "timeline-document-service.exe"
      : "timeline-document-service";
  const decoyPath = join(dir, decoyName);
  const nonExecPath = join(dir, "non-exec-explicit");
  writeFileSync(seed, JSON.stringify({ tracks: [], clips: [] }));
  writeFileSync(
    decoyPath,
    `#!${process.execPath}\nimport { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "RAN");\nprocess.exit(0);\n`,
    "utf8"
  );
  writeFileSync(nonExecPath, "not executable\n", "utf8");
  if (process.platform !== "win32") {
    chmodSync(decoyPath, 0o755);
    chmodSync(nonExecPath, 0o644);
  }
  const pathSep = process.platform === "win32" ? ";" : ":";
  try {
    process.chdir(dir);
    process.env.PATH = `${dir}${pathSep}${prevPath ?? ""}`;

    const badCases = [
      { binary: `./${decoyName}`, expectedReason: "invalid_override" },
      { binary: decoyName, expectedReason: "invalid_override" },
      { binary: join(dir, "missing-explicit-binary"), expectedReason: "invalid_override" },
      { binary: dir, expectedReason: "invalid_override" },
      { binary: "", expectedReason: "invalid_override" },
      { binary: "   ", expectedReason: "invalid_override" },
      ...(process.platform === "win32"
        ? []
        : [{ binary: nonExecPath, expectedReason: "not_executable" }])
    ];

    for (const { binary, expectedReason } of badCases) {
      const resolved = resolveDocumentBinary({ binary });
      assert.equal(resolved.status, "invalid", `expected invalid status for ${JSON.stringify(binary)}`);
      assert.equal(resolved.source, "explicit");
      assert.equal(resolved.reason, expectedReason);
      assert.equal(findDocumentBinary(binary), null);
      assert.throws(
        () => documentBinary(binary),
        new RegExp(`Invalid explicit document service binary \\(${expectedReason}\\)`)
      );
      await assert.rejects(
        openDocument({ file: seed, kind: "timeline", state, shared: false, binary }),
        new RegExp(`Invalid explicit document service binary \\(${expectedReason}\\)`)
      );
      await assert.rejects(
        openSharedDocument({ file: seed, kind: "timeline", state, binary }),
        new RegExp(`Invalid explicit document service binary \\(${expectedReason}\\)`)
      );
    }

    // Relative invocationDir is rejected as well.
    assert.equal(
      resolveDocumentBinary({ binary: `./${decoyName}`, invocationDir: "." }).status,
      "invalid"
    );
    await assert.rejects(
      openDocument({
        file: seed,
        kind: "timeline",
        state,
        shared: false,
        binary: `./${decoyName}`,
        invocationDir: "."
      }),
      /Invalid explicit document service binary \(invalid_override\)/
    );

    // Explicit relative binary IS resolved ONLY when paired with an explicit absolute invocationDir.
    const allowed = resolveDocumentBinary({
      binary: `./${decoyName}`,
      invocationDir: dir
    });
    assert.equal(allowed.status, "found");
    assert.equal(allowed.executable, decoyPath);
    assert.equal(documentBinary(`./${decoyName}`, { invocationDir: dir }), decoyPath);

    assert.equal(existsSync(marker), false, "CWD decoy executable must never be spawned");
  } finally {
    process.chdir(origCwd);
    if (prevPath === undefined) delete process.env.PATH;
    else process.env.PATH = prevPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an old draft cannot delete its replacement on reconnect", async () => {
  const daemon = {
    welcome: {},
    async call(method, params, payload, options) {
      options.assertWelcome(this.welcome);
    }
  };
  const original = draftRegistration(daemon, "one", "storyboard");
  await original.register({ shots: [] });
  daemon.welcome = {};
  const current = draftRegistration(daemon, "one", "storyboard");
  await current.register({ shots: [] });
  await assert.rejects(original.release(), /reconnected/);
  await current.release();
});

test("a reconnect restores the last accepted draft and release stops recovery", async () => {
  let notify;
  const seen = [];
  const errors = [];
  const daemon = {
    welcome: {},
    connected: true,
    onReconnect(fn) {
      notify = fn;
      return () => {
        notify = null;
      };
    },
    async call(method, params, payload, options) {
      options.assertWelcome(this.welcome);
      if (!payload) {
        seen.push("release");
        return;
      }
      const id = JSON.parse(payload).id;
      if (id === "missing") throw Error("missing");
      seen.push(id);
    }
  };
  await assert.rejects(
    openAssetDraft({ daemon, draftId: "a", kind: "timeline", document: { id: 1 } }),
    /error handler/
  );
  const draft = await openAssetDraft({
    daemon,
    draftId: "a",
    kind: "timeline",
    document: { id: 1 },
    onError: (e) => errors.push(e)
  });
  await draft.update({ id: 2 });
  await assert.rejects(draft.update({ id: "missing" }), /missing/);
  daemon.welcome = {};
  assert.equal(draft.protected, false);
  notify();
  await draft.update({ id: 3 });
  assert.equal(draft.protected, true);
  await draft.release();
  await draft.release();
  await assert.rejects(draft.update({ id: 4 }), /closed/);
  assert.equal(notify, null);
  assert.deepEqual(errors, []);
  assert.deepEqual(seen, [1, 2, 2, 3, "release"]);
});

test("openAssetDraft unsubscribes reconnect handler if initial register fails", async () => {
  let unsubscribed = false;
  const daemon = {
    welcome: {},
    connected: true,
    onReconnect() {
      return () => {
        unsubscribed = true;
      };
    },
    async call() {
      throw Error("MISSING_CAPABILITY");
    }
  };
  await assert.rejects(
    openAssetDraft({
      daemon,
      draftId: "b",
      kind: "script",
      document: { sections: [] },
      onError: () => {}
    }),
    /MISSING_CAPABILITY/
  );
  assert.equal(unsubscribed, true);
});

test("subscribe handles handshake, messages, oversized sends, and disconnect", async () => {
  const srv = await startMockDocumentServer((req, send, socket) => {
    if (req.op === "open") {
      if (req.token !== "secret") {
        socket.destroy();
        return;
      }
      send({
        type: "snapshot",
        kind: "storyboard",
        revision: 0,
        savedRevision: 0,
        history: { canUndo: false, canRedo: false, undoText: "", redoText: "" },
        document: { shots: [] }
      });
      return;
    }
    if (req.op === "read") {
      send({
        type: "snapshot",
        kind: "storyboard",
        revision: 1,
        savedRevision: 0,
        history: { canUndo: true, canRedo: false, undoText: "moveShot", redoText: "" },
        document: { shots: [{ id: "s1" }] }
      });
      socket.end();
    }
  });
  try {
    const endpoint = {
      service: "nodetool-document-service",
      protocolVersion: 2,
      kind: "storyboard",
      port: srv.port,
      token: "secret",
      persistent: true
    };
    const attached = await openDocument({ endpoint, kind: "storyboard" });
    assert.deepEqual(attached.endpoint, endpoint);
    await attached.release();

    const sub = await subscribe(endpoint, "storyboard");
    assert.equal(sub.snapshot.type, "snapshot");
    assert.equal(sub.snapshot.revision, 0);
    assert.throws(
      () => sub.send({ op: "edit", name: "x", payload: { big: "a".repeat(1048576) }, expectedRevision: 0, mutationId: "m" }),
      /oversized/
    );
    sub.send({ op: "read" });
    const nextMsg = await sub.next();
    assert.equal(nextMsg.type, "snapshot");
    assert.equal(nextMsg.revision, 1);
    await assert.rejects(sub.next(), /disconnected/);
    sub.close();
    assert.throws(() => sub.send({ op: "read" }), /Closed connection/);

    await assert.rejects(
      subscribe({ ...endpoint, token: "wrong" }, "storyboard"),
      /disconnected/
    );
  } finally {
    await srv.close();
  }
});

test("saveToProject validates args, skips broadcast frames, unwraps script/storyboard envelopes, and confirms row write", async () => {
  let currentDoc = { tracks: [], clips: [], markers: [] };
  let currentKind = "timeline";
  let currentSavedRevision = 2;
  let extraEvents = [];
  const srv = await startMockDocumentServer((req, send) => {
    if (req.op === "open") {
      const snapshot = {
        type: "snapshot",
        revision: currentSavedRevision,
        savedRevision: currentSavedRevision,
        history: { canUndo: false, canRedo: false, undoText: "", redoText: "" },
        document: currentDoc
      };
      if (currentKind !== "timeline") {
        snapshot.kind = currentKind;
      }
      send(snapshot);
      return;
    }
    if (req.op === "read_saved") {
      for (const ev of extraEvents) send(ev);
      send({ type: "saved_snapshot", revision: currentSavedRevision, document: currentDoc });
    }
  });
  try {
    const mkEndpoint = (kind, persistent = true) => ({
      service: "nodetool-document-service",
      protocolVersion: 2,
      kind,
      port: srv.port,
      token: "tok",
      persistent
    });

    await assert.rejects(
      saveToProject({
        endpoint: mkEndpoint("timeline", false),
        kind: "timeline",
        userId: "1",
        id: "tl-1",
        baseUpdatedAt: "2026-12-23T00:00:00Z",
        revision: 2,
        models: { async updateTimelineSequence() { return { id: "tl-1" }; } }
      }),
      /Invalid project save/
    );

    extraEvents = [
      { type: "changed", op: "edit", mutationId: "m1", baseRevision: 1, revision: 2, history: { canUndo: true, canRedo: false, undoText: "x", redoText: "" } },
      { type: "saved", revision: 2, savedRevision: 2, mutationId: "s1" }
    ];
    const timelineCalls = [];
    const savedTimeline = await saveToProject({
      endpoint: mkEndpoint("timeline"),
      kind: "timeline",
      userId: "1",
      id: "tl-1",
      baseUpdatedAt: "2026-12-23T00:00:00Z",
      revision: 2,
      models: {
        async updateTimelineSequence(args) {
          timelineCalls.push(args);
          return { id: args.id, updatedAt: "2026-12-23T00:01:00Z" };
        }
      }
    });
    assert.equal(savedTimeline.revision, 2);
    assert.equal(savedTimeline.row.id, "tl-1");
    assert.deepEqual(timelineCalls, [
      {
        userId: "1",
        id: "tl-1",
        baseUpdatedAt: "2026-12-23T00:00:00Z",
        sequence: { document: currentDoc }
      }
    ]);

    extraEvents = [];
    await assert.rejects(
      saveToProject({
        endpoint: mkEndpoint("timeline"),
        kind: "timeline",
        userId: "1",
        id: "tl-1",
        baseUpdatedAt: "2026-12-23T00:00:00Z",
        revision: 1,
        models: { async updateTimelineSequence() { return { id: "tl-1" }; } }
      }),
      /Stale or invalid checkpoint/
    );

    currentKind = "script";
    currentDoc = { id: "sc-1", document: { sections: [{ id: "sec1", lines: [] }] } };
    const scriptCalls = [];
    const savedScript = await saveToProject({
      endpoint: mkEndpoint("script"),
      kind: "script",
      userId: "1",
      id: "sc-1",
      baseUpdatedAt: "2026-12-23T00:00:00Z",
      revision: 2,
      models: {
        async updateScript(args) {
          scriptCalls.push(args);
          return { id: args.id };
        }
      }
    });
    assert.equal(savedScript.row.id, "sc-1");
    assert.deepEqual(scriptCalls[0].document, { sections: [{ id: "sec1", lines: [] }] });

    await assert.rejects(
      saveToProject({
        endpoint: mkEndpoint("script"),
        kind: "script",
        userId: "1",
        id: "other-script",
        baseUpdatedAt: "2026-12-23T00:00:00Z",
        revision: 2,
        models: { async updateScript() { return { id: "other-script" }; } }
      }),
      /another project row/
    );

    currentKind = "storyboard";
    currentDoc = { shots: [{ id: "shot-1" }] };
    await assert.rejects(
      saveToProject({
        endpoint: mkEndpoint("storyboard"),
        kind: "storyboard",
        userId: "1",
        id: "sb-1",
        baseUpdatedAt: "2026-12-23T00:00:00Z",
        revision: 2,
        models: { async updateStoryboard() { return null; } }
      }),
      /Project write not confirmed/
    );
  } finally {
    await srv.close();
  }
});

test("openDocument and openSharedDocument validate arguments and pool sessions", async () => {
  await assert.rejects(openDocument({ file: "x.json", kind: "invalid" }), /Unknown document kind/);
  await assert.rejects(
    openDocument({
      file: "x.json",
      endpoint: {
        service: "nodetool-document-service",
        protocolVersion: 2,
        kind: "timeline",
        port: 1234,
        token: "t"
      }
    }),
    /Attach using endpoint only/
  );
  await assert.rejects(openSharedDocument({ file: "x.json", kind: "timeline" }), /Persistent session required/);
  await assert.rejects(
    openSharedDocument({ file: "x.json", kind: "invalid", state: "x.state" }),
    /Persistent session required/
  );

  const dir = mkdtempSync(join(tmpdir(), "nt-sr-open-"));
  const seed = join(dir, "seed.json");
  writeFileSync(seed, JSON.stringify({ tracks: [], clips: [] }));
  try {
    await assert.rejects(openDocument({ file: seed, state: seed }), /separate checkpoint/);
    await assert.rejects(openSharedDocument({ file: seed, state: seed }), /separate checkpoint/);

    if (process.platform !== "win32") {
      const fakeBin = join(dir, "fake-service.mjs");
      writeFileSync(
        fakeBin,
        `#!${process.execPath}
import { createServer } from "node:net";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
const persistent = args.includes("--state");
const kind = args.includes("--storyboard") ? "storyboard" : args.includes("--script") ? "script" : "timeline";
const token = "mock-token-" + process.pid;
const server = createServer((socket) => {
  const lines = createInterface({ input: socket });
  if (persistent) {
    socket.on("close", () => server.close(() => process.exit(0)));
  }
  lines.on("line", (raw) => {
    const req = JSON.parse(raw);
    if (req.op === "open" && req.token === token) {
      socket.write(JSON.stringify({
        type: "snapshot",
        ...(kind === "timeline" ? {} : { kind }),
        revision: 0,
        ...(persistent ? { savedRevision: 0 } : {}),
        history: { canUndo: false, canRedo: false, undoText: "", redoText: "" },
        document: kind === "script" ? { sections: [] } : kind === "storyboard" ? { shots: [] } : { tracks: [], clips: [] }
      }) + "\\n");
    }
  });
});
server.listen(0, "127.0.0.1", () => {
  const { port } = server.address();
  process.stdout.write(JSON.stringify({
    service: "nodetool-document-service",
    protocolVersion: 2,
    kind,
    port,
    token,
    persistent
  }) + "\\n");
});
if (args.includes("--exit-on-stdin-close")) {
  process.stdin.resume();
  process.stdin.once("end", () => server.close(() => process.exit(0)));
}
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`,
        "utf8"
      );
      chmodSync(fakeBin, 0o755);

      const state = join(dir, "doc.state");
      const [h1, h2] = await Promise.all([
        openDocument({ file: seed, kind: "timeline", binary: fakeBin }),
        openDocument({ file: seed, kind: "timeline", binary: fakeBin })
      ]);
      assert.equal(h1.endpoint.port, h2.endpoint.port);
      assert.equal(h1.endpoint.persistent, false);
      await assert.rejects(
        openDocument({ file: seed, kind: "script", binary: fakeBin }),
        /Incompatible active session/
      );
      await h1.release();
      await h2.release();

      const shared = await openSharedDocument({ file: seed, kind: "script", state, binary: fakeBin });
      assert.equal(shared.endpoint.persistent, true);
      assert.equal(shared.endpoint.kind, "script");
      await shared.release();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CB2-5: openDocument with state and shared:false launches owned --state child and awaits exit on release", async () => {
  if (process.platform === "win32") return;
  const dir = mkdtempSync(join(tmpdir(), "nt-sr-nonshared-"));
  const seed = join(dir, "seed.json");
  const state = join(dir, "checkpoint");
  const metaPath = join(dir, "meta.json");
  const fakeBin = join(dir, "fake-nonshared.mjs");
  writeFileSync(seed, JSON.stringify({ tracks: [], clips: [] }));
  writeFileSync(
    fakeBin,
    `#!${process.execPath}
import { writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
const persistent = args.includes("--state");
const shared = args.includes("--shared");
writeFileSync(${JSON.stringify(metaPath)}, JSON.stringify({ pid: process.pid, args, shared, persistent }));
const token = "tok-" + process.pid;
const server = createServer((socket) => {
  const lines = createInterface({ input: socket });
  if (shared) {
    socket.on("close", () => setTimeout(() => server.close(() => process.exit(0)), 3000));
  }
  lines.on("line", (raw) => {
    const req = JSON.parse(raw);
    if (req.op === "open" && req.token === token) {
      socket.write(JSON.stringify({
        type: "snapshot",
        revision: 0,
        savedRevision: 0,
        history: { canUndo: false, canRedo: false, undoText: "", redoText: "" },
        document: { tracks: [], clips: [] }
      }) + "\\n");
    }
  });
});
server.listen(0, "127.0.0.1", () => {
  const { port } = server.address();
  process.stdout.write(JSON.stringify({
    service: "nodetool-document-service",
    protocolVersion: 2,
    kind: "timeline",
    port,
    token,
    persistent
  }) + "\\n");
});
if (args.includes("--exit-on-stdin-close")) {
  process.stdin.resume();
  process.stdin.once("end", () => server.close(() => process.exit(0)));
}
process.on("SIGTERM", () => server.close(() => process.exit(0)));
`,
    "utf8"
  );
  chmodSync(fakeBin, 0o755);

  let handle;
  let handle2;
  let pidToKill = null;
  try {
    handle = await openDocument({
      file: seed,
      kind: "timeline",
      state,
      shared: false,
      binary: fakeBin
    });
    const meta = JSON.parse(readFileSync(metaPath, "utf8"));
    pidToKill = meta.pid;
    assert.equal(handle.endpoint.persistent, true);
    assert.ok(handle.disconnected instanceof Promise, "expected disconnected promise for owned child");

    assert.equal(meta.persistent, true);
    assert.equal(meta.shared, false);
    assert.ok(meta.args.includes("--state"));
    assert.ok(!meta.args.includes("--shared"));
    assert.ok(meta.args.includes("--exit-on-stdin-close"), "non-shared child must receive --exit-on-stdin-close");

    await handle.release();
    handle = null;
    assert.throws(() => process.kill(meta.pid, 0), /ESRCH/);
    pidToKill = null;

    // Verify unexpected child exit resolves disconnected promise in non-shared mode.
    handle2 = await openDocument({
      file: seed,
      kind: "timeline",
      state,
      shared: false,
      binary: fakeBin
    });
    const meta2 = JSON.parse(readFileSync(metaPath, "utf8"));
    pidToKill = meta2.pid;
    process.kill(meta2.pid, "SIGTERM");
    await handle2.disconnected;
    await handle2.release();
    handle2 = null;
    pidToKill = null;
  } finally {
    await handle?.release().catch(() => {});
    await handle2?.release().catch(() => {});
    if (pidToKill !== null) {
      try { process.kill(pidToKill, "SIGKILL"); } catch {}
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("OP-ARCH-13: private child exits cleanly on stdin close without premature kill", async (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX shebang mock binary test runs on non-Windows hosts");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "nt-sr-grace-clean-"));
  const seed = join(dir, "seed.json");
  const state = join(dir, "checkpoint");
  const eventsPath = join(dir, "events.ndjson");
  const pidPath = join(dir, "pid.txt");
  const fakeBin = join(dir, "fake-grace-clean.mjs");
  writeFileSync(seed, JSON.stringify({ tracks: [], clips: [] }));
  writeFileSync(
    fakeBin,
    `#!${process.execPath}
import { appendFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
const args = process.argv.slice(2);
writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));
const record = (event) => appendFileSync(${JSON.stringify(eventsPath)}, JSON.stringify({ event, at: Date.now() }) + "\\n");
const server = createServer(() => {});
server.listen(0, "127.0.0.1", () => {
  const { port } = server.address();
  process.stdout.write(JSON.stringify({
    service: "nodetool-document-service",
    protocolVersion: 2,
    kind: "timeline",
    port,
    token: "tok-" + process.pid,
    persistent: args.includes("--state")
  }) + "\\n");
});
process.stdin.resume();
process.stdin.once("end", () => {
  record("stdin-end");
  // Delay slightly so an immediate child.kill() after stdin.end() would beat clean shutdown.
  setTimeout(() => {
    record("clean-exit");
    server.close(() => process.exit(0));
  }, 150);
});
process.on("SIGTERM", () => {
  record("sigterm");
  server.close(() => process.exit(143));
});
`,
    "utf8"
  );
  chmodSync(fakeBin, 0o755);

  let handle = null;
  let childPid = null;
  try {
    handle = await openDocument({
      file: seed,
      kind: "timeline",
      state,
      shared: false,
      binary: fakeBin
    });
    childPid = Number(readFileSync(pidPath, "utf8").trim());
    const startedAt = Date.now();
    await handle.release();
    const elapsedMs = Date.now() - startedAt;
    const exitInfo = await handle.disconnected;
    handle = null;

    const events = readFileSync(eventsPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      events.map((e) => e.event),
      ["stdin-end", "clean-exit"],
      "expected child to exit cleanly from stdin close without receiving SIGTERM"
    );
    assert.deepEqual(exitInfo, { code: 0, signal: null });
    assert.ok(elapsedMs < 4000, `expected prompt clean exit, took ${elapsedMs}ms`);
    assert.throws(() => process.kill(childPid, 0), /ESRCH/);
    childPid = null;
  } finally {
    await handle?.release().catch(() => {});
    if (childPid !== null) {
      try { process.kill(childPid, "SIGKILL"); } catch {}
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("OP-ARCH-13: private child that ignores stdin close is terminated after the grace window", async (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX shebang mock binary test runs on non-Windows hosts");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "nt-sr-grace-kill-"));
  const seed = join(dir, "seed.json");
  const state = join(dir, "checkpoint");
  const eventsPath = join(dir, "events.ndjson");
  const pidPath = join(dir, "pid.txt");
  const fakeBin = join(dir, "fake-grace-ignore.mjs");
  writeFileSync(seed, JSON.stringify({ tracks: [], clips: [] }));
  writeFileSync(
    fakeBin,
    `#!${process.execPath}
import { appendFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
const args = process.argv.slice(2);
writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));
const record = (event) => appendFileSync(${JSON.stringify(eventsPath)}, JSON.stringify({ event, at: Date.now() }) + "\\n");
const server = createServer(() => {});
server.listen(0, "127.0.0.1", () => {
  const { port } = server.address();
  process.stdout.write(JSON.stringify({
    service: "nodetool-document-service",
    protocolVersion: 2,
    kind: "timeline",
    port,
    token: "tok-" + process.pid,
    persistent: args.includes("--state")
  }) + "\\n");
});
process.stdin.resume();
process.stdin.once("end", () => {
  record("stdin-end");
  // Intentionally ignore stdin close so terminateChild must escalate after its grace window.
});
process.on("SIGTERM", () => {
  record("sigterm");
  server.close(() => process.exit(0));
});
`,
    "utf8"
  );
  chmodSync(fakeBin, 0o755);

  let handle = null;
  let childPid = null;
  try {
    handle = await openDocument({
      file: seed,
      kind: "timeline",
      state,
      shared: false,
      binary: fakeBin
    });
    childPid = Number(readFileSync(pidPath, "utf8").trim());
    const startedAt = Date.now();
    await handle.release();
    const elapsedMs = Date.now() - startedAt;
    const exitInfo = await handle.disconnected;
    handle = null;

    const events = readFileSync(eventsPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(events.map((e) => e.event), ["stdin-end", "sigterm"]);
    const graceObservedMs = events[1].at - events[0].at;
    assert.ok(
      graceObservedMs >= 800,
      `expected SIGTERM only after stdin-close grace window, observed ${graceObservedMs}ms`
    );
    assert.ok(elapsedMs < 4000, `expected bounded termination after grace window, took ${elapsedMs}ms`);
    assert.deepEqual(exitInfo, { code: 0, signal: null });
    assert.throws(() => process.kill(childPid, 0), /ESRCH/);
    childPid = null;
  } finally {
    await handle?.release().catch(() => {});
    if (childPid !== null) {
      try { process.kill(childPid, "SIGKILL"); } catch {}
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CA-ARCH-14: launch() startup failure awaits owned child termination before rejecting", async (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX shebang mock binary test runs on non-Windows hosts");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "nt-sr-startup-fail-"));
  const seed = join(dir, "seed.json");
  const state = join(dir, "checkpoint");
  const pidPath = join(dir, "pid.txt");
  const exitMarkerPath = join(dir, "exited.txt");
  const delayedBin = join(dir, "fake-bad-endpoint.mjs");
  const stubbornBin = join(dir, "fake-stubborn-bad-json.mjs");
  writeFileSync(seed, JSON.stringify({ tracks: [], clips: [] }));
  writeFileSync(
    delayedBin,
    `#!${process.execPath}
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));
process.on("SIGTERM", () => {
  // Delay exit so launch() returning before awaiting termination leaves the child alive.
  setTimeout(() => {
    writeFileSync(${JSON.stringify(exitMarkerPath)}, "exited");
    process.exit(0);
  }, 200);
});
process.stdout.write(JSON.stringify({
  service: "nodetool-document-service",
  protocolVersion: 1,
  kind: "timeline",
  port: 4321,
  token: "bad-proto",
  persistent: true
}) + "\\n");
setInterval(() => {}, 10_000);
`,
    "utf8"
  );
  chmodSync(delayedBin, 0o755);

  writeFileSync(
    stubbornBin,
    `#!${process.execPath}
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));
process.on("SIGTERM", () => {
  // Ignore SIGTERM so launch() must escalate to SIGKILL and wait for exit.
});
process.stdout.write("not-valid-json\\n");
setInterval(() => {}, 10_000);
`,
    "utf8"
  );
  chmodSync(stubbornBin, 0o755);

  const pidsToKill = [];
  try {
    // 1. Incompatible endpoint: launch() must wait for delayed SIGTERM exit before rejecting.
    await assert.rejects(
      openDocument({
        file: seed,
        kind: "timeline",
        state,
        shared: false,
        binary: delayedBin
      }),
      /Incompatible document service endpoint/
    );
    const delayedPid = Number(readFileSync(pidPath, "utf8").trim());
    pidsToKill.push(delayedPid);
    assert.equal(existsSync(exitMarkerPath), true, "expected child exit marker before openDocument rejected");
    assert.throws(() => process.kill(delayedPid, 0), /ESRCH/, "expected owned child to be exited before rejection");

    // 2. Malformed JSON + ignored SIGTERM: launch() must escalate to SIGKILL and await exit before rejecting.
    await assert.rejects(
      openDocument({
        file: seed,
        kind: "timeline",
        state,
        shared: false,
        binary: stubbornBin
      }),
      SyntaxError
    );
    const stubbornPid = Number(readFileSync(pidPath, "utf8").trim());
    pidsToKill.push(stubbornPid);
    assert.throws(() => process.kill(stubbornPid, 0), /ESRCH/, "expected stubborn child to be SIGKILLed before rejection");
  } finally {
    for (const pid of pidsToKill) {
      if (Number.isInteger(pid) && pid > 0) {
        try { process.kill(pid, "SIGKILL"); } catch {}
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("F12/ASTRA-8: private child exits cleanly on stdin close during startup failure without premature SIGTERM", async (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX shebang mock binary test runs on non-Windows hosts");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "nt-sr-startup-stdin-"));
  const seed = join(dir, "seed.json");
  const state = join(dir, "checkpoint");
  const pidPath = join(dir, "pid.txt");
  const eventsPath = join(dir, "events.ndjson");
  const fakeBin = join(dir, "fake-stdin-startup-fail.mjs");
  writeFileSync(seed, JSON.stringify({ tracks: [], clips: [] }));
  writeFileSync(
    fakeBin,
    `#!${process.execPath}
import { appendFileSync, writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));
const record = (event) => appendFileSync(${JSON.stringify(eventsPath)}, JSON.stringify({ event }) + "\\n");
process.stdin.resume();
process.stdin.once("end", () => {
  record("stdin-end");
  // Delay exit so premature SIGTERM (before stdin-close grace) would race and arrive first.
  setTimeout(() => {
    record("clean-exit");
    process.exit(0);
  }, 150);
});
process.on("SIGTERM", () => {
  record("sigterm");
  process.exit(143);
});
// Emit incompatible endpoint so launch() enters its startup-failure catch path.
process.stdout.write(JSON.stringify({
  service: "nodetool-document-service",
  protocolVersion: 1,
  kind: "timeline",
  port: 4321,
  token: "bad-proto",
  persistent: true
}) + "\\n");
`,
    "utf8"
  );
  chmodSync(fakeBin, 0o755);

  let childPid = null;
  try {
    await assert.rejects(
      openDocument({
        file: seed,
        kind: "timeline",
        state,
        shared: false,
        binary: fakeBin
      }),
      (err) => {
        assert.match(err.message, /Incompatible document service endpoint/);
        assert.equal(err.terminationError, undefined);
        assert.equal(err.terminationUnconfirmed, undefined);
        assert.equal(err.exitConfirmed, undefined);
        return true;
      }
    );
    childPid = Number(readFileSync(pidPath, "utf8").trim());
    const events = readFileSync(eventsPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).event);
    assert.deepEqual(
      events,
      ["stdin-end", "clean-exit"],
      "expected private child to exit cleanly via stdin close on startup failure without premature SIGTERM"
    );
    assert.throws(() => process.kill(childPid, 0), /ESRCH/);
    childPid = null;
  } finally {
    if (childPid !== null) {
      try { process.kill(childPid, "SIGKILL"); } catch {}
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("F12/ASTRA-8: launch() startup failure surfaces failed and timed-out termination alongside the startup error", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nt-sr-term-fail-"));
  const seedFail = join(dir, "seed-fail.json");
  const seedTimeout = join(dir, "seed-timeout.json");
  const fakeBin = join(dir, "fake-doc-service");
  writeFileSync(seedFail, JSON.stringify({ tracks: [], clips: [] }));
  writeFileSync(seedTimeout, JSON.stringify({ tracks: [], clips: [] }));
  writeFileSync(fakeBin, "#!/bin/sh\nexit 0\n");
  if (process.platform !== "win32") {
    chmodSync(fakeBin, 0o755);
  }

  const bundled = await esbuild({
    entryPoints: [fileURLToPath(new URL("./index.js", import.meta.url))],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    external: ["@nodetool-ai/daemon-client"],
    plugins: [
      {
        name: "mock-child-process",
        setup(build) {
          build.onResolve({ filter: /^node:child_process$/ }, () => ({
            path: "mock-child-process",
            namespace: "mock-cp"
          }));
          build.onLoad({ filter: /.*/, namespace: "mock-cp" }, () => ({
            contents: "export const spawn = (...args) => globalThis.__ntMockSpawn(...args);",
            loader: "js"
          }));
          build.onResolve({ filter: /^@nodetool-ai\/native-runtime$/ }, () => ({
            path: "stub-native-runtime",
            namespace: "stub-nr"
          }));
          build.onLoad({ filter: /.*/, namespace: "stub-nr" }, () => ({
            contents:
              'export const resolveDocumentService = (explicitPath) => explicitPath ? { status: "found", service: "timeline-document-service", source: "explicit", executable: explicitPath, installationRoot: "", assets: {} } : { status: "unavailable", service: "timeline-document-service", reason: "not_installed", detail: "not installed" }; export const isSupportedNativeRuntimePlatform = () => true; export const nativeRuntimePlatformPackageName = (p, a) => "@nodetool-ai/native-runtime-" + p + "-" + a;',
            loader: "js"
          }));
        }
      }
    ]
  });
  const modulePath = join(dir, "service-runtime-mocked.mjs");
  writeFileSync(modulePath, bundled.outputFiles[0].text, "utf8");
  const prevMockSpawn = globalThis.__ntMockSpawn;

  const createFakeChild = (killImpl) => {
    const child = new EventEmitter();
    child.pid = 99_999;
    child.exitCode = null;
    child.signalCode = null;
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.unref = () => {};
    child.kill = killImpl;
    process.nextTick(() => {
      child.stdout.write(
        JSON.stringify({
          service: "nodetool-document-service",
          protocolVersion: 1,
          kind: "timeline",
          port: 4321,
          token: "bad-proto",
          persistent: true
        }) + "\n"
      );
    });
    return child;
  };

  try {
    const mod = await import(pathToFileURL(modulePath).href);

    // 1. Failed termination (kill throws EPERM): preserves startup error, attaches terminationUnconfirmed + exitConfirmed.
    const killSignals1 = [];
    let fakeChild1 = null;
    globalThis.__ntMockSpawn = () => {
      fakeChild1 = createFakeChild((sig) => {
        killSignals1.push(sig ?? "SIGTERM");
        const err = new Error("kill EPERM");
        err.code = "EPERM";
        throw err;
      });
      return fakeChild1;
    };
    let err1 = null;
    await assert.rejects(
      mod.openSharedDocument({
        file: seedFail,
        kind: "timeline",
        state: join(dir, "state-fail"),
        binary: fakeBin
      }),
      (err) => {
        err1 = err;
        assert.match(err.message, /Incompatible document service endpoint/);
        assert.match(err.message, /child termination unconfirmed/);
        assert.match(err.message, /kill EPERM/);
        assert.match(err.cause?.message ?? "", /Incompatible document service endpoint/);
        assert.match(err.terminationError?.message ?? "", /kill EPERM/);
        assert.equal(err.terminationUnconfirmed, true);
        assert.ok(err.exitConfirmed instanceof Promise);
        return true;
      }
    );
    assert.deepEqual(killSignals1, ["SIGTERM", "SIGKILL"]);
    let err1Exited = false;
    const err1ExitWatcher = err1.exitConfirmed.then((info) => {
      err1Exited = true;
      return info;
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(err1Exited, false, "exitConfirmed must remain pending while child is alive");
    fakeChild1.exitCode = 0;
    fakeChild1.emit("exit", 0, null);
    assert.deepEqual(await err1ExitWatcher, { code: 0, signal: null });
    assert.equal(err1Exited, true);

    // 2. Timed-out termination on a private child: stdin close -> SIGTERM -> SIGKILL -> deadline timeout
    //    surfaces alongside startup error, attaches terminationUnconfirmed + exitConfirmed, and holds session slot until exit.
    const killSignals2 = [];
    let stdinEnded = false;
    let fakeChild2 = null;
    t.mock.timers.enable({ apis: ["setTimeout"] });
    globalThis.__ntMockSpawn = () => {
      fakeChild2 = createFakeChild((sig) => {
        killSignals2.push(sig ?? "SIGTERM");
        return true;
      });
      fakeChild2.stdin.on("finish", () => {
        stdinEnded = true;
      });
      return fakeChild2;
    };

    const pending = mod.openDocument({
      file: seedTimeout,
      kind: "timeline",
      state: join(dir, "state-timeout"),
      shared: false,
      binary: fakeBin
    });
    // Allow nextTick bad endpoint line and startup catch path to initiate terminateChild().
    for (let i = 0; i < 6; i += 1) {
      await new Promise((r) => setImmediate(r));
    }
    assert.equal(stdinEnded, true, "expected private child stdin to be closed before signaling");
    assert.deepEqual(killSignals2, [], "expected no SIGTERM before stdin-close grace expires");

    t.mock.timers.tick(1000);
    assert.deepEqual(killSignals2, ["SIGTERM"]);
    t.mock.timers.tick(2000);
    assert.deepEqual(killSignals2, ["SIGTERM", "SIGKILL"]);
    t.mock.timers.tick(10_000);

    let err2 = null;
    await assert.rejects(pending, (err) => {
      err2 = err;
      assert.match(err.message, /Incompatible document service endpoint/);
      assert.match(err.message, /child termination unconfirmed/);
      assert.match(err.message, /Service timeout/);
      assert.match(err.cause?.message ?? "", /Incompatible document service endpoint/);
      assert.match(err.terminationError?.message ?? "", /Service timeout/);
      assert.equal(err.terminationUnconfirmed, true);
      assert.ok(err.exitConfirmed instanceof Promise);
      return true;
    });

    let err2Exited = false;
    const err2ExitWatcher = err2.exitConfirmed.then((info) => {
      err2Exited = true;
      return info;
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(err2Exited, false, "exitConfirmed must remain pending until child actually exits");

    // While child exit remains unconfirmed, retrying openDocument on the same seed rejects instead of spawning a second child.
    let spawnCount = 0;
    globalThis.__ntMockSpawn = () => {
      spawnCount += 1;
      throw new Error("should not spawn duplicate child while previous exit is unconfirmed");
    };
    await assert.rejects(
      mod.openDocument({
        file: seedTimeout,
        kind: "timeline",
        state: join(dir, "state-timeout"),
        shared: false,
        binary: fakeBin
      }),
      (err) => {
        assert.match(err.message, /child termination unconfirmed/);
        assert.equal(err.terminationUnconfirmed, true);
        assert.equal(err.exitConfirmed, err2.exitConfirmed);
        return true;
      }
    );
    assert.equal(spawnCount, 0);
    assert.equal(err2Exited, false);

    // Emit late exit to resolve exitConfirmed and clear the session entry cleanly.
    fakeChild2.exitCode = 0;
    fakeChild2.emit("exit", 0, null);
    assert.deepEqual(await err2ExitWatcher, { code: 0, signal: null });
    assert.equal(err2Exited, true);

    // 3. Unconfirmed termination during handle.release(): attaches terminationUnconfirmed + exitConfirmed
    //    and resolves exitConfirmed when the child later closes.
    t.mock.timers.reset();
    let fakeChild3 = null;
    globalThis.__ntMockSpawn = () => {
      const child = new EventEmitter();
      child.pid = 99_998;
      child.exitCode = null;
      child.signalCode = null;
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.unref = () => {};
      child.kill = () => {
        const err = new Error("kill EPERM");
        err.code = "EPERM";
        throw err;
      };
      child.stdin.resume();
      process.nextTick(() => {
        child.stdout.write(
          JSON.stringify({
            service: "nodetool-document-service",
            protocolVersion: 2,
            kind: "timeline",
            port: 4322,
            token: "good-proto",
            persistent: true
          }) + "\n"
        );
      });
      fakeChild3 = child;
      return child;
    };
    const handle3 = await mod.openDocument({
      file: seedTimeout,
      kind: "timeline",
      state: join(dir, "state-release-fail"),
      shared: false,
      binary: fakeBin
    });
    let releaseErr = null;
    await assert.rejects(handle3.release(), (err) => {
      releaseErr = err;
      assert.match(err.message, /kill EPERM/);
      assert.equal(err.terminationUnconfirmed, true);
      assert.ok(err.exitConfirmed instanceof Promise);
      return true;
    });
    let err3Closed = false;
    const err3Watcher = releaseErr.exitConfirmed.then((info) => {
      err3Closed = true;
      return info;
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(err3Closed, false);
    fakeChild3.exitCode = 0;
    fakeChild3.emit("close", 0, null);
    assert.deepEqual(await err3Watcher, { code: 0, signal: null });
    assert.equal(err3Closed, true);
  } finally {
    t.mock.timers.reset();
    if (prevMockSpawn === undefined) delete globalThis.__ntMockSpawn;
    else globalThis.__ntMockSpawn = prevMockSpawn;
    rmSync(dir, { recursive: true, force: true });
  }
});

function resolveRealDocumentBinary() {
  const override = process.env.NODETOOL_DOCUMENT_SERVICE_PATH?.trim();
  if (override) {
    return existsSync(override) ? override : null;
  }
  const fromPackage = findDocumentBinary();
  if (fromPackage && existsSync(fromPackage)) {
    return fromPackage;
  }
  const exe = process.platform === "win32"
    ? "timeline-document-service.exe"
    : "timeline-document-service";
  const localBinary = resolve(
    fileURLToPath(new URL(`../../native/timeline/build-document-service/${exe}`, import.meta.url))
  );
  return existsSync(localBinary) ? localBinary : null;
}

test("OP56-4: real timeline-document-service exits automatically on stdin close and on hard SIGKILL of Node parent", async (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX SIGKILL parent-death check runs on non-Windows hosts");
    return;
  }
  const localBinary = resolveRealDocumentBinary();
  if (!localBinary) {
    t.skip("timeline-document-service binary is not built or installed on this checkout");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "nt-sr-stdin-close-"));
  const seed = join(dir, "seed.json");
  const checkpoint = join(dir, "doc.state");
  writeFileSync(seed, JSON.stringify({ tracks: [], clips: [], markers: [] }));

  const canConnect = (port) =>
    new Promise((resolveConnect) => {
      const sock = connect({ host: "127.0.0.1", port });
      sock.once("connect", () => {
        sock.destroy();
        resolveConnect(true);
      });
      sock.once("error", () => {
        sock.destroy();
        resolveConnect(false);
      });
    });

  const waitPortClosed = async (port, timeoutMs = 4000) => {
    const deadlineAt = Date.now() + timeoutMs;
    while (Date.now() < deadlineAt) {
      if (!(await canConnect(port))) return true;
      await new Promise((r) => setTimeout(r, 40));
    }
    return false;
  };

  let directChild = null;
  let parentProc = null;
  try {
    // 1. --shared + --exit-on-stdin-close is rejected cleanly (exit 2).
    const invalidProc = spawn(
      localBinary,
      ["--shared", "--exit-on-stdin-close", seed, "--state", checkpoint],
      { stdio: ["pipe", "pipe", "pipe"] }
    );
    const invalidExit = await new Promise((res) => invalidProc.once("exit", (code) => res(code)));
    assert.equal(invalidExit, 2, "expected --shared + --exit-on-stdin-close to exit 2");

    // 2. Direct spawn with --exit-on-stdin-close exits cleanly with code 0 when stdin closes.
    directChild = spawn(
      localBinary,
      [seed, "--state", checkpoint, "--exit-on-stdin-close"],
      { stdio: ["pipe", "pipe", "pipe"] }
    );
    const directStdout = createInterface({ input: directChild.stdout });
    const directExited = new Promise((res) => directChild.once("exit", (code, signal) => res({ code, signal })));
    const directLine = await Promise.race([
      new Promise((res) => directStdout.once("line", res)),
      directExited.then((e) => {
        throw new Error(`document-service exited prematurely: ${JSON.stringify(e)}`);
      })
    ]);
    directStdout.close();
    const directEp = verifyEndpoint(JSON.parse(directLine), "timeline");
    assert.equal(directEp.persistent, true);
    assert.equal(await canConnect(directEp.port), true);

    directChild.stdin.end();
    const exitInfo = await Promise.race([
      directExited,
      new Promise((_, rej) => setTimeout(() => rej(new Error("document-service did not exit on stdin close")), 4000))
    ]);
    assert.equal(exitInfo.code, 0);
    assert.equal(exitInfo.signal, null);
    directChild = null;

    // 3. Intermediate Node parent using openDocument({ shared: false }) gets hard-killed (SIGKILL);
    // the grandchild timeline-document-service must see stdin close, exit automatically, and release its checkpoint lock.
    const runtimeEntry = fileURLToPath(new URL("./index.js", import.meta.url));
    const parentScript = `
      import { openDocument } from ${JSON.stringify(pathToFileURL(runtimeEntry).href)};
      const handle = await openDocument({
        file: ${JSON.stringify(seed)},
        kind: "timeline",
        state: ${JSON.stringify(checkpoint)},
        shared: false,
        binary: ${JSON.stringify(localBinary)}
      });
      process.stdout.write(JSON.stringify(handle.endpoint) + "\\n");
      setInterval(() => {}, 10000);
    `;
    parentProc = spawn(process.execPath, ["--input-type=module", "-e", parentScript], {
      stdio: ["ignore", "pipe", "pipe"]
    });
    const parentStdout = createInterface({ input: parentProc.stdout });
    const parentStderr = [];
    parentProc.stderr.on("data", (chunk) => parentStderr.push(chunk.toString("utf8")));
    const parentLine = await Promise.race([
      new Promise((res) => parentStdout.once("line", res)),
      new Promise((_, rej) =>
        parentProc.once("exit", (code, sig) =>
          rej(new Error(`parent exited early (${code}/${sig}): ${parentStderr.join("")}`))
        )
      )
    ]);
    parentStdout.close();
    const childEndpoint = verifyEndpoint(JSON.parse(parentLine), "timeline");
    assert.equal(await canConnect(childEndpoint.port), true);

    // Hard-kill the intermediate Node parent (no chance to run JS release() or SIGTERM handlers).
    const parentDead = new Promise((res) => parentProc.once("exit", res));
    parentProc.kill("SIGKILL");
    await parentDead;
    parentProc = null;

    const closed = await waitPortClosed(childEndpoint.port, 4000);
    assert.equal(closed, true, "grandchild timeline-document-service survived parent SIGKILL");

    // Checkpoint lock must be released so a fresh non-shared session can immediately open the same state file,
    // and releasing it must allow clean exit via stdin close without premature SIGTERM.
    const recovered = await openDocument({
      file: seed,
      kind: "timeline",
      state: checkpoint,
      shared: false,
      binary: localBinary
    });
    assert.equal(recovered.endpoint.persistent, true);
    await recovered.release();
    assert.deepEqual(await recovered.disconnected, { code: 0, signal: null });
  } finally {
    if (directChild && directChild.exitCode === null) {
      try { directChild.kill("SIGKILL"); } catch {}
    }
    if (parentProc && parentProc.exitCode === null) {
      try { parentProc.kill("SIGKILL"); } catch {}
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test("connectDaemon delegates to the @nodetool-ai/daemon-client peer", async () => {
  await assert.rejects(
    connectDaemon({ identity: { kind: "trusted", name: "" } }),
    /identity/i
  );
});

test("single-file esbuild bundle initializes without package.json beside the bundle", async () => {
  const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
  const result = await esbuild({
    entryPoints: [fileURLToPath(new URL("./index.js", import.meta.url))],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    // Keep external packages isolated so this test verifies service-runtime itself.
    external: ["@nodetool-ai/daemon-client", "@nodetool-ai/native-runtime"]
  });
  const code = result.outputFiles[0].text;
  assert.doesNotMatch(code, /readFileSync\s*\(\s*new URL\s*\(\s*["']\.\/package\.json["']/);
  assert.match(code, new RegExp(pkg.version.replaceAll(".", "\\.")));

  const dir = mkdtempSync(join(tmpdir(), "nt-sr-bundle-"));
  const fakeBin = join(dir, "doc-service-override");
  const bundlePath = join(dir, "server.mjs");
  const seenExpectedVersions = [];
  const prevOverride = process.env.NODETOOL_DOCUMENT_SERVICE_PATH;
  const prevHook = globalThis.__ntExpectedVersionHook;
  globalThis.__ntExpectedVersionHook = (opts) => {
    seenExpectedVersions.push(opts?.expectedVersion);
    return null;
  };
  writeFileSync(fakeBin, "#!/bin/sh\nexit 0\n");
  if (process.platform !== "win32") {
    chmodSync(fakeBin, 0o755);
  }
  const stubUrl =
    "data:text/javascript," +
    encodeURIComponent(
      'export const resolveDocumentService = (explicitPath, opts) => { const candidate = explicitPath?.trim() || process.env.NODETOOL_DOCUMENT_SERVICE_PATH?.trim(); if (candidate) { return { status: "found", service: "timeline-document-service", source: explicitPath ? "explicit" : "env", executable: candidate, installationRoot: "", assets: {} }; } globalThis.__ntExpectedVersionHook(opts); return { status: "unavailable", service: "timeline-document-service", reason: "not_installed", detail: "not installed" }; }; export const isSupportedNativeRuntimePlatform = () => true; export const nativeRuntimePlatformPackageName = (p, a) => "@nodetool-ai/native-runtime-" + p + "-" + a;'
    );
  writeFileSync(
    bundlePath,
    code.replace('from "@nodetool-ai/native-runtime"', `from ${JSON.stringify(stubUrl)}`),
    "utf8"
  );
  try {
    delete process.env.NODETOOL_DOCUMENT_SERVICE_PATH;
    const bundled = await import(pathToFileURL(bundlePath).href);
    assert.equal(bundled.findDocumentBinary(), null);
    assert.deepEqual(seenExpectedVersions, [pkg.version]);

    process.env.NODETOOL_DOCUMENT_SERVICE_PATH = fakeBin;
    assert.equal(bundled.findDocumentBinary(), fakeBin);
    assert.equal(bundled.documentBinary(), fakeBin);

    const calls = [];
    const daemon = {
      welcome: { capabilities: ["documents.draft-assets.v1"] },
      connected: true,
      onReconnect: () => () => {},
      async call(method, _params, _payload, options) {
        options?.assertWelcome?.(this.welcome);
        calls.push(method);
        return { result: { ok: true } };
      }
    };
    const draft = await bundled.openAssetDraft({
      daemon,
      draftId: "bundle-draft",
      kind: "storyboard",
      document: { shots: [] },
      onError: () => {}
    });
    assert.equal(draft.protected, true);
    await draft.release();
    assert.deepEqual(calls, ["documents.draft.register", "documents.draft.release"]);
  } finally {
    if (prevOverride === undefined) delete process.env.NODETOOL_DOCUMENT_SERVICE_PATH;
    else process.env.NODETOOL_DOCUMENT_SERVICE_PATH = prevOverride;
    if (prevHook === undefined) delete globalThis.__ntExpectedVersionHook;
    else globalThis.__ntExpectedVersionHook = prevHook;
    rmSync(dir, { recursive: true, force: true });
  }
});
