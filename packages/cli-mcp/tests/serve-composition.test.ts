import { afterEach, beforeEach, expect, it, vi } from "vitest";

interface FakeTransport {
  onclose?: (() => void) | undefined;
  close: ReturnType<typeof vi.fn<() => Promise<void>>>;
}

const host = vi.hoisted(() => ({
  policy: { production: false },
  transport: null as FakeTransport | null,
  setupDb: vi.fn(async () => {}),
  closeDb: vi.fn(async () => {}),
  modelInterfaces: vi.fn(async () => {}),
  connect: vi.fn(async () => {}),
  providers: vi.fn(async () => {}),
  register: vi.fn(async () => {}),
  sandbox: vi.fn(),
  createServer: vi.fn()
}));
vi.mock("@nodetool-ai/websocket", () => ({
  createMcpServer: host.createServer,
  createMcpStdioTransport: () => host.transport
}));
vi.mock("@nodetool-ai/cli-local/local-db", () => ({
  setupCliDb: host.setupDb,
  closeLocalDb: host.closeDb
}));
vi.mock("@nodetool-ai/cli-execution/local-model-interfaces", () => ({
  installLocalModelInterfaces: host.modelInterfaces
}));
vi.mock("@nodetool-ai/node-sdk", () => ({ NodeRegistry: class {} }));
vi.mock("@nodetool-ai/cli-execution/packs/host", () => ({ configureCliPackHost: () => {}, registerCliPacks: host.register }));
vi.mock("@nodetool-ai/cli-execution/node-registry", () => ({ CLI_LOCAL_BUILTIN_PACK_POLICY: host.policy }));
vi.mock("@nodetool-ai/websocket/pack-source", () => ({ createCatalogPackSource: () => ({ registerProviders: host.providers }) }));
vi.mock("@nodetool-ai/cli-execution/sandbox-catalog", () => ({ installSandboxCatalog: host.sandbox }));

let sigintBefore = 0;
let sigtermBefore = 0;

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

beforeEach(() => {
  vi.clearAllMocks();
  sigintBefore = process.listenerCount("SIGINT");
  sigtermBefore = process.listenerCount("SIGTERM");
  host.transport = { close: vi.fn(async () => {}) };
  host.setupDb.mockResolvedValue(undefined);
  host.closeDb.mockResolvedValue(undefined);
  host.modelInterfaces.mockResolvedValue(undefined);
  host.providers.mockResolvedValue(undefined);
  host.register.mockResolvedValue(undefined);
  host.connect.mockResolvedValue(undefined);
  host.createServer.mockReturnValue({ connect: host.connect });
});

afterEach(async () => {
  // Trigger transport close if a test left listeners attached so signals never leak across tests.
  host.transport?.onclose?.();
  await flushMicrotasks();
  process.exitCode = undefined;
});

it("explicitly initializes local model interfaces and full MCP host providers before exposing tools", async () => {
  const { createProgram } = await import("../src/index.js");
  await createProgram().parseAsync(["mcp", "serve"], { from: "user" });
  expect(host.setupDb).toHaveBeenCalledOnce();
  expect(host.modelInterfaces).toHaveBeenCalledOnce();
  expect(host.setupDb.mock.invocationCallOrder[0]).toBeLessThan(host.modelInterfaces.mock.invocationCallOrder[0]);
  expect(host.modelInterfaces.mock.invocationCallOrder[0]).toBeLessThan(host.createServer.mock.invocationCallOrder[0]);
  expect(host.providers).toHaveBeenCalledExactlyOnceWith(host.policy);
  expect(host.providers.mock.invocationCallOrder[0]).toBeLessThan(host.createServer.mock.invocationCallOrder[0]);
  expect(host.sandbox).toHaveBeenCalledOnce();
  expect(host.connect).toHaveBeenCalledWith(host.transport);
});

it("closes the local database and detaches signal handlers when configured provider initialization fails", async () => {
  const failure = new Error("Configured provider failed");
  host.providers.mockRejectedValueOnce(failure);
  const { createProgram } = await import("../src/index.js");
  await expect(createProgram().parseAsync(["mcp", "serve"], { from: "user" })).rejects.toBe(failure);
  expect(host.connect).not.toHaveBeenCalled();
  expect(host.closeDb).toHaveBeenCalledOnce();
  expect(process.listenerCount("SIGINT")).toBe(sigintBefore);
  expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore);
});

it("closes transport and local database when server.connect fails", async () => {
  const failure = new Error("Stdio connect failed");
  host.connect.mockRejectedValueOnce(failure);
  const closeSpy = host.transport!.close;
  const { createProgram } = await import("../src/index.js");
  await expect(createProgram().parseAsync(["mcp", "serve"], { from: "user" })).rejects.toBe(failure);
  expect(closeSpy).toHaveBeenCalledOnce();
  expect(host.closeDb).toHaveBeenCalledOnce();
  expect(process.listenerCount("SIGINT")).toBe(sigintBefore);
  expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore);
});

it("closes local database and removes signal listeners on stdin EOF", async () => {
  const protocolOnClose = vi.fn();
  host.connect.mockImplementationOnce(async (transport: FakeTransport) => {
    const previous = transport.onclose;
    transport.onclose = () => {
      previous?.();
      protocolOnClose();
    };
  });
  const closeSpy = host.transport!.close;
  const { createProgram } = await import("../src/index.js");
  await createProgram().parseAsync(["mcp", "serve"], { from: "user" });
  expect(process.listenerCount("SIGINT")).toBe(sigintBefore + 1);
  expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore + 1);

  host.transport!.onclose?.();
  await flushMicrotasks();

  expect(protocolOnClose).toHaveBeenCalledOnce();
  expect(closeSpy).toHaveBeenCalledOnce();
  expect(host.closeDb).toHaveBeenCalledOnce();
  expect(process.listenerCount("SIGINT")).toBe(sigintBefore);
  expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore);
});

it("closes transport and local database on SIGTERM in standalone mode", async () => {
  const closeSpy = host.transport!.close;
  const { createProgram } = await import("../src/index.js");
  await createProgram().parseAsync(["mcp", "serve"], { from: "user" });

  process.emit("SIGTERM");
  await flushMicrotasks();

  expect(closeSpy).toHaveBeenCalledOnce();
  expect(host.closeDb).toHaveBeenCalledOnce();
  expect(process.listenerCount("SIGINT")).toBe(sigintBefore);
  expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore);
});

it("runs stdio MCP directly against local daemon without proxy forwarding", async () => {
  const { createProgram } = await import("../src/index.js");
  await createProgram().parseAsync(["mcp", "serve"], { from: "user" });

  expect(host.setupDb).toHaveBeenCalledOnce();
  expect(host.modelInterfaces).toHaveBeenCalledOnce();
  expect(host.createServer).toHaveBeenCalledWith(
    expect.objectContaining({
      agentToolsScope: { userId: "1", source: "stdio-local" }
    })
  );
  expect(host.connect).toHaveBeenCalledWith(host.transport);
});

it("closes transport and local database on SIGINT in direct stdio mode", async () => {
  const closeSpy = host.transport!.close;
  const { createProgram } = await import("../src/index.js");
  await createProgram().parseAsync(["mcp", "serve"], { from: "user" });

  process.emit("SIGINT");
  await flushMicrotasks();

  expect(closeSpy).toHaveBeenCalledOnce();
  expect(host.closeDb).toHaveBeenCalledOnce();
  expect(process.listenerCount("SIGINT")).toBe(sigintBefore);
  expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore);
});

it("aborts startup and closes local database if SIGTERM arrives before server.connect", async () => {
  host.providers.mockImplementationOnce(async () => {
    process.emit("SIGTERM");
  });
  const { createProgram } = await import("../src/index.js");
  await createProgram().parseAsync(["mcp", "serve"], { from: "user" });

  expect(host.connect).not.toHaveBeenCalled();
  expect(host.closeDb).toHaveBeenCalledOnce();
  expect(process.listenerCount("SIGINT")).toBe(sigintBefore);
  expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore);
});
