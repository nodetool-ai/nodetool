// The oracle of sidecar.md 4.3. cpp-frames.json holds frames of the C++ codec
// (tst_daemon_wire write-fixtures), which these tests decode. ts-frames.json
// holds frames of this codec, which tst_daemon_wire decodes. Regenerate the
// second file with NODETOOL_WRITE_WIRE_FIXTURES=1.

import { readFileSync, writeFileSync } from "node:fs";
import { chmod, mkdir, rm, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildDaemonColdStartEnv,
  buildWindowsDaemonWmiEnv,
  DAEMON_COLD_START_ENV_KEYS,
  WINDOWS_DAEMON_WMI_ENV_KEYS
} from "@nodetool-ai/native-services/process";
import { afterEach, describe, expect, it } from "vitest";

import { discover } from "../src/discovery.js";
import { endpointFor } from "../src/endpoint.js";
import { DaemonError } from "../src/errors.js";
import {
  boundsAfterWelcome,
  boundsBeforeWelcome,
  encodeFrame,
  encodeFrameParts,
  FrameDecoder,
  FrameError,
  FrameType,
  headerText,
  type Frame,
  type FrameBounds
} from "../src/frame.js";
import {
  buildWindowsWmiDaemonEnv,
  DAEMON_ALLOW_DEV_ENV_VAR,
  daemonLaunchEnv,
  filterDaemonColdStartEnv,
  WINDOWS_WMI_DAEMON_ENV_ALLOWLIST
} from "../src/launch.js";
import {
  cancelHeader,
  goodbyeHeader,
  helloHeader,
  isVersionNewer,
  parseGoodbye,
  parseResponse,
  parseWelcome,
  requestText,
  retireHeader,
  WIRE_VERSION,
  type Hello
} from "../src/messages.js";
import { makeDataDir, startFakeDaemon, type FakeDaemon } from "./fake-daemon.js";

const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), "../../../native/daemon/tests/fixtures/wire");

interface FrameCase {
  name: string;
  bounds: "before_welcome" | "after_welcome";
  type: number;
  header: Record<string, unknown>;
  payload: string;
  bytes: string;
  message?: string;
}

interface ErrorCase {
  name: string;
  bounds: "before_welcome" | "after_welcome";
  bytes: string;
  eof: boolean;
  error: string;
}

function boundsNamed(name: string): FrameBounds {
  return name === "before_welcome" ? boundsBeforeWelcome() : boundsAfterWelcome();
}

function hex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

function unhex(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, "hex"));
}

const UNICODE = 'Ärger 日本 "q" \\ \n\t\u0001 😀';
const EVERY_BYTE = new Uint8Array(Array.from({ length: 256 }, (_, i) => i));

const HELLO: Hello = {
  protocol: { min: WIRE_VERSION, max: WIRE_VERSION },
  client: { name: "sidecar", version: "", pid: 4211, daemonVersion: "" },
  database: "/Users/me/.local/share/nodetool/nodetool.sqlite3",
  instance: "5b1e0c9a7d2f4e6a8c3b1d0f9e8a7b6c",
  userId: "1",
  app: { kind: "trusted", name: "sidecar" },
  want: ["rows.read.v1", "rows.generic.v1"]
};

function caseOf(name: string, message: string, bounds: FrameCase["bounds"], bytes: Buffer): FrameCase {
  const [frame] = new FrameDecoder(boundsNamed(bounds)).feed(bytes);
  return { name, bounds, message, type: frame.type, header: frame.header, payload: hex(frame.payload), bytes: hex(bytes) };
}

function request(id: number, method: string, priority: 0 | 1 | 2, params: Record<string, unknown>, payload = new Uint8Array()): Buffer {
  return Buffer.concat(encodeFrameParts(FrameType.request, requestText(id, method, priority, headerText(params)), payload, boundsAfterWelcome()));
}

// Every frame the client sends, through the functions the client sends it with.
function typeScriptFrames(): FrameCase[] {
  const before = boundsBeforeWelcome();
  const empty = new Uint8Array();
  return [
    caseOf("hello", "hello", "before_welcome", encodeFrame({ type: FrameType.hello, header: helloHeader(HELLO), payload: empty }, before)),
    caseOf(
      "hello-project",
      "hello",
      "before_welcome",
      encodeFrame({ type: FrameType.hello, header: helloHeader({ ...HELLO, projectId: "personal:1", want: [] }), payload: empty }, before)
    ),
    caseOf(
      "request-rows-list",
      "request",
      "after_welcome",
      request(1, "rows.list", 1, { kind: "timeline", projectId: "p1", query: { projectId: "p1" } })
    ),
    caseOf(
      "request-binary-payload",
      "request",
      "after_welcome",
      request(2, "documents.save", 0, { kind: "timeline", id: "9f3c2a1b4d5e6f708192a3b4c5d6e7f8", base: { updatedAt: "2026-12-05T10:00:00.000Z", schemaVersion: 7 } }, EVERY_BYTE)
    ),
    caseOf("request-unicode", "request", "after_welcome", request(3, "rows.put", 2, { kind: "prediction", row: { name: UNICODE, ok: true, n: null } })),
    caseOf("request-large-id", "request", "after_welcome", request(9007199254740991, "daemon.status", 1, {})),
    caseOf("cancel", "cancel", "before_welcome", encodeFrame({ type: FrameType.cancel, header: cancelHeader(7), payload: empty }, before)),
    caseOf("goodbye", "goodbye", "after_welcome", encodeFrame({ type: FrameType.goodbye, header: goodbyeHeader("client_exit"), payload: empty }, boundsAfterWelcome())),
    caseOf("retire", "retire", "before_welcome", encodeFrame({ type: FrameType.retire, header: retireHeader("1.0.0", "upgrade"), payload: empty }, before))
  ];
}

function readFixture<T>(file: string): T {
  return JSON.parse(readFileSync(resolve(FIXTURES, file), "utf8")) as T;
}

describe("frames of the TypeScript codec", () => {
  it("ts-frames.json is the output of this codec", () => {
    const frames = typeScriptFrames();
    const file = {
      about: "Frames of the TypeScript codec (packages/daemon-client), decoded by tst_daemon_wire. Regenerate with: NODETOOL_WRITE_WIRE_FIXTURES=1 npm run test --workspace=packages/daemon-client",
      frames
    };
    if (process.env.NODETOOL_WRITE_WIRE_FIXTURES === "1") {
      writeFileSync(resolve(FIXTURES, "ts-frames.json"), `${JSON.stringify(file, null, 2)}\n`);
    }
    expect(readFixture<{ frames: FrameCase[] }>("ts-frames.json").frames).toEqual(frames);
  });

  it("writes the cancel frame of daemon.md 4.11 byte for byte", () => {
    const bytes = encodeFrame({ type: FrameType.cancel, header: cancelHeader(7), payload: new Uint8Array() }, boundsBeforeWelcome());
    expect(hex(bytes)).toBe("10000000" + "06" + "00" + "0000" + "08000000" + "7b226964223a377d");
  });
});

describe("frames of the C++ codec", () => {
  const file = readFixture<{ frames: FrameCase[]; errors: ErrorCase[] }>("cpp-frames.json");

  it("holds the frames and violations it names", () => {
    expect(file.frames.length).toBeGreaterThanOrEqual(10);
    expect(file.errors.length).toBeGreaterThanOrEqual(10);
  });

  it.each(file.frames.map((c) => [c.name, c] as const))("decodes %s", (_name, c) => {
    const decoder = new FrameDecoder(boundsNamed(c.bounds));
    const frames: Frame[] = decoder.feed(unhex(c.bytes));
    expect(frames).toHaveLength(1);
    expect(() => decoder.finish()).not.toThrow();
    expect(frames[0].type).toBe(c.type);
    expect(frames[0].header).toEqual(c.header);
    expect(hex(frames[0].payload)).toBe(c.payload);
    // The same frame one byte at a time.
    const slow = new FrameDecoder(boundsNamed(c.bounds));
    const bytes = unhex(c.bytes);
    const pieces = Array.from(bytes, (_, i) => slow.feed(bytes.subarray(i, i + 1))).flat();
    expect(pieces).toHaveLength(1);
    expect(pieces[0].header).toEqual(c.header);
  });

  it.each(file.errors.map((c) => [c.name, c] as const))("refuses %s with the C++ error", (_name, c) => {
    const decoder = new FrameDecoder(boundsNamed(c.bounds));
    let code: string | undefined;
    try {
      decoder.feed(unhex(c.bytes));
      if (c.eof) {
        decoder.finish();
      }
    } catch (error) {
      code = (error as FrameError).code;
    }
    expect(code).toBe(c.error);
    expect(decoder.failed()).toBe(true);
    expect(decoder.buffered()).toBe(0);
  });

  it("reads the C++ messages", () => {
    const byName = new Map(file.frames.map((c) => [c.name, c]));
    const header = (name: string): Record<string, unknown> => {
      const c = byName.get(name);
      if (c === undefined) {
        throw new Error(`no fixture frame ${name}`);
      }
      return c.header;
    };
    const welcome = parseWelcome(header("welcome"));
    expect(welcome.limits.maxInboundBytes).toBe(100663296);
    expect(welcome.capabilities).toContain("rows.read.v1");
    expect(parseGoodbye(header("goodbye-missing-capability")).error).toMatchObject({ code: "unsupported", data: { capability: "rows.generic.v1" } });
    expect(parseGoodbye(header("goodbye-wrong-database")).error?.code).toBe("wrong_database");
    expect(parseGoodbye(header("goodbye-upgrade"))).toEqual({ reason: "upgrade" });
    expect(parseResponse(header("response-conflict"))).toMatchObject({
      ok: false,
      error: { code: "conflict", retryable: false, data: { currentUpdatedAt: "2026-12-05T10:00:04.512Z" } }
    });
    expect(parseResponse(header("response-busy"))).toMatchObject({ ok: false, error: { code: "busy", retryable: true } });
    expect(parseResponse(header("response-unicode"))).toEqual({ id: 5, ok: true, result: { name: UNICODE } });
    expect(parseResponse(header("response-large-id")).id).toBe(9007199254740991);
    expect(byName.get("response-binary-payload")?.payload).toBe(hex(EVERY_BYTE));
  });
});

interface VersionOrderingCase {
  readonly name: string;
  readonly candidate: string;
  readonly current: string;
  readonly expectedNewer: boolean;
}

interface RetireHandoffCase {
  readonly name: string;
  readonly clientDaemonVersion: string;
  readonly startOnDemand: boolean;
  readonly running: {
    readonly mode: "compatible" | "incompatible";
    readonly daemonVersion?: string;
    readonly instanceId?: string;
    readonly daemonProtocol?: { readonly min: number; readonly max: number };
    readonly message?: string;
  };
  readonly retireBehavior:
    | "accept_and_replace"
    | "refuse_incompatible"
    | "accept_repeating_old"
    | "shutting_down_then_eof"
    | "none";
  readonly replacement?: {
    readonly daemonVersion: string;
    readonly instanceId: string;
  };
  readonly expected: {
    readonly retireCount: number;
    readonly cppRetireConnection: "same_open_connection" | "new_connection" | "none";
    readonly tsRetireConnection: "new_connection" | "none";
    readonly outcome: "connected" | "incompatible";
    readonly finalDaemonVersion?: string;
    readonly finalInstanceId?: string;
  };
}

interface RetirementDrainFixture {
  readonly maxRetireAttempts: number;
  readonly versionOrdering: readonly VersionOrderingCase[];
  readonly retireHandoff: readonly RetireHandoffCase[];
  readonly drainRaces: {
    readonly lostRaceDraining: {
      readonly holderInstanceId: string;
      readonly startTimeoutMs: number;
      readonly releaseLockAfterMs: number;
      readonly maxLaunches: number;
      readonly firstLaunchLine: Record<string, unknown>;
      readonly secondLaunchLine: Record<string, unknown>;
      readonly expectedTsErrorCode: string;
      readonly expectedCppErrorSubject: string;
    };
  };
  readonly coldStartEnv: {
    readonly devModeEnvVar: string;
    readonly windowsWmiAllowlist: readonly string[];
    readonly sampleEnv: Readonly<Record<string, string>>;
    readonly expectedPreserved: readonly string[];
    readonly expectedStripped: readonly string[];
    readonly devModeExpectedPreserved: readonly string[];
    readonly devModeExpectedStripped: readonly string[];
    readonly windowsSampleEnv: Readonly<Record<string, string>>;
    readonly windowsExpectedPreserved: readonly string[];
    readonly windowsExpectedStripped: readonly string[];
    readonly windowsDevModeExpectedPreserved: readonly string[];
    readonly windowsDevModeExpectedStripped: readonly string[];
    readonly windowsWmiExpected: readonly string[];
    readonly windowsWmiWhitespaceSampleEnv: Readonly<Record<string, string>>;
    readonly windowsWmiWhitespaceExpected: readonly string[];
  };
}

async function stageFakeDaemonCompanions(binaryPath: string): Promise<void> {
  const dir = dirname(binaryPath);
  const migrateExe = process.platform === "win32" ? "nodetool-migrate.exe" : "nodetool-migrate";
  await mkdir(join(dir, "modules"), { recursive: true });
  await writeFile(join(dir, "modules", "descriptors.json"), "{}", "utf8");
  await writeFile(join(dir, "modules", "migrate.bin"), "", "utf8");
  await writeFile(join(dir, migrateExe), "#!/bin/sh\nexit 0\n", "utf8");
  if (process.platform !== "win32") {
    await chmod(join(dir, migrateExe), 0o755);
  }
}

describe("cross-language retirement, drain-race, strict SemVer, and cold-start env fixtures (D3, D4, F16, F17, ASTRA2-17, ASTRA2-18)", () => {
  const fixture = readFixture<RetirementDrainFixture>("retirement-drain-cases.json");
  const activeFakes: FakeDaemon[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(activeFakes.splice(0).map((fake) => fake.close()));
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it("ASTRA2-17: enforces strict SemVer 2.0.0 parsing and numeric prerelease ordering matching C++ discovery.cpp and daemon.cpp", () => {
    expect(fixture.maxRetireAttempts).toBe(2);
    for (const tc of fixture.versionOrdering) {
      expect(isVersionNewer(tc.candidate, tc.current), tc.name).toBe(tc.expectedNewer);
    }
  });

  it("F16/ASTRA2-18: aligns production, dev-loader, whitespace-rejection, and 12-var WMI env matrices with @nodetool-ai/native-services/process", () => {
    const envFx = fixture.coldStartEnv;
    expect(envFx.devModeEnvVar).toBe(DAEMON_ALLOW_DEV_ENV_VAR);
    expect([...WINDOWS_WMI_DAEMON_ENV_ALLOWLIST]).toEqual(envFx.windowsWmiAllowlist);
    expect([...WINDOWS_DAEMON_WMI_ENV_KEYS]).toEqual(envFx.windowsWmiAllowlist);

    // 1. POSIX default production mode (both daemonLaunchEnv and buildDaemonColdStartEnv)
    const posixProd = daemonLaunchEnv([], {
      platform: "linux",
      arch: "x64",
      env: envFx.sampleEnv,
      exists: () => false,
      resolvePackageDir: () => null
    });
    const posixProdDirect = buildDaemonColdStartEnv({
      baseEnv: envFx.sampleEnv,
      platform: "linux"
    });
    expect(posixProd).toEqual(posixProdDirect);
    for (const key of envFx.expectedPreserved) {
      expect(posixProd[key], `prod preserved ${key}`).toBe(envFx.sampleEnv[key]);
    }
    for (const key of envFx.expectedStripped) {
      expect(posixProd[key], `prod stripped ${key}`).toBeUndefined();
    }

    // 2. POSIX explicit dev-loader mode via option and via NODETOOL_DAEMON_ALLOW_DEV_ENV=1
    const posixDevOpt = daemonLaunchEnv([], {
      platform: "linux",
      arch: "x64",
      env: envFx.sampleEnv,
      allowDevLoaderEnv: true,
      exists: () => false,
      resolvePackageDir: () => null
    });
    const posixDevEnv = filterDaemonColdStartEnv(
      { ...envFx.sampleEnv, [envFx.devModeEnvVar]: "1" },
      "linux"
    );
    const posixDevDirect = buildDaemonColdStartEnv({
      baseEnv: envFx.sampleEnv,
      platform: "linux",
      allowDevLoaderEnv: true
    });
    expect(posixDevOpt).toEqual(posixDevDirect);
    expect(posixDevEnv).toEqual(posixDevDirect);
    for (const key of envFx.devModeExpectedPreserved) {
      expect(posixDevOpt[key], `dev preserved ${key}`).toBe(envFx.sampleEnv[key]);
    }
    for (const key of envFx.devModeExpectedStripped) {
      expect(posixDevOpt[key], `dev stripped ${key}`).toBeUndefined();
    }

    // 3. Windows default production mode + dev-loader mode + 12-var WMI allowlist + ASTRA2-18 whitespace rejection
    const winProd = daemonLaunchEnv([], {
      platform: "win32",
      arch: "x64",
      env: envFx.windowsSampleEnv,
      exists: () => false,
      resolvePackageDir: () => null
    });
    for (const key of envFx.windowsExpectedPreserved) {
      expect(winProd[key], `win prod preserved ${key}`).toBe(envFx.windowsSampleEnv[key]);
    }
    for (const key of envFx.windowsExpectedStripped) {
      expect(winProd[key], `win prod stripped ${key}`).toBeUndefined();
    }

    const winDev = filterDaemonColdStartEnv(
      { ...envFx.windowsSampleEnv, [envFx.devModeEnvVar]: "1" },
      "win32"
    );
    for (const key of envFx.windowsDevModeExpectedPreserved) {
      expect(winDev[key], `win dev preserved ${key}`).toBe(envFx.windowsSampleEnv[key]);
    }
    for (const key of envFx.windowsDevModeExpectedStripped) {
      expect(winDev[key], `win dev stripped ${key}`).toBeUndefined();
    }

    expect(buildWindowsWmiDaemonEnv(envFx.windowsSampleEnv)).toEqual(envFx.windowsWmiExpected);
    expect(buildWindowsWmiDaemonEnv(winProd)).toEqual(envFx.windowsWmiExpected);
    expect([...buildWindowsDaemonWmiEnv(envFx.windowsSampleEnv)]).toEqual(envFx.windowsWmiExpected);
    expect(buildWindowsWmiDaemonEnv(envFx.windowsWmiWhitespaceSampleEnv)).toEqual(
      envFx.windowsWmiWhitespaceExpected
    );
    expect([...buildWindowsDaemonWmiEnv(envFx.windowsWmiWhitespaceSampleEnv)]).toEqual(
      envFx.windowsWmiWhitespaceExpected
    );

    // 4. OPUS-6: Exact 1:1 parity between TS DAEMON_COLD_START_ENV_KEYS and C++
    //    kAllowedDaemonEnvVars in both launch_posix.cpp and launch_win.cpp (including ELECTRON_RUN_AS_NODE).
    const repoRoot = resolve(FIXTURES, "../../../../..");
    const extractCppAllowlist = (relPath: string, literalPrefix: string): string[] => {
      const source = readFileSync(resolve(repoRoot, relPath), "utf8");
      const blockMatch = /kAllowedDaemonEnvVars\s*=\s*std::to_array<[^>]+>\(\{([\s\S]*?)\}\);/.exec(source);
      expect(blockMatch, `kAllowedDaemonEnvVars block in ${relPath}`).not.toBeNull();
      const pattern = new RegExp(`${literalPrefix}"([^"]+)"`, "g");
      const keys: string[] = [];
      let m: RegExpExecArray | null;
      while ((m = pattern.exec(blockMatch![1])) !== null) {
        keys.push(m[1]);
      }
      return keys;
    };
    const posixCppKeys = extractCppAllowlist("native/daemon/client/src/launch_posix.cpp", "");
    const winCppKeys = extractCppAllowlist("native/daemon/client/src/launch_win.cpp", "L");
    expect(DAEMON_COLD_START_ENV_KEYS).toContain("ELECTRON_RUN_AS_NODE");
    expect(posixCppKeys).toContain("ELECTRON_RUN_AS_NODE");
    expect(winCppKeys).toContain("ELECTRON_RUN_AS_NODE");
    expect(new Set(posixCppKeys)).toEqual(new Set(DAEMON_COLD_START_ENV_KEYS));
    expect(new Set(winCppKeys.map((k) => k.toUpperCase()))).toEqual(
      new Set(DAEMON_COLD_START_ENV_KEYS.map((k) => k.toUpperCase()))
    );
  });

  it.skipIf(process.platform === "win32").each(fixture.retireHandoff.map((tc) => [tc.name, tc] as const))(
    "retire handoff fixture: %s",
    async (_name, tc) => {
      const root = await makeDataDir("wire-retire-fixture");
      tempDirs.push(root);
      const dataDir = join(root, "data");
      const fakeBin = join(root, "fake-daemon.sh");
      await writeFile(fakeBin, '#!/bin/sh\nprintf \'{"result":"serving"}\\n\' >&3\n', "utf8");
      await chmod(fakeBin, 0o755);
      await stageFakeDaemonCompanions(fakeBin);

      const endpoint = await endpointFor(dataDir);
      const retireHeaders: Record<string, unknown>[] = [];
      let sawRetireOnNewConnection = false;
      let sawRetireOnSameConnection = false;

      const makeGoodbyeHeader = (): Record<string, unknown> => {
        const data: Record<string, unknown> = {};
        if (tc.running.daemonVersion !== undefined) {
          data.daemonVersion = tc.running.daemonVersion;
        }
        if (tc.running.daemonProtocol) {
          data.daemon = tc.running.daemonProtocol;
        }
        return {
          code: "incompatible",
          message: tc.running.message ?? "no common protocol version",
          retryable: false,
          data
        };
      };

      const startRunning = async (): Promise<FakeDaemon> => {
        const daemon = await startFakeDaemon({
          dataDir,
          ...(tc.running.mode === "compatible"
            ? {
                welcome: {
                  daemon: {
                    version: tc.running.daemonVersion ?? "0.2.0",
                    pid: process.pid,
                    instanceId: tc.running.instanceId ?? "11111111111111111111111111111111"
                  }
                }
              }
            : { goodbye: makeGoodbyeHeader() }),
          onRetire: (header, conn) => {
            retireHeaders.push(header);
            // TS always sends `retire` before welcome on a newly opened connection.
            if (conn.socket.bytesWritten === 0) {
              sawRetireOnNewConnection = true;
            } else {
              sawRetireOnSameConnection = true;
            }
            if (tc.retireBehavior === "refuse_incompatible") {
              conn.reply(
                {
                  code: "incompatible",
                  message: "successorVersion is not newer",
                  retryable: false,
                  data: { daemonVersion: "0.9.0" }
                },
                undefined,
                FrameType.goodbye
              );
              conn.socket.end();
              return;
            }
            if (tc.retireBehavior === "shutting_down_then_eof") {
              conn.reply(
                {
                  code: "shutting_down",
                  message: "the daemon is shutting down",
                  retryable: true,
                  data: { reason: "upgrade" }
                },
                undefined,
                FrameType.goodbye
              );
            }
            if (tc.retireBehavior === "accept_repeating_old") {
              // Simulate another older daemon already holding the endpoint after retire EOF
              // (matching C++ tst_daemon_client.cpp, testing §6.5 two-attempt cap when an
              // external older daemon wins the lock rather than our own relaunched binary).
              conn.socket.end();
              return;
            }
            void daemon.stop().then(async () => {
              if (tc.replacement) {
                const replacement = await startFakeDaemon({
                  dataDir,
                  welcome: {
                    daemon: {
                      version: tc.replacement.daemonVersion,
                      pid: process.pid,
                      instanceId: tc.replacement.instanceId
                    }
                  }
                });
                activeFakes.push(replacement);
              }
              conn.socket.end();
            });
          }
        });
        return daemon;
      };

      const initial = await startRunning();
      activeFakes.push(initial);

      const hello: Hello = {
        protocol: { min: WIRE_VERSION, max: WIRE_VERSION },
        client: {
          name: "wire-fixture-client",
          version: "",
          pid: process.pid,
          daemonVersion: tc.clientDaemonVersion
        },
        database: endpoint.database,
        instance: "a".repeat(32),
        userId: "1",
        app: { kind: "trusted", name: "wire-fixture-client" },
        want: []
      };

      if (tc.expected.outcome === "connected") {
        const connected = await discover({
          endpoint,
          hello,
          start: tc.startOnDemand,
          daemonPath: fakeBin,
          daemonArgs: [],
          startTimeoutMs: 5_000,
          maxLaunches: 5,
          retireTimeoutMs: 5_000
        });
        connected.socket.destroy();
        expect(connected.welcome.daemon.version).toBe(tc.expected.finalDaemonVersion);
        if (tc.expected.finalInstanceId) {
          expect(connected.welcome.daemon.instanceId).toBe(tc.expected.finalInstanceId);
        }
      } else {
        let caught: unknown;
        try {
          const connected = await discover({
            endpoint,
            hello,
            start: tc.startOnDemand,
            daemonPath: fakeBin,
            daemonArgs: [],
            startTimeoutMs: 5_000,
            maxLaunches: 5,
            retireTimeoutMs: 5_000
          });
          connected.socket.destroy();
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(DaemonError);
        expect((caught as DaemonError).code).toBe("incompatible");
      }

      expect(retireHeaders).toHaveLength(tc.expected.retireCount);
      for (const hdr of retireHeaders) {
        expect(hdr).toEqual({ reason: "upgrade", successorVersion: tc.clientDaemonVersion });
      }
      if (tc.expected.tsRetireConnection === "new_connection") {
        expect(sawRetireOnNewConnection).toBe(true);
        expect(sawRetireOnSameConnection).toBe(false);
      } else {
        expect(sawRetireOnNewConnection).toBe(false);
        expect(sawRetireOnSameConnection).toBe(false);
      }
    }
  );

  it.skipIf(process.platform === "win32")(
    "drain race fixture: lost_race draining does not consume maxLaunches or startTimeoutMs",
    async () => {
      const race = fixture.drainRaces.lostRaceDraining;
      const root = await makeDataDir("wire-drain-race");
      tempDirs.push(root);
      const dataDir = join(root, "data");
      const binary = join(root, "fake-drain-daemon.sh");
      const firstLine = JSON.stringify(race.firstLaunchLine);
      const secondLine = JSON.stringify(race.secondLaunchLine);
      await writeFile(
        binary,
        `#!/bin/sh\nif [ -e "$(dirname "$0")/launched" ]; then\n  printf '%s\\n' '${secondLine}' >&3\nelse\n  touch "$(dirname "$0")/launched"\n  printf '%s\\n' '${firstLine}' >&3\nfi\n`,
        "utf8"
      );
      await chmod(binary, 0o755);
      await stageFakeDaemonCompanions(binary);

      const endpoint = await endpointFor(dataDir);
      const lock = join(endpoint.dbDir, "writer.lock");
      await writeFile(lock, JSON.stringify({ pid: process.pid, instanceId: race.holderInstanceId }), "utf8");
      setTimeout(() => void unlink(lock), race.releaseLockAfterMs);

      const hello: Hello = {
        protocol: { min: WIRE_VERSION, max: WIRE_VERSION },
        client: { name: "wire-fixture-client", version: "", pid: process.pid, daemonVersion: "0.2.1" },
        database: endpoint.database,
        instance: "b".repeat(32),
        userId: "1",
        app: { kind: "trusted", name: "wire-fixture-client" },
        want: []
      };

      let caught: unknown;
      try {
        const connected = await discover({
          endpoint,
          hello,
          start: true,
          daemonPath: binary,
          daemonArgs: [],
          startTimeoutMs: race.startTimeoutMs,
          maxLaunches: race.maxLaunches
        });
        connected.socket.destroy();
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(DaemonError);
      expect((caught as DaemonError).code).toBe(race.expectedTsErrorCode);
    }
  );
});
