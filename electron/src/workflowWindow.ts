import { BrowserWindow, app } from "electron";
import { getServerPort } from "./utils";
import path from "path";
import { getWebDevServerUrl } from "./devMode";
import { hardenWebContents } from "./windowSecurity";

// Map to store workflow windows
const workflowWindows = new Map<number, BrowserWindow>();

const webDevBaseUrl = getWebDevServerUrl();

/**
 * Resolved per call: the backend picks its port at startup (7777 may be
 * taken) and again after a vault switch restarts it.
 */
function workflowAppUrl(workflowId: string): string {
  const base = app.isPackaged
    ? `http://127.0.0.1:${getServerPort()}/apps/index.html`
    : `${webDevBaseUrl}/index.html`;
  return `${base}?workflow_id=${encodeURIComponent(workflowId)}`;
}

/** Creates a new frameless workflow window */
function createWorkflowWindow(workflowId: string): BrowserWindow {
  const workflowWindow = new BrowserWindow({
    frame: false,
    titleBarStyle: "hidden",
    transparent: true,
    alwaysOnTop: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      devTools: !app.isPackaged,
      webSecurity: true,
      preload: path.join(__dirname, "preload-workflow.js"),
    },
  });

  workflowWindow.setBackgroundColor("#111111");
  hardenWebContents(workflowWindow.webContents);

  const windowId = workflowWindow.id;
  workflowWindows.set(windowId, workflowWindow);

  workflowWindow.on("closed", () => {
    workflowWindows.delete(windowId);
  });

  workflowWindow.loadURL(workflowAppUrl(workflowId));

  return workflowWindow;
}

export { createWorkflowWindow };
