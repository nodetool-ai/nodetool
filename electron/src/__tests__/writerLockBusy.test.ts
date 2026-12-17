/**
 * The notice the app shows when its backend cannot take writer.lock, built
 * from the holder record that the backend prints.
 */
const electronMock = jest.requireActual("../__mocks__/electron");
jest.mock("electron", () => electronMock);

import path from "path";
import type { WriterLockMetadata } from "@nodetool-ai/config/writer-lock";
import { describeWriterLockBusy } from "../writerLockBusy";

const lockPath = path.join(path.sep, "data", "vault", "writer.lock");

test.each<[string, WriterLockMetadata | undefined, string, string]>([
  [
    "the daemon of a native app",
    { pid: 51, appName: "nodetool-daemon" },
    "Another NodeTool app, such as NodeTool Timeline, has this data folder open.",
    "Quit the other NodeTool apps, wait about 30 seconds, then try again.",
  ],
  [
    "a timeline with its own datastore",
    { pid: 52, appName: "nodetool-timeline" },
    "NodeTool Timeline has this data folder open.",
    "Quit NodeTool Timeline, then try again.",
  ],
  [
    "another NodeTool server",
    { pid: 4321, appName: "nodetool-server" },
    "Another NodeTool server has this data folder open.",
    "Stop the server with process ID 4321, then try again.",
  ],
  [
    "another NodeTool server with no PID",
    { appName: "nodetool-server" },
    "Another NodeTool server has this data folder open.",
    "Stop the other NodeTool server, then try again.",
  ],
  [
    "a NodeTool command",
    { pid: 53, appName: "nodetool-cli" },
    "A NodeTool command has this data folder open.",
    "Wait for the command to finish, or stop it, then try again.",
  ],
  [
    "an app with another name",
    { pid: 54, appName: "custom-tool" },
    "custom-tool has this data folder open.",
    "Quit custom-tool (process ID 54), then try again.",
  ],
  [
    "a holder with only a PID",
    { pid: 55 },
    "Another app has this data folder open.",
    "Quit the app with process ID 55, then try again.",
  ],
  [
    "a holder with no record",
    undefined,
    "Another app has this data folder open.",
    "Quit the other app, then try again.",
  ],
])("names %s", (_name, holder, message, action) => {
  const notice = describeWriterLockBusy(holder ? { lockPath, holder } : { lockPath });

  expect(notice).toEqual({
    title: "Data Folder in Use",
    message,
    action,
    folder: path.dirname(lockPath),
  });
});
