/**
 * The cloud window (D27). The account and the windows are fakes.
 */
jest.mock("../types.d", () => ({}));

import { CLOSE_GRACE_MS, CloudWindow, originOfState, type WindowLike } from "../cloudWindow";
import { accountChanged } from "../cloudAccount";
import type { CloudAccountState, CloudDocumentRef } from "../types.d";

const SIGNED_IN: CloudAccountState = {
  available: true,
  state: "signedIn",
  displayName: "Ada",
  accountId: "u1",
  serverOrigin: "https://api.nodetool.ai",
  serverEndPending: false,
  cloudAvailable: true,
  keychainAvailable: true,
  message: "",
};

class FakeWindow implements WindowLike {
  destroyed = false;
  minimized = false;
  shown = 0;
  focused = 0;
  loaded: string[] = [];
  sent: CloudDocumentRef[] = [];
  closing = 0;
  /** The page holds unsaved documents: its `beforeunload` refuses a close request. */
  refusesClose = false;
  private closedListeners: (() => void)[] = [];

  constructor(readonly webContentsId: number) {}

  isDestroyed(): boolean {
    return this.destroyed;
  }
  isMinimized(): boolean {
    return this.minimized;
  }
  restore(): void {
    this.minimized = false;
  }
  show(): void {
    this.shown += 1;
  }
  focus(): void {
    this.focused += 1;
  }
  /** The person closes the window. Electron asks the page first. */
  close(): void {
    if (!this.refusesClose) {
      this.destroy();
    }
  }
  destroy(): void {
    this.destroyed = true;
    this.closedListeners.forEach((listener) => listener());
  }
  loadURL(url: string): void {
    this.loaded.push(url);
  }
  send(document: CloudDocumentRef): void {
    this.sent.push(document);
  }
  sendClosing(requestId: number): void {
    this.closing = requestId;
  }
  onClosed(listener: () => void): void {
    this.closedListeners.push(listener);
  }
}

function setup(appUrl: string | null = "http://127.0.0.1:7777") {
  let state = SIGNED_IN;
  let nextId = 10;
  const windows: FakeWindow[] = [];
  const timers: { ms: number; run: () => void; cancelled: boolean }[] = [];
  const cloudWindow = new CloudWindow({
    account: { state: () => state },
    createWindow: () => {
      const window = new FakeWindow(nextId++);
      windows.push(window);
      return window;
    },
    appUrl: () => appUrl,
    log: () => {},
    after: (ms, run) => {
      const timer = { ms, run, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  });
  return {
    cloudWindow,
    windows,
    timers,
    setState: (next: CloudAccountState) => {
      state = next;
      cloudWindow.stateChanged(next);
    },
    /** The account changes before its state event reaches the window. */
    setStateQuietly: (next: CloudAccountState) => {
      state = next;
    },
  };
}

const FLOW: CloudDocumentRef = { type: "workflow", id: "w1" };
const CUT: CloudDocumentRef = { type: "timeline", id: "t1" };

test("the first document opens a window on the web app and waits until the page is ready", () => {
  const { cloudWindow, windows } = setup();
  expect(cloudWindow.open(FLOW)).toEqual({ ok: true });
  expect(windows).toHaveLength(1);
  expect(windows[0].loaded).toEqual(["http://127.0.0.1:7777"]);
  expect(cloudWindow.open(CUT)).toEqual({ ok: true });
  expect(windows).toHaveLength(1);
  expect(windows[0].sent).toEqual([]);
  expect(cloudWindow.takePending(10)).toEqual([FLOW, CUT]);
  expect(cloudWindow.takePending(10)).toEqual([]);
  // Ready now: the next document is an event, and the window comes forward.
  windows[0].minimized = true;
  cloudWindow.open(FLOW);
  expect(windows[0].sent).toEqual([FLOW]);
  expect(windows[0].minimized).toBe(false);
  expect(windows[0].focused).toBeGreaterThan(0);
});

test("only the cloud window learns its server and account, or takes its documents", () => {
  const { cloudWindow } = setup();
  expect(cloudWindow.originFor(10)).toBeNull();
  cloudWindow.open(FLOW);
  expect(cloudWindow.originFor(10)).toEqual({ server: "https://api.nodetool.ai", account: "u1" });
  expect(cloudWindow.originFor(11)).toBeNull();
  expect(cloudWindow.takePending(11)).toEqual([]);
  expect(cloudWindow.takePending(10)).toEqual([FLOW]);
});

test("nothing opens while signed out or before the local server has started", () => {
  const signedOut = setup();
  signedOut.setState({ ...SIGNED_IN, state: "signedOut", accountId: "" });
  expect(signedOut.cloudWindow.open(FLOW)).toEqual({ ok: false, error: "SIGNED_OUT" });
  expect(signedOut.windows).toHaveLength(0);

  const starting = setup(null);
  expect(starting.cloudWindow.open(FLOW)).toEqual({ ok: false, error: "STARTING" });
  expect(starting.windows).toHaveLength(0);
});

test("a sign-out closes the window, and so does another account", () => {
  const { cloudWindow, windows, setState } = setup();
  cloudWindow.open(FLOW);
  setState({ ...SIGNED_IN, displayName: "Ada L." });
  expect(windows[0].destroyed).toBe(false);
  setState({ ...SIGNED_IN, accountId: "u2" });
  expect(windows[0].destroyed).toBe(true);
  expect(cloudWindow.originFor(10)).toBeNull();

  cloudWindow.open(CUT);
  expect(windows).toHaveLength(2);
  expect(cloudWindow.originFor(11)).toEqual({ server: "https://api.nodetool.ai", account: "u2" });
  setState({ ...SIGNED_IN, state: "signedOut", accountId: "" });
  expect(windows[1].destroyed).toBe(true);
});

test("AC77: a ready page writes its drafts before the window closes on a sign-out", () => {
  const { cloudWindow, windows, timers, setState } = setup();
  cloudWindow.open(FLOW);
  cloudWindow.takePending(10);
  setState({ ...SIGNED_IN, state: "signedOut", accountId: "" });
  expect(windows[0].closing).toBe(1);
  expect(windows[0].destroyed).toBe(false);
  // Its drafts calls still name its account, its cloud requests are refused.
  expect(cloudWindow.originFor(10)).toEqual({ server: "https://api.nodetool.ai", account: "u1" });
  expect(cloudWindow.mayCallCloud(10)).toBe(false);
  // A second state event does not announce the close again.
  setState({ ...SIGNED_IN, state: "signedOut", accountId: "" });
  expect(windows[0].closing).toBe(1);

  cloudWindow.flushed(1, windows[0].closing, true);
  expect(windows[0].destroyed).toBe(false);
  cloudWindow.flushed(10, windows[0].closing, true);
  expect(windows[0].destroyed).toBe(true);
  expect(cloudWindow.originFor(10)).toBeNull();
  expect(timers.map((timer) => [timer.ms, timer.cancelled])).toEqual([[CLOSE_GRACE_MS, true]]);
});

test("AC77: a page that does not answer is closed after the grace period", () => {
  const { cloudWindow, windows, timers, setState } = setup();
  cloudWindow.open(FLOW);
  cloudWindow.takePending(10);
  setState({ ...SIGNED_IN, accountId: "u2" });
  expect(windows[0].destroyed).toBe(false);
  expect(CLOSE_GRACE_MS).toBeLessThan(5_000);
  timers[0].run();
  expect(windows[0].destroyed).toBe(true);
});

test("a page with unsaved documents cannot keep the window open after a sign-out", () => {
  const { cloudWindow, windows, timers, setState } = setup();
  cloudWindow.open(FLOW);
  cloudWindow.takePending(10);
  windows[0].refusesClose = true;
  setState({ ...SIGNED_IN, state: "signedOut", accountId: "" });
  cloudWindow.flushed(10, windows[0].closing, false);
  expect(windows[0].destroyed).toBe(true);
  expect(cloudWindow.originFor(10)).toBeNull();

  // The same holds for the grace timer and for a page that was never ready.
  setState(SIGNED_IN);
  cloudWindow.open(FLOW);
  cloudWindow.takePending(11);
  windows[1].refusesClose = true;
  setState({ ...SIGNED_IN, accountId: "u2" });
  timers[1].run();
  expect(windows[1].destroyed).toBe(true);

  cloudWindow.open(FLOW);
  windows[2].refusesClose = true;
  setState({ ...SIGNED_IN, state: "signedOut", accountId: "" });
  expect(windows[2].destroyed).toBe(true);
  expect(windows).toHaveLength(3);
});

test("a document opened while the window writes its drafts waits for that window to go", () => {
  const { cloudWindow, windows, setState } = setup();
  cloudWindow.open(FLOW);
  cloudWindow.takePending(10);
  setState({ ...SIGNED_IN, state: "signedOut", accountId: "" });
  setState(SIGNED_IN);
  expect(cloudWindow.open(CUT)).toEqual({ ok: true });
  expect(cloudWindow.open(FLOW)).toEqual({ ok: true });
  // The old page still writes its drafts under its own account.
  expect(windows).toHaveLength(1);
  expect(windows[0].destroyed).toBe(false);
  expect(cloudWindow.originFor(10)).toEqual({ server: "https://api.nodetool.ai", account: "u1" });
  expect(windows[0].sent).toEqual([]);

  cloudWindow.flushed(10, windows[0].closing, true);
  expect(windows[0].destroyed).toBe(true);
  expect(windows).toHaveLength(2);
  expect(cloudWindow.takePending(11)).toEqual([CUT, FLOW]);
});

test("a document that waited is dropped when nobody is signed in once the window is gone", () => {
  const { cloudWindow, windows, timers, setState, setStateQuietly } = setup();
  cloudWindow.open(FLOW);
  cloudWindow.takePending(10);
  setState({ ...SIGNED_IN, state: "signedOut", accountId: "" });
  setStateQuietly(SIGNED_IN);
  cloudWindow.open(CUT);
  setStateQuietly({ ...SIGNED_IN, state: "signedOut", accountId: "" });
  timers[0].run();
  expect(windows[0].destroyed).toBe(true);
  expect(windows).toHaveLength(1);
});

test("a window of another account is replaced, not reused", () => {
  const { cloudWindow, windows, setStateQuietly } = setup();
  cloudWindow.open(FLOW);
  setStateQuietly({ ...SIGNED_IN, accountId: "u2" });
  cloudWindow.open(CUT);
  expect(windows).toHaveLength(2);
  expect(windows[0].destroyed).toBe(true);
  expect(windows[0].sent).toEqual([]);
  expect(cloudWindow.takePending(11)).toEqual([CUT]);
});

test("a window the person closes is forgotten, and the next document opens a new one", () => {
  const { cloudWindow, windows } = setup();
  cloudWindow.open(FLOW);
  windows[0].close();
  expect(cloudWindow.originFor(10)).toBeNull();
  cloudWindow.open(CUT);
  expect(windows).toHaveLength(2);
  expect(cloudWindow.takePending(11)).toEqual([CUT]);
});

test("the origin of a state needs the account id and the policy", () => {
  expect(originOfState(SIGNED_IN)).toEqual({ server: "https://api.nodetool.ai", account: "u1" });
  expect(originOfState({ ...SIGNED_IN, accountId: "" })).toBeNull();
  expect(originOfState({ ...SIGNED_IN, cloudAvailable: false })).toBeNull();
  expect(originOfState({ ...SIGNED_IN, available: false })).toBeNull();
});

test("TC125: a cloud window sends nothing under an account it was not opened for", () => {
  const { cloudWindow, setState, setStateQuietly } = setup();
  // The local window is never a cloud window.
  expect(cloudWindow.mayCallCloud(1)).toBe(true);
  cloudWindow.open(FLOW);
  expect(cloudWindow.mayCallCloud(10)).toBe(true);
  // Account B signs in before the state event closes A's window.
  setStateQuietly({ ...SIGNED_IN, accountId: "u2" });
  expect(cloudWindow.mayCallCloud(10)).toBe(false);
  setState({ ...SIGNED_IN, accountId: "u2" });
  // Closed or still closing, A's page stays refused, also after B opens a window.
  expect(cloudWindow.mayCallCloud(10)).toBe(false);
  cloudWindow.open(CUT);
  expect(cloudWindow.mayCallCloud(11)).toBe(true);
  expect(cloudWindow.mayCallCloud(10)).toBe(false);
  expect(cloudWindow.mayCallCloud(1)).toBe(true);
});

test("an account change is another account or server, signed in throughout", () => {
  expect(accountChanged(SIGNED_IN, { ...SIGNED_IN, displayName: "Ada L." })).toBe(false);
  expect(accountChanged(SIGNED_IN, { ...SIGNED_IN, accountId: "u2" })).toBe(true);
  expect(accountChanged(SIGNED_IN, { ...SIGNED_IN, serverOrigin: "https://nt.example" })).toBe(true);
  expect(accountChanged(SIGNED_IN, { ...SIGNED_IN, state: "signedOut", accountId: "" })).toBe(false);
  expect(accountChanged({ ...SIGNED_IN, state: "signedOut", accountId: "" }, SIGNED_IN)).toBe(false);
});

test("flushAndClose waits for a ready cloud window to flush drafts before closing", async () => {
  const { cloudWindow, windows, timers } = setup();
  expect(cloudWindow.hasOpenWindow()).toBe(false);
  await expect(cloudWindow.flushAndClose()).resolves.toBe(true);

  cloudWindow.open(FLOW);
  cloudWindow.takePending(10);
  expect(cloudWindow.hasOpenWindow()).toBe(true);

  let settled = false;
  const pending = cloudWindow.flushAndClose().then((closed) => {
    settled = true;
    return closed;
  });
  await Promise.resolve();
  expect(windows[0].closing).toBe(1);
  expect(windows[0].destroyed).toBe(false);
  expect(settled).toBe(false);

  cloudWindow.flushed(10, windows[0].closing, true);
  await expect(pending).resolves.toBe(true);
  expect(windows[0].destroyed).toBe(true);
  expect(cloudWindow.hasOpenWindow()).toBe(false);
  expect(timers.map((timer) => [timer.ms, timer.cancelled])).toEqual([[CLOSE_GRACE_MS, true]]);
});

test("flushAndClose closes an unresponsive cloud window once the grace timer expires", async () => {
  const { cloudWindow, windows, timers } = setup();
  cloudWindow.open(FLOW);
  cloudWindow.takePending(10);

  const pending = cloudWindow.flushAndClose();
  expect(windows[0].closing).toBe(1);
  expect(windows[0].destroyed).toBe(false);

  timers[0].run();
  await expect(pending).resolves.toBe(true);
  expect(windows[0].destroyed).toBe(true);
});

test("flushAndClose({ abortOnFailure: true }) keeps the cloud window open and resolves false on timeout (R1)", async () => {
  const { cloudWindow, windows, timers } = setup();
  cloudWindow.open(FLOW);
  cloudWindow.takePending(10);

  const firstAttempt = cloudWindow.flushAndClose({ abortOnFailure: true });
  expect(windows[0].closing).toBe(1);
  expect(windows[0].destroyed).toBe(false);

  timers[0].run();
  await expect(firstAttempt).resolves.toBe(false);
  expect(windows[0].destroyed).toBe(false);
  expect(cloudWindow.hasOpenWindow()).toBe(true);
  expect(cloudWindow.originFor(10)).toEqual({ server: "https://api.nodetool.ai", account: "u1" });

  // A subsequent attempt still flushes and closes cleanly once the page responds.
  const secondAttempt = cloudWindow.flushAndClose({ abortOnFailure: true });
  expect(windows[0].closing).toBe(2);
  cloudWindow.flushed(10, windows[0].closing, true);
  await expect(secondAttempt).resolves.toBe(true);
  expect(windows[0].destroyed).toBe(true);
  expect(cloudWindow.hasOpenWindow()).toBe(false);
});

test("failed draft writes leave the cloud window open for a shutdown retry", async () => {
  const { cloudWindow, windows } = setup();
  cloudWindow.open(FLOW);
  cloudWindow.takePending(10);

  const firstAttempt = cloudWindow.flushAndClose({ abortOnFailure: true });
  cloudWindow.flushed(10, 1, false);
  await expect(firstAttempt).resolves.toBe(false);
  expect(windows[0].destroyed).toBe(false);

  const secondAttempt = cloudWindow.flushAndClose({ abortOnFailure: true });
  cloudWindow.flushed(10, 1, true);
  expect(windows[0].destroyed).toBe(false);
  cloudWindow.flushed(10, 2, true);
  await expect(secondAttempt).resolves.toBe(true);
  expect(windows[0].destroyed).toBe(true);
});
