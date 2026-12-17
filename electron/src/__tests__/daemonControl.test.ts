import path from "node:path";
import { daemonLogPath, readDaemonStatus, stopIdleDaemon } from "../daemonControl";

const mockExecFile = jest.fn();
jest.mock("node:child_process", () => ({ execFile: (...args: unknown[]) => mockExecFile(...args) }));
jest.mock("node:timers/promises", () => ({ setTimeout: jest.fn() }));

const target = { binary: "daemon", database: path.resolve("vault one", "nodetool.sqlite3") };
const running = {
  pid: 42, version: "0.2.1", instanceId: "first", draining: false,
  connections: [{ app: "nodetool-daemon-cli" }]
};

function answer(data: unknown): void {
  mockExecFile.mockImplementationOnce((_file, _args, _options, callback) => {
    if (data === null) {
      callback(new Error("not running"), "", "(no_daemon)");
    } else {
      callback(null, JSON.stringify(data), "");
    }
  });
}

beforeEach(() => { jest.clearAllMocks(); });

test("status checks the active vault without starting a daemon", async () => {
  answer(null);
  expect(await readDaemonStatus(target)).toBeNull();
  expect(mockExecFile).toHaveBeenCalledWith(target.binary, ["status", "--database", target.database],
    expect.objectContaining({ windowsHide: true }), expect.any(Function));
  expect(daemonLogPath(target)).toBe(path.resolve("vault one", "logs", "daemon.log"));
});

test("restart waits for the old daemon to drain", async () => {
  answer(running);
  answer({});
  answer({ ...running, draining: true });
  answer(null);
  await stopIdleDaemon(target, running.instanceId);
  expect(mockExecFile.mock.calls.map(call => call[1]?.[0])).toEqual(["status", "stop", "status", "status"]);
});

test("a replacement or a shared daemon is left running", async () => {
  answer(running);
  await stopIdleDaemon(target, "previous");
  answer({ ...running, connections: [{ app: "timeline" }] });
  await expect(stopIdleDaemon(target, running.instanceId)).rejects.toThrow("Another client");
  expect(mockExecFile).toHaveBeenCalledTimes(2);
});

test("an invalid status cannot authorize a stop", async () => {
  answer({ instanceId: "first" });
  await expect(stopIdleDaemon(target, "first")).rejects.toThrow("Unrecognized");
  expect(mockExecFile).toHaveBeenCalledTimes(1);
});
