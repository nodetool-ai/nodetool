// Process tests of nodetool-account-helper-test, the helper built with a
// credential store in a folder: two helper processes stand in for two apps
// on one computer, and this file stands in for Electron's main process and
// the cloud server. Run by electron/scripts/build-account-helper.mjs --test:
//
//   node --test native/account-helper/tests/process.test.mjs
//
// NODETOOL_ACCOUNT_HELPER_TEST_BINARY names the test helper.
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { after, test } from "node:test";
import assert from "node:assert/strict";

const SERVER = "https://cloud.example.com";
const BINARY = process.env.NODETOOL_ACCOUNT_HELPER_TEST_BINARY;
if (!BINARY) {
  throw new Error("Set NODETOOL_ACCOUNT_HELPER_TEST_BINARY to the test helper");
}

const root = mkdtempSync(path.join(tmpdir(), "nodetool-account-helper-"));
const children = new Set();
after(() => {
  for (const child of children) {
    child.kill("SIGKILL");
  }
  rmSync(root, { recursive: true, force: true });
});

let counter = 0;
function computer() {
  const dir = path.join(root, `pc${++counter}`);
  return { data: path.join(dir, "data"), store: path.join(dir, "store") };
}

/** The fake cloud server's token endpoint, shared by every helper of a test. */
function fakeServer() {
  let next = 1;
  const ended = new Set();
  return {
    ended,
    /** How the next code exchange answers. */
    exchange: "ok",
    answer(message) {
      const url = new URL(message.url);
      const form = new URLSearchParams(message.body);
      if (url.pathname === "/oauth/token" && form.get("grant_type") === "authorization_code") {
        if (this.exchange === "redirect") {
          return { status: 302, body: "" };
        }
        const n = next++;
        return {
          status: 200,
          body: JSON.stringify({
            access_token: `ntd_access${n}`,
            refresh_token: `ntr_refresh${n}`,
            expires_in: 900,
            session_id: `grant${n}`,
            user_id: "u1",
            display_name: "Ada",
            revocation_handle: `nth_handle${n}`,
          }),
        };
      }
      if (url.pathname === "/oauth/session/end") {
        ended.add(form.get("handle"));
        return { status: 200, body: "{}" };
      }
      return { status: 404, body: "" };
    },
  };
}

/** One helper process and the main-process side of its protocol. */
function startHelper(pc, server, env = {}) {
  const child = spawn(BINARY, ["--server", SERVER, "--data-dir", pc.data], {
    env: {
      ...process.env,
      NODETOOL_ACCOUNT_HELPER_TEST_STORE: pc.store,
      NODETOOL_ACCOUNT_HELPER_TEST_TICK_MS: "100",
      NODETOOL_ACCOUNT_HELPER_TEST_POLICY: path.join(pc.data, "no-policy.json"),
      ...env,
    },
    stdio: ["pipe", "pipe", "inherit"],
  });
  children.add(child);
  child.on("exit", () => children.delete(child));
  // A helper killed by a test closes its stdin under us.
  child.stdin.on("error", () => {});
  const helper = {
    child,
    messages: [],
    state: null,
    waiters: [],
    exited: new Promise((resolve) => child.on("exit", (code) => resolve(code))),
    send(message) {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    },
    waitFor(predicate, timeoutMs = 5000) {
      if (helper.state && predicate(helper.state)) {
        return Promise.resolve(helper.state);
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`timed out, last state ${JSON.stringify(helper.state)}`)),
          timeoutMs,
        );
        helper.waiters.push({ predicate, resolve, timer });
      });
    },
    stop() {
      child.stdin.end();
      return helper.exited;
    },
  };
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    helper.messages.push(message);
    if (message.type === "http") {
      const { status, body } = server.answer(message);
      helper.send({ type: "httpResponse", id: message.id, status, body });
    } else if (message.type === "openBrowser") {
      // The browser: the user allows, and the server redirects to the
      // loopback listener with a code.
      const authorize = new URL(message.url);
      const callback = new URL(authorize.searchParams.get("redirect_uri"));
      callback.searchParams.set("code", "code1");
      callback.searchParams.set("state", authorize.searchParams.get("state"));
      http.get(callback, (res) => res.resume()).on("error", () => {});
    } else if (message.type === "state") {
      helper.state = message;
      helper.waiters = helper.waiters.filter((waiter) => {
        if (waiter.predicate(message)) {
          clearTimeout(waiter.timer);
          waiter.resolve(message);
          return false;
        }
        return true;
      });
    }
  });
  return helper;
}

const signedIn = (s) => s.state === "signedIn" && s.displayName === "Ada";
const signedOut = (s) => s.state === "signedOut";
const ended = (s) => s.state === "signedOut" && !s.serverEndPending;

function storedItems(pc) {
  let names = [];
  try {
    names = readdirSync(pc.store);
  } catch {
    return [];
  }
  return names.map((name) => readFileSync(path.join(pc.store, name), "utf8"));
}

test("TC109: a sign-in and a sign-out in one app show in the other", async () => {
  const pc = computer();
  const server = fakeServer();
  const a = startHelper(pc, server);
  const b = startHelper(pc, server);
  await a.waitFor(signedOut);
  await b.waitFor(signedOut);

  a.send({ type: "signIn" });
  await a.waitFor(signedIn);
  await b.waitFor(signedIn, 2000);

  b.send({ type: "signOut" });
  await b.waitFor(ended);
  await a.waitFor(signedOut, 2000);
  assert.ok(server.ended.has("nth_handle1"));
  for (const item of storedItems(pc)) {
    assert.doesNotMatch(item, /ntr_|ntd_/);
  }

  // The reverse.
  b.send({ type: "signIn" });
  await b.waitFor(signedIn);
  await a.waitFor(signedIn, 2000);
  a.send({ type: "signOut" });
  await b.waitFor(signedOut, 2000);
  await a.waitFor(ended);
  assert.ok(server.ended.has("nth_handle2"));
  await Promise.all([a.stop(), b.stop()]);
});

test("TC110: a redirect from the token endpoint stores nothing", async () => {
  const pc = computer();
  const server = fakeServer();
  server.exchange = "redirect";
  const a = startHelper(pc, server);
  a.send({ type: "signIn" });
  await a.waitFor((s) => s.state === "signedOut" && s.message !== "");
  assert.deepEqual(storedItems(pc), []);
  await a.stop();
});

test("TC113: a helper killed mid-sign-in or mid-sign-out is repaired at the next start", async () => {
  const pc = computer();
  const server = fakeServer();
  const dying = startHelper(pc, server, { NODETOOL_ACCOUNT_HELPER_TEST_FAULT: "AfterRecordWrite" });
  dying.send({ type: "signIn" });
  assert.equal(await dying.exited, 70);

  const restarted = startHelper(pc, server);
  await restarted.waitFor(signedIn);
  await restarted.stop();

  const dyingAgain = startHelper(pc, server, { NODETOOL_ACCOUNT_HELPER_TEST_FAULT: "AfterGenerationWrite" });
  await dyingAgain.waitFor(signedIn);
  dyingAgain.send({ type: "signOut" });
  assert.equal(await dyingAgain.exited, 70);

  const last = startHelper(pc, server);
  await last.waitFor(signedOut);
  // The handle survived the kill, so the session still ends on the server.
  await last.waitFor(ended, 10_000);
  assert.ok(server.ended.has("nth_handle1"));
  await last.stop();
});

test("TC114: no message to the main process outside http carries a secret", async () => {
  const pc = computer();
  const server = fakeServer();
  const a = startHelper(pc, server);
  a.send({ type: "signIn" });
  await a.waitFor(signedIn);
  a.send({ type: "signOut" });
  await a.waitFor(ended);
  await a.stop();
  for (const message of a.messages) {
    if (message.type === "http") {
      continue;
    }
    assert.doesNotMatch(JSON.stringify(message), /ntr_|ntd_|nth_/);
  }
});

test("AH-PERF-1: oversized stdin line is dropped without stalling subsequent RPCs", async () => {
  const pc = computer();
  const server = fakeServer();
  const a = startHelper(pc, server);
  await a.waitFor(signedOut);
  a.send({ type: "signIn" });
  await a.waitFor(signedIn);

  const oversized = `{"type":"request","id":99999,"pad":"${"x".repeat(4 * 1024 * 1024)}"}\n`;
  a.child.stdin.write(oversized);
  a.send({ type: "socketToken", id: 42 });

  const reply = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out waiting for socketTokenResult")), 3000);
    const check = setInterval(() => {
      const found = a.messages.find((m) => m.type === "socketTokenResult" && m.id === 42);
      if (found) {
        clearInterval(check);
        clearTimeout(timer);
        resolve(found);
      }
    }, 10);
  });
  assert.ok(typeof reply.token === "string" && reply.token.length > 0);
  assert.equal(
    a.messages.find((m) => m.id === 99999),
    undefined,
  );
  assert.equal(await a.stop(), 0);
});

test("AH-LOCK-2: stalled stdout does not deadlock stdin EOF and broken stdout exits without SIGPIPE", async () => {
  const pc = computer();
  const env = {
    ...process.env,
    NODETOOL_ACCOUNT_HELPER_TEST_STORE: pc.store,
    NODETOOL_ACCOUNT_HELPER_TEST_TICK_MS: "100",
    NODETOOL_ACCOUNT_HELPER_TEST_POLICY: path.join(pc.data, "no-policy.json"),
  };

  // 1. Stalled stdout + stdin EOF.
  const stalled = spawn(BINARY, ["--server", SERVER, "--data-dir", pc.data], {
    env,
    stdio: ["pipe", "pipe", "inherit"],
  });
  children.add(stalled);
  stalled.on("exit", () => children.delete(stalled));
  stalled.stdin.on("error", () => {});
  const stalledExit = new Promise((resolve) => stalled.on("exit", (code, sig) => resolve({ code, sig })));
  const badReq = `${JSON.stringify({ type: "request", id: 1, method: "TRACE", path: "/bad" })}\n`;
  stalled.stdin.write(badReq.repeat(2500));
  stalled.stdin.end();
  const stalledResult = await Promise.race([
    stalledExit,
    new Promise((_, reject) => setTimeout(() => reject(new Error("stalled stdout deadlocked on stdin EOF")), 3000)),
  ]);
  assert.equal(stalledResult.sig, null);
  assert.equal(stalledResult.code, 0);
  stalled.stdout.destroy();

  // 2. Broken stdout pipe exits cleanly without SIGPIPE.
  if (process.platform !== "win32") {
    const broken = spawn(BINARY, ["--server", SERVER, "--data-dir", pc.data], {
      env,
      stdio: ["pipe", "pipe", "inherit"],
    });
    children.add(broken);
    broken.on("exit", () => children.delete(broken));
    broken.stdin.on("error", () => {});
    const brokenExit = new Promise((resolve) => broken.on("exit", (code, sig) => resolve({ code, sig })));
    await new Promise((resolve) => broken.stdout.once("data", resolve));
    broken.stdout.destroy();
    const pump = setInterval(() => {
      if (!broken.stdin.destroyed) {
        broken.stdin.write(badReq);
      }
    }, 10);
    try {
      const brokenResult = await Promise.race([
        brokenExit,
        new Promise((_, reject) => setTimeout(() => reject(new Error("broken stdout did not exit cleanly")), 3000)),
      ]);
      assert.equal(brokenResult.sig, null);
      assert.equal(brokenResult.code, 0);
    } finally {
      clearInterval(pump);
      broken.stdin.end();
    }
  }
});

test("AH-LOCK-4: signOut cancels an in-flight signIn instead of being clobbered", async () => {
  const pc = computer();
  const base = fakeServer();
  let tokenCalls = 0;
  let releaseSecondExchange = null;
  const secondEntered = new Promise((resolve) => {
    const wrapped = {
      answer(message) {
        const url = new URL(message.url);
        if (url.pathname === "/oauth/token") {
          tokenCalls += 1;
          if (tokenCalls === 2) {
            resolve(message.id);
            return null;
          }
        }
        return base.answer(message);
      },
    };
    releaseSecondExchange = wrapped;
  });

  const child = spawn(BINARY, ["--server", SERVER, "--data-dir", pc.data], {
    env: {
      ...process.env,
      NODETOOL_ACCOUNT_HELPER_TEST_STORE: pc.store,
      NODETOOL_ACCOUNT_HELPER_TEST_TICK_MS: "100",
      NODETOOL_ACCOUNT_HELPER_TEST_POLICY: path.join(pc.data, "no-policy.json"),
    },
    stdio: ["pipe", "pipe", "inherit"],
  });
  children.add(child);
  child.on("exit", () => children.delete(child));
  child.stdin.on("error", () => {});

  const messages = [];
  let state = null;
  let waiters = [];
  const exited = new Promise((resolve) => child.on("exit", resolve));
  const send = (m) => child.stdin.write(`${JSON.stringify(m)}\n`);
  const waitState = (pred, timeoutMs = 4000) => {
    if (state && pred(state)) return Promise.resolve(state);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out, state=${JSON.stringify(state)}`)), timeoutMs);
      waiters.push({ pred, resolve, timer });
    });
  };
  createInterface({ input: child.stdout }).on("line", (line) => {
    const msg = JSON.parse(line);
    messages.push(msg);
    if (msg.type === "http") {
      const ans = releaseSecondExchange.answer(msg);
      if (ans) {
        send({ type: "httpResponse", id: msg.id, status: ans.status, body: ans.body });
      }
    } else if (msg.type === "openBrowser") {
      const authorize = new URL(msg.url);
      const callback = new URL(authorize.searchParams.get("redirect_uri"));
      callback.searchParams.set("code", "code1");
      callback.searchParams.set("state", authorize.searchParams.get("state"));
      http.get(callback, (res) => res.resume()).on("error", () => {});
    } else if (msg.type === "state") {
      state = msg;
      waiters = waiters.filter((w) => {
        if (w.pred(msg)) {
          clearTimeout(w.timer);
          w.resolve(msg);
          return false;
        }
        return true;
      });
    }
  });

  await waitState(signedOut);
  send({ type: "signIn" });
  await waitState(signedIn);

  send({ type: "signIn" });
  const exchangeHttpId = await secondEntered;
  send({ type: "signOut" });
  await waitState(signedOut, 2000);
  // httpCancel must have been emitted promptly for the in-flight code exchange.
  assert.ok(messages.some((m) => m.type === "httpCancel" && m.id === exchangeHttpId));
  // Even if a late response arrives, the helper stays signedOut.
  send({
    type: "httpResponse",
    id: exchangeHttpId,
    status: 200,
    body: JSON.stringify({
      access_token: "ntd_late",
      refresh_token: "ntr_late",
      expires_in: 900,
      session_id: "late",
      user_id: "u1",
      display_name: "Ada",
      revocation_handle: "nth_late",
    }),
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(state.state, "signedOut");
  child.stdin.end();
  assert.equal(await exited, 0);
});

test("ASTRA-R3-OTH-18: stdout queue overflow tears down helper instead of silently dropping replies", async () => {
  const pc = computer();
  const child = spawn(BINARY, ["--server", SERVER, "--data-dir", pc.data], {
    env: {
      ...process.env,
      NODETOOL_ACCOUNT_HELPER_TEST_STORE: pc.store,
      NODETOOL_ACCOUNT_HELPER_TEST_TICK_MS: "100",
      NODETOOL_ACCOUNT_HELPER_TEST_POLICY: path.join(pc.data, "no-policy.json"),
    },
    stdio: ["pipe", "pipe", "inherit"],
  });
  children.add(child);
  child.on("exit", () => children.delete(child));
  child.stdin.on("error", () => {});
  const exited = new Promise((resolve) => child.on("exit", (code, sig) => resolve({ code, sig })));

  // Keep stdin open and never consume stdout; flood more than kMaxQueuedStdoutMessages (4096)
  // replies so the stdout queue overflows and triggers clean teardown.
  const badReq = `${JSON.stringify({ type: "request", id: 1, method: "TRACE", path: "/bad" })}\n`;
  const chunk = badReq.repeat(500);
  let sent = 0;
  const pump = setInterval(() => {
    if (child.stdin.destroyed || sent >= 20) {
      clearInterval(pump);
      return;
    }
    child.stdin.write(chunk);
    sent += 1;
  }, 5);

  try {
    const result = await Promise.race([
      exited,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("helper stayed alive after stdout queue overflow")), 4000),
      ),
    ]);
    assert.equal(result.sig, null);
    assert.equal(result.code, 0);
  } finally {
    clearInterval(pump);
    child.stdin.end();
    child.stdout.destroy();
  }
});
