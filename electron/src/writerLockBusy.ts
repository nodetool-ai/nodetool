/**
 * The notice for a backend that cannot start because another process holds
 * writer.lock in the data folder. The backend prints the holder record on one
 * stderr line (`@nodetool-ai/config/writer-lock-signal`), and this module
 * names the holder from it.
 */
import { dialog } from "electron";
import path from "path";
import type { WriterLockBusySignal } from "@nodetool-ai/config/writer-lock-signal";

export interface WriterLockBusyNotice {
  readonly title: string;
  readonly message: string;
  /** What the person does next. */
  readonly action: string;
  readonly folder: string;
}

/** The holder's text, by the `appName` it writes in the lock record. */
function holderText(appName: string | undefined, pid: number | undefined): { message: string; action: string } {
  switch (appName) {
    case "nodetool-daemon":
      // The daemon serves every native app and leaves 30 seconds after its last client.
      return {
        message: "Another NodeTool app, such as NodeTool Timeline, has this data folder open.",
        action: "Quit the other NodeTool apps, wait about 30 seconds, then try again.",
      };
    case "nodetool-timeline":
      return {
        message: "NodeTool Timeline has this data folder open.",
        action: "Quit NodeTool Timeline, then try again.",
      };
    case "nodetool-server":
      return {
        message: "Another NodeTool server has this data folder open.",
        action: pid
          ? `Stop the server with process ID ${pid}, then try again.`
          : "Stop the other NodeTool server, then try again.",
      };
    case "nodetool-cli":
      return {
        message: "A NodeTool command has this data folder open.",
        action: "Wait for the command to finish, or stop it, then try again.",
      };
    case undefined:
      return {
        message: "Another app has this data folder open.",
        action: pid ? `Quit the app with process ID ${pid}, then try again.` : "Quit the other app, then try again.",
      };
    default:
      return {
        message: `${appName} has this data folder open.`,
        action: pid ? `Quit ${appName} (process ID ${pid}), then try again.` : `Quit ${appName}, then try again.`,
      };
  }
}

export function describeWriterLockBusy(signal: WriterLockBusySignal): WriterLockBusyNotice {
  return {
    title: "Data Folder in Use",
    ...holderText(signal.holder?.appName, signal.holder?.pid),
    folder: path.dirname(signal.lockPath),
  };
}

export async function showWriterLockBusyDialog(notice: WriterLockBusyNotice): Promise<void> {
  await dialog.showMessageBox({
    type: "warning",
    title: notice.title,
    message: notice.message,
    detail: `${notice.action}\n\nData folder: ${notice.folder}`,
    buttons: ["OK"],
  });
}
