/**
 * @jest-environment jsdom
 */
const ensureConnectionMock = jest.fn<Promise<void>, []>();

jest.mock("../../lib/websocket/GlobalWebSocketManager", () => ({
  globalWebSocketManager: {
    ensureConnection: (...args: []) => ensureConnectionMock(...args)
  }
}));

import { ensureLiveWebSocketConnection } from "../liveWebSocketConnection";
import {
  clearDocumentSyncSubscribers,
  registerDocumentSync
} from "../documentSync";

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("ensureLiveWebSocketConnection", () => {
  const originalJestWorkerId = process.env.JEST_WORKER_ID;
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    ensureConnectionMock.mockReset();
    ensureConnectionMock.mockResolvedValue(undefined);
    clearDocumentSyncSubscribers();
  });

  afterEach(() => {
    if (originalJestWorkerId === undefined) {
      delete process.env.JEST_WORKER_ID;
    } else {
      process.env.JEST_WORKER_ID = originalJestWorkerId;
    }
    if (originalNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = originalNodeEnv;
    }
  });

  it("skips opening a real socket inside Jest test environments", async () => {
    ensureLiveWebSocketConnection();
    await flushMicrotasks();
    expect(ensureConnectionMock).not.toHaveBeenCalled();
  });

  it("calls globalWebSocketManager.ensureConnection() in a live browser environment", async () => {
    delete process.env.JEST_WORKER_ID;
    process.env.NODE_ENV = "development";

    ensureLiveWebSocketConnection();
    await flushMicrotasks();

    expect(ensureConnectionMock).toHaveBeenCalledTimes(1);
  });

  it("swallows connection errors without producing unhandled rejections", async () => {
    delete process.env.JEST_WORKER_ID;
    process.env.NODE_ENV = "production";
    ensureConnectionMock.mockRejectedValueOnce(new Error("offline"));
    const debugSpy = jest.spyOn(console, "debug").mockImplementation(() => {});

    ensureLiveWebSocketConnection();
    await flushMicrotasks();

    expect(ensureConnectionMock).toHaveBeenCalledTimes(1);
    expect(debugSpy).toHaveBeenCalled();
    debugSpy.mockRestore();
  });

  it("is triggered by registerDocumentSync for standalone document routes", async () => {
    delete process.env.JEST_WORKER_ID;
    process.env.NODE_ENV = "development";

    const unwatch = registerDocumentSync("imagedocument", "sketch-1", {
      localRevision: () => null,
      isDirty: () => false,
      reload: jest.fn()
    });
    await flushMicrotasks();

    expect(ensureConnectionMock).toHaveBeenCalledTimes(1);
    unwatch();
  });
});
