import { create } from "zustand";
import {
  createPackageConsoleSlice,
  runPackageOp,
  type PackageConsoleSlice,
  type PackageOpState
} from "../packageStorePlumbing";

const setApi = (api: unknown): void => {
  Object.defineProperty(window, "api", {
    value: api,
    configurable: true,
    writable: true
  });
};

type ConsoleStore = PackageConsoleSlice;

const makeConsoleStore = () =>
  create<ConsoleStore>((set) => createPackageConsoleSlice<ConsoleStore>(set));

describe("createPackageConsoleSlice", () => {
  let emit: (line: string) => void;
  let unsubscribe: jest.Mock;
  let onLog: jest.Mock;

  beforeEach(() => {
    unsubscribe = jest.fn();
    onLog = jest.fn((cb: (line: string) => void) => {
      emit = cb;
      return unsubscribe;
    });
    setApi({ server: { onLog } });
  });

  afterEach(() => {
    setApi(undefined);
  });

  it("appends log lines while subscribed and clears them", () => {
    const store = makeConsoleStore();
    store.getState().subscribeConsole();
    emit("a");
    emit("b");
    expect(store.getState().consoleLines).toEqual(["a", "b"]);
    store.getState().clearConsole();
    expect(store.getState().consoleLines).toEqual([]);
    store.getState().unsubscribeConsole();
  });

  it("keeps only the last 500 lines", () => {
    const store = makeConsoleStore();
    store.getState().subscribeConsole();
    for (let i = 0; i < 510; i++) {
      emit(`line ${i}`);
    }
    const lines = store.getState().consoleLines;
    expect(lines).toHaveLength(500);
    expect(lines[0]).toBe("line 10");
    expect(lines[499]).toBe("line 509");
    store.getState().unsubscribeConsole();
  });

  it("shares one IPC listener across stores and releases it with the last", () => {
    const a = makeConsoleStore();
    const b = makeConsoleStore();
    a.getState().subscribeConsole();
    b.getState().subscribeConsole();
    expect(onLog).toHaveBeenCalledTimes(1);

    emit("shared");
    expect(a.getState().consoleLines).toEqual(["shared"]);
    expect(b.getState().consoleLines).toEqual(["shared"]);

    a.getState().unsubscribeConsole();
    expect(unsubscribe).not.toHaveBeenCalled();
    emit("only b");
    expect(a.getState().consoleLines).toEqual(["shared"]);
    expect(b.getState().consoleLines).toEqual(["shared", "only b"]);

    b.getState().unsubscribeConsole();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("ignores a second subscribe and an unsubscribe without subscribe", () => {
    const store = makeConsoleStore();
    store.getState().unsubscribeConsole();
    store.getState().subscribeConsole();
    store.getState().subscribeConsole();
    emit("x");
    expect(store.getState().consoleLines).toEqual(["x"]);
    store.getState().unsubscribeConsole();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("subscribes without error when the Electron API is absent", () => {
    setApi(undefined);
    const store = makeConsoleStore();
    expect(() => store.getState().subscribeConsole()).not.toThrow();
    expect(() => store.getState().unsubscribeConsole()).not.toThrow();
  });
});

describe("runPackageOp", () => {
  const makeOpStore = (refresh?: () => Promise<void>) => {
    const store = create<PackageOpState>((set) => ({
      busyIds: [],
      error: null,
      refresh: refresh ?? (async () => set({ error: null }))
    }));
    return store;
  };

  let restart: jest.Mock;

  beforeEach(() => {
    restart = jest.fn();
    setApi({ server: { restart } });
  });

  afterEach(() => {
    setApi(undefined);
  });

  it("marks ids busy during the op and clears them afterwards", async () => {
    const store = makeOpStore();
    let busyDuringOp: string[] = [];
    const ok = await runPackageOp(
      store.setState,
      store.getState,
      ["p1", "p2"],
      async () => {
        busyDuringOp = store.getState().busyIds;
        return { success: true, message: "" };
      },
      "failed",
      false
    );
    expect(ok).toBe(true);
    expect(busyDuringOp).toEqual(["p1", "p2"]);
    expect(store.getState().busyIds).toEqual([]);
    expect(restart).not.toHaveBeenCalled();
  });

  it("keeps other in-flight ids busy", async () => {
    const store = makeOpStore();
    store.setState({ busyIds: ["other"] });
    await runPackageOp(
      store.setState,
      store.getState,
      ["p1"],
      async () => ({ success: true, message: "" }),
      "failed",
      false
    );
    expect(store.getState().busyIds).toEqual(["other"]);
  });

  it("reports the last failure message and survives the refresh that clears error", async () => {
    const store = makeOpStore();
    const ok = await runPackageOp(
      store.setState,
      store.getState,
      ["p1", "p2"],
      async (id) =>
        id === "p1"
          ? { success: false, message: "p1 broke" }
          : { success: true, message: "" },
      "failed",
      true
    );
    expect(ok).toBe(false);
    expect(store.getState().error).toBe("p1 broke");
    expect(restart).not.toHaveBeenCalled();
  });

  it("turns a thrown error into the failure message and continues with later ids", async () => {
    const store = makeOpStore();
    const op = jest.fn(async (id: string) => {
      if (id === "p1") {
        throw new Error("boom");
      }
      return { success: true, message: "" };
    });
    const ok = await runPackageOp(
      store.setState,
      store.getState,
      ["p1", "p2"],
      op,
      "install failed",
      false
    );
    expect(op).toHaveBeenCalledTimes(2);
    expect(ok).toBe(false);
    expect(store.getState().error).toBe("install failed");
    expect(store.getState().busyIds).toEqual([]);
  });

  it("restarts the server once for a successful batch", async () => {
    const store = makeOpStore();
    await runPackageOp(
      store.setState,
      store.getState,
      ["p1", "p2"],
      async () => ({ success: true, message: "" }),
      "failed",
      true
    );
    expect(restart).toHaveBeenCalledTimes(1);
  });

  it("does not throw when restart throws or the API is missing", async () => {
    const store = makeOpStore();
    restart.mockImplementation(() => {
      throw new Error("no ipc");
    });
    await expect(
      runPackageOp(
        store.setState,
        store.getState,
        ["p1"],
        async () => ({ success: true, message: "" }),
        "failed",
        true
      )
    ).resolves.toBe(true);

    setApi(undefined);
    await expect(
      runPackageOp(
        store.setState,
        store.getState,
        ["p1"],
        async () => ({ success: true, message: "" }),
        "failed",
        true
      )
    ).resolves.toBe(true);
  });

  it("keeps an earlier error when the batch succeeds", async () => {
    const store = makeOpStore(async () => {});
    store.setState({ error: "earlier" });
    await runPackageOp(
      store.setState,
      store.getState,
      ["p1"],
      async () => ({ success: true, message: "" }),
      "failed",
      false
    );
    expect(store.getState().error).toBe("earlier");
  });
});
