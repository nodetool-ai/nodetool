import { describe, expect, it } from "vitest";
import {
  WRITER_LOCK_BUSY_SIGNAL,
  findWriterLockBusySignal,
  formatWriterLockBusySignal
} from "../writer-lock-signal.js";

describe("writer.lock busy signal", () => {
  it("round-trips the lock path and the holder record in one line", () => {
    const line = formatWriterLockBusySignal({
      lockPath: "/data/writer.lock",
      holder: { pid: 4321, appName: "nodetool-daemon", instanceId: "abc" }
    });

    expect(line.startsWith(`${WRITER_LOCK_BUSY_SIGNAL} `)).toBe(true);
    expect(line).not.toContain("\n");
    expect(findWriterLockBusySignal(line)).toEqual({
      lockPath: "/data/writer.lock",
      holder: { pid: 4321, appName: "nodetool-daemon", instanceId: "abc" }
    });
  });

  it("finds the line among other output lines", () => {
    const line = formatWriterLockBusySignal({ lockPath: "/data/writer.lock" });
    const output = `[info] starting\n${line}\r\nServer startup failed: WriterLockBusyError`;

    expect(findWriterLockBusySignal(output)).toEqual({ lockPath: "/data/writer.lock" });
  });

  it("drops holder fields that are not valid and keeps the rest", () => {
    const output = `${WRITER_LOCK_BUSY_SIGNAL} {"lockPath":"/d/writer.lock","holder":{"pid":-1,"appName":"nodetool-server"}}`;

    expect(findWriterLockBusySignal(output)).toEqual({
      lockPath: "/d/writer.lock",
      holder: { appName: "nodetool-server" }
    });
  });

  it("returns undefined for output with no signal or a broken signal", () => {
    expect(findWriterLockBusySignal("Database is already open in another app.")).toBeUndefined();
    expect(findWriterLockBusySignal(`${WRITER_LOCK_BUSY_SIGNAL} {not json`)).toBeUndefined();
    expect(findWriterLockBusySignal(`${WRITER_LOCK_BUSY_SIGNAL} {"holder":{}}`)).toBeUndefined();
    expect(findWriterLockBusySignal(`log: ${WRITER_LOCK_BUSY_SIGNAL} {"lockPath":"/x"}`)).toBeUndefined();
  });
});
