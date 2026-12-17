// The oracle of sidecar.md 4.3. cpp-frames.json holds frames of the C++ codec
// (tst_daemon_wire write-fixtures), which these tests decode. ts-frames.json
// holds frames of this codec, which tst_daemon_wire decodes. Regenerate the
// second file with NODETOOL_WRITE_WIRE_FIXTURES=1.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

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
import { cancelHeader, goodbyeHeader, helloHeader, parseGoodbye, parseResponse, parseWelcome, requestText, WIRE_VERSION, type Hello } from "../src/messages.js";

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
    caseOf("goodbye", "goodbye", "after_welcome", encodeFrame({ type: FrameType.goodbye, header: goodbyeHeader("client_exit"), payload: empty }, boundsAfterWelcome()))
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
