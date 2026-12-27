/**
 * Tests for src/commands/worker-models.ts — `nodetool worker models download`.
 */

import {
  describe,
  expect,
  it,
  vi,
  beforeEach,
  afterEach,
  type MockInstance
} from "vitest";
import { Command } from "commander";
import type { ModelDownloadUpdate } from "@nodetool-ai/runtime";
import type { WorkerManager } from "@nodetool-ai/compute";

const events: string[] = [];
const connectMock = vi.fn(async () => {});
const supportsModelManagementMock = vi.fn(() => true);
const closeMock = vi.fn(() => {
  events.push("bridge.close");
});
const downloadModelMock = vi.fn(
  async (
    _req: unknown,
    _onProgress: (update: ModelDownloadUpdate) => void
  ): Promise<void> => {}
);

vi.mock("@nodetool-ai/compute", () => ({
  WorkerManager: class {},
  attachWorkerActivityHeartbeat: vi.fn(() => {})
}));

vi.mock("@nodetool-ai/runtime", () => ({
  WebsocketPythonBridge: class {
    connect = connectMock;
    supportsModelManagement = supportsModelManagementMock;
    close = closeMock;
    downloadModel = downloadModelMock;
  }
}));

vi.mock("@nodetool-ai/huggingface", () => ({
  resolveWorkerHfToken: vi.fn(async () => null)
}));

vi.mock("@nodetool-ai/models", () => ({
  getSecret: vi.fn(async () => null)
}));

function makeUpdate(
  overrides: Partial<ModelDownloadUpdate>
): ModelDownloadUpdate {
  return {
    status: "completed",
    repo_id: "org/model",
    path: null,
    model_type: null,
    downloaded_bytes: 100,
    total_bytes: 100,
    downloaded_files: 1,
    current_files: [],
    total_files: 1,
    ...overrides
  };
}

let logSpy: MockInstance;
let errSpy: MockInstance;
let stderrSpy: MockInstance;
let exitSpy: MockInstance<(code?: number | string | null) => never>;

async function run(args: string[]): Promise<void> {
  const { registerWorkerModelsCommands } = await import(
    "../src/commands/worker-models.js"
  );
  const program = new Command();
  program.exitOverride();
  const worker = program.command("worker");
  const fakeManager = {
    connectionInfo: vi.fn(async () => ({
      wsUrl: "wss://worker.example/ws",
      token: "tok"
    })),
    getActiveWorker: vi.fn(async () => ({
      id: "w1",
      ws_url: "wss://worker.example/ws",
      token: "tok"
    }))
  } as unknown as WorkerManager;
  registerWorkerModelsCommands(worker, async () => fakeManager);
  await program.parseAsync(["node", "test", ...args]);
}

beforeEach(() => {
  events.length = 0;
  connectMock.mockClear();
  supportsModelManagementMock.mockClear();
  closeMock.mockClear();
  downloadModelMock.mockReset();
  logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  stderrSpy = vi
    .spyOn(process.stderr, "write")
    .mockImplementation(() => true);
  exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    events.push(`process.exit(${code ?? 0})`);
    throw new Error(`__exit_${code ?? 0}`);
  }) as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("worker models download", () => {
  it("reports success and closes the bridge when download completes", async () => {
    downloadModelMock.mockImplementationOnce(async (_req, onProgress) => {
      onProgress(makeUpdate({ status: "completed" }));
    });

    await run(["worker", "models", "download", "--repo-id", "org/model"]);

    expect(closeMock).toHaveBeenCalledTimes(1);
    expect(exitSpy).not.toHaveBeenCalled();
    expect(logSpy).toHaveBeenCalledWith(
      "Downloaded 'org/model' to worker cache."
    );
    expect(stderrSpy).toHaveBeenCalled();
  });

  it("closes the bridge before exiting 1 on error updates", async () => {
    downloadModelMock.mockImplementationOnce(async (_req, onProgress) => {
      onProgress(
        makeUpdate({
          status: "error",
          error: "401 Unauthorized"
        })
      );
    });

    await expect(
      run(["worker", "models", "download", "--repo-id", "org/model"])
    ).rejects.toThrow("__exit_1");

    expect(closeMock).toHaveBeenCalledTimes(1);
    expect(events).toEqual(["bridge.close", "process.exit(1)"]);
    expect(errSpy).toHaveBeenCalledWith("401 Unauthorized");
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("treats cancelled updates as failures and closes the bridge before exiting 1", async () => {
    downloadModelMock.mockImplementationOnce(async (_req, onProgress) => {
      onProgress(
        makeUpdate({
          status: "cancelled",
          message: "cancelled by operator"
        })
      );
    });

    await expect(
      run(["worker", "models", "download", "--repo-id", "org/model"])
    ).rejects.toThrow("__exit_1");

    expect(closeMock).toHaveBeenCalledTimes(1);
    expect(events).toEqual(["bridge.close", "process.exit(1)"]);
    expect(errSpy).toHaveBeenCalledWith("cancelled by operator");
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("uses a default cancellation message when cancelled update has no detail", async () => {
    downloadModelMock.mockImplementationOnce(async (_req, onProgress) => {
      onProgress(
        makeUpdate({
          status: "cancelled"
        })
      );
    });

    await expect(
      run(["worker", "models", "download", "--repo-id", "org/model"])
    ).rejects.toThrow("__exit_1");

    expect(closeMock).toHaveBeenCalledTimes(1);
    expect(events).toEqual(["bridge.close", "process.exit(1)"]);
    expect(errSpy).toHaveBeenCalledWith(
      "Download of 'org/model' was cancelled."
    );
    expect(logSpy).not.toHaveBeenCalled();
  });
});
